"""omp (oh-my-pi) RPC 客户端：与 ``omp --mode rpc`` 子进程的 NDJSON 协议通信（共享模块）。

阶段 0 实测确认的协议事实（原始依据为历史归档报告
  docs/集成oh-my-pi_OMP_AGENT可行性报告_20261112.md 第 10 章；该报告已从工作树清理，
  非运行时依赖，下列事实已完整内联本文件）：
  - 启动即发 ``ready`` 握手帧（protocolVersion / maxFrameBytes / maxReassembledFrameBytes）；
  - ``prompt`` 受理返回 ``response{command:prompt,success:true}``（仅是受理确认，不是结束）；
  - 结束标记为 ``prompt_result``（或 ``error``）；
  - omp 始终以 ``stream:true`` 请求其底层模型 —— 这是 omp→模型 这一侧的协议，RPC 侧仍是
    简单的逐行 NDJSON。
本模块被 OmpProvider（对话模型代理）与 OmpTaskAgent（文件工作区 Agent）共用，避免重复实现
进程启动 / 握手 / 帧读取 / 失效重启。
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import time
import uuid
from typing import Callable

from app.services.ai.omp_safety import assert_tool_allowlist

logger = logging.getLogger("ai_provider.omp_rpc")

#: stderr 消费者保留的尾部行数（诊断用，防止无界累积）。
_STDERR_TAIL_LINES = 20
#: 收尾时等待子进程退出的上限（秒）；管道异常时不得无限期挂住。
_KILL_WAIT_TIMEOUT = 5.0


def _try_json(line: bytes) -> dict | None:
    """把一行 stdout 解析为 JSON 对象；非 JSON（日志等）返回 None。"""
    text = line.decode("utf-8", "replace").strip()
    if not text:
        return None
    try:
        obj = json.loads(text)
    except json.JSONDecodeError:
        return None
    return obj if isinstance(obj, dict) else None


def _extract_assistant_text(frames: list[dict]) -> str:
    """从 omp RPC 帧序列中提取助手最终文本。

    兼容两种形态：
      - ``message_start`` 携带 ``message.content``（parts 列表）；
      - ``message_update`` 携带顶层 ``content``（增量 parts）；
      - ``prompt_result`` 可能再次携带最终 ``message``。
    按顺序拼接所有 ``type==text`` 的片段；工具调用帧（无 text）被忽略。
    """
    chunks: list[str] = []
    for frame in frames:
        if not isinstance(frame, dict):
            continue
        candidates = []
        if isinstance(frame.get("message"), dict):
            candidates.append(frame["message"].get("content"))
        if frame.get("content") is not None:
            candidates.append(frame.get("content"))
        for content in candidates:
            if isinstance(content, str):
                chunks.append(content)
            elif isinstance(content, list):
                for part in content:
                    if isinstance(part, dict) and part.get("type") == "text":
                        chunks.append(str(part.get("text") or ""))
    return "".join(chunks)


class OmpRpcTimeout(RuntimeError):
    """omp RPC 超时（ready 握手 / 帧间空闲卡死 / 显式总时长上限）。

    ✅ 2026-12-15：独立类型让上层（``OmpAgentExecutor``）能把「超时」与「协议错误 /
    进程崩溃」分开归类（``AgentTimeoutError`` → ``meta.kind="timeout"``），
    不必按错误文案做字符串判定。继承 ``RuntimeError`` 保持既有捕获口径兼容。
    """


def binary_exists(binary: str) -> bool:
    """判断 omp 二进制是否可被执行（绝对/相对路径看文件，否则看 PATH）。"""
    if os.path.isabs(binary) or os.path.split(binary)[1]:
        if os.path.sep in binary or (os.altsep and os.altsep in binary):
            return os.path.isfile(binary)
    return shutil.which(binary) is not None


class OmpRpcSession:
    """一个 omp ``--mode rpc`` 子进程会话（按调用方需求复用或单任务独占）。

    负责握手、发 prompt、读帧直到 ``prompt_result``，并自动重启失效进程。
    每个会话绑定一个独立 ``--cwd`` 工作区；文件工作区 Agent 可在 ``run_prompt``
    结束后直接从 ``workspace`` 读取 omp 生成的产物。
    """

    def __init__(
        self,
        binary: str,
        model: str,
        api_key: str,
        *,
        workspace: str,
        tools: str = "",
        rpc_timeout: int = 120,
        system_prompt: str | None = None,
        extra_args: list[str] | None = None,
        env: dict[str, str] | None = None,
        max_total_seconds: float | None = None,
    ):
        self._binary = binary
        self._model = model
        self._api_key = api_key
        self._workspace = workspace
        self._tools = tools
        self._rpc_timeout = rpc_timeout
        self._system_prompt = system_prompt
        self._extra_args = extra_args or []
        # ✅ 2026-12-15（P1 · 长请求被判死）：``rpc_timeout`` 的语义收敛为**帧间空闲**
        #    上限（卡死判定），不再是「整段 prompt 的总时长」——omp Agent 模式是
        #    tool loop，总时长超预算但每帧都在到达是**健康**的，旧口径会把长任务
        #    在第 N 秒无条件杀掉（Provider 档没有外层总超时，尤其明显）。
        #    需要总时长上限的调用方显式传 ``max_total_seconds``（0/None = 不设，
        #    由调用方自己的任务超时兜底）。
        self._max_total_seconds = max(0.0, float(max_total_seconds or 0))
        # ✅ R237（2026-11-13 · 单轨重构）：Provider 授权以**环境变量**注入子进程。
        #    此前 OmpAgentExecutor 传 ``env=`` 而本类**不接收**该参数 ⇒ 授权注入
        #    实际从未生效（首次真实调用即 TypeError）。此处补齐：``env`` 与父进程
        #    环境**合并**后交给子进程（同名键以注入值为准）。
        self._env = {str(k): str(v) for k, v in (env or {}).items() if str(k).strip()}
        self._proc: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()

    @property
    def workspace(self) -> str:
        return self._workspace

    @property
    def max_total_seconds(self) -> float:
        """单次 prompt 的**总时长**上限（0 = 不设，由调用方兜底）。"""
        return self._max_total_seconds

    def alive(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    async def start(self) -> None:
        # ✅ R235（2026-11-13 · P1 · 纵深防御）：拉起子进程**之前**校验工具白名单。
        #    Provider 角色刻意不挂工具（tools="" ⇒ 不传 --tools），故只在**显式给了**
        #    白名单时校验内容；Agent 角色的空白名单由 OmpTaskAgent 的闸门拦截。
        #    判据单一事实源：``app.services.ai.omp_safety``。
        if self._tools:
            try:
                assert_tool_allowlist(self._tools)
            except ValueError as exc:
                raise RuntimeError(f"omp 工具白名单不安全：{exc}") from exc
        args = [
            self._binary,
            "--mode", "rpc",
            "--no-ui",
            "--no-session",
            "--cwd", self._workspace,
            "--model", self._model,
            "--api-key", self._api_key,
        ]
        if self._tools:
            args += ["--tools", self._tools]
        if self._system_prompt:
            args += ["--system-prompt", self._system_prompt]
        args += self._extra_args
        # 授权注入：父进程环境 + 注入项（同名以注入为准）。
        proc_env = dict(os.environ)
        proc_env.update(self._env)
        self._proc = await asyncio.create_subprocess_exec(
            *args,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=proc_env,
        )
        # ✅ 2026-12-14（P1 · 管道死锁）：stderr 必须**有人读**。
        #    此前拉起子进程时 `stderr=PIPE` 却从不消费 —— omp 只要往 stderr 写满
        #    管道缓冲（Linux 64KiB；打日志/重试/弃权原因都会写），子进程就阻塞在
        #    write，再也不读 stdin / 写 stdout，而父进程在 run_prompt 里等 stdout 帧，
        #    两边互等直到 rpc_timeout（表现为「omp 无响应」且拿不到任何原因）。
        #    这里起一个后台消费者持续读空 stderr，只留尾部若干行用于诊断。
        self._stderr_tail: list[str] = []
        self._stderr_task: asyncio.Task | None = asyncio.create_task(self._drain_stderr())
        # 等待 ready 握手帧
        try:
            async with asyncio.timeout(self._rpc_timeout):
                while True:
                    line = await self._proc.stdout.readline()
                    if not line:
                        raise RuntimeError("omp 进程启动失败（未输出 ready 即退出）")
                    obj = _try_json(line)
                    if obj and obj.get("type") == "ready":
                        logger.info(
                            "omp RPC 握手成功：protocolVersion=%s, maxFrameBytes=%s",
                            obj.get("protocolVersion"),
                            obj.get("maxFrameBytes"),
                        )
                        return
        except asyncio.TimeoutError:
            await self._kill()
            raise OmpRpcTimeout(f"omp 未在 {self._rpc_timeout}s 内发送 ready 握手帧")

    async def run_prompt(self, text: str, on_frame: Callable[[dict], None] | None = None) -> str:
        """发送 prompt 并消费 NDJSON 帧直到 ``prompt_result``。

        ⚠️ R237（2026-11-13 · 单轨重构）：新增 ``on_frame`` **流式帧回调** ——
        执行器据此做流式输出解析（帧计数 / 类型统计），业务层无需解析裸协议。

        ⚠️ 2026-12-15（P1 · 长请求）：超时口径 = **帧间空闲**（每帧重置），
        不是整段总时长；显式 ``max_total_seconds`` 才额外压总时长上限。
        """
        async with self._lock:
            if not self.alive():
                await self.start()
            prompt_id = "p" + uuid.uuid4().hex
            await self._send({"id": prompt_id, "type": "prompt", "message": text})
            frames: list[dict] = []
            deadline = (
                time.monotonic() + self._max_total_seconds
                if self._max_total_seconds > 0
                else None
            )
            while True:
                timeout = float(self._rpc_timeout)
                if deadline is not None:
                    remaining = deadline - time.monotonic()
                    timeout = min(timeout, max(0.0, remaining))
                try:
                    if timeout <= 0:
                        raise asyncio.TimeoutError
                    line = await asyncio.wait_for(self._proc.stdout.readline(), timeout=timeout)
                except asyncio.TimeoutError:
                    total_hit = deadline is not None and time.monotonic() >= deadline
                    await self._kill()
                    raise OmpRpcTimeout(self._timeout_reason(total_hit=total_hit))
                if not line:
                    await self._kill()
                    raise RuntimeError("omp 进程在任务中途退出")
                obj = _try_json(line)
                if obj is None:
                    continue
                frames.append(obj)
                if on_frame is not None:
                    try:
                        on_frame(obj)
                    except Exception:  # noqa: BLE001 — 回调异常不得影响协议消费
                        logger.debug("run_prompt: on_frame 回调异常（忽略）")
                t = obj.get("type")
                if t == "prompt_result":
                    return _extract_assistant_text(frames)
                if t == "error":
                    reason = obj.get("message") or obj.get("error") or "未知错误"
                    raise RuntimeError(f"omp 返回错误：{reason}")

    def _timeout_reason(self, *, total_hit: bool) -> str:
        """超时原因（区分「卡死」与「总时长上限」，两者处置不同）。"""
        if total_hit:
            return (
                f"omp 单次 prompt 超过 {self._max_total_seconds:g}s 总时长上限"
                "（帧仍在到达，按调用方预算收口）"
            )
        return f"omp 单次 prompt 超过 {self._rpc_timeout}s 未收到任何新帧（判定卡死）"

    async def _drain_stderr(self) -> None:
        """后台消费子进程 stderr（防止写满管道阻塞子进程），只留尾部用于诊断。"""
        proc = self._proc
        if proc is None or proc.stderr is None:
            return
        try:
            while True:
                line = await proc.stderr.readline()
                if not line:
                    return
                text = line.decode("utf-8", "replace").rstrip()
                if not text:
                    continue
                tail = getattr(self, "_stderr_tail", None)
                if tail is not None:
                    tail.append(text)
                    del tail[:-_STDERR_TAIL_LINES]
                logger.debug("omp stderr: %s", text)
        except asyncio.CancelledError:  # pragma: no cover - 正常收尾路径
            raise
        except Exception:  # noqa: BLE001 - 诊断通道异常不得影响主协议
            logger.debug("omp stderr 消费者异常（忽略）", exc_info=True)

    async def _send(self, obj: dict) -> None:
        assert self._proc and self._proc.stdin is not None
        self._proc.stdin.write((json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8"))
        # ✅ 2026-12-14（P1 · stdin 背压）：write() 只是入缓冲，必须 drain()
        #    才会在缓冲超水位时让出控制权；否则大 prompt 在内存里无界堆积，
        #    且管道异常（EPIPE）不会在这里暴露。
        await self._proc.stdin.drain()

    async def _kill(self) -> None:
        if self._proc is None:
            return
        try:
            self._proc.stdin.close()
        except Exception:  # noqa: BLE001 - 进程正在退出时 stdin 可能已关闭
            logger.debug("_kill: stdin close ignored")
        try:
            self._proc.kill()
            # 加了 stderr 消费者后进程能正常退出；仍兜一层超时，
            # 避免管道异常时 wait() 无限期挂住收尾流程。
            await asyncio.wait_for(self._proc.wait(), timeout=_KILL_WAIT_TIMEOUT)
        except Exception:  # noqa: BLE001 - 进程可能已自然终止 / 等待超时
            logger.debug("_kill: kill/wait ignored", exc_info=True)
        task = getattr(self, "_stderr_task", None)
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception:  # noqa: BLE001 - 收尾阶段不再抛
                logger.debug("_kill: stderr 消费者收尾异常（忽略）", exc_info=True)
        self._stderr_task = None
        self._proc = None

    async def stop(self, *, cleanup_workspace: bool = False) -> None:
        await self._kill()
        if cleanup_workspace:
            try:
                if os.path.isdir(self._workspace):
                    shutil.rmtree(self._workspace, ignore_errors=True)
            except Exception:  # noqa: BLE001 - 目录可能已被外部清理
                logger.debug("stop: workspace cleanup ignored")
