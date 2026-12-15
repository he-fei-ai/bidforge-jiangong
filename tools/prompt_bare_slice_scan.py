# -*- coding: utf-8 -*-
"""全仓「提示词裸切」扫描器（R202 口径 · R250 重写为真实实现）。

背景
----
R202（2026-11-09）把「提示词硬截断全仓扫描」的口径入库成棘轮
（``backend/tests/test_prompt_bare_slice_scan_ratchet_20261109.py``），
但**扫描器本身从未入库**：当时用的是仓库外的临时脚本，只把**结果**
（``MODEL_FACING_REGISTRY`` / ``NON_MODEL_FACING_BASELINE``）写进了棘轮。
后果是登记表无法复核 —— 谁也没法用仓库里的东西重跑出同一组数字。
本文件按棘轮契约补齐扫描器本体，口径与判定规则全部写在代码里，可独立验证。

判定口径
--------
1. 扫描范围：``<root>/**/*.py``（默认 ``backend/app``，不含测试与前端）。
2. 命中（hit）= ``Subscript`` 节点，其切片满足
   ``Slice(lower is None, step is None, upper is not None)``，且 ``upper`` 是
   * **整型常量** ``int >= min_int_limit``（默认 200，即「文本量级」截断）；
   * **裸名字**（``ast.Name``，如 ``limit`` / ``max_chars`` / ``_MAX_PROMPT_FACTS``）；
   * **Attribute 上界**（R252）且末段属性名命中 :data:`LIMIT_NAME_RE`
     （如 ``settings.outline_ai_fallback_max_chars`` / ``_sh._TABLE_MAX_ROWS``）——
     ``upload_outline.py`` R188 注释点名的真实遗漏：上限配置化后 upper 变成
     Attribute，旧口径直接漏判；
   * **计算型上界**（R252）且表达式内**非被调用者**的 Name/Attribute 命中
     :data:`LIMIT_NAME_RE`（如 ``limit // 2`` / ``max(1, capacity - 1)`` /
     ``max(0, _dd_room - len(_notice) - 1)``）。

   反例**不命中**：``x[a:N]`` / ``x[::N]``（非纯上界）、``x[:-1]`` /
   ``x[:len(x)-len(suffix)]``（去尾/去后缀）、``x[:i+size]``（分块游标）——
   这些不丢文本，只是搬运边界。非「切片」形态的截断（``rsplit(sep,1)[0]`` 等）
   进 :func:`scan_non_slice_cuts` **旁路报告**，不参与登记阻断（见「已知盲区」）。

   **计数单位 = 去重后的 ``(相对路径, 归一化 code)``**。``hits`` 保留逐节点明细，
   但 ``zero_ledger`` / ``model_facing_zero_ledger`` 按 ``(path, code)`` 去重——
   R243 审计已登记旧计数法 ``len(zero_ledger) - len(model_facing)`` 在「同一
   ``(path, code)`` 出现多处」时与登记表（按 ``(path, code)`` 键）不可对齐，
   故本轮统一以「登记键」为计数单位，使 ``总数 == 非模型可见 + len(登记表)``
   成为可复核的恒等式。
3. 留痕（ledgered）判定 —— 满足任一条即视为「已受控」，否则记为**零留痕裸切**：

   * R1：切片位于裁剪原语的**实参子树**内（``clip_text_notice`` /
     ``clip_text_notice_report`` / ``clip_text_notice_at`` /
     ``serialize_bounded_json_array`` / ``govern_text`` 等，见 ``LEDGER_WRAPPERS``）；
   * R2：切片所在函数体内**调用了**裁剪原语 —— 代表「这里只是个中间窗口，
     最终返回走原语」（如 ``_truncate_context`` 先 ``text[:limit]`` 取窗口，
     再 ``clip_text_notice_at`` 返回）；
   * R3：切片行前后 ``window``（默认 ±5）行内出现账目语句（``logger.*`` /
     ``record_token_budget_truncated`` / ``record_clip_ledger_failure`` /
     ``record_truncation`` / ``_record_context_degraded`` / ``ai_text_truncated`` /
     ``print(...)``）；
   * R4：文件本身是裁剪原语实现（``LEDGER_IMPL_MODULE``）—— 原语内部不可能
     再调用自己，其内部切点搜索属实现细节。
4. 模型可见（model-facing）判定：切片**所在作用域名**（函数名/类名，按 ``_`` 与
   驼峰拆成整词）与 ``MODEL_VISIBLE_SCOPE_TOKENS`` 有交集。这是启发式，只管
   「这条裸切要不要人工逐条登记」，不代表文本真的进了模型请求（见「已知盲区」）。

登记与棘轮
----------
登记表 ``MODEL_FACING_REGISTRY`` 的**唯一事实源**是棘轮测试文件里的字典
（``(相对路径, code) -> 理由``）；本模块只负责「比对」，不改登记表：

* 模型可见零留痕裸切未登记 → 违规（offender）；
* 登记表条目在真实源码里已不存在 → 僵尸（zombie），必须删除。

CLI（供 CI 直接当门禁用）::

    python tools/prompt_bare_slice_scan.py --root backend/app
    # 退出码：0 = 全部已登记且无僵尸；1 = 有未登记/僵尸；2 = 参数或路径错误

已知盲区（R252 后仍存在的部分）
--------------------------------
* **非切片截断**（``rsplit(sep,1)[0]`` / ``split("\\n",1)[0]`` / ``splitlines()[0]``）
  由 :func:`scan_non_slice_cuts` **旁路报告**：全仓 35 处 ``split(...)[0]`` 里
  绝大多数是 ``split(':')[0]`` 这类词法切分，若强行纳入登记会灌成白名单、
  稀释 L1 的约束力；故只做「新增形态可复核」的计数棘轮，不阻断 CI；
* 经中间变量多次传递后的切片、运行期拼接（f-string、``+`` 拼接后切片）仍不在
  AST 判定面内；
* 「留痕」是行窗口启发式，可能把不相干的日志算作留痕，也可能把远处的账目
  误判为零留痕；
* 作用域名是**启发式**，模型可见不等于「这条一定发给了模型」——登记理由是
  人工复核的产物，扫描器只负责「强制它必须被复核」。
"""

