# -*- coding: utf-8 -*-
"""事实提取 SSE 收尾必须等待管线任务真正退出（架构师审计 P2-4 · 2026-12-15）。

缺陷：``sse_handlers`` 事实链的 ``finally`` 只调 ``pipe_task.cancel()`` 而不 await。
``cancel()`` 只是「请求取消」，协程要跑到下一个 await 点才真正退出：
* 收尾期间它仍可能继续写 checkpoint / 落库（与 finally 里的 finish_task 竞争）；
* ``asyncio`` 在任务对象被回收前会打 "Task was destroyed but it is pending!"，
  进程退出/测试收尾时还可能触发未取回异常告警。

同文件另两处（停止分支 8262、正常路径 8277）都是 ``cancel()`` + ``await pipe_task``
并用 ``except BaseException`` 兜住（取消风暴里 await 自身也可能被取消）。
本文件锁 finally 这一处与它们齐平。
"""

from __future__ import annotations

from pathlib import Path

import pytest

SOURCE = Path(__file__).resolve().parents[1] / "app" / "routers" / "sse_handlers.py"


@pytest.mark.source_lock
def test_every_pipe_task_cancel_is_awaited():
    """每处 ``pipe_task.cancel()`` 之后都必须 await 该任务（不留悬挂协程）。"""
    src = SOURCE.read_text(encoding="utf-8")
    unawaited: list[int] = []
    lines = src.splitlines()
    for idx, line in enumerate(lines):
        if "pipe_task.cancel()" not in line:
            continue
        # 取消后 10 行窗口内必须出现 await pipe_task（注释会占几行）
        window = "\n".join(lines[idx: idx + 10])
        if "await pipe_task" not in window:
            unawaited.append(idx + 1)
    assert not unawaited, f"以下 pipe_task.cancel() 未 await（行号）：{unawaited}"


@pytest.mark.source_lock
def test_finally_cancel_is_guarded():
    """finally 里的 await 必须被异常兜住（取消风暴下 await 自身会被取消）。"""
    src = SOURCE.read_text(encoding="utf-8")
    idx = src.rfind("pipe_task.cancel()")
    assert idx != -1
    window = src[idx: idx + 700]
    assert "await pipe_task" in window, "finally 的 cancel 后仍未 await"
    assert "except BaseException" in window, "finally 的 await 未兜住取消/异常"
