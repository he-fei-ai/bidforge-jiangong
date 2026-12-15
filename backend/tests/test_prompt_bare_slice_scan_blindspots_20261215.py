# -*- coding: utf-8 -*-
"""R252（2026-12-15）裸切扫描器**盲区收口**自检。

背景
----
``tools/prompt_bare_slice_scan.py`` 模块文档「已知盲区」登记了三类不进判定面的形态：

1. **Attribute 上界**：``raw[:settings.outline_ai_fallback_max_chars]``。
   ``upload_outline.py`` R188 注释已明写「切片的 upper 变成 Attribute，既有裸切
   AST 棘轮不再命中」—— 这是**已发生的真实遗漏**，不是假想风险。
2. **计算型上界**：``raw[: limit // 2]`` / ``text[: max(1, capacity - 1)]`` /
   ``dd_block[: max(0, _dd_room - len(_notice) - 1)]``。
3. **非切片截断**：``code.rsplit("\\n", 1)[0]``（丢尾部）/ ``content.split("\\n", 1)[0]``
   （只留首行）。

本文件把 1、2 纳入**同一套留痕判定与登记纪律**（它们是文本量级上限，必须可审），
把 3 纳入**只报告不阻断的旁路**（全仓 35 处里 33 处是 ``split(':')[0]`` 这类
词法切分，强行登记只会把登记表灌成白名单，反而稀释 L1 的约束力）。

判定细节（与扫描器实现一致，改实现必须同步改这里）：
* Attribute 上界：末段属性名命中 :data:`LIMIT_NAME_RE` 才算（``_TABLE_MAX_ROWS`` /
  ``settings.outline_ai_fallback_max_chars``）；
* 计算型上界：表达式里出现**非内置函数名**的 Name/Attribute 且命中同名口径；
* 反例必须不命中：``text[: len(text) - len(suffix)]``（去后缀）、``text[:-len(s)]``
  （去尾）、``x[:i + size]``（分块游标）—— 这些不是「文本被静默丢字」。
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
APP = REPO / "backend" / "app"
SCANNER = REPO / "tools" / "prompt_bare_slice_scan.py"


def _load_scanner():
    spec = importlib.util.spec_from_file_location("prompt_bare_slice_scan_blindspots", SCANNER)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


#: 自检用源码（内存副本，不落盘）：一条 Attribute 上界 + 一条计算型上界。
_ATTR_BOUND = '''

def render_context_prompt(raw: str, settings) -> str:
    """Attribute 上界（配置化上限）：盲区收口后必须被报出。"""
    return raw[:settings.outline_ai_fallback_max_chars]
'''

_COMPUTED_BOUND = '''

def render_context_prompt(raw: str, limit: int) -> str:
    """计算型上界（半长窗口）：盲区收口后必须被报出。"""
    return raw[: limit // 2]
'''

_COMPUTED_CALL_BOUND = '''

def render_context_prompt(text: str, capacity: int) -> str:
    """计算型上界（max(1, capacity-1)）：盲区收口后必须被报出。"""
    return text[: max(1, capacity - 1)]
'''

_SUFFIX_STRIP = '''

def strip_suffix_not_prompt(text: str, suffix: str, chunk_size: str) -> tuple:
    """反例：去后缀 / 去尾 / 分块游标都不是文本截断，不得被误报。"""
    a = text[: len(text) - len(suffix)]
    b = text[:-len(suffix)]
    c = text[: chunk_size + 1]
    return a, b, c
'''

_TAIL_CUT = r'''

def render_context_prompt(code: str) -> str:
    """非切片截断（丢尾部）：rsplit 取 [0]，进入旁路报告。"""
    return code.rsplit("\n", 1)[0]
'''

_HEAD_CUT = r'''

def render_context_prompt(content: str) -> str:
    """非切片截断（只留首行）：split(maxsplit=1)[0]，进入旁路报告。"""
    return content.split("\n", 1)[0]
'''


class TestUpperBoundBlindSpots:
    """盲区 1/2：Attribute 与计算型上界必须进入同一套留痕判定。"""

    def test_attribute_upper_bound_is_detected(self):
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_attr.py": _ATTR_BOUND}, 200)
        hits = [h for h in result.hits if h.scope == "render_context_prompt"]
        assert hits, "Attribute 上界切片未被检测（R188 upload_outline 同类盲区未收口）"
        assert hits[0].bound_kind == "attr", f"上界分类错误：{hits[0].bound_kind}"
        assert "outline_ai_fallback_max_chars" in hits[0].code

    def test_computed_upper_bound_is_detected(self):
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_computed.py": _COMPUTED_BOUND}, 200)
        hits = [h for h in result.hits if h.scope == "render_context_prompt"]
        assert hits, "计算型上界（limit // 2）未被检测"
        assert hits[0].bound_kind == "computed", f"上界分类错误：{hits[0].bound_kind}"

    def test_computed_call_upper_bound_is_detected(self):
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_call.py": _COMPUTED_CALL_BOUND}, 200)
        hits = [h for h in result.hits if h.scope == "render_context_prompt"]
        assert hits, "计算型上界（max(1, capacity-1)）未被检测"
        assert hits[0].bound_kind == "computed"

    def test_suffix_strip_is_not_flagged(self):
        """反例：``len(x)-len(y)`` / ``[:-len(y)]`` / ``[:i+size]`` 不是文本截断。"""
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_suffix.py": _SUFFIX_STRIP}, 200)
        noise = [h for h in result.hits if h.scope == "strip_suffix_not_prompt"]
        assert not noise, "去后缀/分块游标被误报为文本截断：\n" + "\n".join(
            f"{h.line}  {h.code}" for h in noise
        )

    def test_int_and_name_bounds_keep_previous_kind(self):
        """回归：既有两种上界（整型常量 / 裸名字）分类不得被新规则改掉。"""
        scanner = _load_scanner()
        src = '''
def build_prompt_context(raw: str, max_chars: int) -> str:
    a = raw[:4096]
    b = raw[:max_chars]
    return a + b
'''
        result = scanner.scan_sources({"services/selfcheck_kinds.py": src}, 200)
        kinds = sorted(h.bound_kind for h in result.hits if h.scope == "build_prompt_context")
        assert kinds == ["int", "name"], kinds


class TestRealCodebaseBlindSpotsAreCovered:
    """真实源码：R188 注释点名的遗漏必须真的出现在扫描面里，且仍是已留痕。"""

    def test_upload_outline_attribute_cut_is_now_visible_and_ledgered(self):
        scanner = _load_scanner()
        result = scanner.scan_tree(APP, 200)
        hits = [
            h
            for h in result.hits
            if h.path == "routers/upload_outline.py"
            and h.scope == "parse_outline"
            and "outline_ai_fallback_max_chars" in h.code
        ]
        assert hits, "upload_outline 的配置化上限切片仍未进入扫描面（R188 盲区未收口）"
        assert all(h.ledgered for h in hits), "该处已补显式 WARNING 日志，应判为已留痕"

    def test_facts_builder_budget_cut_is_visible_and_registered(self):
        """``dd_block[: max(0, _dd_room - ...)]`` 计算型上界必须进入扫描面并登记。"""
        scanner = _load_scanner()
        result = scanner.scan_tree(APP, 200)
        hits = [
            h
            for h in result.hits
            if h.path == "services/facts_builder.py"
            and h.scope == "render_outline_chapter_facts"
            and "_dd_room" in h.code
        ]
        assert hits, "facts_builder 的预算切分（计算型上界）仍未进入扫描面"
        registry = scanner.load_registry(scanner.default_registry_path(APP))
        for hit in hits:
            assert hit.ledgered or (hit.path, hit.code) in registry, (
                f"该处既无行窗口账目也未登记：{hit.path}:{hit.line}  {hit.code}"
            )


class TestNonSliceCutAdvisory:
    """盲区 3：非切片截断只进旁路报告，不参与登记阻断。"""

    def test_tail_cut_is_reported(self):
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_tail.py": _TAIL_CUT}, 200)
        cuts = [c for c in result.non_slice_cuts if c.scope == "render_context_prompt"]
        assert cuts, "非切片截断（rsplit(...,1)[0]）未被旁路报出"
        assert cuts[0].kind == "tail-cut", cuts[0].kind

    def test_head_cut_is_reported(self):
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_head.py": _HEAD_CUT}, 200)
        cuts = [c for c in result.non_slice_cuts if c.scope == "render_context_prompt"]
        assert cuts, "非切片截断（split(...,1)[0]）未被旁路报出"
        assert cuts[0].kind == "head-cut", cuts[0].kind

    def test_advisory_entries_carry_location(self):
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_tail.py": _TAIL_CUT}, 200)
        item = result.non_slice_cuts[0]
        assert item.path == "services/selfcheck_tail.py"
        assert item.line >= 1

    def test_advisory_does_not_leak_into_gating_layer(self):
        """旁路是只读诊断：不得把非切片截断塞进 L1/L2 的 hits。"""
        scanner = _load_scanner()
        result = scanner.scan_sources({"services/selfcheck_tail.py": _TAIL_CUT}, 200)
        assert not [h for h in result.hits if h.scope == "render_context_prompt"]


#: 非切片截断旁路的**数量基线**（只报告，不阻断；新增形态会抬高计数，需人工复核）。
NON_SLICE_ADVISORY_BASELINE = 20


class TestRealCodebaseAdvisoryBaseline:
    def test_non_slice_advisory_count_does_not_grow(self):
        scanner = _load_scanner()
        result = scanner.scan_tree(APP, 200)
        count = len(result.non_slice_cuts)
        assert count <= NON_SLICE_ADVISORY_BASELINE, (
            f"非切片截断旁路计数增至 {count}（基线 {NON_SLICE_ADVISORY_BASELINE}）："
            "新增形态需人工复核是否属于静默丢字"
        )