from __future__ import annotations

import argparse
import ast
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Mapping, Sequence

#: 裁剪原语：这些函数的返回值自带「截断说明 + 日志 + 指标」账目。
LEDGER_WRAPPERS: frozenset[str] = frozenset(
    {
        "clip_text_notice",
        "clip_text_notice_report",
        "clip_text_notice_at",
        "serialize_bounded_json_array",
        "govern_text",
        "govern_text_items",
    }
)

#: 裁剪原语实现所在模块（相对扫描根，正斜杠）。原语内部切点搜索不需要再记账。
LEDGER_IMPL_MODULE: str = "services/prompt_material_guard.py"

#: R3：行窗口内的账目语句（日志 / 截断指标 / 用户可见标记）。
LEDGER_LINE_RE: re.Pattern[str] = re.compile(
    r"\b(?:logger|logging|log)\.\w+\s*\("
    r"|\brecord_token_budget_truncated\s*\("
    r"|\brecord_clip_ledger_failure\s*\("
    r"|\brecord_truncation\s*\("
    r"|\b_record_context_degraded\s*\("
    r"|\bai_text_truncated\b"
    r"|\bprint\s*\("
)

#: 模型可见词表：作用域名拆分后的整词命中即视为「模型可见路径」。
#: 取值依据 —— 会承载「进模型请求的文本」的层级命名：提示词/消息/指令/模型/对话/
#: 补全/模板，以及本仓的文本载体命名：上下文/简报/目录/章节/正文/事实/证据/标准/
#: 快照/摘要/参考资料。刻意**不含**通用词（system/user/task/get/build 等），
#: 以免把接口层噪音算成模型可见。
MODEL_VISIBLE_SCOPE_TOKENS: frozenset[str] = frozenset(
    {
        "prompt",
        "prompts",
        "message",
        "messages",
        "instruction",
        "instructions",
        "model",
        "models",
        "llm",
        "chat",
        "completion",
        "completions",
        "template",
        "templates",
        "context",
        "brief",
        "outline",
        "section",
        "sections",
        "content",
        "fact",
        "facts",
        "evidence",
        "standards",
        "snapshot",
        "summary",
        "digest",
        "reference",
        "references",
    }
)

#: 登记表在棘轮测试里的符号名（扫描器只读取，不修改）。
REGISTRY_SYMBOL: str = "MODEL_FACING_REGISTRY"

