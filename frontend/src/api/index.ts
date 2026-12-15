import axios from "axios";
import type { AxiosResponse } from "axios";

// ✅ D7（2026-09-23）：文本模型配置模块的显式类型契约（替代此前的 any）
import type {
  AIActiveEnvResponse,
  AIAuditCleanupResponse,
  AIAuditLogsResponse,
  AIConfigAuditLogsResponse,
  AIConfigClearKeyResponse,
  AIConfigDeleteResponse,
  AIConfigExport,
  AIConfigExportItem,
  AIConfigImportDryRunResponse,
  AIConfigImportResponse,
  AIConfigListResponse,
  AIConfigPayload,
  AIConfigPrecheckResponse,
  AIConfigRollbackResponse,
  AIConfigsHealthResponse,
  AIConfigSaveResponse,
  AIConfigSceneRouteExport,
  AIConfigTestRequest,
  AIConfigTestResponse,
  AIConfigToggleResponse,
  AIFallbackChainResponse,
  AIFetchModelsResponse,
  AIHealth,
  AIModelsResponse,
  AIPrecheckAllResponse,
  AIRuntimeResponse,
  AISceneRouteUpdateResponse,
  AISceneRoutesResponse,
  AISetDisabledProvidersResponse,
  AISetEnvResponse,
  AIUsageStats,
  AIKeyRotationRequest,
  AIKeyRotationResponse,
} from "../types/aiConfig";
import type {
  PromptAuditLogsResponse,
  PromptListResponse,
  PromptMutationResponse,
  PromptRollbackResponse,
} from "../types/prompt";
// ✅ 2026-10-06：全局事实模块的前后端契约类型（替代此处的 any）
import type {
  FactAdjustResponse,
  FactCategoriesResponse,
  FactCategoryMap,
  FactChaptersResponse,
  FactCrossConflict,
  FactDangerResponse,
  FactDocCategoryOptionsResponse,
  FactDocCategoryUpdateResponse,
  FactDocDeleteResponse,
  FactDocPreviewResponse,
  FactDocsListResponse,
  FactCreateResponse,
  FactDeleteResponse,
  FactListResponse,
  FactParseAllResponse,
  FactParseDocResponse,
  FactResolveResponse,
  FactRetryFailedResponse,
  FactUploadDocsResponse,
} from "../types/facts";
// ✅ any 清理专项（2026-11-02）：错误体 / SSE 事件 / 写路径载荷契约
import type {
  ApiErrorBody,
  AuthBlockedError,
  ComplianceCheckPayload,
  ComplianceExpertReviewPayload,
  ConsistencyRepairPayload,
  ConsistencyScanPayload,
  ExportFormatConfig,
  FactGroupUpsertPayload,
  FastAPIValidationErrorItem,
  JsonPayload,
  OutlineApplyAndSavePayload,
  OutlineBatchReviewPayload,
  OutlineNewVersionPayload,
  OutlineRestoreVersionPayload,
  OutlineReviewPayload,
  SseEvent,
  SseSoftStopMarker,
} from "../types/api";
import type { OutlineSavePayload, GenerateOutlineOmpPayload, FeatureFlags } from "../types/api";
// ✅ R252（2026-12-15）：四项依据输入台账（GET /sse/input-coverage/{scheme_id}）
import type { InputCoverageResponse } from "../types/inputCoverage";
// ✅ R253（2026-12-15）：目录模板实例化（POST .../outline/instantiate?dry_run=）
import type { OutlineInstanceApply, OutlineInstancePreview } from "../types/outlineInstance";
// ✅ R254（2026-12-15）：omp 挂起任务（人工介入看板）
import type {
  OmpAgentResumeResult,
  OmpPausedListResponse,
  OmpPausedRecord,
} from "../types/ompAgent";
// ✅ R179 Phase H（2026-11-07）：文种标签 / 缺陷账本 / 可复核底稿的前后端契约类型
import type { GenreResponse } from "../types/genre";
import type {
  DefectDecision,
  DefectDiff,
  DefectItem,
  DefectListResponse,
  DefectSummary,
  DefectSyncResult,
} from "../types/defect";
// ✅ R238（2026-11-13）：图像模型配置契约类型（imageApi / 消费端组件共用）
import type {
  ImageAuditResponse,
  ImageConfigResponse,
  ImageConfigSavePayload,
  ImageModelConfig,
  ImageModelListResponse,
  ImageModelMutationResponse,
  ImageModelSavePayload,
  ImageSceneRoutesResponse,
  ImageTestResult,
} from "../types/imageConfig";

/**
 * ✅ R14 修复（2026-09-22）：全局 401 短路保护。
 *
 * 背景：当后端启用 API_AUTH_TOKEN 而前端未携带/凭据错误时，所有请求都会返回 401。
 * 各业务组件仍按原逻辑继续轮询（Layout 的 projectsApi.list 加载、
 * useSchemeLiveTask 的 3s 轮询、TaskStatusBar 的多轮询），
 * 后端日志里会出现大量「拒绝未授权请求」告警（logs/backend.log 曾见 120 次连续同一签名）。
 *
 * 做法：interceptor 收到 401 时置 authGuard.blocked=true；
 * 后续每个请求先检查该标志，若已短路则**直接不发请求**，返回一个已标记
 * isAuthBlocked=true 的 Promise，让各业务 catch 能识别并停止轮询。
 * 用户切换凭据后调用 `clearAuthShortCircuit()` 重置。
 */
export const authGuard = {
  blocked: false,
  reason: "",
};
export function clearAuthShortCircuit(): void {
  authGuard.blocked = false;
  authGuard.reason = "";
}

/**
 * 全局 axios 超时（60s）。
 *
 * 本地开发环境下，后端 uvicorn --reload 热重载、SQLite 首次连接、
 * 或短时间内大量并发请求排队时，可能出现 30s 内无响应的情况。
 * 此前默认 30s 会导致页面加载时偶发 "timeout of 30000ms exceeded"（2026-09-25 观察到）。
 * 提至 60s 作为宽容兜底；对明确需要更短或更长的端点，在各 API 定义处单独覆盖。
 *
 * ✅ 导出为常量：未单独覆盖 timeout 的端点（如 docPipelineApi.status、
 *    updateDocumentCategory）超时后，前端文案要显示「超时（N 秒）」，
 *    秒数必须取自这里，不能在调用方各自写死。
 */
export const API_GLOBAL_TIMEOUT_MS = 60000;

/**
 * ✅ 阶段 2 旁路：omp 目录生成的请求超时（6 分钟）。
 *
 * 后端 `omp_task_timeout` 默认 300s，且 omp 内部还有重试 —— 若沿用全局 60s，
 * 前端会先超时报「timeout of 60000ms exceeded」，**而后端仍在跑并最终整表写入
 * sections**；用户以为失败而重试，即触发重复生成 / 覆盖。故此处必须显著大于
 * 后端单任务预算，且超时文案要提示「后端可能仍在生成，勿重复点击」。
 */
export const OMP_OUTLINE_TIMEOUT_MS = 360000;

const api = axios.create({
  baseURL: "/api/v1",
  timeout: API_GLOBAL_TIMEOUT_MS,
});

/**
 * 文档预览请求超时（60s）。
 *
 * 单列常量而非继承全局 timeout 的原因：控制台空态文案要显示「超时（N 秒）」，
 * 文案与请求配置必须同源。若继续隐式继承全局值，一旦有人调整全局 timeout，
 * 文案就会说假话，且没有任何用例会变红。
 */
export const PREVIEW_TIMEOUT_MS = 60000;

/**
 * 带重试的只读请求包装器。
 *
 * 适用场景：启动时元数据加载（如 /bid-analysis/items），这类 GET 请求幂等、
 * 无副作用，偶发超时后自动重试 1-2 次即可大幅降低"页面首屏加载失败"的概率。
 *
 * @param fn  实际请求函数（通常是 axios 实例上的 get）
 * @param opts 可选参数：retries（重试次数，默认 2）、backoff（首次退避 ms，默认 500）
 */
async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { retries?: number; backoff?: number } = {},
): Promise<T> {
  const { retries = 2, backoff = 500 } = opts;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e: unknown) {
      lastErr = e;
      // 只有网络错误 / 超时才重试；401（authGuard）、4xx（参数错误）等确定性错误直接抛出
      // 结构化窄断言：仅读取 axios 错误对象上真实存在的 code / response.status
      const err = e as { code?: string; response?: { status?: number } };
      const isRetryable =
        err?.code === "ECONNABORTED" || // axios timeout
        err?.code === "ERR_CANCELED" ||
        err?.response?.status === undefined || // 无响应 = 网络层问题
        err?.response?.status >= 500; // 5xx 服务端临时错误
      if (!isRetryable || attempt === retries) break;
      // 退避：500ms → 1000ms → 2000ms
      const delay = backoff * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

// ✅ 可选 API Token（后端 API_AUTH_TOKEN 非空时启用；为空则完全不发送该头，行为不变）
//    取值优先构建期注入 VITE_API_TOKEN，其次 localStorage.api_token（便于内网部署临时开启）。
function getApiToken(): string {
  try {
    // import.meta.env 由 vite/client 类型提供（src/vite-env.d.ts），无需 any 断言
    const env = import.meta.env?.VITE_API_TOKEN;
    if (typeof env === "string" && env) return env;
  } catch {
    // import.meta 不可用时忽略
  }
  try {
    return localStorage.getItem("api_token") || "";
  } catch {
    return "";
  }
}

function authHeaders(): Record<string, string> {
  const t = getApiToken();
  return t ? { "X-API-Key": t } : {};
}

// ✅ R179（2026-11-05 · 管理面鉴权）：`/admin/*` 使用独立凭据 ADMIN_API_TOKEN。
//    本地默认（回环来源）无需该头，行为与改造前完全一致；仅当后端配置了
//    ADMIN_API_TOKEN 且从前端远程访问时才需要注入。取值优先构建期
//    VITE_ADMIN_TOKEN，其次 localStorage.admin_token（与 api_token 同型）。
//    刻意只注入到管理面请求，不随全站请求外发，缩小凭据暴露面。
function getAdminToken(): string {
  try {
    const env = import.meta.env?.VITE_ADMIN_TOKEN;
    if (typeof env === "string" && env) return env;
  } catch {
    // import.meta 不可用时忽略
  }
  try {
    return localStorage.getItem("admin_token") || "";
  } catch {
    return "";
  }
}

function adminHeaders(): Record<string, string> {
  const t = getAdminToken();
  return t ? { "X-Admin-Token": t } : {};
}

api.interceptors.request.use((config) => {
  // ✅ R14 修复（2026-09-22）：401 短路 —— 一旦后端返回过 401，
  //    除非用户显式 clearAuthShortCircuit()，否则后续请求**不再发出**，
  //    从源头切断"120 次连续拒绝未授权请求"的日志噪音与无效网络开销。
  if (authGuard.blocked) {
    // Object.assign 保留原运行期行为（Error 实例上附加 name/isAuthBlocked/status）
    const err = Object.assign(new Error(authGuard.reason || "未授权访问，请检查 API Token"), {
      name: "AuthBlockedError",
      isAuthBlocked: true,
      status: 401,
    }) as AuthBlockedError;
    return Promise.reject(err);
  }
  const h = authHeaders();
  for (const key of Object.keys(h)) {
    // 不覆盖调用方显式设置的同名头
    if (config.headers?.[key] === undefined) {
      config.headers[key] = h[key];
    }
  }
  return config;
});

// ✅ 统一错误提示：响应拦截器把后端 detail 附加到 error.message，
// 各页面 catch 里直接 msg.error(e.message) 即可显示可读信息
api.interceptors.response.use(
  (resp) => resp,
  async (error) => {
    // AbortController 主动取消（组件卸载 / 停止按钮）：静默，不弹错误提示
    // axios 内部 abort 后浏览器会抛 net::ERR_ABORTED，我们只把它标记为 AbortError
    if (error?.code === "ERR_CANCELED" || error?.name === "AbortError") {
      error.name = "AbortError";
      return Promise.reject(error);
    }
    // 响应体形状不可控（对象 / Blob / 空），统一按 unknown 收窄后消费
    let data: unknown = error?.response?.data;
    // ✅ R14 修复（2026-09-22）：401 后置 authGuard.blocked，
    //    后续所有请求由请求拦截器短路，避免持续轮询产生日志噪音。
    if (error?.response?.status === 401) {
      const errBody = (typeof data === "object" && data !== null ? data : undefined) as
        ApiErrorBody | undefined;
      authGuard.blocked = true;
      // 后端契约下 detail/message 为字符串；非字符串形态的历史行为原样保留（编译期断言）
      authGuard.reason = (errBody?.detail ||
        errBody?.message ||
        "未授权访问，请检查 API Token") as string;
      Object.assign(error, { isAuthBlocked: true });
    }
    // ✅ 修复：导出接口用 responseType:"blob"，失败时后端返回的 JSON 错误体
    // 会被 axios 包成 Blob，此时 data.detail 恒为 undefined，用户只能看到
    // "Request failed with status code 500"（例如 PDF 转换工具缺失的真实原因被吞掉）。
    // 这里把 Blob 解包成文本再尝试 JSON 解析。
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      try {
        const text = await data.text();
        try {
          data = JSON.parse(text);
        } catch {
          data = { detail: text };
        }
      } catch {
        data = undefined;
      }
    }
    const body = (typeof data === "object" && data !== null ? data : undefined) as
      ApiErrorBody | undefined;
    const rawDetail = body?.detail ?? body?.message;
    // ✅ R55 F5（2026-10-08）：FastAPI 422 校验失败的 detail 是**数组**形
    //    （[{loc, msg, type}, ...]），旧实现只认字符串 → 数组整个被丢弃，
    //    用户看到 axios 默认的 "Request failed with status code 422"，
    //    缺哪个参数全在响应体里却看不到（SSE 侧 describeSseHttpError 早已
    //    处理同一形态，REST 侧是最后一处漏网）。判据与 SSE 侧共用
    //    detailArrayToText 单一出口，不再另写一份。
    const detail = Array.isArray(rawDetail) ? detailArrayToText(rawDetail) : rawDetail;
    if (detail && typeof detail === "string") {
      error.message = detail;
    }
    return Promise.reject(error);
  },
);

