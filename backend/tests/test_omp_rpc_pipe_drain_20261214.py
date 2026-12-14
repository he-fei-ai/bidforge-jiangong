# -*- coding: utf-8 -*-
"""omp RPC 子进程管道消费护栏（2026-12-14）。

缺陷：``OmpRpcSession.start()`` 以 ``stderr=asyncio.subprocess.PIPE`` 拉起子进程，
但**从不读**这个管道；同时 ``_send()`` 只 ``stdin.write()`` 不 ``await drain()``。

后果（本文件的第一条用例即复现）：
  子进程只要往 stderr 写超过管道缓冲（Linux 默认 64KiB）就会**阻塞在 write**，
  于是它再也不会读 stdin / 写 stdout；父进程在 ``run_prompt`` 里等 stdout 帧，
  两边互等 → 直到 ``rpc_timeout`` 才报「未返回 prompt_result」。
  真实 omp 二进制打日志/警告（模型不可用、工具被拒、网络重试）就能触发。
  stdin 不 drain 则相反方向：大 prompt（> 缓冲高水位）在内存里无界堆积，
  且没有背压。

判定口径：
  * 行为实证 —— 假二进制先狂写 300KiB stderr，再回一份 prompt_result；
    旧实现必然超时（红），新实现必须拿到结果（绿）。
  * 源码锁 —— ``_send`` 必须是 async 且 await 了 ``drain()``
    （这条只能源码锁：asyncio 会替调用方缓冲，行为上观察不到「少了背压」）。
"""

from __future__ import annotations

import json
import os
import sys
import textwrap
from pathlib import Path

import pytest

RPC_SOURCE = Path(__file__).resolve().parents[1] / "app" / "services" / "ai" / "omp_rpc.py"

_FAKE_OMP = """\
#!{python}
import json
import sys

# 1) ready 握手
sys.stdout.write(json.dumps({{"type": "ready", "protocolVersion": 1}}) + "\\n")
sys.stdout.flush()

# 2) 灌爆 stderr（远超 64KiB 管道缓冲）——旧实现没人读，这里必然阻塞
sys.stderr.write("E" * 300000)
sys.stderr.flush()

# 3) 读一行 prompt，回一份结果
sys.stdin.readline()
sys.stdout.write(
    json.dumps({{"type": "prompt_result", "message": {{"content": "ok-drained"}}}}) + "\\n"
)
sys.stdout.flush()
"""


def _fake_binary(tmp_path: Path) -> str:
    path = tmp_path / "fake_omp.py"
    path.write_text(textwrap.dedent(_FAKE_OMP.format(python=sys.executable)), encoding="utf-8")
    path.chmod(0o755)
    return str(path)


async def test_omp_rpc_drains_stderr_so_child_never_blocks(tmp_path):
    """子进程写 300KiB stderr 后仍能正常应答（旧实现：stderr 无人读 ⇒ 死等超时）。"""
    from app.services.ai.omp_rpc import OmpRpcSession

    session = OmpRpcSession(
        _fake_binary(tmp_path),
        "m",
        "k",
        workspace=str(tmp_path),
        rpc_timeout=8,
    )
    try:
        out = await session.run_prompt("hi")
    finally:
        await session.stop()

    assert out == "ok-drained"


def test_omp_rpc_send_applies_stdin_backpressure():
    """源码锁：``_send`` 必须 await ``drain()``（否则大 prompt 无背压、内存无界堆积）。"""
    src = RPC_SOURCE.read_text(encoding="utf-8")
    assert "async def _send(" in src, "_send 必须改为异步，才能 await drain()"
    assert "await self._proc.stdin.drain()" in src, "_send 内必须 await stdin.drain()"
    assert "await self._send(" in src, "调用点必须 await 异步 _send"