#: 「这个上界是文本量级上限」的词表（R252）：Attribute 末段 / 计算表达式里的
#: 非被调用者名字命中即视为上限。刻意**不含** ``len`` / ``size`` / ``count`` /
#: ``min`` —— 它们在真实代码里绝大多数出现在「去后缀 / 去尾 / 分块游标 /
#: 对齐取前 N 个」里，不是文本被静默丢字。
LIMIT_NAME_RE: re.Pattern[str] = re.compile(
    r"(?:max|limit|cap|chars|budget|quota|room|capacity|length)",
    re.IGNORECASE,
)

#: 被调用者名字不参与「上限词」判定（``max(1, x-1)`` 里的 ``max`` 只是聚合器）。
_CALL_NAME_EXCLUDE: frozenset[str] = frozenset(
    {"max", "min", "len", "int", "str", "abs", "round", "float"}
)

#: 换行分隔符字面量（非切片「只留首行」判定用）。
_NEWLINE_LITERALS: frozenset[str] = frozenset({"\n", "\r\n", "\r"})

_CAMEL_RE: re.Pattern[str] = re.compile(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+")
_WORD_SPLIT_RE: re.Pattern[str] = re.compile(r"[^A-Za-z0-9]+")


def scope_tokens(name: str) -> set[str]:
    """把作用域名拆成小写整词（``_MAX_PROMPT_FACTS`` → max/prompt/facts）。"""
    tokens: set[str] = set()
    for part in _WORD_SPLIT_RE.split(name):
        for token in _CAMEL_RE.findall(part):
            tokens.add(token.lower())
    return tokens


def _limit_like(name: str) -> bool:
    """名字是否像「文本量级上限」（``_TABLE_MAX_ROWS`` / ``_dd_room`` ...）。"""
    return bool(LIMIT_NAME_RE.search(name or ""))


def _computed_limit_names(upper: ast.expr) -> list[str]:
    """计算上界里参与判定的名字（排除被调用者，如 ``max`` / ``len`` / ``int``）。"""
    call_funcs = {id(sub.func) for sub in ast.walk(upper) if isinstance(sub, ast.Call)}
    names: list[str] = []
    for sub in ast.walk(upper):
        if isinstance(sub, ast.Name) and id(sub) not in call_funcs:
            if sub.id not in _CALL_NAME_EXCLUDE:
                names.append(sub.id)
        elif isinstance(sub, ast.Attribute):
            names.append(sub.attr)
    return names


def _upper_bound_kind(upper: ast.expr, min_int_limit: int) -> str | None:
    """切片上界是否是本口径认可的「文本量级上限」；是则返回分类。

    分类（写进 :attr:`Hit.bound_kind`，登记表按 ``code`` 建键，分类只供诊断）：
    ``int``（整型常量 ≥ 阈值）/ ``name``（裸名字）/ ``attr``（Attribute 上限）/
    ``computed``（含上限词的计算表达式）。
    """
    if isinstance(upper, ast.Constant):
        value = upper.value
        if isinstance(value, int) and not isinstance(value, bool) and value >= min_int_limit:
            return "int"
        return None
    if isinstance(upper, ast.Name):
        return "name"
    if isinstance(upper, ast.Attribute):
        return "attr" if _limit_like(upper.attr) else None
    if isinstance(upper, (ast.BinOp, ast.Call, ast.IfExp, ast.Subscript, ast.JoinedStr)):
        return "computed" if any(_limit_like(n) for n in _computed_limit_names(upper)) else None
    return None


def _is_upper_bound(upper: ast.expr, min_int_limit: int) -> bool:
    """兼容旧调用点：是否命中（分类见 :func:`_upper_bound_kind`）。"""
    return _upper_bound_kind(upper, min_int_limit) is not None


def _call_name(node: ast.AST) -> str | None:
    """取被调用者的简单名（``a.b.clip_text_notice(...)`` → ``clip_text_notice``）。"""
    if not isinstance(node, ast.Call):
        return None
    func = node.func
    if isinstance(func, ast.Attribute):
        return func.attr
    if isinstance(func, ast.Name):
        return func.id
    return None


@dataclass(frozen=True)
class Hit:
    """一处硬截断切片。"""

    #: 相对扫描根的文件路径（正斜杠）。
    path: str
    #: 切片起始行（1 基）。
    line: int
    #: 归一化片段：``作用域名: 切片源码``（空白折叠成单空格）。登记表以此为准。
    code: str
    #: 是否已留痕（受控）。
    ledgered: bool
    #: 切片所在最内层作用域名（无则 ``<module>``）。
    scope: str
    #: 切片源码本身（归一化）。
    slice_src: str
    #: 命中的上界判定（调试用）。
    upper: str
    #: 上界分类：``int`` / ``name`` / ``attr`` / ``computed``（R252 新增后两者）。
    bound_kind: str = "int"


@dataclass(frozen=True)
class NonSliceCut:
    """一处**非切片**截断候选（旁路报告，不参与登记阻断）。

    ``kind``：
    * ``tail-cut`` —— ``rsplit(sep, 1)[0]`` / ``rpartition(sep)[0]``：丢掉最后一段；
    * ``head-cut`` —— 在换行处 ``split(..., maxsplit)[0]`` / ``splitlines()[0]``：
      只留首行。
    """

    #: 相对扫描根的文件路径（正斜杠）。
    path: str
    #: 截断所在行（1 基）。
    line: int
    #: 所在最内层作用域名（无则 ``<module>``）。
    scope: str
    #: ``tail-cut`` / ``head-cut``。
    kind: str
    #: 归一化片段（``作用域名: 源码`` 空白折叠）。
    code: str


@dataclass
class ScanResult:
    """一次扫描的产物。"""

    files_scanned: int = 0
    files_unparsed: list[str] = field(default_factory=list)
    hits: list[Hit] = field(default_factory=list)
    #: 非切片截断候选（只报告；见 :class:`NonSliceCut`）。
    non_slice_cuts: list[NonSliceCut] = field(default_factory=list)
    root: str = ""

    @property
    def total(self) -> int:
        """命中切片总数（含已留痕，逐节点计）。"""
        return len(self.hits)

    @property
    def zero_ledger(self) -> list[Hit]:
        """零留痕裸切（按 ``(path, code)`` 去重，计数单位见模块说明 §2）。"""
        return _dedupe(h for h in self.hits if not h.ledgered)

    @property
    def model_facing_zero_ledger(self) -> list[Hit]:
        """模型可见路径上的零留痕裸切（同样按 ``(path, code)`` 去重）。"""
        return _dedupe(
            h
            for h in self.hits
            if not h.ledgered and h.scope != "<module>" and (scope_tokens(h.scope) & MODEL_VISIBLE_SCOPE_TOKENS)
        )


def _dedupe(hits: Iterable[Hit]) -> list[Hit]:
    """按 ``(path, code)`` 去重，保留首次出现（行号取首次命中的行）。"""
    seen: set[tuple[str, str]] = set()
    out: list[Hit] = []
    for hit in hits:
        key = (hit.path, hit.code)
        if key in seen:
            continue
        seen.add(key)
        out.append(hit)
    return out


def _enclosing(
    node: ast.AST, parents: Mapping[ast.AST, ast.AST]
) -> tuple[str, ast.AST | None, ast.stmt | None]:
    """返回（最内层作用域名, 最内层函数节点, 最内层语句节点）。"""
    scope = "<module>"
    func: ast.AST | None = None
    stmt: ast.stmt | None = None
    cur = parents.get(node)
    while cur is not None:
        if stmt is None and isinstance(cur, ast.stmt):
            stmt = cur
        if func is None and isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef)):
            func = cur
        if scope == "<module>" and isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            scope = cur.name
        cur = parents.get(cur)
    return scope, func, stmt


