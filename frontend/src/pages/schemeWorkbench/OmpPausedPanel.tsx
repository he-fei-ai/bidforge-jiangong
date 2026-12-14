/**
 * ✅ R254（2026-12-15）：omp 挂起任务看板（人工介入）。
 *
 * 数据源（backend/app/routers/omp_agent.py）：
 *   GET  /api/v1/omp/agent/paused                → 挂起任务清单
 *   GET  /api/v1/omp/agent/paused/{task_id}      → 单任务现场详情
 *   POST /api/v1/omp/agent/paused/{task_id}/resume → 人工介入恢复（重跑主路径 + 降级链）
 *
 * 交互契约：
 *   1. 只展示当前方案的挂起任务（按 record.task.scheme_id 过滤），别的方案不混入；
 *   2. 失败与空态分离，失败可重试，不能把「查不到」显示成「无任务」；
 *   3. 恢复会重跑生成链，必须二次确认；完成后回调页面刷新目录。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Empty, Modal, Popconfirm, Space, Spin, Tag, Typography } from "antd";
import { ReloadOutlined, RobotOutlined } from "@ant-design/icons";

import { ompAgentApi } from "../../api";
import type { OmpPausedRecord } from "../../types/ompAgent";

const { Text } = Typography;

export interface OmpPausedPanelProps {
  schemeId: string;
  msg: { success: (content: string) => void; error: (content: string) => void };
  /** 恢复成功后刷新目录/章节（页面 load） */
  onResumed?: () => void | Promise<void>;
}

function errText(e: unknown): string {
  return (e as { message?: string })?.message || "请求失败，请稍后重试";
}

function pausedAtText(epochSec: number): string {
  if (!epochSec) return "-";
  const d = new Date(epochSec * 1000);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString();
}

export function OmpPausedPanel({ schemeId, msg, onResumed }: OmpPausedPanelProps) {
  const [items, setItems] = useState<OmpPausedRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<OmpPausedRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [resumingId, setResumingId] = useState("");

  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const resp = await ompAgentApi.listPaused();
      if (id !== requestId.current) return;
      const all = resp.data?.items || [];
      setItems(all.filter((r) => r.task?.scheme_id === schemeId));
    } catch (e: unknown) {
      if (id !== requestId.current) return;
      setItems([]);
      setError(errText(e));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [schemeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = async (taskId: string) => {
    setDetailOpen(true);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    try {
      const resp = await ompAgentApi.getPaused(taskId);
      setDetail(resp.data);
    } catch (e: unknown) {
      setDetailError(errText(e));
    } finally {
      setDetailLoading(false);
    }
  };

  const resume = async (taskId: string) => {
    setResumingId(taskId);
    try {
      const resp = await ompAgentApi.resume(taskId);
      if (resp.data?.paused) {
        msg.error(`恢复后任务仍挂起：${resp.data.reason || "请查看现场后人工处理"}`);
      } else {
        msg.success(`已恢复任务 ${taskId}，omp 主路径执行完成`);
      }
      await load();
      await onResumed?.();
    } catch (e: unknown) {
      msg.error(`恢复失败：${errText(e)}`);
    } finally {
      setResumingId("");
    }
  };

  return (
    <Card
      size="small"
      style={{ marginBottom: 8 }}
      title={
        <Space size={6}>
          <RobotOutlined />
          <Text strong style={{ fontSize: 13 }}>
            omp 挂起任务（人工介入）
          </Text>
          {items.length > 0 && <Tag color="red">{items.length} 个待处理</Tag>}
        </Space>
      }
      extra={
        <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          刷新
        </Button>
      }
    >
      {loading && (
        <Space size={8}>
          <Spin size="small" />
          <Text type="secondary">加载挂起任务…</Text>
        </Space>
      )}

      {!loading && error && (
        <Alert
          type="warning"
          showIcon
          message="挂起任务加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      )}

      {!loading && !error && items.length === 0 && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="本方案暂无挂起任务（omp 执行失败时会保留现场并出现在这里）"
        />
      )}

      {!loading && !error && items.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {items.map((r) => (
            <div
              key={r.task_id}
              style={{
                border: "1px solid rgba(127,127,127,0.25)",
                borderRadius: 4,
                padding: "6px 8px",
                fontSize: 12,
              }}
            >
              <Space wrap size={6}>
                <Tag color="blue">{r.task?.task_type || "generic"}</Tag>
                <Text code>{r.task_id}</Text>
                <Text type="secondary">挂起于 {pausedAtText(r.paused_at)}</Text>
              </Space>
              <div style={{ margin: "4px 0 6px", color: "#cf1322" }}>{r.result?.reason}</div>
              <Space wrap size={8}>
                <Button size="small" onClick={() => void openDetail(r.task_id)}>
                  查看现场
                </Button>
                <Popconfirm
                  title="恢复会重跑整条 omp 主路径（可能持续数分钟），确认继续？"
                  okText="确认恢复"
                  cancelText="取消"
                  onConfirm={() => void resume(r.task_id)}
                >
                  <Button size="small" type="primary" loading={resumingId === r.task_id}>
                    恢复
                  </Button>
                </Popconfirm>
              </Space>
            </div>
          ))}
        </div>
      )}

      <Modal
        title={`挂起现场：${detail?.task_id || ""}`}
        open={detailOpen}
        onCancel={() => setDetailOpen(false)}
        footer={[
          <Button key="close" onClick={() => setDetailOpen(false)}>
            关闭
          </Button>,
        ]}
        width={720}
        destroyOnHidden
      >
        {detailLoading && (
          <Space size={8}>
            <Spin size="small" />
            <Text type="secondary">读取现场…</Text>
          </Space>
        )}
        {!detailLoading && detailError && (
          <Alert type="error" showIcon message="现场读取失败" description={detailError} />
        )}
        {!detailLoading && !detailError && detail && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
            <div>
              <Text type="secondary">人工介入指引：</Text>
              <Text>{detail.result?.manual_review || "-"}</Text>
            </div>
            <div>
              <Text type="secondary">失败原因：</Text>
              <Text>{detail.result?.reason || "-"}</Text>
            </div>
            <div>
              <Text type="secondary">尝试次数：</Text>
              <Text>{detail.result?.attempts ?? 0}</Text>
            </div>
            <div>
              <Text type="secondary">错误链：</Text>
              {(detail.result?.errors || []).length === 0 ? (
                <Text type="secondary">-</Text>
              ) : (
                <ul style={{ margin: "2px 0 0", paddingLeft: 20 }}>
                  {(detail.result?.errors || []).map((err, i) => (
                    <li key={`${i}:${err}`}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <Text type="secondary">工作区（现场已保留）：</Text>
              <Text code>{detail.task?.workspace || "-"}</Text>
            </div>
            {detail.task?.instruction && (
              <div>
                <Text type="secondary">任务指令：</Text>
                <pre style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", fontSize: 12 }}>
                  {detail.task.instruction}
                </pre>
              </div>
            )}
            <div>
              <Text type="secondary">恢复地址：</Text>
              <Text code>{detail.resume_url || "-"}</Text>
            </div>
          </div>
        )}
      </Modal>
    </Card>
  );
}
