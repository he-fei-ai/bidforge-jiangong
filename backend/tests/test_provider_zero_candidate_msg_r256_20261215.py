# -*- coding: utf-8 -*-
"""零 Provider 时的错误文案必须可执行（架构师审计 P2-6 · 2026-12-15）。

缺陷：``provider_factory._gate_candidates`` 在候选列表为空（尚未配置任何
Provider）时，所有跳过计数都是 0、``last_err`` 为 None，最终抛
「所有 AI 提供商调用失败：None」—— 用户看到的是一条既不含原因也不含动作的错误。
"""

from __future__ import annotations

import pytest

from app.services.ai import provider_factory as pf


async def test_zero_candidates_error_is_actionable(monkeypatch):
    monkeypatch.setattr(pf, "_is_all_circuit_fast_fail", lambda: False)
    monkeypatch.setattr(pf, "resolve_disabled_providers", _no_disabled)

    with pytest.raises(RuntimeError) as ei:
        await pf._gate_candidates([], "unit_test")

    msg = str(ei.value)
    assert "None" not in msg, f"错误文案仍含 None：{msg}"
    assert "文本模型配置" in msg, f"错误文案未给出可执行动作：{msg}"


async def _no_disabled():
    return set()