def _is_ledgered(
    node: ast.AST,
    *,
    path: str,
    parents: Mapping[ast.AST, ast.AST],
    func: ast.AST | None,
    lines: Sequence[str],
    window: int,
) -> bool:
    """按 R1–R4 判定是否留痕。"""
    if path == LEDGER_IMPL_MODULE:  # R4
        return True

    cur = parents.get(node)  # R1：切片在裁剪原语的实参子树内
    while cur is not None:
        if _call_name(cur) in LEDGER_WRAPPERS:
            return True
        cur = parents.get(cur)

    if func is not None:  # R2：所在函数体内调用了裁剪原语（委托返回）
        for sub in ast.walk(func):
            if _call_name(sub) in LEDGER_WRAPPERS:
                return True

    start = max(1, node.lineno - window)  # R3：相邻行账目
    end = min(len(lines), (getattr(node, "end_lineno", None) or node.lineno) + window)
    for idx in range(start, end + 1):
        if LEDGER_LINE_RE.search(lines[idx - 1]):
            return True
    return False


def scan_sources(sources: Mapping[str, str], min_int_limit: int = 200, window: int = 5) -> ScanResult:
    """扫描**内存中的源码集合**（``{相对路径: 源码}``）。

    与 :func:`scan_tree` 共用同一条判定链；单独暴露是为了让检测器自检
    （往真实源码的内存副本里注入一处裸切，验证能被报出）不必落盘。
    """
    result = ScanResult(root="<memory>")
    for path in sorted(sources):
        src = sources[path]
        try:
            tree = ast.parse(src)
        except SyntaxError:
            result.files_unparsed.append(path)
            continue
        result.files_scanned += 1
        parents: dict[ast.AST, ast.AST] = {}
        for parent in ast.walk(tree):
            for child in ast.iter_child_nodes(parent):
                parents[child] = parent
        lines = src.replace("\r\n", "\n").split("\n")
        for node in ast.walk(tree):
            if not isinstance(node, ast.Subscript):
                continue
            sl = node.slice
            if not isinstance(sl, ast.Slice):
                if _is_constant_index(node, 0):
                    cut = _non_slice_cut_kind(node)
                    if cut is not None:
                        scope, _func, _stmt = _enclosing(node, parents)
                        result.non_slice_cuts.append(
                            NonSliceCut(
                                path=path,
                                line=node.lineno,
                                scope=scope,
                                kind=cut,
                                code=f"{scope}: {' '.join(ast.unparse(node).split())}",
                            )
                        )
                continue
            if sl.lower is not None or sl.step is not None or sl.upper is None:
                continue
            kind = _upper_bound_kind(sl.upper, min_int_limit)
            if kind is None:
                continue
            scope, func, _stmt = _enclosing(node, parents)
            ledgered = _is_ledgered(node, path=path, parents=parents, func=func, lines=lines, window=window)
            slice_src = " ".join(ast.get_source_segment(src, node).split()) if ast.get_source_segment(src, node) else ast.unparse(node)
            result.hits.append(
                Hit(
                    path=path,
                    line=node.lineno,
                    code=f"{scope}: {slice_src}",
                    ledgered=ledgered,
                    scope=scope,
                    slice_src=slice_src,
                    upper=ast.unparse(sl.upper),
                    bound_kind=kind,
                )
            )
    return result


