# -*- coding: utf-8 -*-
"""omp RPC「长请求 / 卡死」超时口径护栏（2026-12-15）。

缺陷：``OmpRpcSession.run_prompt`` 用 ``asyncio.timeout(self._rpc_timeout)`` 包住
**整段**读帧循环 —— 这是「总时长」语义，不是「卡死」语义。omp 在 Agent 模式下
是 tool loop（写文件 / 读文件 / grep 多轮），一次 prompt 的**总时长**超过
``omp_rpc_timeout``（默认 120s）但**每一帧都在正常到达**时，旧实现会在
第 120s 无条件杀进程并报「未返回 prompt_result」，把健康的长任务判死。
Provider 档（``OmpProvider`` 复用同一个 session）尤其明显：它没有外层总超时，
``rpc_timeout`` 是唯一的时间边界。

判定口径（与 omp 的 NDJSON 协议事实一致）：
* **帧间空闲**超过 ``rpc_timeout`` ⇒ 判定卡死（真失败），杀进程并报错；
* 只要帧还在到达，长请求应当继续（总时长由调用方按 ``max_total_seconds`` 或
  外层任务超时兜底，不在 RPC 层冒充业务超时）。

本文件的行为实证全部用假 omp 二进制（不起真进程、不烧额度）。
"""

from __future__ import annotations

import json
import sys
import textwrap
import time
from pathlib import Path

_FAKE_STREAM = """\
#!{python}
import json
import sys
import time

sys.stdout.write(json.dumps({{"type": "ready", "protocolVersion": 1}}) + "\\n")
sys.stdout.flush()
sys.stdin.readline()

frames = [
    {{"type": "message_start", "message": {{"content": [{{"type": "text", "text": "A"}}]}}}},
    {{"type": "message_update", "content": [{{"type": "text", "text": "B"}}]}},
    {{"type": "message_update", "content": [{{"type": "text", "text": "C"}}]}},
    {{"type": "prompt_result", "message": {{"content": [{{"type": "text", "text": "D"}}]}}}},
]
for frame in frames:
    time.sleep({gap})
    sys.stdout.write(json.dumps(frame) + "\\n")
    sys.stdout.flush()
"""

_FAKE_STALL = """\
#!{python}
import json
import sys
import time

sys.stdout.write(json.dumps({{"type": "ready", "protocolVersion": 1}}) + "\\n")
sys.stdout.flush()
sys.stdin.readline()
time.sleep({stall})
sys.stdout.write(json.dumps({{"type": "prompt_result", "message": {{"content": []}}}}) + "\\n")
sys.stdout.flush()
"""


def _write_fake(tmp_path: Path, template: str, **kwargs) -> str:
    body = textwrap.dedent(template.format(python=sys.executable, **kwargs))
    path = tmp_path / f"fake_omp_{abs(hash(body))}.py"
    path.write_text(body, encoding="utf-8")
    path.chmod(0o755)
    return str(path)


async def test_actively_streaming_long_request_is_not_killed(tmp_path):
    """每帧间隔 < rpc_timeout、总时长 > rpc_timeout ⇒ 必须跑完（旧实现：第 N 秒被杀）。"""
    from app.services.ai.omp_rpc import OmpRpcSession

    binary = _write_fake(tmp_path, _FAKE_STREAM, gap=0.25)
    session = OmpRpcSession(binary, "m", "k", workspace=str(tmp_path), rpc_timeout=0.5)
    started = time.monotonic()
    try:
        out = await session.run_prompt("hi")
    finally:
        await session.stop()
    elapsed = time.monotonic() - started

    assert out == "ABCD", f"长请求被中途判死或文本不完整：{out!r}"
    assert elapsed > 0.5, "用例未真正超过 rpc_timeout，复现不了旧缺陷"


async def test_stalled_stream_still_fails_fast(tmp_path):
    """**帧间空闲**超过 rpc_timeout ⇒ 判定卡死并快速失败（不是等总时长）。"""
    from app.services.ai.omp_rpc import OmpRpcSession

    binary = _write_fake(tmp_path, _FAKE_STALL, stall=3.0)
    session = OmpRpcSession(binary, "m", "k", workspace=str(tmp_path), rpc_timeout=0.4)
    started = time.monotonic()
    try:
        await session.run_prompt("hi")
    except RuntimeError as exc:
        message = str(exc)
    else:  # pragma: no cover - 旧实现也走超时分支
        raise AssertionError("卡死的 omp 未被判为超时")
    finally:
        await session.stop()
    elapsed = time.monotonic() - started

    assert "卡死" in message or "未收到" in message, f"超时原因不可诊断：{message}"
    assert elapsed < 2.0, f"卡死判定不够快（{elapsed:.2f}s）"


async def test_explicit_total_ceiling_is_still_enforced(tmp_path):
    """显式给了 ``max_total_seconds`` ⇒ 即使帧一直在到达，也必须按总时长上限收口。"""
    from app.services.ai.omp_rpc import OmpRpcSession

    binary = _write_fake(tmp_path, _FAKE_STREAM, gap=0.2)
    session = OmpRpcSession(
        binary,
        "m",
        "k",
        workspace=str(tmp_path),
        rpc_timeout=0.5,
        max_total_seconds=0.55,
    )
    started = time.monotonic()
    try:
        await session.run_prompt("hi")
    except RuntimeError as exc:
        message = str(exc)
    else:  # pragma: no cover
        raise AssertionError("显式总时长上限未生效")
    finally:
        await session.stop()
    elapsed = time.monotonic() - started

    assert "总时长" in message, f"总时长上限的报错不可区分：{message}"
    assert elapsed < 2.0


async def test_session_accepts_total_ceiling_kwarg():
    """契约：``max_total_seconds`` 是显式可选参数（缺省 0 = 不设 RPC 层总上限）。"""
    from app.services.ai.omp_rpc import OmpRpcSession

    session = OmpRpcSession("omp", "m", "k", workspace=".", rpc_timeout=10, max_total_seconds=0)
    assert getattr(session, "max_total_seconds", None) == 0