// 项目
export const projectsApi = {
  list: (params?: Record<string, string>) => api.get("/projects", { params }),
  get: (id: string) => api.get(`/projects/${id}`),
  create: (data: JsonPayload) => api.post("/projects", data),
  update: (id: string, data: JsonPayload) => api.patch(`/projects/${id}`, data),
  delete: (id: string) => api.delete(`/projects/${id}`),
};

// 方案
export const schemesApi = {
  list: (projectId: string) => api.get(`/projects/${projectId}/schemes`),
  get: (projectId: string, schemeId: string) =>
    api.get(`/projects/${projectId}/schemes/${schemeId}`),
  create: (projectId: string, data: JsonPayload) =>
    api.post(`/projects/${projectId}/schemes`, data),
  update: (projectId: string, schemeId: string, data: JsonPayload) =>
    api.patch(`/projects/${projectId}/schemes/${schemeId}`, data),
  delete: (projectId: string, schemeId: string) =>
    api.delete(`/projects/${projectId}/schemes/${schemeId}`),
  duplicate: (projectId: string, schemeId: string) =>
    api.post(`/projects/${projectId}/schemes/${schemeId}/duplicate`),
  archive: (projectId: string, schemeId: string) =>
    api.post(`/projects/${projectId}/schemes/${schemeId}/archive`),
};

// 章节
export const sectionsApi = {
  list: (schemeId: string, params?: { include_content?: boolean }) =>
    api.get(`/schemes/${schemeId}/sections`, { params }),
  create: (schemeId: string, data: JsonPayload) => api.post(`/schemes/${schemeId}/sections`, data),
  update: (schemeId: string, sectionId: string, data: JsonPayload) =>
    api.patch(`/schemes/${schemeId}/sections/${sectionId}`, data),
  delete: (schemeId: string, sectionId: string) =>
    api.delete(`/schemes/${schemeId}/sections/${sectionId}`),
  saveOutline: (schemeId: string, data: OutlineSavePayload) =>
    api.post(`/schemes/${schemeId}/sections/save-outline`, data),
  reorder: (schemeId: string, data: JsonPayload) =>
    api.post(`/schemes/${schemeId}/sections/reorder`, data),
  exportTree: (schemeId: string) => api.get(`/schemes/${schemeId}/sections/export-tree`),
  /** 正文质量审计（交付前自检）：口语化/AI 腔残留 + 引用已废止标准 */
  quality: (schemeId: string, options?: { signal?: AbortSignal }) =>
    api.get(`/schemes/${schemeId}/sections/quality`, options ? { signal: options.signal } : undefined),
  /** 字数压缩（对齐 OpenBidKit 的 shrink）：超字数章节 AI 局部 replace/delete 压缩 */
  shrink: (schemeId: string, sectionId: string) =>
    api.post(`/schemes/${schemeId}/sections/${sectionId}/shrink`, null, { timeout: 600000 }),
  /** 重置正文：清空目录树中所有章节已生成正文（目录结构保留，不可恢复） */
  resetContent: (schemeId: string) => api.post(`/schemes/${schemeId}/sections/reset-content`),
  /** 目录 AI 自然语言调整：**不落库**，返回待确认新树 + 变更总结，确认后仍走 saveOutline */
  adjustOutline: (schemeId: string, instruction: string) =>
    api.post(`/schemes/${schemeId}/sections/adjust-outline`, { instruction }),
  // ✅ 编号一致性（R174 · 2026-11-03 界面接线）：4 个方法（校验 / 修复 /
  //    版本列表 / 回滚）于 2026-10-04 封装，但此前生产代码零调用、本注释曾
  //    失真声称「已接线」（审计 R173 · D1/F1）。现真实接线：工作台
  //    「审核与预检」Tab 的 NumberingConsistencyPanel 消费全部 4 个方法 ——
  //    用户可在导出前发现并修复「落库正文子标题编号与当前目录编号漂移」。
  numberingConsistency: (schemeId: string) =>
    api.get(`/schemes/${schemeId}/sections/numbering-consistency`),
  repairNumbering: (schemeId: string) =>
    api.post(`/schemes/${schemeId}/sections/numbering-consistency/repair`),
  numberingVersions: (schemeId: string, limit = 20) =>
    api.get(`/schemes/${schemeId}/sections/numbering-consistency/versions`, { params: { limit } }),
  rollbackNumbering: (schemeId: string, snapshotId: string) =>
    api.post(`/schemes/${schemeId}/sections/numbering-consistency/rollback/${snapshotId}`),
  /** F-CONTENT-STANDARD(2026-09-26)：单个章节最近一次生成标准校验报告 */
  report: (schemeId: string, sectionId: string) =>
    api.get(`/schemes/${schemeId}/sections/report/${sectionId}`),
  /** F-CONTENT-STANDARD(2026-09-26)：方案所有章节生成标准校验汇总 */
  reportSummary: (schemeId: string) => api.get(`/schemes/${schemeId}/sections/report-summary`),
  // ✅ R179 N1（2026-11-05）：目录版本（复用 scheme_snapshots，保留最近 5 条）。
  //    回退后端强制失效导出缓存 + 一致性扫描缓存并重挂图表（前端无需额外动作）。
  outlineVersions: (schemeId: string, limit = 5) =>
    api.get(`/schemes/${schemeId}/sections/outline-versions`, { params: { limit } }),
  restoreOutlineVersion: (schemeId: string, snapshotId: string) =>
    api.post(`/schemes/${schemeId}/sections/outline-versions/${snapshotId}/restore`),
  /** ✅ 阶段 2 旁路：用 omp 文件工作区 Agent 生成目录并整表写入（受 omp_task_enabled 控制）。
   *  普通同步 POST，不走 SSE；brief 缺省由后端从方案名/类型/专业派生。 */
  generateOutlineOmp: (schemeId: string, body?: GenerateOutlineOmpPayload) =>
    api.post(`/schemes/${schemeId}/sections/generate-outline-omp`, body ?? {}, {
      timeout: OMP_OUTLINE_TIMEOUT_MS,
    }),
};

// ✅ R179 M1（2026-11-05）：评分项 → 目录覆盖校验（三条接口，全部为新增）。
//    覆盖率报告不缓存，每次调用实时计算；抽取结果由后端落库快照。
export const scoringApi = {
  /** 触发评分项抽取（v1 全自动扫候选页块；doc_ids 仅做类型校验） */
  /** ✅ R208：300s 长任务补可选 signal（旧调用只传一参，行为逐字不变）。 */
  extract: (
    projectId: string,
    data?: { doc_ids?: string[]; force?: boolean },
    signal?: AbortSignal,
  ) =>
    api.post<import("../types/scoring").ScoringExtractResponse>(
      `/projects/${projectId}/scoring-items/extract`,
      data || {},
      { timeout: 300000, signal },
    ),
  /** 列出评分项 + 最近一次抽取运行状态 */
  listItems: (projectId: string) =>
    api.get<import("../types/scoring").ScoringItemsListResponse>(
      `/projects/${projectId}/scoring-items`,
    ),
  /** 计算并返回方案目录覆盖率报告（不缓存） */
  coverage: (schemeId: string) =>
    api.get<import("../types/scoring").ScoringCoverageResponse>(
      `/schemes/${schemeId}/scoring-coverage`,
    ),
};

// 目录库
export const outlineLibraryApi = {
  list: (params?: Record<string, string>) => api.get("/outline-library", { params }),
  get: (id: string) => api.get(`/outline-library/${id}`),
  create: (data: JsonPayload) => api.post("/outline-library", data),
  update: (id: string, data: JsonPayload) => api.patch(`/outline-library/${id}`, data),
  delete: (id: string) => api.delete(`/outline-library/${id}`),
  review: (id: string, data: OutlineReviewPayload) =>
    api.post(`/outline-library/${id}/review`, data),
  newVersion: (id: string, data: OutlineNewVersionPayload) =>
    api.post(`/outline-library/${id}/new-version`, data),
  // ✅ 已移除废弃的 apply（旧链路只取 JSON 不落库、却累加引用计数，易产生幽灵请求）；
  //    套用目录库统一走 applyAndSave（一步写库）。
  // 一步完成：目录库 → 方案 sections（后端复用 _save_outline_to_db 写入 sections）
  applyAndSave: (id: string, data: OutlineApplyAndSavePayload) =>
    api.post(`/outline-library/${id}/apply-and-save`, data),
  // ---- 增强：统计 / 筛选项 / 标准模板 ----
  stats: () => api.get("/outline-library/stats"),
  filters: () => api.get("/outline-library/filters"),
  templates: () => api.get("/outline-library/templates"),
  template: (key: string) => api.get(`/outline-library/templates/${key}`),
  // ---- 增强：复制 / 版本回滚 / 批量审核 / 导出 ----
  duplicate: (id: string, data?: JsonPayload) =>
    api.post(`/outline-library/${id}/duplicate`, data || {}),
  /** 把方案当前目录树反向沉淀为目录库 */
  fromScheme: (data: JsonPayload) => api.post("/outline-library/from-scheme", data),
  restoreVersion: (id: string, data: OutlineRestoreVersionPayload) =>
    api.post(`/outline-library/${id}/restore-version`, data),
  batchReview: (data: OutlineBatchReviewPayload) => api.post("/outline-library/batch-review", data),
  export: (id: string, format: string = "text") =>
    api.get(`/outline-library/${id}/export`, { params: { format } }),
};

// ✅ R253（2026-12-15）：目录模板实例化（R179 Phase B，受 outline_instantiate_enabled
//    控制，默认关闭 → 后端 404「目录模板实例化功能未启用」）。
//    dry_run 走 query：true 只预览不落库，false 整表重建 sections。
export const outlineInstanceApi = {
  preview: (projectId: string, schemeId: string, signal?: AbortSignal) =>
    api.post<OutlineInstancePreview>(
      `/projects/${projectId}/schemes/${schemeId}/outline/instantiate`,
      null,
      { params: { dry_run: true }, timeout: 120000, signal },
    ),
  apply: (projectId: string, schemeId: string) =>
    api.post<OutlineInstanceApply>(
      `/projects/${projectId}/schemes/${schemeId}/outline/instantiate`,
      null,
      { params: { dry_run: false }, timeout: 120000 },
    ),
};

// ✅ R254（2026-12-15）：omp 挂起任务（人工介入）。
//    列表/详情为只读；resume 重跑整条 omp 主路径 + 降级链，耗时与目录生成同量级，
//    故复用 OMP_OUTLINE_TIMEOUT_MS（6 分钟），避免全局 60s 先超时而后端仍在执行。
export const ompAgentApi = {
  listPaused: (signal?: AbortSignal) =>
    api.get<OmpPausedListResponse>("/omp/agent/paused", { signal }),
  getPaused: (taskId: string) =>
    api.get<OmpPausedRecord>(`/omp/agent/paused/${encodeURIComponent(taskId)}`),
  resume: (taskId: string, body?: { instruction?: string }) =>
    api.post<OmpAgentResumeResult>(
      `/omp/agent/paused/${encodeURIComponent(taskId)}/resume`,
      body ?? {},
      { timeout: OMP_OUTLINE_TIMEOUT_MS },
    ),
};

