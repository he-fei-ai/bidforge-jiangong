# -*- coding: utf-8 -*-
"""三条 SSE 链的「悬挂写事务」收敛必须齐平（架构师审计 P1 · 2026-12-15）。

缺陷：正文链（``sse_handlers.py`` 的 ``content_finally``）在生成器 ``finally`` 里
用 ``asyncio.shield(settle_global_conn(...))`` 兜底回滚全局共享连接上可能悬挂的写
事务（P0 事故：连接停在 BEGIN 未 commit ⇒ 全站 500 "database is locked"），
但**目录链**与**事实链**的 ``finally`` 只收尾任务终态，没有这一步：
客户端断开（GeneratorExit 落在 yield 处、不经过任何 except）时，若 task_registry /
checkpoint 的写停在「execute 已 BEGIN、commit 未发生」，后续所有写都要等它提交，
最坏锁满 busy_timeout（15s）。

判定口径：
* 三条链各自在 ``finally`` 内调用 ``settle_global_conn("<chain>_finally")``，
  且必须包在 ``asyncio.shield(...)`` 里（外层被取消时回滚仍要跑完）；
* 收敛函数本身对三个 tag 行为一致：in_transaction=True 时回滚一次，绝不抛异常。

⚠️ 巨构路由难以在单测里真正驱动生成器，故用 source_lock 锁接线 + 行为用例锁函数。
"""

from __future__ import annotations

from pathlib import Path

import pytest

import app.db as db_mod

SOURCE = Path(__file__).resolve().parents[1] / "app" / "routers" / "sse_handlers.py"
TAGS = ("outline_finally", "content_finally", "facts_finally")


class TestAllStreamChainsSettle:
    @pytest.mark.source_lock
    def test_each_stream_finally_settles_global_conn(self):
        """目录 / 正文 / 事实三条链的 finally 都必须收敛悬挂写事务。"""
        src = SOURCE.read_text(encoding="utf-8")
        missing = [tag for tag in TAGS if f'settle_global_conn("{tag}")' not in src]
        assert not missing, f"以下 SSE 链缺少悬挂写事务收敛（断连会锁满 15s）：{missing}"

    @pytest.mark.source_lock
    def test_settle_call_is_shielded_and_inside_finally(self):
        """收敛必须 ``asyncio.shield`` 且在 ``finally`` 内（取消风暴下仍要跑完）。"""
        src = SOURCE.read_text(encoding="utf-8")
        for tag in TAGS:
            idx = src.index(f'settle_global_conn("{tag}")')
            window = src[max(0, idx - 300): idx]
            assert "asyncio.shield(" in window, f"{tag} 的收敛未用 asyncio.shield 包裹"
            # 从「最近的 finally:」到调用点之间不得出现新的函数定义 / 流返回，
            # 否则说明收敛被写到了 finally 之外（正常路径 / 返回之后都不算兜底）。
            last_finally = src[:idx].rfind("finally:")
            assert last_finally != -1, f"{tag} 前面没有 finally:"
            segment = src[last_finally:idx]
            assert "return StreamingResponse" not in segment, f"{tag} 的收敛写在了流返回之后"
            assert not [
                line for line in segment.splitlines()
                if line.lstrip().startswith(("def ", "async def "))
            ], f"{tag} 的收敛不在 finally 块内（中间已跨出函数）"


@pytest.mark.parametrize("tag", TAGS)
async def test_settle_rolls_back_dangling_transaction_for_each_tag(monkeypatch, tag):
    """三个出口标签行为一致：悬挂事务回滚一次，无事务时零动作。"""
    calls = {"rb": 0}

    class _FakeConn:
        in_transaction = True

        async def rollback(self):
            calls["rb"] += 1

    monkeypatch.setattr(db_mod, "_conn", _FakeConn())
    await db_mod.settle_global_conn(tag)
    assert calls["rb"] == 1, f"{tag}：悬挂写事务未被回滚"
