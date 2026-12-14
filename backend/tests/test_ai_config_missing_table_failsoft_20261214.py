# -*- coding: utf-8 -*-
"""AI 配置读取的 fail-soft 护栏（2026-12-14）。

缺陷：``_load_active_config()`` 的主查询没有任何容错。库里**尚无 ai_config 表**时
（全新部署首启、DDL 未跑完、测试库只建了部分表、DBA 迁移中途），
``sqlite3.OperationalError: no such table: ai_config`` 会直接冒出 AI 调用链顶层，
把「本可以退回内置兜底继续生成」变成整条 AI 链路 500 —— 而同一时刻
``_fallback_chain()`` 早已有同样的 ``except Exception`` 兜底，两条读配置路径口径不一致。

本文件锁两件事：
1. 表缺失时 ``_load_active_config()`` 返回 None（不抛）；
2. 表缺失时 ``_build_candidates()`` 仍能给出候选（内置兜底 / 显式 ai_config），
   即 AI 调用不会被打断。
"""

from __future__ import annotations

import sqlite3

import app.services.ai.provider_factory as pf


class _MissingTableConn:
    """任何查询都报「表不存在」的连接（模拟 DDL 未跑完的库）。"""

    async def execute(self, sql, params=()):  # noqa: ANN001, ANN201
        raise sqlite3.OperationalError("no such table: ai_config")


def _patch_db(monkeypatch):
    async def _get_conn():
        return _MissingTableConn()

    async def _no_env() -> str:
        return ""

    monkeypatch.setattr(pf, "get_conn", _get_conn)
    monkeypatch.setattr(pf, "resolve_active_env", _no_env)


async def test_load_active_config_fail_soft_when_table_missing(monkeypatch):
    """表不存在 ⇒ 视为「无主配置」，绝不上抛打断 AI 调用。"""
    _patch_db(monkeypatch)
    assert await pf._load_active_config() is None


async def test_build_candidates_survives_missing_table(monkeypatch):
    """显式 ai_config 场景：补读全局主配置失败不得让整个候选链消失。"""
    _patch_db(monkeypatch)
    cfg = {
        "id": "cfg-explicit",
        "provider_name": "openai",
        "base_url": "https://example.invalid/v1",
        "model": "m-1",
    }
    candidates = await pf._build_candidates(cfg)
    assert [c.get("config_id") for c in candidates] == ["cfg-explicit"]
    assert candidates[0].get("_is_primary") is True