// 上传目录识别
export const uploadOutlineApi = {
  parse: (
    file: File,
    params?: { scheme_name?: string; reorganize?: boolean; project_id?: string },
  ) => {
    const form = new FormData();
    form.append("file", file);
    const qs: string[] = [];
    if (params?.scheme_name) qs.push(`scheme_name=${encodeURIComponent(params.scheme_name)}`);
    // ✅ BUG 修复：旧实现只在 `reorganize === false` 时才拼这个参数 ——
    //    传 true 时被整条丢弃、落到后端默认值 false，于是「整理为标准结构」
    //    这个能力（后端已实现 + 有单测）在真实前端链路上**永不生效**。
    //    现按「是否显式传入」透传，true/false 均如实发送。
    if (params?.reorganize !== undefined) qs.push(`reorganize=${params.reorganize}`);
    // ✅ 链路修复（2026-10-03）：透传 project_id 建立上传记录 ↔ 项目的归属链
    //    （后端据此落库，删项目时才能级联清理 uploaded_outlines）；
    //    仅在显式传入且非空时发送，目录库弹窗等无项目上下文入口行为不变。
    if (params?.project_id) qs.push(`project_id=${encodeURIComponent(params.project_id)}`);
    const url = "/upload-outline/parse" + (qs.length ? `?${qs.join("&")}` : "");
    return api.post(url, form, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 120000,
    });
  },
  // ✅ 契约清理（2026-09-20）：移除无人调用的 saveAsOutline（/upload-outline/{id}/save-as-outline）。
  //    该接口按"归一化标题匹配"保留正文，与工作台实际保存链路
  //    （识别→本地树→保存目录 → /sections/save-outline 按 id 匹配保留正文）语义并存冲突，
  //    前端从不调用（识别结果只替换本地树、由用户编辑后统一落库），属事实死契约。
  //    后端路由保留（有单测、可作程序化 API 使用），前端不再声明以免契约漂移。
  saveAsLibrary: (id: string, data: JsonPayload) =>
    api.post(`/upload-outline/${id}/save-as-library`, data),
};

// 全局事实（增强版：支持模拟值标记、矛盾检测、批量确认、缓存失效）
// ✅ 优化：移除 summary / uploadAndExtract / extractFromProject 三个重复方法
//   - list 已返回 stats（含 has_warnings 由前端计算），无需单独 summary 请求
//   - uploadFilesAndExtract 天然兼容单文件，无需单文件专用接口
//   - 「从项目资料提取」统一走 SSE /sse/generate-facts（带进度与断线重挂接）
// ✅ 2026-10-06：为**读路径**补上返回泛型（此前 23 个方法全是 AxiosResponse<any>，
//   整个特性在 TS 眼里是 any —— ClassificationPanel 读错字段名
//   ch.completeness / 后端 field_coverage 长期无法在编译期发现）。
//   ✅ any 清理专项（2026-11-02）：写路径 data 也已收紧 —— 有稳定形状的载荷
//   用 types/api.ts 的专用类型（FactGroupUpsertPayload / OutlineSavePayload / …），
//   字段随 UI 演进的宽松提交体统一用 JsonPayload（Record<string, unknown>）。
export const factsApi = {
  // ✅ 2026-10-06：真正使用后端分页。`limit=0`（不传）时后端返回全量，
  //   行为与引入前一致；传 limit/offset 时按分组分页。
  list: (
    schemeId: string,
    options?: {
      signal?: AbortSignal;
      limit?: number;
      offset?: number;
    },
  ) =>
    api.get<FactListResponse>("/global-facts", {
      params: {
        scheme_id: schemeId,
        // ✅ R189：`offset=0` 是合法的**首页**参数，真值判断会把它吞掉；
        //    虽然后端默认也是 0，但显式首屏请求与诊断/回放口径必须一致，
        //    且 `limit=0`（后端语义为不限量）不该被静默改成默认 20。
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        ...(options?.offset !== undefined ? { offset: options.offset } : {}),
      },
      signal: options?.signal,
    }),
  create: (data: FactGroupUpsertPayload, schemeId: string) =>
    // ✅ R210：补返回泛型 —— 后端同名同值幂等去重时**不写行**并回传
    //   `deduplicated`，前端据此区分「已新增」与「已存在，未重复新增」。
    api.post<FactCreateResponse>("/global-facts", data, { params: { scheme_id: schemeId } }),
  update: (id: string, data: FactGroupUpsertPayload, schemeId?: string) =>
    api.patch<FactResolveResponse>(`/global-facts/${id}`, data, {
      params: { scheme_id: schemeId || "" },
    }),
  resolve: (factId: string, schemeId?: string) =>
    api.patch<FactResolveResponse>(
      `/global-facts/${factId}/resolve`,
      {},
      { params: { scheme_id: schemeId || "" } },
    ),
  // 选择一个候选值解决矛盾（前端候选值列表「选此值」）
  resolveConflict: (factId: string, value: string, schemeId?: string) =>
    api.patch<FactResolveResponse>(
      `/global-facts/${factId}/resolve-conflict`,
      { value },
      { params: { scheme_id: schemeId || "" } },
    ),
  batchResolve: (schemeId: string, factIds?: string[]) =>
    api.post<FactResolveResponse>("/global-facts/batch-resolve", {
      scheme_id: schemeId,
      fact_ids: factIds,
    }),
  // ✅ R189（2026-11-08 · 调用链断裂补面）：后端 GET /global-facts/cross-conflicts
  //    （R175 BUG-04）早已把已落库的多来源冲突暴露出来，前端却从未封装 ——
  //    页面刷新后跨段矛盾横幅只能靠 SSE 内存态，一刷新即消失。
  crossConflicts: (schemeId: string, options?: { signal?: AbortSignal }) =>
    api.get<{ conflicts: FactCrossConflict[]; total: number }>("/global-facts/cross-conflicts", {
      params: { scheme_id: schemeId },
      signal: options?.signal,
    }),
  // ✅ G3（2026-10-04）：解除「来源已变化」过期标记。
  //    后端 `_mark_project_facts_stale` 是**项目级**批量打标的，一次资料重传
  //    就可能让上百条事实同时过期；而解除入口此前只有「改值」与「裁决矛盾」
  //    两条（都要求值必须先变），resolve / batch-resolve 对 stale 行还直接跳过 ——
  //    用户核对过但值未变时无任何出路。这两个端点表达「我已核对，值仍然有效」。
  ackStale: (factId: string, schemeId?: string, options?: { signal?: AbortSignal }) =>
    api.patch<FactResolveResponse>(
      `/global-facts/${factId}/ack-stale`,
      {},
      { params: { scheme_id: schemeId || "" }, signal: options?.signal },
    ),
  batchAckStale: (schemeId: string, factIds?: string[], options?: { signal?: AbortSignal }) =>
    api.post<FactResolveResponse>(
      "/global-facts/ack-stale",
      { scheme_id: schemeId, fact_ids: factIds },
      { signal: options?.signal },
    ),
  // ✅ T-05（2026-11-06）：立即重试失败/退避段（后端只清退避窗口，不改事实数据）
  retryFailed: (schemeId: string, chunkHashes?: string[], options?: { signal?: AbortSignal }) =>
    api.post<FactRetryFailedResponse>(
      "/global-facts/retry-failed",
      { scheme_id: schemeId, chunk_hashes: chunkHashes ?? [] },
      { signal: options?.signal },
    ),
  delete: (id: string, schemeId?: string) =>
    // ✅ R210：补返回泛型（后端 delete_fact 回 `{ok: true}`）
    api.delete<FactDeleteResponse>(`/global-facts/${id}`, { params: { scheme_id: schemeId || "" } }),
  // ✅ 一键清除全部已提取的项目信息（含增量提取进度重置，2026-09-17）
  clearAll: (schemeId: string) =>
    api.post<FactResolveResponse>(
      "/global-facts/clear",
      { scheme_id: schemeId },
      { timeout: 60000 },
    ),
  // ✅ 事实分类白名单（后端 CATEGORY_TITLES 单一事实源，消三侧口径债 2026-09-20）
  //    注意与 categoryOptions（文档分类 /documents/category-options）是两套不同分类
  categories: () => api.get<FactCategoriesResponse>("/global-facts/categories"),
  // ✅ 2026-10-06：九大章节标题 / 事实属性名 / 来源类型名的**唯一权威来源**
  //    （后端 facts_classification.category_map_payload）。此前该方法从未被
  //    页面调用 —— 三套枚举各自硬编码，其中 source_kind 干脆零展示。
  categoryMap: () => api.get<FactCategoryMap>("/global-facts/category-map"),
  chapters: (schemeId: string, options?: { signal?: AbortSignal }) =>
    api.get<FactChaptersResponse>("/global-facts/chapters", {
      params: { scheme_id: schemeId },
      signal: options?.signal,
    }),
  dangerCheck: (
    data: { scheme_name?: string; extra_text?: string },
    schemeId: string,
    options?: { signal?: AbortSignal },
  ) =>
    api.post<FactDangerResponse>("/global-facts/danger-check", data, {
      params: { scheme_id: schemeId },
      signal: options?.signal,
    }),
  // ✅ 分步工作流：① 上传保存（仅存文件，不解析不提取）
  uploadDocuments: (files: File[], schemeId: string, options?: { signal?: AbortSignal }) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f));
    return api.post<FactUploadDocsResponse>("/global-facts/upload-documents", form, {
      params: { scheme_id: schemeId },
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 120000,
      signal: options?.signal,
    });
  },
  // ② 解析单份文档（force=true 强制重解析，用于补齐被截断/需重新 OCR 的内容）
  //    options.signal：解析（OCR）耗时可达数分钟，组件卸载/切方案时中断请求
  parseDocument: (docId: string, force = false, options?: { signal?: AbortSignal }) =>
    api.post<FactParseDocResponse>(`/global-facts/documents/${docId}/parse`, null, {
      params: force ? { force: true } : undefined,
      timeout: 300000, // 扫描件 OCR 较慢，放宽超时
      signal: options?.signal,
    }),
  // ② 批量解析该项目下的文档（force=true 时连同已解析文档一起重解析，
  //    用于补齐旧版截断内容 / 启用 OCR 后重扫扫描件）
  parseAllDocuments: (
    schemeId: string,
    projectId?: string,
    force = false,
    options?: { signal?: AbortSignal },
  ) =>
    api.post<FactParseAllResponse>("/global-facts/documents/parse-all", null, {
      params: { scheme_id: schemeId, project_id: projectId, ...(force ? { force: true } : {}) },
      timeout: 600000,
      signal: options?.signal,
    }),
  // 已上传的项目资料文档
  // ✅ 加固：以 schemeId 为主键查询（后端内部反查 project_id），
  //    避免依赖 scheme.project_id 字段而出现「列表静默为空」
  listDocuments: (options: { schemeId: string; projectId?: string; signal?: AbortSignal }) =>
    api.get<FactDocsListResponse>("/global-facts/documents", {
      params: { scheme_id: options.schemeId, project_id: options.projectId },
      signal: options.signal,
    }),
  deleteDocument: (docId: string) =>
    api.delete<FactDocDeleteResponse>(`/global-facts/documents/${docId}`),
  // ✅ 文件导入/解析增强：文件预览（前 N 字）和分类管理
  // options.signal：预览弹窗关闭/切换文档时中断在途请求；
  // timeout 显式取值（与空态文案共用 PREVIEW_TIMEOUT_MS，避免两处真相源）
  previewDocument: (docId: string, maxChars = 5000, options?: { signal?: AbortSignal }) =>
    api.get<FactDocPreviewResponse>(`/global-facts/documents/${docId}/preview`, {
      params: { max_chars: maxChars },
      timeout: PREVIEW_TIMEOUT_MS,
      signal: options?.signal,
    }),
  updateDocumentCategory: (docId: string, docCategory: string) =>
    api.patch<FactDocCategoryUpdateResponse>(`/global-facts/documents/${docId}/category`, {
      doc_category: docCategory,
    }),
  categoryOptions: () =>
    api.get<FactDocCategoryOptionsResponse>("/global-facts/documents/category-options"),
  // ✅ 缺口修复（2026-09-24）：后端 POST /global-facts/adjust（自然语言批量调整
  //    事实，返回最小操作计划，apply=false 默认不落库）早已实现，前端 api 层
  //    **从未封装** —— 「AI 批量调整事实」能力对 UI 完全不可见（调用链断裂）。
  //    现补齐封装；默认 apply=false，与后端「零数据风险」默认一致。
  adjust: (
    payload: {
      instruction: string;
      scheme_id?: string;
      project_id?: string;
      apply?: boolean;
      operations?: Array<Record<string, unknown>>;
    },
    // ✅ R193：AI 调整 120s 调用补 signal 通道（L-06）——组件切方案/重复
    //    触发时可中止在飞请求，不再白烧计费。
    options?: { signal?: AbortSignal },
  ) =>
    api.post<FactAdjustResponse>("/global-facts/adjust", payload, {
      timeout: 120000,
      signal: options?.signal,
    }),
};