def _is_constant_index(node: ast.Subscript, value: int) -> bool:
    """``x[0]`` 形态（非切片下标）。"""
    sl = node.slice
    return isinstance(sl, ast.Constant) and sl.value == value and not isinstance(sl.value, bool)


def _is_newline_literal(node: ast.expr | None) -> bool:
    """分隔符是否是换行（``"\\n"`` / ``chr(10)`` / ``os.linesep`` 语义上算）。"""
    if isinstance(node, ast.Constant):
        return isinstance(node.value, str) and node.value in _NEWLINE_LITERALS
    if isinstance(node, ast.Call):
        # ``chr(10)`` / ``str(chr(10))`` 等换行构造
        return "chr" in ast.unparse(node)
    if isinstance(node, ast.Attribute):
        return node.attr == "linesep"
    return False


def _positive_int_literal(node: ast.expr | None) -> int | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, int) and not isinstance(node.value, bool):
        return node.value
    return None


def _non_slice_cut_kind(node: ast.Subscript) -> str | None:
    """``x[0]`` 是否构成「非切片截断」；是则返回 ``tail-cut`` / ``head-cut``。

    只收两种高信号形态（其余 ``split(...)[0]`` 都是词法切分，见模块「已知盲区」）：
    * ``rsplit(sep, 1)[0]`` / ``rpartition(sep)[0]`` —— 丢掉最后一段；
    * 在**换行**处 ``split(..., maxsplit)[0]`` / ``splitlines()[0]`` —— 只留首行。
    """
    call = node.value
    if not isinstance(call, ast.Call):
        return None
    name = _call_name(call)
    args = list(call.args)
    if name in ("rsplit", "rpartition"):
        if name == "rpartition":
            return "tail-cut"
        maxsplit = _positive_int_literal(args[1]) if len(args) > 1 else None
        return "tail-cut" if maxsplit == 1 else None
    if name == "splitlines":
        return "head-cut"
    if name == "split":
        sep = args[0] if args else None
        if sep is None or not _is_newline_literal(sep):
            return None
        if len(args) > 1:
            maxsplit = _positive_int_literal(args[1])
            if maxsplit is None or maxsplit > 1:
                return None
        return "head-cut"
    return None


