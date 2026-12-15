"""_migrate 对不存在表的幂等跳过回归（2026-09-23 · 后台日志告警噪音修复）。

背景：后台日志反复出现
    "迁移 uploaded_outlines.parse_warnings 失败: no such table: uploaded_outlines"
根因：迁移循环对「表尚不存在」的场景不做区分 —— PRAGMA table_info 返回空集后
照样执行 ALTER TABLE。缺表只应出现在新库/半初始化环境（schema DDL 已含同名列），
此时正确行为是幂等跳过；表存在但缺列的旧库迁移路径保持不变。
"""

import sqlite3

import aiosqlite
import pytest
from app import db as db_mod
from app.db import _migrate
from app.schema_sql import SCHEMA_SQL


@pytest.fixture
async def memory_conn():
    """独立内存库：完全不执行 schema DDL，模拟「表尚未创建」的迁移场景。"""
    conn = await aiosqlite.connect(":memory:")
    yield conn
    await conn.close()


class TestMigrateMissingTable:
    async def test_missing_table_no_warning_no_error(self, memory_conn, caplog):
        """空库上跑迁移：不抛异常，且不得再出现 no such table 的迁移告警。"""
        import logging

        with caplog.at_level(logging.WARNING):
            await _migrate(memory_conn)  # 不应抛异常
        noisy = [r for r in caplog.records if "no such table" in r.getMessage() and r.getMessage().startswith("迁移")]
        assert not noisy, f"缺表迁移不应告警: {[r.getMessage() for r in noisy]}"

    async def test_existing_table_missing_column_still_migrated(self, memory_conn):
        """回归保护：表存在但缺列的旧库，ALTER 补列行为必须保持不变。"""
        await memory_conn.execute(
            "CREATE TABLE uploaded_outlines (" "id TEXT PRIMARY KEY, parsed_json TEXT DEFAULT '{}')"
        )
        await memory_conn.commit()
        await _migrate(memory_conn)
        cur = await memory_conn.execute("PRAGMA table_info(uploaded_outlines)")
        cols = {r[1] for r in await cur.fetchall()}
        assert "parse_warnings" in cols, "旧库缺列仍必须补齐 parse_warnings"


class TestStartupSequenceOnLegacyDb:
    """init_db 启动序列（executescript(SCHEMA_SQL) → _migrate）在旧库上的回归。

    2026-09-25 实测事故：dev 运行库还是 2026-09-24 之前的形状（global_facts 无
    chapter 列），而 SCHEMA_SQL 里写了
    ``CREATE INDEX idx_global_facts_chapter ON global_facts(chapter)``。
    索引 DDL 在补列迁移之前执行 → sqlite3.OperationalError: no such column:
    chapter → lifespan 失败、后端整站起不来。规则：**依赖迁移补列的索引只能放
    _migrate（补列之后），不得放 SCHEMA_SQL**。
    """

    async def test_legacy_db_startup_sequence_adds_columns_and_indexes(self, tmp_path):
        db_file = tmp_path / "legacy.db"
        # 先造一个「旧形状」库：global_facts 缺 09-24 四维列，ai_config 缺 priority
        setup = await aiosqlite.connect(db_file)
        await setup.execute(
            "CREATE TABLE global_facts ("
            "id TEXT PRIMARY KEY, project_id TEXT DEFAULT '', scheme_id TEXT DEFAULT '', "
            "group_id TEXT DEFAULT '', group_title TEXT DEFAULT '', title TEXT DEFAULT '', "
            "content TEXT DEFAULT '', category TEXT DEFAULT '', source_ref TEXT DEFAULT '', "
            "is_simulated INTEGER DEFAULT 0, confidence REAL DEFAULT 1.0, "
            "is_resolved INTEGER DEFAULT 1, has_conflict INTEGER DEFAULT 0, "
            "conflict_keys TEXT DEFAULT '', fact_key TEXT DEFAULT '', "
            "chunk_hash TEXT DEFAULT '', updated_at TEXT DEFAULT '')"
        )
        await setup.execute(
            "CREATE TABLE ai_config ("
            "id TEXT PRIMARY KEY, provider_name TEXT NOT NULL, "
            "api_key_encrypted TEXT DEFAULT '', base_url TEXT DEFAULT '', model TEXT DEFAULT '', "
            "is_active INTEGER DEFAULT 0, created_at TEXT DEFAULT '', updated_at TEXT DEFAULT '')"
        )
        await setup.commit()
        await setup.close()

        conn = await aiosqlite.connect(db_file)
        try:
            # 与 app.db.init_db 完全一致的启动序列（修复前此处直接抛 OperationalError）
            await conn.executescript(SCHEMA_SQL)
            await _migrate(conn)
            await conn.commit()

            cur = await conn.execute("PRAGMA table_info(global_facts)")
            gf_cols = {r[1] for r in await cur.fetchall()}
            assert {"chapter", "fact_attr", "source_kind", "is_shared"} <= gf_cols
            cur = await conn.execute("PRAGMA index_list(global_facts)")
            gf_idx = {r[1] for r in await cur.fetchall()}
            assert "idx_global_facts_chapter" in gf_idx

            cur = await conn.execute("PRAGMA table_info(ai_config)")
            ac_cols = {r[1] for r in await cur.fetchall()}
            assert "priority" in ac_cols
            cur = await conn.execute("PRAGMA index_list(ai_config)")
            ac_idx = {r[1] for r in await cur.fetchall()}
            assert "idx_ai_config_priority" in ac_idx
        finally:
            await conn.close()