// =========================================================================
// ✅ 资料四层存储查询 API（对应后端 routers/doc_pipeline.py）
//    —— 此前这些端点在后端已实现（status/extractions/chunks/completeness/
//       freshness/sync-extractions/cross-check/index），但前端 api/index.ts
//       完全没有封装，「四层存储」能力对用户不可见，属调用链断裂。现补齐
//       统一封装，复用同一套鉴权头 / 错误处理 / AbortSignal 通道。
//    数据流：上传解析（factsApi）→ 解析落库（parsed_markdown + 四层产物）
//            → 下游（目录生成/事实提取/标前分析）经本组查询溯源与校验。
// =========================================================================
// 文档四层管线动作的请求超时（ms）。
// 失败文案要显示「超时（N 秒）」，秒数必须由这里 /1000 推导 ——
// 调用方（useDocumentWorkflow）不得再写一份字面量，否则改一侧不会有用例变红。
// =========================================================================
export const REPARSE_TIMEOUT_MS = 300000;
export const SYNC_EXTRACTIONS_TIMEOUT_MS = 60000;
export const CROSS_CHECK_TIMEOUT_MS = 120000;

export const docPipelineApi = {
  /** 解析状态：DB 时效列 + 磁盘 meta + 各层产物落盘概览 */
  status: (docId: string) => api.get(`/documents/${docId}/status`),
  /** 提取结果查询（按类别：project_info / engineering / geology / ...；后端参数名固定为 type） */
  extractions: (docId: string, extractType?: string) =>
    api.get(`/documents/${docId}/extractions`, {
      params: extractType ? { type: extractType } : {},
    }),
  /** 分块查询（含 source_ref 溯源，供目录/事实提取定位原文） */
  chunks: (docId: string, chunkType?: string) =>
    api.get(`/documents/${docId}/chunks`, { params: chunkType ? { chunk_type: chunkType } : {} }),
  /** 增量重解析：指纹未变直接跳过（mode=incremental）；force=true 强制重解析并刷新四层产物 */
  reparse: (docId: string, mode: "incremental" | "force" = "incremental") =>
    api.post(`/documents/${docId}/reparse`, { mode }, { timeout: REPARSE_TIMEOUT_MS }),
  /** 完整性校验报告（覆盖率 / 质量分 / 冲突汇总） */
  completeness: (docId: string, refresh = false) =>
    api.get(`/documents/${docId}/completeness`, {
      params: refresh ? { refresh: true } : {},
      timeout: API_GLOBAL_TIMEOUT_MS,
    }),
  /** 时效性：指纹一致性 / 解析有效期 / 版本信息（file_changed/expired 提示重跑） */
  freshness: (docId: string) => api.get(`/documents/${docId}/freshness`),
  /** 提取层物化：把 AI 提取结果按标准格式落盘到 extracted/*.json + doc_extractions */
  syncExtractions: (docId: string) =>
    api.post(`/documents/${docId}/sync-extractions`, null, {
      timeout: SYNC_EXTRACTIONS_TIMEOUT_MS,
    }),
  /** 交叉校验：多文档事实冲突 + 一致性规则跑批 */
  crossCheck: (docId: string) =>
    api.post(`/documents/${docId}/cross-check`, null, { timeout: CROSS_CHECK_TIMEOUT_MS }),
  /** 项目文档索引：磁盘 documents_index.json 与 DB 档案合并视图 */
  projectIndex: (projectId: string) => api.get(`/projects/${projectId}/documents/index`),
};

// =========================================================================
// ✅ 项目资料结构化提取（专项方案编制域，18 项 AI 并发提取：12 项方案基本信息
//    + 6 项施工组织设计，17 必选 + 1 可选，13 分组）。
//
// ⚠️ 2026-10-01 定位切换（招投标 → 专项施工方案）：第 19 项「技术评分要求」
//    （techScoring）已随软件重新定位**下线**（后端条目/分组/提示词全部移除），
//    招标响应域（domain="bid_response"）也被路由层**硬门禁**关闭
//    （routers/bid_analysis.py::_assert_domain_available，无论后端配置怎么写
//    都返回 404）。/domains 会回 retired=true + retired_reason，前端据此隐藏。
//
// ⚠️ 口径唯一来源是后端 /bid-analysis/items（total / required_count /
//    optional_count / markdown_count / json_count / group_count）。本节注释里的
//    数字仅作导读；此前这里残留「20 项 / 14 项 / 15 分组」，与实际长期不一致，
//    排查时极易被误导，故不再在此声明任何可能失真的数字。
// =========================================================================
export const bidAnalysisApi = {
  /**
   * 解析项定义 + 口径明细（total/required_count/optional_count/markdown_count/json_count/group_count）。
   *
   * ✅ 重试加固（2026-09-25）：首次进入工作台时若后端刚热重载 / SQLite 首次连接慢，
   * 偶发超时 → 自动重试 2 次，退避 500ms → 1000ms → 2000ms。
   * 只读 API，无副作用，重试安全。
   */
  items: () => withRetry(() => api.get("/bid-analysis/items")),
  /**
   * ✅ 2026-09-30（第十一轮 · 招标响应域）：按提取域取解析项定义。
   * domain 省略时后端返回 scheme 域（与旧版逐字一致）；未知域后端返回
   * 空清单 + domain_unknown=true（fail-closed，不静默回退）。
   */
  itemsByDomain: (domain?: string) =>
    withRetry(() => api.get("/bid-analysis/items", { params: domain ? { domain } : undefined })),
  /**
   * 可用提取域清单及启用状态（前端据此决定是否展示域切换器）。
   * 未启用的域 enabled=false，后端对未启用域的 /items 返回 404。
   */
  domains: () => withRetry(() => api.get("/bid-analysis/domains")),
  /** 单个解析项定义（返回体带 domain 与 fields 两个加法式字段） */
  item: (itemId: string, domain?: string) =>
    api.get(`/bid-analysis/items/${itemId}`, {
      params: domain ? { domain } : undefined,
    }),
  /** 多标段检测（对已解析文档运行规则检测） */
  checkSections: (schemeId: string, projectId?: string) =>
    api.post("/bid-analysis/check-sections", null, {
      params: { scheme_id: schemeId, project_id: projectId },
    }),
  /**
   * 查询多标段检测结果与当前选中的施工范围。
   *
   * 返回 needs_selection（多标段但未选择 → 前端应提示用户选择）与
   * context_hint（该选择会被注入 AI 的原文，便于向用户解释影响）。
   */
  bidSections: (schemeId: string, projectId?: string) =>
    api.get("/bid-analysis/bid-sections", {
      params: { scheme_id: schemeId, project_id: projectId },
    }),
  /**
   * 选择 / 清除本次投标范围（多标段项目）。
   *
   * section_id 传空串表示清除选择、恢复「不注入标段上下文」的旧行为；
   * 选择只影响**后续** AI 调用，不会自动重跑已完成的解析项。
   */
  selectSection: (
    schemeId: string,
    section: {
      section_id: string;
      section_title?: string;
      head_line?: string;
      description?: string;
      evidence?: string[];
    },
    projectId?: string,
  ) =>
    api.post("/bid-analysis/select-section", section, {
      params: { scheme_id: schemeId, project_id: projectId },
    }),
  /** 查询已存储的提取结果（含汇总；summary 含 success_valid / manual_count） */
  /** ✅ 重试加固（同 items，见上方注释） */
  results: (schemeId: string, projectId?: string) =>
    withRetry(() =>
      api.get("/bid-analysis/results", { params: { scheme_id: schemeId, project_id: projectId } }),
    ),
  /** 单个解析项结果 */
  singleResult: (itemId: string, schemeId: string, projectId?: string) =>
    api.get(`/bid-analysis/results/${itemId}`, {
      params: { scheme_id: schemeId, project_id: projectId },
    }),
  /**
   * 人工校正单个解析项的提取结果（覆盖 AI 输出，后端标记 source='manual'）。
   *
   * 为什么需要：AI 抽错关键参数（基坑深度、支护形式等）时，唯一出路此前只有
   * 整项重跑（贵且不稳定），而抽错的值会继续被目录/正文生成消费。
   * json 项提交非法 JSON → 422；空内容 → 422（请用 clearResult）。
   */
  updateResult: (itemId: string, schemeId: string, content: string, projectId?: string) =>
    api.put(
      `/bid-analysis/results/${itemId}`,
      { content },
      {
        params: { scheme_id: schemeId, project_id: projectId },
      },
    ),
  /** 清空单个解析项结果（撤销人工校正 / 放弃该项，回到 idle + source='ai'） */
  clearResult: (itemId: string, schemeId: string, projectId?: string) =>
    api.delete(`/bid-analysis/results/${itemId}`, {
      params: { scheme_id: schemeId, project_id: projectId },
    }),
  /** 启动结构化解析（非 SSE，简单同步版） */
  start: (data: {
    scheme_id: string;
    project_id?: string;
    /** item = 单项/局部重跑（不强制补全必选项） */
    mode?: "key" | "full" | "custom" | "item";
    selected_item_ids?: string[];
    force_rerun?: boolean;
    /** ✅ 2026-09-30：提取域，省略 = scheme 域（与旧版一致） */
    domain?: "scheme" | "bid_response";
    /** ✅ 2026-09-30：断点续跑，跳过已成功项（单项重跑/force_rerun 恒忽略） */
    skip_done?: boolean;
  }) => api.post("/bid-analysis/start", data, { timeout: 600000 }),
  /**
   * ✅ SSE 实时推送版（正式使用）
   *   返回 { path, params } 供调用方传入 sseGetStream，
   *   从而复用统一的鉴权头 / AbortController / SSE 分帧逻辑，
   *   消除此前裸 fetch 在开启 VITE_API_TOKEN 后 401 断链的问题。
   */
  startSse: (
    schemeId: string,
    projectId?: string,
    opts?: {
      mode?: "key" | "full" | "custom" | "item";
      selectedItemIds?: string[];
      forceRerun?: boolean;
      /** ✅ 2026-09-30：提取域，省略 = scheme 域（与旧版一致） */
      domain?: "scheme" | "bid_response";
      /** ✅ 2026-09-30：断点续跑 */
      skipDone?: boolean;
    },
  ) => {
    const params: Record<string, string> = { scheme_id: schemeId };
    if (projectId) params.project_id = projectId;
    if (opts?.mode) params.mode = opts.mode;
    if (opts?.selectedItemIds?.length) {
      params.selected_item_ids = JSON.stringify(opts.selectedItemIds);
    }
    if (opts?.forceRerun) params.force_rerun = "true";
    if (opts?.domain) params.domain = opts.domain;
    if (opts?.skipDone) params.skip_done = "true";
    return { path: "/bid-analysis/start-sse", params };
  },
  /**
   * 危大工程方案自动分类 + 九大章节字段完整性校验（2026-09-24 新增）。
   * 返回 { ok, classification, primary_category, chapter_completeness }。
   * body 可携带 { scheme_name?, params?: {depth,height,span,...}, extra_text? }。
   */
  classify: (
    schemeId: string,
    projectId?: string,
    body?: {
      scheme_name?: string;
      params?: Record<string, string | number | boolean>;
      extra_text?: string;
    },
  ) =>
    api.post("/bid-analysis/classify", body ?? {}, {
      params: { scheme_id: schemeId, project_id: projectId },
    }),
};

// 合规检查（AI 逐条判定 10+ 项清单，耗时较长，120s 超时）
export const complianceApi = {
  expertItems: () => api.get("/compliance/expert-review/items"),
  // ✅ R106 FIX-5：审核/预检三个 AI 端点透传 AbortSignal —— 这些是同步 await REST
  //    （不注册 task_registry），客户端 abort 后服务端在下一个 await 边界收到
  //    CancelledError 即中断在飞 AI 调用（Starlette 断连取消），无后台残留。
  check: (data: ComplianceCheckPayload, signal?: AbortSignal) =>
    api.post("/compliance/check", data, { timeout: 120000, signal }),
  expertReview: (data: ComplianceExpertReviewPayload, signal?: AbortSignal) =>
    api.post("/compliance/expert-review", data, { timeout: 120000, signal }),
  // ✅ G7（2026-09-21）：透传 limit / check_type —— 此前 limit 完全不传，
  // 后端 /compliance/results 每次都回全量历史（大方案动辄数百条），
  // 列表渲染与内存都被拖慢；现在调用方可显式限定条数。
  results: (schemeId: string, checkType?: string, limit?: number) =>
    api.get(`/compliance/results/${schemeId}`, {
      params: {
        check_type: checkType || "",
        ...(limit ? { limit } : {}),
      },
    }),
  /** 全文一致性审计（事实 vs 正文比对，AI 耗时较长） */
  consistencyAudit: (schemeId: string, signal?: AbortSignal) =>
    api.post(`/compliance/consistency-audit/${schemeId}`, null, { timeout: 300000, signal }),
  consistencyLatest: (schemeId: string, signal?: AbortSignal) =>
    api.get(`/compliance/consistency-audit/${schemeId}/latest`, { signal }),
  // 一致性审计历史趋势端点（/history）的前端消费已下线（2026-10-03 孤儿 API
  // 清理：全仓零调用方；后端端点保留，脚本/手工诊断可直接请求）。
  // ===== 商业级增强：规则目录 / 程序化预检 / 就绪度总览 / 整改报告 =====
  /** 全量审核规则目录（含行业依据），用于「规则说明」抽屉与用户自查 */
  rules: () => api.get("/compliance/rules"),
  /** 就绪度总览：聚合程序化预检 + 导出预检 + AI 检查 + 一致性审计 + 专家预检，给出总分与放行结论。
   *  ✅ G2：force=true 时后端强制重算（否则同内容指纹下会命中服务端缓存） */
  overview: (schemeId: string, force = false) =>
    api.post(`/compliance/overview/${schemeId}`, null, {
      timeout: 120000,
      params: force ? { force: true } : undefined,
    }),
  /** 预检历史（分数趋势：整改后分数涨了没） */
  runs: (schemeId: string, limit = 10) =>
    api.get(`/compliance/runs/${schemeId}`, { params: { limit } }),
  /** 整改清单报告（Markdown，可复制进评审意见 / 整改通知单） */
  report: (schemeId: string) => api.get(`/compliance/report/${schemeId}`),
};

