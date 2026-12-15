# -*- coding: utf-8 -*-
"""OMP Agent 执行器超时口径：总预算 → 帧间空闲（2026-12-15，R253 后续）。

缺陷：``OmpAgentExecutor._run_once`` 用 ``asyncio.timeout(self._timeout)`` 包住
``session.start() + run_prompt`` —— 这是**整段总时长**预算。omp Agent 是 tool loop
（write / read / grep 多轮），一次任务跑 300s 以上但每一帧都正常到达时，旧实现会在
``task.timeout``（默认 300s）到点无条件杀掉，把健康的长工具链任务判死；而
``OmpRpcSession`` 侧已在 R252 收敛为「帧间空闲」语义，两层口径不一致。

判定口径（与 OmpRpcSession 对齐）：
* 执行器把 ``task.timeout`` 作为**帧间空闲**上限传给 session；只要帧还在到达，
  总时长超过旧预算的**健康**任务必须跑完；
* 真正卡死（无帧到达）必须快速判超时，且结果 ``paused`` + ``meta.kind="timeout"``；
* ``max_total_seconds`` 仍是**可选**参数（缺省 0 = 不设），显式给时才压总时长，
  且报错文案可区分（「总时长」vs「卡死/未收到」）；
* 缺省不得比旧口径更严：不传 ``max_total_seconds`` 时不得附带任何总时长上限。

本文件全部用假 omp 二进制驱动**真实** ``OmpRpcSession``（不起真进程、不烧额度）。
"""

from __future__ import annotations

import sys
import textwrap
from pathlib import Path

from app.services.ai.agent_engine.contracts import AgentEngineConfig, AgentTask
from app.services.ai.agent_engine.executors import OmpAgentExecutor

_FAKE = """\
#!{python}
import json
import sys
import time

sys.stdout.write(json.dumps({{"type": "ready", "protocolVersion": 1}}) + "\\n")
sys.stdout.flush()
sys.stdin.readline()

for i in range({frames}):
    time.sleep({gap})
    sys.stdout.write(json.dumps({{
        "type": "message_update",
        "content": [{{"type": "text", "text": "{letter}"}}],
    }}) + "\\n")
    sys.stdout.flush()

if {stall}:
    time.sleep({stall})
sys.stdout.write(json.dumps({{"type": "prompt_result", "message": {{"content": []}}}}) + "\\n")
sys.stdout.flush()
"""


def _write_fake(tmp_path: Path, *, frames: int, gap: float, letter: str, stall: float = 0.0) -> str:
    body = textwrap.dedent(
        _FAKE.format(
            python=sys.executable,
            frames=frames,
            gap=gap,
            letter=letter,
            stall=stall,
        )
    )
    path = tmp_path / f"fake_omp_{frames}_{gap}_{stall}.py"
    path.write_text(body, encoding="utf-8")
    path.chmod(0o755)
    return str(path)


def _prepare(tmp_path: Path, monkeypatch, binary: str, *, timeout: float, max_retries: int = 0):
    """固定配置：假二进制 + 已配模型 + 零退避（避免测试等重试）。"""
    import app.config as cfg_mod
    from app.services.ai import omp_rpc

    monkeypatch.setattr(omp_rpc, "binary_exists", lambda _b: True)
    monkeypatch.setattr(cfg_mod.settings, "omp_task_model", "test-model", raising=False)
    monkeypatch.setattr(cfg_mod.settings, "omp_task_tools", "", raising=False)
    cfg = AgentEngineConfig(
        enabled=True,
        omp_binary_path=binary,
        max_retries=max_retries,
        retry_backoff_base=0.0,
        compaction_threshold=0,
        task_timeout=int(timeout) or 1,
    )
    return cfg


def _task(tmp_path: Path, *, timeout: float) -> AgentTask:
    ws = tmp_path / "ws"
    ws.mkdir(exist_ok=True)
    return AgentTask(task_type="generic", task_id="t_idle", prompt="做点事", workspace=str(ws), timeout=timeout)


async def test_healthy_long_tool_chain_survives_old_total_budget(tmp_path, monkeypatch):
    """帧间隔 < 空闲上限、总时长 > 旧总预算 ⇒ 必须跑完（旧实现：到点被杀）。"""
    # 空闲上限 1s，帧间隔 0.3s，总时长 ~1.8s（旧实现按「总预算 1s」在第 1s 杀掉）
    binary = _write_fake(tmp_path, frames=6, gap=0.3, letter="A")
    cfg = _prepare(tmp_path, monkeypatch, binary, timeout=1)
    executor = OmpAgentExecutor(config=cfg)
    res = await executor.execute(_task(tmp_path, timeout=1))

    assert res.ok is True, f"健康的长工具链任务被误杀：{res.errors}"
    assert res.paused is False
    assert res.payload == "AAAAAA"
    assert res.elapsed_ms >= 1500, "用例未真正跑过旧预算（1s），复现不了缺陷"


async def test_stalled_run_times_out_with_timeout_kind(tmp_path, monkeypatch):
    """真正卡死（无帧到达）⇒ 快速判超时，且 kind=timeout（可重试、可诊断）。"""
    binary = _write_fake(tmp_path, frames=1, gap=0.05, letter="B", stall=3.0)
    cfg = _prepare(tmp_path, monkeypatch, binary, timeout=1)
    executor = OmpAgentExecutor(config=cfg)
    res = await executor.execute(_task(tmp_path, timeout=1))

    assert res.paused is True and res.ok is False
    assert res.meta.get("kind") == "timeout", res.meta
    assert res.elapsed_ms < 2500, f"卡死判定不够快（{res.elapsed_ms}ms）"
    assert any("未收到" in e or "卡死" in e for e in res.errors), res.errors


async def test_optional_max_total_seconds_is_enforced(tmp_path, monkeypatch):
    """显式 ``max_total_seconds`` ⇒ 帧一直在到达也按总时长收口（文案可区分）。"""
    binary = _write_fake(tmp_path, frames=12, gap=0.3, letter="C")
    cfg = _prepare(tmp_path, monkeypatch, binary, timeout=1)
    executor = OmpAgentExecutor(config=cfg, max_total_seconds=1.4)
    res = await executor.execute(_task(tmp_path, timeout=1))

    assert res.paused is True and res.meta.get("kind") == "timeout", res.meta
    assert res.elapsed_ms < 2800
    assert any("总时长" in e for e in res.errors), res.errors


async def test_default_has_no_total_cap(tmp_path, monkeypatch):
    """缺省 max_total_seconds=0 ⇒ 不加任何总时长上限（不比旧口径更严）。"""
    executor = OmpAgentExecutor(config=AgentEngineConfig(enabled=True))
    assert getattr(executor, "max_total_seconds", None) == 0
