// ✅ R253（2026-12-15）：目录模板实例化前后端契约类型。
//    与 backend/app/services/outline_instance.py::instantiate_for_scheme 及
//    routers/schemes.py::instantiate_scheme_outline 的响应形状保持一致。

/** 节点事实填充状态（后端 stats 的五个分桶）。 */
export type OutlineFactStatus = "resolved" | "partial" | "missing" | "no_dependency" | string;

/** 命中的已确认事实（值 + 来源引用 + 事实 id）。 */
export interface OutlineFactValue {
  value: string;
  source_ref: string;
  fact_id: string;
}

/** 实例化后的目录节点（元数据随节点返回，不落库）。 */
export interface OutlineInstanceNode {
  title: string;
  content_type?: string;
  fact_deps?: string[];
  fact_values?: Record<string, OutlineFactValue>;
  fact_source_ref?: string;
  fact_status?: OutlineFactStatus;
  /** 未命中的事实依赖（fact_status=partial/missing 时存在） */
  missing_fact_deps?: string[];
  children?: OutlineInstanceNode[];
}

/** 覆盖率统计：nodes 为节点总数，其余四类互斥。 */
export interface OutlineInstanceStats {
  nodes: number;
  resolved: number;
  partial: number;
  missing: number;
  no_dependency: number;
}

/** dry_run=true：只返回不落库。 */
export interface OutlineInstancePreview {
  enabled: boolean;
  dry_run: true;
  template_key: string;
  /** 参与匹配的已确认事实条数 */
  facts_total: number;
  tree: OutlineInstanceNode[];
  stats: OutlineInstanceStats;
}

/** dry_run=false：已整表写入 sections（saved 形状由后端写入函数决定）。 */
export interface OutlineInstanceApply {
  enabled: boolean;
  dry_run: false;
  template_key: string;
  stats: OutlineInstanceStats;
  saved?: unknown;
}