/** 方案 / 章节审核工作流（PRD §3.12.5） */
export const reviewApi = {
  // 审核状态值域端点（/statuses）的前端消费已下线（2026-10-03 孤儿 API
  // 清理：状态机常量已镜像在 types/audit.ts，全仓零调用方）。
  summary: (schemeId: string) => api.get(`/schemes/${schemeId}/review/summary`),
  checklist: (schemeId: string) => api.get(`/schemes/${schemeId}/review/checklist`),
  reviewSection: (
    schemeId: string,
    sectionId: string,
    data: { to_status: string; reviewer?: string; comment?: string },
  ) => api.post(`/schemes/${schemeId}/review/sections/${sectionId}`, data),
  batch: (
    schemeId: string,
    data: {
      section_ids: string[];
      to_status: string;
      reviewer?: string;
      comment?: string;
      force?: boolean;
    },
  ) => api.post(`/schemes/${schemeId}/review/sections/batch`, data),
  /** 提交方案级审核。
   *  ✅ G6：require_all_sections_reviewed 此前后端字段存在但前端从不传，
   *  于是"必须所有章节过审才能提交"这一开关形同虚设，只能靠人工盯。 */
  submit: (
    schemeId: string,
    data: {
      to_status: string;
      reviewer?: string;
      comment?: string;
      require_all_sections_reviewed?: boolean;
    },
  ) => api.post(`/schemes/${schemeId}/review/submit`, data),
  // ✅ G8：offset + has_more —— 后端评审轨迹超过 200 条时早期记录此前永久不可见
  records: (schemeId: string, sectionId?: string, limit = 50, offset = 0) =>
    api.get(`/schemes/${schemeId}/review/records`, {
      params: { section_id: sectionId || "", limit, offset },
    }),
};

// ✅ R252（2026-12-15）：四项依据输入台账（只读快照，供「输入覆盖」面板使用）。
//    与生成链路解耦：不触发任何 AI / 写库，方案不存在时后端 404。
export const inputCoverageApi = {
  get: (schemeId: string, signal?: AbortSignal) =>
    api.get<InputCoverageResponse>(`/sse/input-coverage/${schemeId}`, { signal }),
};

// 全文一致性 Agent 修复（扫描 → 仲裁 → 定向修复 → 确认/回滚）
// 扫描/修复为多章串行 AI 长任务，超时放宽到 10 分钟
// ✅ R168：scan/repair 补可选 AbortSignal（加法式，旧调用零影响）—— 10 分钟级
//    AI 长任务此前与同域三个预检端点（R106 FIX-5）不同，没有任何取消入口。
export const consistencyRepairApi = {
  scan: (schemeId: string, data?: ConsistencyScanPayload, signal?: AbortSignal) =>
    api.post(`/schemes/${schemeId}/consistency/scan`, data || {}, { timeout: 600000, signal }),
  conflicts: (schemeId: string, scanId?: string) =>
    api.get(`/schemes/${schemeId}/consistency/conflicts`, {
      params: scanId ? { scan_id: scanId } : {},
    }),
  repair: (schemeId: string, data?: ConsistencyRepairPayload, signal?: AbortSignal) =>
    api.post(`/schemes/${schemeId}/consistency/repair`, data || {}, { timeout: 600000, signal }),
  repairDetail: (schemeId: string, repairId: string) =>
    api.get(`/schemes/${schemeId}/consistency/repair/${repairId}`),
  confirm: (
    schemeId: string,
    data: { repair_id: string; accepted?: string[]; rejected?: string[] },
  ) => api.post(`/schemes/${schemeId}/consistency/confirm`, data),
  rollback: (schemeId: string, data: { snapshot_id?: string; repair_id?: string }) =>
    api.post(`/schemes/${schemeId}/consistency/rollback`, data),
  repairs: (schemeId: string, limit = 20) =>
    api.get(`/schemes/${schemeId}/consistency/repairs`, { params: { limit } }),
  snapshots: (schemeId: string, limit = 20) =>
    api.get(`/schemes/${schemeId}/consistency/snapshots`, { params: { limit } }),
};

// 审核与预检 · 问题定向自动修复（定位矛盾位置 → AI 改写 → 落库/回滚）
// apply 会真实调用 AI 改写正文并落库，超时放宽到 3 分钟
export const reviewAutoFixApi = {
  /**
   * 全部规则的修复能力表（脚本/诊断用）。
   * ⚠️ 组件零消费（2026-10-06 核实）：UI 的可修复性判据是 /overview 下发的
   * `findings[].autofix`（同一 `capability_of` 单一来源），AutoFixModal 读的是
   * finding.autofix。后端已挂 deprecated，保留仅因契约测试锁定。
   * @deprecated 见上；新增功能请用 `finding.autofix`。
   */
  capabilities: (schemeId: string) => api.get(`/schemes/${schemeId}/review/autofix/capabilities`),
  /** 定位矛盾位置（只读预览，不调 AI、不落库） */
  plan: (schemeId: string, data: { rule_id: string; section_id?: string }) =>
    api.post(`/schemes/${schemeId}/review/autofix/plan`, data, { timeout: 120000 }),
  /** 执行修复 */
  apply: (schemeId: string, data: { rule_id: string; section_id?: string }) =>
    api.post(`/schemes/${schemeId}/review/autofix/apply`, data, { timeout: 180000 }),
  /** 按快照回滚 */
  rollback: (schemeId: string, data: { snapshot_id: string }) =>
    api.post(`/schemes/${schemeId}/review/autofix/rollback`, data),
  /**
   * 修复批次历史。⚠️ 组件零消费（2026-10-06 核实）：BatchFixModal 展示的是
   * confirm 响应里的逐条 status，不回读历史。它是修复历史的唯一数据出口，
   * 后端未 deprecated —— 保留给未来的「修复历史」面板 / 脚本诊断直接使用。
   */
  repairs: (schemeId: string, limit = 20) =>
    api.get(`/schemes/${schemeId}/review/autofix/repairs`, { params: { limit } }),
  /** 只读收集当前总检问题，标注自动修复能力 + 定位预览 */
  collect: (schemeId: string, data: { scope?: "all_blocking" | "auto_fixable" | "all" } = {}) =>
    api.post(`/schemes/${schemeId}/review/autofix/collect`, data, { timeout: 120000 }),
  /** 批量定位 + 改写 + 校验，暂存为待确认批次（不落库） */
  stage: (
    schemeId: string,
    data: {
      rule_ids?: string[];
      scope?: "all_blocking" | "auto_fixable" | "all";
    } = {},
  ) => api.post(`/schemes/${schemeId}/review/autofix/stage`, data, { timeout: 180000 }),
  /** 逐条/批量 接受（落库）或 拒绝（丢弃/回滚） */
  confirm: (
    schemeId: string,
    data: {
      batch_id: string;
      accept_all?: boolean;
      accept?: string[];
      reject?: string[];
    },
  ) => api.post(`/schemes/${schemeId}/review/autofix/confirm`, data, { timeout: 180000 }),
};

// 知识库 / 素材库（§3.9；生成链路自动注入项目级条目）
export const knowledgeApi = {
  list: (params: { project_id?: string; scheme_id?: string }) => api.get("/knowledge", { params }),
  create: (data: {
    project_id?: string;
    scheme_id?: string;
    name: string;
    usage_hint?: string;
    content?: string;
  }) => api.post("/knowledge", data),
  update: (id: string, data: JsonPayload) => api.put(`/knowledge/${id}`, data),
  delete: (id: string) => api.delete(`/knowledge/${id}`),
  asText: (params: { project_id?: string; scheme_id?: string }) =>
    api.get("/knowledge/as-text", { params }),
};

// 导出
export const exportApi = {
  check: (schemeId: string, signal?: AbortSignal) =>
    api.post(`/schemes/${schemeId}/export/check`, null, { signal }),
  // ✅ 《待补充清单》（2026-09-24）：逐条占位符扫描 + 按字段/按章节聚合，
  //    供「导出预检」卡片下钻定位缺失字段（人工补录兜底层）
  placeholderReport: (schemeId: string, signal?: AbortSignal) =>
    api.get(`/schemes/${schemeId}/export/placeholder-report`, { signal }),
  // ✅ 重跑计划（治 F 层第 3 条）：对照当前数据源判定哪些章节可自动重跑
  placeholderRerunPlan: (schemeId: string, signal?: AbortSignal) =>
    api.get(`/schemes/${schemeId}/export/placeholder-rerun-plan`, { signal }),
  // ✅ 监控基线（六层方案第 6 层）：占位符统计历史趋势
  placeholderHistory: (schemeId: string, signal?: AbortSignal) =>
    api.get(`/schemes/${schemeId}/export/placeholder-history`, { signal }),
  // ✅ 修复：导出需等待图表预渲染（每图 HTTP 预算 20s + PIL），全局 30s 超时极易误报失败
  // chartImages：前端 mermaid.js（与预览一致）渲染的 PNG，后端优先采用实现所见即所得
  docx: (
    schemeId: string,
    config: ExportFormatConfig,
    chartImages?: { chart_type: string; mermaid_code: string; png: string }[],
    signal?: AbortSignal,
    overrideHighIssues = false,
  ) =>
    api.post(
      `/schemes/${schemeId}/export/docx`,
      {
        config,
        chart_images: chartImages || [],
        ...(overrideHighIssues ? { override_high_issues: true } : {}),
      },
      { responseType: "blob", timeout: 600000, signal },
    ),
  pdf: (
    schemeId: string,
    config: ExportFormatConfig,
    chartImages?: { chart_type: string; mermaid_code: string; png: string }[],
    signal?: AbortSignal,
    overrideHighIssues = false,
  ) =>
    api.post(
      `/schemes/${schemeId}/export/pdf`,
      {
        config,
        chart_images: chartImages || [],
        ...(overrideHighIssues ? { override_high_issues: true } : {}),
      },
      { responseType: "blob", timeout: 600000, signal },
    ),
  cacheStatus: (schemeId: string, signal?: AbortSignal) =>
    api.get(`/schemes/${schemeId}/export/cache-status`, { signal }),
  // ✅ R106 FIX-3：取消导出接后端真停止（置位取消事件，构建线程/渲染段在
  //    下一段边界协作式退出，不落地产物、不写缓存）。幂等：无在飞导出也返回
  //    {ok:true, in_progress:false}，前端可安全地「先 cancel 再 abort」。
  cancel: (schemeId: string) =>
    api.post(`/schemes/${schemeId}/export/cancel`, null, { timeout: 10000 }),
  // ✅ 导出格式预设库（对标 OpenBidKit exportFormatPresets）：同项目排版格式一键复用
  presets: {
    list: (schemeId: string, signal?: AbortSignal) =>
      api.get(`/schemes/${schemeId}/export/presets`, { signal }),
    create: (schemeId: string, name: string, config: ExportFormatConfig) =>
      api.post(`/schemes/${schemeId}/export/presets`, { name, config }),
    update: (
      schemeId: string,
      presetId: string,
      payload: { name?: string; config?: ExportFormatConfig },
    ) => api.put(`/schemes/${schemeId}/export/presets/${presetId}`, payload),
    setDefault: (schemeId: string, presetId: string) =>
      api.post(`/schemes/${schemeId}/export/presets/${presetId}/default`),
    remove: (schemeId: string, presetId: string) =>
      api.delete(`/schemes/${schemeId}/export/presets/${presetId}`),
  },
};