class TestFactsExtractedChunksScopeMigration:
    """facts_extracted_chunks 作用域迁移（project → project+scheme）的原子性与自愈。

    架构师审计 P2-5（2026-12-15）复现的事实：
      · 迁移是 RENAME → CREATE → INSERT → DROP 四条**裸语句**，任一环失败都会
        留下半途状态：`facts_extracted_chunks` 可能整表消失（只剩 `_fec_old`），
        或新表已建好但 `_fec_old` 永久滞留；
      · 表缺失时 `PRAGMA table_info` 返回空集，被当成「旧表缺列」→ `ALTER TABLE
        ... RENAME` 抛 ``no such table`` → 又恰是 ``_record_migration_degraded``
        认定的「幂等跳过」文案 ⇒ 既不建表、也不降级，``/health`` 仍 ok，而增量
        提取进度静默失效（每次全量重跑 = 真实 AI 计费）。
    修复口径：①四条语句收进一个 SAVEPOINT，失败整体回滚；②表缺失时直接按新结构
    建表；③`_fec_old` 残留按主键幂等并回后删除（指纹不丢）。
    """

    OLD_DDL = (
        "CREATE TABLE facts_extracted_chunks ("
        "project_id TEXT NOT NULL, chunk_hash TEXT NOT NULL, "
        "extracted_at TEXT DEFAULT (datetime('now','localtime')), "
        "PRIMARY KEY (project_id, chunk_hash))"
    )

    @staticmethod
    async def _table_exists(conn, name: str) -> bool:
        cur = await conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (name,))
        return (await cur.fetchone()) is not None

    @staticmethod
    async def _cols(conn, name: str) -> set:
        cur = await conn.execute(f"PRAGMA table_info({name})")
        return {r[1] for r in await cur.fetchall()}

    async def test_mid_failure_rolls_back_and_keeps_legacy_table(self, memory_conn):
        """CREATE 失败（模拟崩溃）后必须整体回滚：旧表仍在、无 `_fec_old` 残骸。"""
        await memory_conn.execute(self.OLD_DDL)
        await memory_conn.executemany(
            "INSERT INTO facts_extracted_chunks (project_id, chunk_hash) VALUES (?,?)",
            [("p1", "h1"), ("p1", "h2")],
        )
        await memory_conn.commit()

        fail = {"on": True}
        orig_execute = memory_conn.execute

        async def flaky(sql, parameters=()):
            if fail["on"] and sql.lstrip().startswith("CREATE TABLE") and "facts_extracted_chunks" in sql:
                raise sqlite3.OperationalError("injected CREATE failure")
            return await orig_execute(sql, parameters)

        memory_conn.execute = flaky  # 实例级注入，只影响本用例连接
        try:
            await _migrate(memory_conn)
            assert await self._table_exists(
                memory_conn, "facts_extracted_chunks"
            ), "迁移中途失败后完成表整表消失（非原子 RENAME 已生效）—— 增量提取进度会被静默丢弃"
            assert not await self._table_exists(memory_conn, "_fec_old"), "失败后残留 _fec_old 备份表"
            assert "scheme_id" not in await self._cols(memory_conn, "facts_extracted_chunks")
            cur = await orig_execute("SELECT COUNT(*) FROM facts_extracted_chunks")
            assert (await cur.fetchone())[0] == 2, "失败回滚不得丢失旧指纹"

            status = db_mod.migration_status()
            assert any(
                "facts_extracted_chunks" in it["scope"] for it in status["items"]
            ), f"半途失败未登记降级，/health 无法暴露该状态: {status}"
        finally:
            fail["on"] = False
            memory_conn.execute = orig_execute

        # 故障消除后再跑一次：迁移必须能正常完成（回滚没有破坏可重入性）
        await _migrate(memory_conn)
        assert "scheme_id" in await self._cols(memory_conn, "facts_extracted_chunks")
        cur = await memory_conn.execute("SELECT scheme_id, COUNT(*) FROM facts_extracted_chunks GROUP BY scheme_id")
        rows = await cur.fetchall()
        assert [(r[0], r[1]) for r in rows] == [("", 2)], f"旧指纹未按 scheme_id='' 归并: {rows}"

    async def test_leftover_fec_old_is_healed_and_residue_dropped(self, memory_conn):
        """上次迁移只差 DROP 就中断：新表已存在时也要把 `_fec_old` 并回并清掉。"""
        await memory_conn.execute(
            "CREATE TABLE facts_extracted_chunks ("
            "project_id TEXT NOT NULL, scheme_id TEXT NOT NULL DEFAULT '', "
            "chunk_hash TEXT NOT NULL, "
            "extracted_at TEXT DEFAULT (datetime('now','localtime')), "
            "PRIMARY KEY (project_id, scheme_id, chunk_hash))"
        )
        await memory_conn.execute(self.OLD_DDL.replace("facts_extracted_chunks", "_fec_old"))
        await memory_conn.executemany(
            "INSERT INTO _fec_old (project_id, chunk_hash) VALUES (?,?)",
            [("p1", "h1"), ("p1", "h2")],
        )
        await memory_conn.commit()

        await _migrate(memory_conn)

        assert not await self._table_exists(memory_conn, "_fec_old"), "遗留 _fec_old 未被清理（指纹永久滞留）"
        cur = await memory_conn.execute(
            "SELECT project_id, scheme_id, chunk_hash FROM facts_extracted_chunks ORDER BY chunk_hash"
        )
        assert [tuple(r) for r in await cur.fetchall()] == [
            ("p1", "", "h1"),
            ("p1", "", "h2"),
        ], "旧指纹未被自愈并回（下次增量提取会全量重跑、重复计费）"

    async def test_missing_table_is_created_not_silently_skipped(self, memory_conn):
        """半初始化库（未跑 SCHEMA_SQL）上迁移必须建表，而不是被「no such table」吞掉。"""
        assert not await self._table_exists(memory_conn, "facts_extracted_chunks")
        await _migrate(memory_conn)
        assert await self._table_exists(
            memory_conn, "facts_extracted_chunks"
        ), "缺表时迁移把 no such table 当幂等跳过 → 完成表永远不存在、/health 仍 ok"
        assert {"project_id", "scheme_id", "chunk_hash"} <= await self._cols(memory_conn, "facts_extracted_chunks")
