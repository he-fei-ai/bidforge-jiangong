// ✅ R254（2026-12-15）：omp Agent 挂起任务（人工介入）前后端契约类型。
//    与 backend/app/services/ai/agent_engine/gateway.py::_persist 落盘记录、
//    routers/omp_agent.py 的三个 paused 端点保持一致。

/** 挂起现场里的任务快照（AgentTask 的可序列化视图）。 */
export interface OmpAgentTaskSnapshot {
  task_id?: string;
  task_type?: string;
  scheme_id?: string;
  instruction?: string;
  prompt?: string;
  output_file?: string;
  workspace?: string;
  context_chars?: number;
  context_limit?: number;
  timeout?: number;
  metadata?: Record<string, unknown>;
}

/** 执行器回包（挂起时 status=paused、paused=true）。 */
export interface OmpAgentResult {
  ok: boolean;
  task_id: string;
  task_type: string;
  engine: string;
  requested_engine: string;
  status: string;
  paused: boolean;
  attempts: number;
  errors: string[];
  reason: string;
  manual_review: string;
  scene_preserved: boolean;
  meta: Record<string, unknown>;
}

/** 一条挂起记录（GET /omp/agent/paused 的 items 元素，也是单任务详情响应）。 */
export interface OmpPausedRecord {
  task_id: string;
  /** epoch 秒 */
  paused_at: number;
  engine: string;
  task: OmpAgentTaskSnapshot;
  result: OmpAgentResult;
  resume_url: string;
}

export interface OmpPausedListResponse {
  items: OmpPausedRecord[];
}

/** 人工介入恢复的回包：AgentResult + 引擎标注（加法式字段）。 */
export interface OmpAgentResumeResult extends OmpAgentResult {
  engine_used?: string;
  degraded?: boolean;
  engine_reason?: string;
}