// =========================================================================
// R179 Phase A：文种标签（后端开关 genre_tag_enabled，默认关闭 → 404）
// =========================================================================
export const genreApi = {
  /** 读取已落库的结构化文种标签（未评估过时 genre=null） */
  get: (projectId: string, schemeId: string) =>
    api.get<GenreResponse>(`/projects/${projectId}/schemes/${schemeId}/genre`),
  /** 按规则引擎评估并落库；assist 仅补类别建议，危大等级仍由规则决定 */
  evaluate: (
    projectId: string,
    schemeId: string,
    data: {
      params?: Record<string, unknown>;
      extra_text?: string;
      text?: string;
      allow_llm?: boolean;
    } = {},
  ) =>
    api.post<GenreResponse>(
      `/projects/${projectId}/schemes/${schemeId}/genre/evaluate`,
      data,
    ),
};

// =========================================================================
// R179 Phase C：统一缺陷账本（后端开关 defect_ledger_enabled，默认关闭 → 404）
// =========================================================================
export const defectsApi = {
  list: (schemeId: string, params?: { status?: string; verdict?: string }) =>
    api.get<DefectListResponse>(`/schemes/${schemeId}/defects`, { params }),
  /** 三态统计：passed 仅计 verdict=yes，undetermined 单列 */
  summary: (schemeId: string) => api.get<DefectSummary>(`/schemes/${schemeId}/defects/summary`),
  /** 只读拉取最近一次预检 / 一致性审计结果，不回写源表 */
  sync: (schemeId: string, data: { include_preflight?: boolean; include_consistency?: boolean } = {}) =>
    api.post<DefectSyncResult>(`/schemes/${schemeId}/defects/sync`, data),
  get: (defectId: string) => api.get<DefectItem>(`/defects/${defectId}`),
  diff: (defectId: string) => api.get<DefectDiff>(`/defects/${defectId}/diff`),
  /** 建议权：只登记全文建议，不写正文 */
  propose: (defectId: string, data: { after_text: string; suggestion?: string }) =>
    api.post<DefectItem>(`/defects/${defectId}/proposal`, data),
  /** 执行权（自动路径）：受保护缺陷后端返回 409 */
  apply: (defectId: string, data: { applied_by?: string } = {}) =>
    api.post(`/defects/${defectId}/apply`, data),
  /** 人的裁决权：受保护缺陷的唯一执行通道 */
  decide: (
    defectId: string,
    data: { decision: DefectDecision; decided_by?: string; reason?: string },
  ) => api.post(`/defects/${defectId}/decision`, data),
  /** 运行检查器；未注册 / 异常一律落 undetermined */
  verify: (defectId: string) => api.post<DefectItem>(`/defects/${defectId}/verify`),
};

// =========================================================================
// R179 Phase D：可复核底稿导出（后端开关 dossier_enabled，默认关闭 → 404）
// =========================================================================
export const dossierApi = {
  export: (schemeId: string, signal?: AbortSignal) =>
    api.post(`/schemes/${schemeId}/dossier`, null, {
      responseType: "blob",
      timeout: 600000,
      signal,
    }),
};

// 专项方案清单
export const schemeCatalogApi = {
  list: (params?: Record<string, string>) => api.get("/scheme-catalog", { params }),
  categories: () => api.get("/scheme-catalog/categories"),
  get: (id: string) => api.get(`/scheme-catalog/${id}`),
};

// 图表（正文同步内嵌 + 导出渲染）
export const chartsApi = {
  types: () => api.get("/charts/types"),
  render: (data: { chart_type: string; code: string; skip_http?: boolean }) =>
    api.post("/charts/render", data, { responseType: "blob", timeout: 60000 }),
  fixMermaid: (data: {
    code: string;
    error: string;
    chart_type?: string;
    section_id?: string;
    prediction_id?: string;
    /** ✅ R200：图表家族围栏 0 基序号（同章多块同码时按序号精确改写） */
    fence_ordinal?: number;
  }) => api.post("/charts/fix-mermaid", data),
  /** 图表清单（按方案；导出预渲染用） */
  list: (schemeId: string, signal?: AbortSignal) => api.get(`/charts/list/${schemeId}`, { signal }),
  // ✅ 接口移除（2026-09-23，AGENTS.md 显式迁移决策）：chartsApi.generateAiImage
  //    已删除 —— v17 起配图在导出 DOCX 时由后端全自动生成（全仓 0 调用方已核实）。
  //    后端 /charts/generate-ai-image 端点按「禁止删除既有 API 端点不提供迁移路径」
  //    规则保留：默认 409 拒绝并提示 AI_IMAGE_MANUAL_ENABLED 逃生门（即迁移路径），
  //    回归守卫见 backend/tests/test_charts_ai_image_gate.py。
};

// 文本模型配置（菜单「文本模型配置」，路由 /settings/ai）
// ✅ D7（2026-09-23）：全部出入参改用 `types/aiConfig.ts` 的显式契约，
//    取代此前的 `any` —— 请求体字段拼错、读取不存在的响应字段从此在 tsc 阶段暴露。
export const aiApi = {
  getConfig: () => api.get<AIConfigListResponse>("/ai/config"),
  saveConfig: (data: AIConfigPayload) => api.post<AIConfigSaveResponse>("/ai/config", data),
  deleteConfig: (id: string) => api.delete<AIConfigDeleteResponse>(`/ai/config/${id}`),
  toggleConfig: (id: string) => api.patch<AIConfigToggleResponse>(`/ai/config/${id}/toggle`),
  /** ✅ R175（BUG-03）：启用/停用单条配置参与真实调用（不改变「当前使用」） */
  setConfigEnabled: (id: string, enabled: boolean) =>
    api.put<{ ok: boolean; enabled: boolean; unchanged?: boolean }>(`/ai/config/${id}/enabled`, {
      enabled,
    }),
  testConfig: (data: AIConfigTestRequest) =>
    // ✅ R169：后端双探测最坏路径 = DNS/TCP 预检(~5s) + 流式探测 120s + 普通探测
    //    120s ≈ 245s（connectivity.py 专门为「厂商接受 TCP 但响应极慢」的境外
    //    厂商设计）。旧前端 120s 先行中止，后端精心分类的境外延迟建议永远到不了
    //    用户（只见 axios 泛化超时）。对齐后端最坏路径并留余量。
    api.post<AIConfigTestResponse>("/ai/config/test", data, { timeout: 260000 }),
  getModels: () => api.get<AIModelsResponse>("/ai/models"),
  health: () => api.get<AIHealth>("/ai/health"),
  stats: (days = 30) => api.get<AIUsageStats | null>("/ai/stats", { params: { days } }),
  /** 调用审计明细：支持按供应商 / 操作 / 场景 / 结果 / 天数筛选 + 分页 */
  auditLogs: (params?: {
    limit?: number;
    offset?: number;
    provider_name?: string;
    action?: string;
    /** ✅ 2026-09-25：按业务场景下钻（与 /ai/stats 的 by_scene 同一口径） */
    scene?: string;
    success?: string;
    days?: number;
  }) => api.get<AIAuditLogsResponse>("/ai/audit-logs", { params }),
  /** 清理历史审计日志（默认保留最近 N 天） */
  cleanupAuditLogs: (keep_days = 30, only_failed = false) =>
    api.delete<AIAuditCleanupResponse>("/ai/audit-logs", { data: { keep_days, only_failed } }),
  updateFallbackChain: (chain: { id: string }[]) =>
    api.put<AIFallbackChainResponse>("/ai/fallback-chain", { chain }),
  fetchCustomModels: (base_url: string, api_key: string, config_id?: string) =>
    api.post<AIFetchModelsResponse>("/ai/config/fetch-models", { base_url, api_key, config_id }),
  precheck: (data: { base_url: string; config_id: string }) =>
    api.post<AIConfigPrecheckResponse>("/ai/config/precheck", data, { timeout: 60000 }),
  /** 批量连通性预检（全部配置，仅 DNS/TCP，不消耗额度） */
  precheckAll: () =>
    api.post<AIPrecheckAllResponse>("/ai/config/precheck-all", null, { timeout: 120000 }),
  /** 导出全部配置（不含 API Key；✅ 2026-10-06 起附带场景路由与运行时设置） */
  exportConfig: () => api.get<AIConfigExport>("/ai/config/export"),
  /** 导入配置（API Key 需重新填写；✅ 2026-10-06 起可随配置迁移场景路由/运行时设置） */
  importConfig: (
    items: AIConfigExportItem[],
    overwrite = false,
    set_first_active = false,
    sceneRoutes?: AIConfigSceneRouteExport[],
    runtime?: Record<string, string>,
  ) =>
    api.post<AIConfigImportResponse>("/ai/config/import", {
      items,
      overwrite,
      set_first_active,
      scene_routes: sceneRoutes,
      runtime,
    }),
  /** ✅ 2026-10-06（G1）：导入预演 —— 只校验不落库，先看处置计划再确认导入 */
  importConfigDryRun: (
    items: AIConfigExportItem[],
    overwrite = false,
    set_first_active = false,
    sceneRoutes?: AIConfigSceneRouteExport[],
    runtime?: Record<string, string>,
  ) =>
    api.post<AIConfigImportDryRunResponse>("/ai/config/import/dry-run", {
      items,
      overwrite,
      set_first_active,
      scene_routes: sceneRoutes,
      runtime,
    }),
  /** ✅ 2026-10-06（G3）：全部配置的可用性体检（密钥/环境/地址/网络/厂商开关） */
  configsHealth: () => api.get<AIConfigsHealthResponse>("/ai/configs/health", { timeout: 30000 }),
  /**
   * ✅ 2026-09-23 新增：清除某条配置已保存的 API Key（收回密钥）。
   * 背景：此前只能整体删除配置才能移除 Key，而「当前使用」的配置**不允许删除**，
   * 用户实际上无法收回已保存的密钥。
   */
  clearConfigKey: (id: string) => api.delete<AIConfigClearKeyResponse>(`/ai/config/${id}/key`),
  /**
   * ✅ 2026-09-23 新增：配置变更审计（谁在什么时候改了哪条配置）。
   * 与 /ai/audit-logs（AI 调用审计）是两套记录：这里记的是**配置本身**的改动。
   */
  configAuditLogs: (params?: { limit?: number; offset?: number; days?: number; action?: string }) =>
    api.get<AIConfigAuditLogsResponse>("/ai/config/audit-logs", { params }),
  /**
   * ✅ 2026-09-23 新增：场景模型路由（多模型）。
   * 默认（表为空）所有场景共用「当前使用」配置，行为与旧版一致。
   */
  getSceneRoutes: () => api.get<AISceneRoutesResponse>("/ai/scene-routes"),
  updateSceneRoute: (scene: string, config_id: string) =>
    api.put<AISceneRouteUpdateResponse>("/ai/scene-routes", { scene, config_id }),
  /** ✅ 多环境：当前生效环境 + 已用环境标签 */
  getEnv: () => api.get<AIActiveEnvResponse>("/ai/env"),
  /** ✅ 多环境：切换当前生效环境（空串 = 通用，不做过滤） */
  setEnv: (env: string) => api.put<AISetEnvResponse>("/ai/env", { env }),
  /** ✅ G6：把配置回滚到某条变更记录**变更前**的状态（密钥不参与回滚） */
  rollbackConfig: (config_id: string, audit_id: string, include_active = false) =>
    api.post<AIConfigRollbackResponse>(`/ai/config/${config_id}/rollback`, {
      audit_id,
      include_active,
    }),
  /** ✅ 运行时开关：当前生效环境 + 被禁用厂商 + 可选厂商清单 */
  getRuntime: () => api.get<AIRuntimeResponse>("/ai/runtime"),
  /** ✅ 运行时开关：整体覆盖被禁用厂商（空数组 = 全部恢复），即时生效无需重启 */
  setDisabledProviders: (providers: string[]) =>
    api.put<AISetDisabledProvidersResponse>("/ai/runtime/disabled-providers", { providers }),
  /** ✅ 2026-10-17（R89）：主密钥体检（只读，mode=inspect；零密钥改动，零审计写入）。
   * 用于「谁在什么时候需要轮换密钥 / 有多少条已保存的 API Key 无法解密」的一次性排查。
   */
  inspectKeyRotation: () =>
    api.post<AIKeyRotationResponse>("/ai/key-rotation", { mode: "inspect" }),
  /**
   * ✅ 2026-10-17（R89）：重加密或轮转主密钥并迁移存量密文。
   * 回滚 / 失败时旧密文原样保留，绝不把可用密文覆盖成空串/坏值。
   */
  rotateKey: (body: AIKeyRotationRequest) =>
    api.post<AIKeyRotationResponse>("/ai/key-rotation", body),
};