def scan_tree(root: str | Path, min_int_limit: int = 200, window: int = 5) -> ScanResult:
    """扫描目录下全部 ``*.py``（递归）。``path`` 以正斜杠相对 ``root``。"""
    base = Path(root)
    if not base.is_dir():
        raise FileNotFoundError(f"扫描根不存在：{base}")
    sources: dict[str, str] = {}
    for path in sorted(base.rglob("*.py")):
        rel = path.relative_to(base).as_posix()
        if "__pycache__" in rel.split("/"):
            continue
        sources[rel] = path.read_text(encoding="utf-8", errors="replace")
    result = scan_sources(sources, min_int_limit=min_int_limit, window=window)
    result.root = str(base)
    return result


def load_registry(test_file: str | Path) -> dict[tuple[str, str], str]:
    """从棘轮测试文件里读出 ``MODEL_FACING_REGISTRY``（只读，唯一事实源在测试里）。"""
    path = Path(test_file)
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            if node.target.id == REGISTRY_SYMBOL and node.value is not None:
                raw = ast.literal_eval(node.value)
                return {(str(k[0]), str(k[1])): str(v) for k, v in raw.items()}
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
            if isinstance(target, ast.Name) and target.id == REGISTRY_SYMBOL:
                raw = ast.literal_eval(node.value)
                return {(str(k[0]), str(k[1])): str(v) for k, v in raw.items()}
    raise LookupError(f"{path} 中未找到 {REGISTRY_SYMBOL}")


def offenders(
    result: ScanResult, registry: Mapping[tuple[str, str], str]
) -> list[Hit]:
    """模型可见零留痕裸切中未登记者。"""
    return [h for h in result.model_facing_zero_ledger if (h.path, h.code) not in registry]


def zombies(
    result: ScanResult, registry: Mapping[tuple[str, str], str]
) -> list[tuple[str, str]]:
    """登记表里已不存在的条目（代码改过就得删，白名单不许悄悄长回来）。"""
    actual = {(h.path, h.code) for h in result.model_facing_zero_ledger}
    return sorted(k for k in registry if k not in actual)


def default_registry_path(root: str | Path) -> Path:
    """``<repo>/backend/app`` → ``<repo>/backend/tests/test_prompt_bare_slice_scan_ratchet_20261109.py``。"""
    return Path(root).resolve().parent / "tests" / "test_prompt_bare_slice_scan_ratchet_20261109.py"


def main(argv: Iterable[str] | None = None) -> int:
    """CLI：模型可见零留痕裸切必须全部登记且无僵尸条目，否则退出码 1。"""
    parser = argparse.ArgumentParser(description="全仓「提示词裸切」扫描（R202 口径）")
    parser.add_argument("--root", required=True, help="扫描根（通常是 backend/app）")
    parser.add_argument("--registry", default=None, help="棘轮测试文件（默认按 root 推断）")
    parser.add_argument("--min-int", type=int, default=200, help="整型上界的最小值（默认 200）")
    parser.add_argument("--window", type=int, default=5, help="留痕判定行窗口（默认 ±5）")
    parser.add_argument("--quiet", action="store_true", help="只输出退出码")
    args = parser.parse_args(list(argv) if argv is not None else None)

    try:
        result = scan_tree(args.root, args.min_int, args.window)
    except (FileNotFoundError, OSError) as exc:
        print(f"[prompt-bare-slice] 扫描失败：{exc}", file=sys.stderr)
        return 2

    registry_path = Path(args.registry) if args.registry else default_registry_path(args.root)
    try:
        registry = load_registry(registry_path)
    except (OSError, SyntaxError, LookupError) as exc:
        print(f"[prompt-bare-slice] 登记表读取失败：{exc}", file=sys.stderr)
        return 2

    bad = offenders(result, registry)
    stale = zombies(result, registry)
    model_facing = len(result.model_facing_zero_ledger)
    if not args.quiet:
        print(
            f"[prompt-bare-slice] 文件 {result.files_scanned} · 硬截断 {result.total} · "
            f"零留痕 {len(result.zero_ledger)} · 模型可见零留痕 {model_facing} · "
            f"登记 {len(registry)} · 未登记 {len(bad)} · 僵尸 {len(stale)} · "
            f"非切片截断旁路 {len(result.non_slice_cuts)}"
        )
        for hit in bad:
            print(f"  未登记 {hit.path}:{hit.line}  {hit.code}")
        for path, code in stale:
            print(f"  僵尸条目 {path} :: {code}")
    return 0 if not bad and not stale else 1


if __name__ == "__main__":  # pragma: no cover - CLI 入口
    raise SystemExit(main())
