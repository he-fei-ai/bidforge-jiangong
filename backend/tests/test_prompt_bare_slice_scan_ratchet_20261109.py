# -*- coding: utf-8 -*-
"""R202（2026-11-09）全仓「提示词裸切」扫描棘轮（G2）。

《提示词硬截断全仓扫描与清零》(docs/提示词硬截断全仓扫描与清零_20261108.md) §6.2
指出：既有 AST 棘轮（test_prompt_truncation_ratchet_20261107.py）只扫提示词命名空间，
全仓口径扫描是**临时脚本**、未入库 → 口径漂移、无法常态化。

本文件把该口径**入库并自动化**：

* 扫描器 = ``tools/prompt_bare_slice_scan.py``（仓库根 tools/），判定口径与
  20261108 报告一致（切片是否被裁剪原语包裹 / 邻近是否有留痕 / 是否有模型可见标记）；
* **L1 严格层**：模型可见路径上的零留痕裸切，**必须逐条登记**在
  :data:`MODEL_FACING_REGISTRY` 里并写明理由；未登记 → 红（新增裸切必须被审视）。
* **L1 反向**：登记表里的条目若已不存在（修掉了/代码变了）→ 红
  （僵尸豁免必须删掉，不许「留着不碍事」—— 这正是白名单会重新长回来的原因）。
* **L2 计数层**：非模型可见路径的零留痕裸切**数量不得增长**（防止新增静默截断）。

⚠️ 只跑本文件：
    cd backend && py -3.14 -m pytest tests/test_prompt_bare_slice_scan_ratchet_20261109.py -q

R250（2026-12-15）重写说明 —— 口径变更与计数差异
------------------------------------------------
1. **旧工具缺失**：R202 当时用的扫描脚本从未入库，仓库里只有「结果」（本文件的
   登记表与基线常量）；`tools/prompt_bare_slice_scan.py` 在 R202–R249 期间**不存在**，
   棘轮因此 2F+8E（工具缺失：2 例断言 SCANNER.exists()，8 例 fixture/CLI 用例
   FileNotFoundError），连带 test_prompt_r204 的 test_truncation_ratchet_still_green 1F。
2. **旧基线不可复现**：旧数字（登记 23 / 非模型可见 61 / 合计 84）由已丢失的临时
   脚本产出，且旧口径只认 ``x[:整型常量>=200]`` 与 ``x[:max_chars]``；同一条 ``(path,
   code)`` 出现多处时按 AST 节点计数，与按 ``(path, code)`` 建键的登记表**不可对齐**
   （R244 §2.3 已登记该失真）。任何人拿到旧基线都复现不出同一组数字。
3. **新扫描器算法**（实现与常量见 tools/prompt_bare_slice_scan.py 模块文档）：
   AST 遍历 ``Subscript``，切片为 ``[:upper]`` 且 upper 是「整型常量 ≥200」或
   「裸名字」即命中；留痕判定四规则 —— R1 位于裁剪原语实参内、R2 所在函数体内
   调用裁剪原语（委托返回）、R3 切片前后 ±5 行有日志/指标/可见标记、R4 切片在
   裁剪原语实现模块内；模型可见 = 作用域名拆词后命中 :data:`MODEL_VISIBLE_SCOPE_TOKENS`。
4. **计数口径变更**：计数单位由「AST 切片节点」改为「去重后的 ``(path, code)``」，
   使 ``零留痕总数 == 非模型可见 + len(MODEL_FACING_REGISTRY)`` 成为可复核恒等式。
5. **新旧数字差异**：登记 23 → **31**、非模型可见 61 → **110**、合计 84 → **141**。
   增长全部来自口径放宽（裸名字上限一律纳入，不再只认 ``max_chars``）与新增功能
   （omp / facts_builder / 图表 / 导出等轮次），逐条理由见登记表；这是**放宽扫描面
   后的事实基线**，不是护栏放松（L1 仍要求逐条写理由，L2 仍锁数量不增）。

R252（2026-12-15）盲区收口 —— 上界形态扩展
------------------------------------------
扫描器原口径只认「整型常量 ≥200」与「裸名字」两种 upper，``upload_outline.py``
R188 注释早已点名「上限配置化后 upper 变成 Attribute，棘轮不再命中」。R252 把
**Attribute 上界**与**计算型上界**（表达式含 max/limit/chars/room 等上限词）
一并纳入同一套留痕判定；``len(x)-len(y)`` / ``[:-n]`` / ``[:i+size]`` 这类
去后缀、分块游标明确排除（不是丢字）。非切片截断（``rsplit(sep,1)[0]`` 等）
进 ``tools`` 的旁路报告，不参与本棘轮阻断（见
``tests/test_prompt_bare_slice_scan_blindspots_20261215.py``）。

数字随之变化：合计 141 → **150**、登记 31 → **33**、非模型可见 110 → **117**
（新增 2 条模型可见登记：审计快照逐字段上限、facts_builder 数据字典预算切分）。
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
BACKEND = REPO / "backend"
APP = BACKEND / "app"
SCANNER = REPO / "tools" / "prompt_bare_slice_scan.py"


def _load_scanner():
    """从仓库根加载扫描器（工具在仓库根，测试在 backend/tests/）。"""
    spec = importlib.util.spec_from_file_location("prompt_bare_slice_scan", SCANNER)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def _unregistered(result, registry) -> list[str]:
    """未登记的模型可见零留痕裸切（真实棘轮与自检变异共用同一判定）。"""
    return [f"{h.path}:{h.line}  {h.code}" for h in result.model_facing_zero_ledger if (h.path, h.code) not in registry]


#: 模型可见路径上的零留痕裸切登记表：(文件相对路径, 归一化代码片段) → 理由。
#:
#: 登记纪律（同 ``_IRRELEVANT_LIMITS``）：
#: * 每条必须写明「为什么这不是模型可见的静默丢字」；
#: * 代码改了就删条目（不再匹配即僵尸 → 棘轮报错）；
#: * 新增裸切必须先登记理由，不能默默出现。
#:
#: 键的 ``code`` 形态由扫描器定义：``作用域名: 切片源码``（空白折叠成单空格）。
#: 本轮（R250）按真实扫描产出重新登记，条数与「新旧差异」见模块文档 §5。
MODEL_FACING_REGISTRY: dict[tuple[str, str], str] = {
    (
        "routers/_sse_outline_build.py",
        "_budgeted_truncate_sections: body[:alloc]",
    ): "目录生成按小节比例分配预算：**每个小节标题都保留**（只截正文），"
    "被截小节数随返回报告 `truncated_sections` 交调用方记账，属有界预算而非静默丢字。",
    (
        "routers/ai_config/models.py",
        "_fetch_models_list: redact_sensitive_text(resp.text)[:300]",
    ): "拉取模型清单失败时的 **HTTP 错误摘要**（已脱敏，回前端诊断），不进提示词。",
    (
        "routers/ai_config/models.py",
        "_fetch_models_list: models[:_MODEL_LIST_MAX]",
    ): "模型清单**条目数**上限（每条完整保留），配置页展示用，非文本截断。",
    (
        "routers/bid_analysis.py",
        "_missing_required_message: errors[0][:200]",
    ): "多条缺失项里**首个失败原因摘要**（给人看的提示语），不进模型提示词；"
    "错误全文在日志/审计里。",
    (
        "routers/compliance.py",
        "_facts_prompt_text: val[:_FACT_PROMPT_VALUE_CAP]",
    ): "合规提示词里单个事实取值的上限，超限**追加省略号**（模型可见标记），非静默丢字。",
    (
        "routers/sections.py",
        "generate_outline_via_omp: brief[:8000]",
    ): "omp 目录生成提示词的项目简介**安全上限**（注释已写明防超长撑爆 omp 上下文/"
    "提示词预算），防御性有界截断。",
    (
        "routers/sse_handlers.py",
        "_degrade_section_done_payload: content[:keep]",
    ): "章节完成事件**体积降级**：显式回传 `truncated` / `truncated_chars` / `kept_chars` / "
    "`content_ref` / `truncation_note`（前端与模型都看得到），且正文已落库可重取。",
    (
        "routers/system.py",
        "_build_activity_snapshot: tasks[:limit]",
    ): "活动快照的**任务条目数**上限（每条完整保留），运维面板展示用，非文本截断。",
    (
        "services/ai/omp_agent_roles.py",
        "build_outline_prompts: brief[:2000]",
    ): "提示词内嵌的**项目简报摘要**（完整版见 CONTEXT.md，模型可从工作区读全文），仅防提示词膨胀。",
    (
        "services/ai/omp_agent_roles.py",
        "build_content_prompts: outline_digest[:4000]",
    ): "提示词内嵌的**目录树摘要上限**（全文以 CONTEXT.md 为准），仅防提示词膨胀。",
    (
        "services/ai/omp_safety.py",
        "safety_summary: sorted(os.listdir(workspace_root))[:200]",
    ): "密钥文件点名只取**前 200 个条目**（每项完整保留），是文件个数上限而非文本截断。",
    (
        "services/ai/omp_task_agent.py",
        "generate_outline: raw_text[:200]",
    ): "**错误消息摘要**（诊断用、自带「截断」字样），非模型输入内容。",
    (
        "services/ai/provider_factory.py",
        "_error_summary: redact_sensitive_text(msg)[:300]",
    ): "异常**摘要**（已脱敏，写入 ai_audit_logs / 返回前端），不进提示词。",
    (
        "services/ai/providers/openai_compatible.py",
        "chat: redact_sensitive_text(str(data))[:200]",
    ): "厂商返回空 choices/content 时的**异常载荷摘要**（诊断用），不进提示词。",
    (
        "services/audit_service.py",
        "prompt_snapshot_json: txt[:limit]",
    ): "审计用的**提示词快照**存储上限（落库留档），同时回传 `{role}_truncated` / "
    "`{role}_chars` 显式标记，非发给模型的那份文本。",
    (
        "services/audit_service.py",
        "sanitize_config_snapshot: value[: _SNAPSHOT_STRING_LIMITS[f]]",
    ): "审计快照里**配置字段值**的逐字段长度上限（provider_name / base_url / model 等），"
    "Scope 名含 snapshot 被判模型可见，但内容只落 ai_config 审计留档、不进提示词。"
    "R252 起该处 upper 是 Subscript（计算型上界），由增强后的扫描器纳入判定面。",
    (
        "services/bid_section_context.py",
        "_join_evidence: [item for item in cleaned if item][:_MAX_EVIDENCE]",
    ): "依据**条目数**上限（每条依据完整保留），非文本截断。",
    (
        "services/consistency_scanner.py",
        "_clip_section_content: text[:limit]",
    ): "章正文裁剪**追加模型可见说明**「本章正文已截断，原文 N 字」，非静默丢字。",
    (
        "services/content_utils.py",
        "build_sibling_context: siblings[:max_siblings]",
    ): "同级章节**条目数**上限（每条完整保留），非文本截断。",
    (
        "services/duplicate_detection.py",
        "find_cross_section_copies: groups[:MAX_COPY_GROUPS]",
    ): "重复组**条目数**上限，且同返回 `truncated` / `overflow` 标记，非静默丢弃。",
    (
        "services/facts_builder.py",
        "render_outline_chapter_facts: dd_block[: max(0, _dd_room - len(_notice) - 1)]",
    ): "数据字典按预算留 room 切分，**紧接着按最后一个完整行收刀并追加模型可见说明**"
    "「（数据字典超出本章预算已截断，仅保留靠前条目）」；R252 起该处 upper 是"
    "计算表达式（含 room/len），由增强后的扫描器纳入判定面。",
    (
        "services/facts_builder.py",
        "_render_facts_text: body[:_keep_n]",
    ): "事实预算分配后的切片，截断量记入 `truncated_out` 账本（区分「截断注入」与「整条丢弃」）。",
    (
        "services/facts_builder.py",
        "_render_facts_text: (content or \"\")[:per_fact]",
    ): "单条事实值上限（被选中行豁免），截断由 `truncated_out` 旁路记账，非静默。",
    (
        "services/facts_builder.py",
        "render_outline_chapter_facts: _clipped[:_nl]",
    ): "数据字典按**最后一个完整行**收刀并追加模型可见说明「数据字典超出本章预算已截断」。",
    (
        "services/facts_enrich.py",
        "items_to_prompt_json: _items[:_MAX_PROMPT_FACTS]",
    ): "事实**条目数**上限（每条完整保留），R247 起超限另有 WARNING 留痕（总数/上限）。",
    (
        "services/facts_extractor.py",
        "_split_fact_line: line[:best_idx]",
    ): "按**分隔符位置**切分 name/value（best_idx 是分隔符下标），不是文本截断。",
    (
        "services/facts_patches.py",
        "derive_title_from_content: head[:_TITLE_MAX_CHARS]",
    ): "事实**标题**派生上限（标题本身是短名词短语，下游按标题匹配，不承载正文语义）。",
    (
        "services/facts_patches.py",
        "derive_title_from_content: first_line[:_TITLE_MAX_CHARS]",
    ): "事实**标题**派生上限（同上）。",
    (
        "services/repair_agent.py",
        "limit_repair_sections: ranked[:max_sections]",
    ): "待修复章节**条目数**上限（每条完整保留），非文本截断。",
    (
        "services/review_autofix.py",
        "_context: snippet[:300]",
    ): "审核回显上下文裁剪**追加模型可见标记**「上下文已截断」。",
    (
        "services/review_autofix.py",
        "_fix_each_section: ranked[:AUTOFIX_MAX_SECTIONS]",
    ): "自动修复章节**条目数**上限（每条完整保留），非文本截断。",
    (
        "services/review_autofix.py",
        "_locate_whole_section: content[:200]",
    ): "整章型问题的**定位片段**（前端回显定位用），非模型输入。",
    (
        "services/standards_registry.py",
        "get_standards_text: match_categories(scheme_name, scheme_type, section_title)[:max_categories]",
    ): "标准**分类条目数**上限（每类标准清单完整保留），非文本截断。",
}

#: 非模型可见路径零留痕裸切的**数量基线**（L2 计数棘轮）。
#:
#: 口径（R250 重写、R252 扩 upper 形态后）：计数单位 = 去重后的 `(path, code)`
#: 命中处；模型可见与否由「作用域名整词命中 MODEL_VISIBLE_SCOPE_TOKENS」判定
#: （词表见扫描器模块）。该口径下恒等式成立：
#: `零留痕总数(150) == 非模型可见(117) + len(登记表)(33)`。
#:
#: 历史（可复核）：R202 记 61，R243 记 60→61，R244 复核 61。旧数字由**未入库的
#: 临时脚本**产出、且按 AST 节点计数（同一 `(path, code)` 多处会重复计数，与按
#: `(path, code)` 建键的登记表不可对齐），无法复现 → R250 起按真实扫描器重登记：
#: 非模型可见 110 处。R252 把 Attribute / 计算型上界纳入判定面后为 117 处
#: （新增 7 处均为条目数上限、错误摘要、告警文本等非模型输入）。
#:
#: 纪律不变：这些截断丢的是「文件名 / 错误摘要 / 条目个数 / 解析头部」等非模型
#: 输入内容，但**新增**仍需审视 —— 确需新增时必须同时写明理由并更新本常量
#: （数量变化会让 L2 棘轮报错）。
NON_MODEL_FACING_BASELINE = 117


@pytest.fixture(scope="module")
def scan_result():
    scanner = _load_scanner()
    return scanner, scanner.scan_tree(APP, 200)


class TestScannerTool:
    def test_scanner_is_committed_in_repo(self):
        assert SCANNER.exists(), f"扫描器未入库：{SCANNER}"
        assert "tools" in {p.name for p in REPO.iterdir() if p.is_dir()}

    def test_scanner_reports_both_layers(self, scan_result):
        scanner, result = scan_result
        assert result.files_scanned > 100, "扫描范围明显不对（应覆盖 backend/app 全量）"
        assert result.total > 0
        assert len(result.zero_ledger) >= len(result.model_facing_zero_ledger)

    def test_cli_exit_code_contract(self, scan_result):
        """CLI：无模型可见零留痕裸切 → 退出码 0；否则 1（供 CI 使用）。"""
        scanner, _result = scan_result
        assert scanner.main(["--root", str(APP)]) in (0, 1)

    def test_cli_is_green_when_registry_complete(self, scan_result):
        """CLI 必须真的读登记表比对，而不是恒返回 0：登记完整时退出码为 0。"""
        scanner, _result = scan_result
        assert scanner.main(["--root", str(APP), "--quiet"]) == 0


class TestScanAlgorithmIsVerifiable:
    """扫描算法自检：往真实源码的**内存副本**里注入代码，验证判定链真的在工作。"""

    INJECTED = '''

def build_prompt_context(raw: str) -> str:
    """自检用注入函数（只在内存副本里存在，不落盘）。"""
    return raw[:4096]
'''

    def test_detector_flags_injected_bare_slice(self):
        """注入一处未登记的模型可见裸切 → 扫描器必须报出且判为未登记。"""
        scanner = _load_scanner()
        source = (APP / "services" / "content_utils.py").read_text(encoding="utf-8")
        result = scanner.scan_sources({"services/content_utils.py": source + self.INJECTED}, 200)
        injected = [h for h in result.model_facing_zero_ledger if h.scope == "build_prompt_context"]
        assert injected, "扫描器未报出注入的模型可见裸切（检测失效）"
        assert injected[0].code == "build_prompt_context: raw[:4096]"
        assert _unregistered(result, MODEL_FACING_REGISTRY), "注入的裸切未被判为未登记"

    def test_detector_accepts_ledgered_variant(self):
        """同一处切片改走裁剪原语（实参内 / 函数内委托）→ 必须判为已留痕。"""
        scanner = _load_scanner()
        source = (APP / "services" / "content_utils.py").read_text(encoding="utf-8")
        ledgered = '''

def build_prompt_context(raw: str) -> str:
    """自检用注入函数：同一处切片改走裁剪原语。"""
    from app.services.prompt_material_guard import clip_text_notice

    return clip_text_notice(raw[:4096], 4096, "上下文")
'''
        result = scanner.scan_sources({"services/content_utils.py": source + ledgered}, 200)
        hits = [h for h in result.hits if h.scope == "build_prompt_context"]
        assert hits, "扫描器未看到注入的切片（检测失效）"
        assert all(h.ledgered for h in hits), "走裁剪原语的切片被误判为零留痕"
        assert not [h for h in result.model_facing_zero_ledger if h.scope == "build_prompt_context"]

    def test_dropping_a_registry_entry_turns_ratchet_red(self, scan_result):
        """变异验证：去掉任一条登记项，L1 棘轮必须转红（登记表与扫描面不得脱节）。"""
        scanner, result = scan_result
        assert not _unregistered(result, MODEL_FACING_REGISTRY), "真实基线应当是绿的（先修基线再谈变异）"
        victim = sorted(MODEL_FACING_REGISTRY)[0]
        reduced = {k: v for k, v in MODEL_FACING_REGISTRY.items() if k != victim}
        offenders = _unregistered(result, reduced)
        assert offenders, "去掉一条登记项后棘轮仍绿 → 登记表与扫描结果脱节"
        assert any(victim[1] in item for item in offenders), f"被删条目未出现在违规列表：{victim}"

    def test_zombie_detection_turns_ratchet_red(self, scan_result):
        """变异验证：给登记表塞一条不存在的条目，僵尸判定必须转红。"""
        scanner, result = scan_result
        assert not scanner.zombies(result, MODEL_FACING_REGISTRY)
        stale = dict(MODEL_FACING_REGISTRY)
        stale[("services/content_utils.py", "not_a_real_slice: x[:4096]")] = "自检用假条目"
        assert scanner.zombies(result, stale), "僵尸条目未被检出"


class TestModelFacingRatchet:
    def test_no_unregistered_model_facing_bare_slice(self, scan_result):
        """L1：模型可见路径的零留痕裸切必须逐条登记。"""
        scanner, result = scan_result
        offenders = _unregistered(result, MODEL_FACING_REGISTRY)
        assert not offenders, "以下模型可见裸切未登记（新增截断必须先写理由）：\n" + "\n".join(offenders)

    def test_registry_has_no_zombie_entries(self, scan_result):
        """L1 反向：登记条目若已不存在 → 必须删除（白名单不许悄悄长回来）。"""
        scanner, result = scan_result
        zombies = sorted(f"{p} :: {c}" for (p, c) in scanner.zombies(result, MODEL_FACING_REGISTRY))
        assert not zombies, "登记表存在僵尸条目（对应代码已修掉或已改写，须删除）：\n" + "\n".join(zombies)

    def test_registry_entries_have_reasons(self):
        """每条登记都必须写明理由（空理由等于没登记）。"""
        for key, reason in MODEL_FACING_REGISTRY.items():
            assert reason and len(reason.strip()) >= 8, f"{key} 缺少理由"

    def test_non_model_facing_count_does_not_grow(self, scan_result):
        """L2：非模型可见零留痕裸切数量不得增长（新增静默截断要有人点头）。"""
        scanner, result = scan_result
        non_model = len(result.zero_ledger) - len(result.model_facing_zero_ledger)
        assert non_model <= NON_MODEL_FACING_BASELINE, (
            f"非模型可见零留痕裸切增至 {non_model} 处（基线 {NON_MODEL_FACING_BASELINE}）："
            "新增截断必须审视并登记理由"
        )

    def test_total_zero_ledger_does_not_grow(self, scan_result):
        """L2 总量：零留痕裸切总数不得增长（防止把模型可见的挪进非模型类）。"""
        scanner, result = scan_result
        total = len(result.zero_ledger)
        assert total <= NON_MODEL_FACING_BASELINE + len(
            MODEL_FACING_REGISTRY
        ), f"零留痕裸切总数增至 {total} 处（基线 {NON_MODEL_FACING_BASELINE + len(MODEL_FACING_REGISTRY)}）"


class TestKnownFixesAreRegisteredAsLedgered:
    """本轮修掉的三处「模型可见静默截断」必须被扫描器判定为已受控。"""

    def test_outline_context_truncation_is_ledgered(self, scan_result):
        scanner, result = scan_result
        hits = [h for h in result.hits if h.path.endswith("_sse_outline_review.py") and "text[:limit]" in h.code]
        assert hits, "未找到上下文截断切片（代码形态变化，需同步棘轮）"
        assert all(h.ledgered for h in hits), "上下文截断仍被判为零留痕（记账接线丢失）"

    def test_review_autofix_context_is_marked(self):
        """审核回显上下文的截断标记必须落在源码里。

        ⚠️ 该处是 ``content[start:end]``（**非**纯 ``x[:N]`` 切片），本就
        不在扫描器的判定面内（扫描器只认纯上界切片）→ 只能源码断言。
        """
        src = (APP / "services" / "review_autofix.py").read_text(encoding="utf-8")
        assert "上下文已截断" in src, "审核回显上下文缺少模型可见截断标记"

    def test_chart_title_is_ledgered(self, scan_result):
        scanner, result = scan_result
        hits = [h for h in result.hits if h.path.endswith("content_blocks.py") and "_clean_chart_title" not in h.code]
        hits = [h for h in hits if "[:limit]" in h.code]
        assert not hits or all(h.ledgered for h in hits), "图题清洗仍判为零留痕"