// 图像模型配置（菜单「图像模型配置」）
// ✅ R238（2026-11-13）：端点 GET/PUT /api/v1/image-config、POST /api/v1/image-config/test，
//    契约见 backend/app/routers/image_config.py。
//    方法体保持无泛型 / 无参数标注（源码锁断言），响应 / 载荷契约经下方对象类型注解
//    锁定 —— strict 模式下 (data) 由注解上下文推断类型，避免隐式 any。
export const imageApi: {
  getConfig: () => Promise<AxiosResponse<ImageConfigResponse>>;
  saveConfig: (
    data: ImageConfigSavePayload,
  ) => Promise<AxiosResponse<{ ok: boolean; warnings: string[] }>>;
  testConnection: (data: {
    provider: string;
    base_url: string;
    api_key: string;
  }) => Promise<AxiosResponse<ImageTestResult>>;
  // ✅ R252（2026-11-16）：多模型多配置 / 场景路由 / 审计（/api/v1/image-models）
  listModels: () => Promise<AxiosResponse<ImageModelListResponse>>;
  createModel: (data: ImageModelSavePayload) => Promise<AxiosResponse<ImageModelMutationResponse>>;
  updateModel: (
    id: string,
    data: ImageModelSavePayload,
  ) => Promise<AxiosResponse<ImageModelMutationResponse>>;
  deleteModel: (id: string) => Promise<AxiosResponse<ImageModelMutationResponse>>;
  setDefaultModel: (id: string) => Promise<AxiosResponse<ImageModelMutationResponse>>;
  testModelConnection: (data: {
    provider: string;
    base_url: string;
    api_key: string;
  }) => Promise<AxiosResponse<ImageTestResult>>;
  listSceneRoutes: () => Promise<AxiosResponse<ImageSceneRoutesResponse>>;
  saveSceneRoutes: (routes: { scene: string; config_id: string }[]) =>
    Promise<AxiosResponse<ImageModelMutationResponse>>;
  listAuditLogs: (limit?: number, offset?: number) => Promise<AxiosResponse<ImageAuditResponse>>;
} = {
  getConfig: () => api.get("/image-config"),
  saveConfig: (data) => api.put("/image-config", data),
  testConnection: (data) => api.post("/image-config/test", data),
  listModels: () => api.get("/image-models"),
  createModel: (data) => api.post("/image-models", data),
  updateModel: (id, data) => api.put(`/image-models/${id}`, data),
  deleteModel: (id) => api.delete(`/image-models/${id}`),
  setDefaultModel: (id) => api.post(`/image-models/${id}/set-default`),
  testModelConnection: (data) => api.post("/image-models/test", data),
  listSceneRoutes: () => api.get("/image-models/scene-routes"),
  saveSceneRoutes: (routes) => api.put("/image-models/scene-routes", { routes }),
  listAuditLogs: (limit = 50, offset = 0) =>
    api.get("/image-models/audit-logs", { params: { limit, offset } }),
};

// 提示词
export const promptsApi = {
  list: (category?: string) =>
    api.get<PromptListResponse>("/prompts", { params: category ? { category } : {} }),
  /** ✅ R204（2026-11-09 · 越权面收口）：提示词**写**接口与审计查询已迁至
   *  管理面 `/admin/prompts/*`（后端 fail-closed 闸门：本机回环免 token，
   *  远程需携带 X-Admin-Token）。与 `syncFromCode` 同型：逐请求覆盖 baseURL
   *  为空串走源站相对路径，由 Vite 代理转发到后端（不经过 /api/v1 前缀）。 */
  update: (key: string, content: string) =>
    api.patch<PromptMutationResponse>(
      `/admin/prompts/${key}`,
      { content },
      { baseURL: "", headers: adminHeaders() },
    ),
  reset: (key: string) =>
    api.post<PromptMutationResponse>(`/admin/prompts/${key}/reset`, null, {
      baseURL: "",
      headers: adminHeaders(),
    }),
  auditLogs: (key: string, limit = 50, offset = 0) =>
    api.get<PromptAuditLogsResponse>("/admin/prompts/audit-logs", {
      baseURL: "",
      params: { key, limit, offset },
      headers: adminHeaders(),
    }),
  /** ✅ G2 版本回滚：把提示词恢复到某条审计记录「变更前」的版本 */
  rollback: (key: string, auditId: string) =>
    api.post<PromptRollbackResponse>(
      `/admin/prompts/${key}/rollback`,
      { audit_id: auditId },
      { baseURL: "", headers: adminHeaders() },
    ),
  /** 硬编码模板→DB 一键同步。⚠️ 端点挂根前缀 /admin/prompts（不在 /api/v1），
   *  逐请求覆盖 baseURL 为空串走源站相对路径，由 Vite 代理转发到后端。 */
  syncFromCode: (force = false) =>
    api.post<PromptSyncResult>("/admin/prompts/sync-from-code", null, {
      baseURL: "",
      params: { force },
      headers: adminHeaders(),
    }),
};

// 任务
export const tasksApi = {
  /**
   * ✅ R108（2026-10-18 · 日志审计 P0-2）：控制指令落库撞 SQLite 写锁、后端
   * 重试预算耗尽时返回 **503 + Retry-After**（语义=指令未持久化、稍后必成），
   * 而非裸 500。此处单一出口自动重试一次（等待 2s，与 Retry-After 对齐），
   * 覆盖生产实证的「批量生成并发窗口点停止 → 500 → 指令静默丢失」形态；
   * 其余错误不重试（真故障不粉饰），仍由各调用方按既有语义提示。
   */
  control: async (taskId: string, action: string) => {
    try {
      return await api.post(`/sse/task/${taskId}/control`, { action });
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 503) {
        await new Promise((r) => setTimeout(r, 2000));
        return await api.post(`/sse/task/${taskId}/control`, { action });
      }
      throw e;
    }
  },
  /** 查询单个任务状态（SSE 断线后重新挂接） */
  status: (taskId: string) => api.get(`/sse/task/${taskId}`),
  /** 列出最近任务（可按方案过滤），刷新页面后据此检测进行中任务 */
  list: (schemeId?: string, limit = 20) =>
    api.get("/sse/tasks", { params: { scheme_id: schemeId, limit } }),
};

/**
 * 上传配额（后端 GET /system/upload-limits 动态下发）。
 * 前端文件大小/数量校验以此为唯一口径，不再各写一份 30MB 常量。
 */
export type UploadLimits = {
  max_upload_bytes: number;
  max_files_per_request: number;
  max_total_bytes: number;
};

/** 提示词治理运行时开关（GET/PUT /api/v1/system/governance；内存态，重启回 .env 默认） */
export interface GovernanceSettings {
  prompt_context_budget: number;
  prompt_injection_defense: boolean;
}

/** GET/PUT /system/outline-auto-confirm（R179 N1；默认 enabled=false）。 */
export interface OutlineAutoConfirmSettings {
  enabled: boolean;
  /** 后端有效倒计时（运维经环境变量配置，前端只读）。 */
  delay_ms: number;
}

/** 提示词运行时指标快照（GET /system/prompt-metrics；进程内存计数，重启清零） */
export interface PromptMetricsSnapshot {
  render_total: Record<string, number>;
  render_errors: Record<string, number>;
  /** 渲染时调用方未提供变量的次数（按模板 key；2026-11-07 新增，加法式）。 */
  render_missing_vars?: Record<string, number>;
  token_budget_truncated: Record<string, number>;
  repair_triggered: Record<string, number>;
  ai_failure_by_scene: Record<string, number>;
  registered_keys: string[];
}

/** 硬编码模板→DB 一键同步结果（POST /admin/prompts/sync-from-code） */
export interface PromptSyncResult {
  summary: {
    inserted: number;
    in_sync: number;
    drift: number;
    overwritten: number;
    errors: number;
  };
  details: Array<{
    key: string;
    status: string;
    code_hash?: string;
    db_hash?: string;
    db_modified_at?: string;
    error?: string;
  }>;
  force: boolean;
}

// 系统活动聚合（侧边栏「后台任务运行状态栏」轮询：任务 + AI 调用 + 服务态）
export const systemApi = {
  /** 上传配额动态下发（启动时读取一次；只读、带重试，后端临时不可达不致命） */
  uploadLimits: () => withRetry(() => api.get<UploadLimits>("/system/upload-limits")),
  /** 提示词治理运行时开关（内存态旋钮） */
  getGovernance: () => api.get<GovernanceSettings>("/system/governance"),
  updateGovernance: (body: GovernanceSettings) =>
    api.put<GovernanceSettings>("/system/governance", body),
  /** ✅ R179 N1（2026-11-05）：目录自动确认开关（存 governance_settings kv，默认关）。
   *  `delay_ms` 为后端有效倒计时，前端只读展示，不提供修改入口。 */
  getOutlineAutoConfirm: () => api.get<OutlineAutoConfirmSettings>("/system/outline-auto-confirm"),
  updateOutlineAutoConfirm: (body: { enabled: boolean }) =>
    api.put<OutlineAutoConfirmSettings>("/system/outline-auto-confirm", body),
  activity: (limit = 8) => api.get("/system/activity", { params: { limit } }),
  /** ✅ 阶段 2：轻量功能开关下发（前端据此预显隐受控功能，如 omp Agent 入口） */
  getFeatureFlags: () => api.get<FeatureFlags>("/system/feature-flags"),
  /** SSE 实时流：任务 / AI 状态变更时立即推送快照 */
  activityStream: (limit = 8, signal?: AbortSignal, softStop?: Promise<void>) =>
    sseGetStream("/system/activity/stream", { params: { limit }, signal, softStop }),
};

/** 提示词运行时指标（进程内存计数器，重启清零）。
 *  ⚠️ 端点挂根前缀 /system（不在 /api/v1 命名空间），逐请求覆盖 baseURL 为空串。 */
export const promptMetricsApi = {
  get: () => api.get<PromptMetricsSnapshot>("/system/prompt-metrics", { baseURL: "" }),
  reset: () =>
    api.post<{ ok: boolean; message: string }>("/system/prompt-metrics/reset", null, {
      baseURL: "",
    }),
};

// SSE 流式请求辅助

type SseFetchOptions = {
  signal?: AbortSignal;
  onHeartbeat?: () => void;
  connectTimeoutMs?: number;
  /** 响应头已到达后，连续无任何字节的最大等待；0 表示禁用。 */
  idleTimeoutMs?: number;
};

/** 从 SSE 文本中解析完整事件块（支持 LF / CRLF / CR 与多行 data）。 */
export function parseSseEventBlock(block: string): { data?: string; heartbeat: boolean } {
  let heartbeat = false;
  const data: string[] = [];
  for (const rawLine of block.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")) {
    if (rawLine.startsWith(":")) {
      if (rawLine.startsWith(": heartbeat")) heartbeat = true;
      continue;
    }
    if (rawLine.startsWith("data:")) {
      let value = rawLine.slice(5);
      if (value.startsWith(" ")) value = value.slice(1);
      data.push(value);
    }
  }
  return { data: data.length ? data.join("\n") : undefined, heartbeat };
}

/** 把 FastAPI 校验失败的 detail（数组形）转为可读中文文本。
 *
 * ✅ R55（2026-10-08）判据单一出口：REST 响应拦截器与 SSE 侧
 * describeSseHttpError 共用本函数 —— 此前只有 SSE 侧认数组形，
 * REST 侧 422 落回 "Request failed with status code 422"，
 * 缺哪个参数全在响应体里却看不到（同 generate-facts 恒 422 的历史事故）。
 */
function detailArrayToText(detail: unknown[]): string {
  const scopeCn: Record<string, string> = {
    path: "路径参数",
    query: "查询参数",
    body: "请求体字段",
  };
  const parts: string[] = [];
  for (const item of detail) {
    if (!item || typeof item !== "object") continue;
    // FastAPI/Pydantic 生成的校验明细（外部规范、前端不可控），仅消费 loc/msg
    const it = item as FastAPIValidationErrorItem;
    const locParts = Array.isArray(it.loc) ? it.loc.map(String).filter(Boolean) : [];
    const field = locParts.length > 1 ? locParts[locParts.length - 1] : "";
    const scopeLabel = locParts[0] ? scopeCn[locParts[0]] : "";
    const msg = typeof it.msg === "string" ? it.msg : "";
    let desc: string;
    if (msg.toLowerCase() === "field required") {
      desc = scopeLabel && field ? `缺少必填${scopeLabel} “${field}”` : "缺少必填参数";
    } else if (msg) {
      desc = scopeLabel && field ? `${scopeLabel} “${field}” 校验失败：${msg}` : msg;
    } else {
      desc = "参数校验失败";
    }
    parts.push(desc);
  }
  return parts.join("；");
}

/** 把 SSE 端点的 HTTP 错误响应体解析为人类可读的错误消息。
 *
 * FastAPI 的校验失败（422）返回 `{"detail": [{loc, msg, type}, ...]}` ——
 * 是**数组**而非字符串；普通业务错误（404/409/400…）才返回
 * `{"detail": "中文消息"}`。旧实现只认后者，于是 422 时用户只会看到
 * 「SSE 请求失败: 422」，无法定位是缺哪个参数（历史事故：装饰器错位让
 * generate-facts 恒 422，前端零线索，全靠翻后端日志）。
 * 本助手把 422 明细逐条翻译成中文，其余形态保持原样兜底。
 */
