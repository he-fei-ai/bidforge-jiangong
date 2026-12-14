// ✅ R252（2026-12-15）：四项依据「输入覆盖台账」前后端契约类型。
//    与后端 backend/app/routers/sse_handlers.py::input_coverage_snapshot 的
//    响应形状保持一致（该端点只读、加法式，不涉及写库）。

/** 单个输入字段的可用性状态（后端 FieldEntry.status 值域）。 */
export type InputCoverageStatus =
  | "available"
  | "empty"
  | "not_success"
  | "filtered_unresolved"
  | "filtered_conflict"
  | "filtered_stale"
  | "filtered_simulated";

/** 一个可注入下游的输入字段（差集分析的原子单位）。 */
export interface InputCoverageEntry {
  /** 数据来源（解析提取 / 全局事实 / 方案名称施工内容 / 编制要求 / …） */
  source: string;
  /** 数据源内唯一键 */
  key: string;
  /** 人类可读名（提示词中应出现的锚点文本） */
  label: string;
  /** 源内容字符量（0 = 无有效内容） */
  chars: number;
  status: InputCoverageStatus | string;
  note: string;
}

/** 按来源聚合的覆盖统计。 */
export interface InputCoverageSourceStat {
  total: number;
  available: number;
}

export interface InputCoverageResponse {
  scheme_id: string;
  /** 方案名称解析出的施工内容片段 */
  construction_scope: { items: string[] };
  entries: InputCoverageEntry[];
  /** 查询异常被降级跳过的数据源（非空时台账可能不完整） */
  degraded: string[];
  summary: {
    total: number;
    available: number;
    by_source: Record<string, InputCoverageSourceStat>;
  };
}