function describeSseHttpError(status: number, data: unknown): string {
  const base = `SSE 请求失败 (${status})`;
  if (!data || typeof data !== "object") return base;
  const body = data as ApiErrorBody;
  const detail = body.detail;
  if (typeof detail === "string" && detail.trim()) {
    return `${base}: ${detail.trim()}`;
  }
  if (Array.isArray(detail)) {
    const text = detailArrayToText(detail);
    if (text) {
      return `${base}: ${text}`;
    }
  }
  return base;
}

/** 读取错误响应体并生成可读消息（响应体非 JSON 时保持默认信息） */
async function readSseHttpError(resp: Response): Promise<string> {
  const fallback = `SSE 请求失败: ${resp.status}`;
  try {
    const data = await resp.json();
    const detail = describeSseHttpError(resp.status, data);
    return detail || fallback;
  } catch {
    return fallback;
  }
}

export async function* sseFetch(
  url: string,
  body?: unknown,
  options?: SseFetchOptions,
): AsyncGenerator<SseEvent> {
  // AbortController 主动取消时静默返回，避免 net::ERR_ABORTED 在控制台产红线
  if (options?.signal?.aborted) return;
  // ✅ 连接超时防御（2026-09-23 事故）：后端进程挂死时 TCP 可连上但响应头永不到达，
  //    fetch 会无限悬挂 —— 此前用户点「生成目录」只会停在「正在连接...」，无任何报错。
  //    现对「响应头到达前」阶段加超时（默认 30s；正常链路路由体只做 DB 装配，
  //    StreamingResponse 毫秒级返回，不会误伤）。仅约束建连阶段，不限制流式读取时长。
  const connectTimeoutMs = options?.connectTimeoutMs ?? 30_000;
  const inner = new AbortController();
  let timedOut = false;
  const timeoutMsg = `后端连接超时（${Math.round(connectTimeoutMs / 1000)}s 无响应）：请确认后端服务是否正常运行（可查看 logs/backend.log）`;
  const onOuterAbort = () => inner.abort();
  options?.signal?.addEventListener("abort", onOuterAbort, { once: true });
  // 建连阶段中断源：inner 被 abort（超时或外层取消）时立即决出，不依赖
  // fetch 实现对 signal 的响应（部分 polyfill / 挂死场景 fetch 永不 reject）
  const abortPromise = new Promise<never>((_, reject) => {
    inner.signal.addEventListener(
      "abort",
      () => {
        if (timedOut) {
          reject(new Error(timeoutMsg));
        } else {
          const e = new Error("Aborted");
          e.name = "AbortError";
          reject(e);
        }
      },
      { once: true },
    );
  });
  abortPromise.catch(() => {}); // race 结束后再 reject 时避免 unhandled rejection
  const connectTimer =
    connectTimeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          inner.abort();
        }, connectTimeoutMs)
      : null;
  let resp: Response;
  try {
    resp = await Promise.race([
      fetch(`/api/v1${url}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: body ? JSON.stringify(body) : undefined,
        signal: inner.signal,
      }),
      abortPromise,
    ]);
  } catch (err: unknown) {
    if (timedOut) throw new Error(timeoutMsg);
    const e = err as { name?: string };
    if (e?.name === "AbortError" || options?.signal?.aborted) return;
    throw err;
  } finally {
    if (connectTimer !== null) clearTimeout(connectTimer);
    // ✅ P2-8（2026-12-15 · 架构师审计）：**不再**在建连成功后摘掉 abort 监听 ——
    //    旧实现把它放在本 finally 里，建连一完成监听即被移除，此后用户点「停止」
    //    只能等下一个 chunk 到达（循环顶部才检查 signal.aborted）或空闲超时才生效
    //    （默认 45s），表现为取消「没反应」。监听改为保留到流结束（下方流式
    //    finally / 提前抛出分支统一摘除）。
  }
  const detachAbort = () => options?.signal?.removeEventListener("abort", onOuterAbort);
  if (!resp.ok) {
    // ✅ 2026-10-03：422 校验明细（detail 为数组）此前被丢弃，用户只看到
    //    「SSE 请求失败: 422」无从定位 —— 统一走 describeSseHttpError 翻译。
    detachAbort();
    throw new Error(await readSseHttpError(resp));
  }
  if (!resp.body) {
    detachAbort();
    throw new Error("SSE 响应体为空");
  }
  const idleTimeoutMs = options?.idleTimeoutMs ?? 45_000;
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const dispatchBlocks = (
    text: string,
    flushRemainder = false,
  ): Array<{ data?: string; heartbeat: boolean }> => {
    const out: Array<{ data?: string; heartbeat: boolean }> = [];
    const separator = /\r\n\r\n|\n\n|\r\r/;
    let match: RegExpExecArray | null;
    while ((match = separator.exec(text)) !== null) {
      out.push(parseSseEventBlock(text.slice(0, match.index)));
      text = text.slice(match.index + match[0].length);
    }
    if (flushRemainder && text.trim()) out.push(parseSseEventBlock(text));
    buffer = flushRemainder ? "" : text;
    return out;
  };
  try {
    while (true) {
      if (options?.signal?.aborted) break;
      let readResult: ReadableStreamReadResult<Uint8Array>;
      if (idleTimeoutMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          readResult = await Promise.race([
            reader.read(),
            // ✅ P2-8：读取阶段同样与「外层取消」赛跑 —— 内层 signal 一旦 abort
            //    立即决出（不依赖 fetch/ReadableStream 实现是否让 pending read
            //    拒绝），取消时延从「下一个心跳 / 45s 空闲超时」降到 0。
            abortPromise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error(
                      `SSE 数据流空闲超时（${Math.round(idleTimeoutMs / 1000)}s 无心跳或事件）：后台任务可能已失联`,
                    ),
                  ),
                idleTimeoutMs,
              );
            }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      } else {
        readResult = await Promise.race([reader.read(), abortPromise]);
      }
      if (readResult.done) {
        buffer += decoder.decode();
        for (const block of dispatchBlocks(buffer, true)) {
          if (block.heartbeat) options?.onHeartbeat?.();
          if (block.data !== undefined) {
            try {
              yield JSON.parse(block.data);
            } catch {
              /* 跳过非 JSON 数据 */
            }
          }
        }
        break;
      }
      buffer += decoder.decode(readResult.value, { stream: true });
      for (const block of dispatchBlocks(buffer)) {
        if (block.heartbeat) options?.onHeartbeat?.();
        if (block.data !== undefined) {
          try {
            yield JSON.parse(block.data);
          } catch {
            /* 跳过非 JSON 数据 */
          }
        }
      }
    }
  } catch (err: unknown) {
    const e = err as { name?: string };
    if (e?.name === "AbortError" || options?.signal?.aborted) return;
    throw err;
  } finally {
    reader.cancel().catch(() => {});
    // ✅ P2-8：流结束/取消/异常统一在此摘除外层 abort 监听（避免长生命周期
    //    AbortSignal 上残留闭包，也避免函数结束后仍触发 inner.abort）。
    detachAbort();
  }
}

/** SSE GET 流式请求辅助（用于 /system/activity/stream 等只读 SSE 端点） */
export async function* sseGetStream(
  url: string,
  options?: {
    signal?: AbortSignal;
    params?: Record<string, unknown>;
    onHeartbeat?: () => void;
    /**
     * 优雅停止信号：resolve 时立即 break 循环，走 reader.cancel() 优雅收尾，
     * 不触发浏览器 net::ERR_ABORTED（AbortController.abort() 会触发）。
     * 典型场景：React.StrictMode 开发态 mount→cleanup→mount 时关闭首次连接。
     */
    softStop?: Promise<void>;
  },
): AsyncGenerator<SseEvent> {
  if (options?.signal?.aborted) return;
  const query = options?.params
    ? "?" + new URLSearchParams(options.params as Record<string, string>).toString()
    : "";
  // ✅ 性能/健壮性：补齐「建连超时」防御（对齐 sseFetch）。此前 sseGetStream 仅依赖
  //    TaskStatusBar 的 30s 看门狗兜底，若后端在「建连阶段」挂死，fetch 会无限悬挂、
  //    卸载/看门狗都关不掉，造成连接泄漏。现对「响应头到达前」阶段加 30s 超时。
  const connectTimeoutMs = 30_000;
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  if (options?.signal) options.signal.addEventListener("abort", onOuterAbort, { once: true });
  const connectTimer = setTimeout(() => inner.abort(), connectTimeoutMs);
  const timeoutMsg = `后端连接超时（${Math.round(connectTimeoutMs / 1000)}s 无响应）：请确认后端服务是否正常运行（可查看 logs/backend.log）`;
  let resp: Response;
  try {
    resp = await Promise.race([
      fetch(`/api/v1${url}${query}`, {
        method: "GET",
        headers: { ...authHeaders() },
        signal: inner.signal,
      }),
      new Promise<never>((_, reject) => {
        inner.signal.addEventListener(
          "abort",
          () => {
            // ✅ R208：与 sseFetch 同口径 —— 内层 abort（含外层主动取消 /
            //    建连超时）一律让 Promise.race 决出，旧实现外层取消时不 reject
            //    ⇒ abortPromise 永不 settle，建连阶段取消后连接悬挂。取消语义
            //    由下方 catch 的 AbortError / signal.aborted 分支统一处理。
            const err = new Error(timeoutMsg);
            err.name = options?.signal?.aborted ? "AbortError" : "TimeoutError";
            reject(err);
          },
          { once: true },
        );
      }),
    ]);
  } catch (err: unknown) {
    const e = err as { name?: string };
    if (e?.name === "AbortError" || options?.signal?.aborted) return;
    throw err;
  } finally {
    clearTimeout(connectTimer);
    if (options?.signal) options.signal.removeEventListener("abort", onOuterAbort);
  }
  if (!resp.ok) {
    // ✅ 2026-10-03：与 sseFetch 同口径 —— 422 校验明细（detail 数组）翻译成
    //    可读消息，避免只看到裸状态码（此前 sseGetStream 连 detail 字符串都不解析）。
    throw new Error(await readSseHttpError(resp));
  }
  if (!resp.body) {
    throw new Error("SSE 响应体为空");
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let stoppedBySoftStop = false;
  try {
    while (true) {
      if (options?.signal?.aborted) break;
      let done = false;
      let value: Uint8Array | undefined;
      if (options?.softStop) {
        // softStop 先 resolve 则当作 "流结束" 处理（不抛 AbortError、不记 ERR_ABORTED）
        const race = await Promise.race([
          reader.read(),
          options.softStop.then((): SseSoftStopMarker => ({ _soft: true })),
        ]);
        if ("_soft" in race) {
          stoppedBySoftStop = true;
          break;
        }
        done = race.done;
        value = race.value;
      } else {
        const r = await reader.read();
        done = r.done;
        value = r.value;
      }
      if (done) break;
      buffer += decoder.decode(value!, { stream: true });
      const lines = buffer.split("\n\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith(": heartbeat")) {
          options?.onHeartbeat?.();
          continue;
        }
        if (line.startsWith("data: ")) {
          try {
            yield JSON.parse(line.slice(6));
          } catch {
            // skip 非 JSON 数据行
          }
        }
      }
    }
  } catch (err: unknown) {
    const e = err as { name?: string };
    if (e?.name === "AbortError" || options?.signal?.aborted) return;
    throw err;
  } finally {
    if (!stoppedBySoftStop) {
      // 异常退出路径：需要 reader.cancel() 来关闭流，避免浏览器资源泄漏
      reader.cancel().catch(() => {});
    } else {
      // ✅ BUG 修复（性能/泄漏）：softStop 优雅停止后**必须最终释放连接**。
      // 旧实现完全不调用 reader.cancel()，会让 fetch/Response 一直挂在 TCP 上：
      //   前端 → 浏览器连接句柄不释放；
      //   后端 → request.is_disconnected() 长期为 False，activity_broadcaster 的
      //          订阅队列残留（无上限 Set），每 10s 继续执行 2 条 SQL 构建快照
      //          并 yield 到无人读取的缓冲区（StrictMode 双挂载会持续累积）。
      // 这里「延迟一小段」再 cancel：等当前微任务与生成器收尾完成，既真正释放
      // 连接，又把 Chrome 119+ 记录的 net::ERR_ABORTED 降到最低（该警告只在
      // cancel 与浏览器判定窗口重叠时出现）。以「资源不泄漏」为优先。
      setTimeout(() => reader.cancel().catch(() => {}), 100);
    }
  }
  if (stoppedBySoftStop) return; // 明确标记：这是主动软关，不是异常
}

export default api;
