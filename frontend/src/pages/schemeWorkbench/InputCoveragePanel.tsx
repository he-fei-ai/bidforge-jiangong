/**
 * ✅ R252（2026-12-15）：四项依据「输入覆盖台账」面板。
 *
 * 数据源：`GET /api/v1/sse/input-coverage/{scheme_id}`（只读、确定性、无 AI）。
 * 设计目的：把「解析提取 / 全局事实 / 方案名称施工内容 / 编制要求」等输入
 * 是否真正进入生成链路，从静默丢失变成可见台账 —— 未覆盖项必须显示状态原因，
 * 读取失败的数据源单独告警，不能把「查不到」伪装成「全绿」。
 *
 * 交互契约：挂载即拉取；方案 id 变化重取；刷新不缓存；失败可重试。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Empty, Space, Spin, Tag, Typography } from "antd";
import { ApartmentOutlined, ReloadOutlined } from "@ant-design/icons";

import { inputCoverageApi } from "../../api";
import type { InputCoverageEntry, InputCoverageResponse } from "../../types/inputCoverage";

const { Text } = Typography;

/** 来源展示顺序（与后端 input_coverage 的 SRC_* 常量同源）。 */
const SOURCE_ORDER = [
  "解析提取",
  "全局事实",
  "方案名称施工内容",
  "编制要求",
  "方案名称解析",
  "编制依据规范",
];

const STATUS_LABEL: Record<string, string> = {
  available: "已覆盖",
  empty: "无有效内容",
  not_success: "解析未成功",
  filtered_unresolved: "待人工裁决已过滤",
  filtered_conflict: "矛盾未裁决已过滤",
  filtered_stale: "来源过期已过滤",
  filtered_simulated: "AI 模拟值已过滤",
};

function statusLabel(status: string): string {
  return STATUS_LABEL[status] || status || "未知状态";
}

function entryStatusColor(status: string): string {
  if (status === "empty" || status === "not_success") return "red";
  if (status.startsWith("filtered_")) return "orange";
  return "default";
}

export function InputCoveragePanel({ schemeId }: { schemeId: string }) {
  const [data, setData] = useState<InputCoverageResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // 方案切换 / 连点刷新时只认最后一次请求的回包
  const requestId = useRef(0);

  const load = useCallback(async () => {
    if (!schemeId) return;
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    setData(null);
    try {
      const resp = await inputCoverageApi.get(schemeId);
      if (id !== requestId.current) return;
      setData(resp.data);
    } catch (e: unknown) {
      if (id !== requestId.current) return;
      setError((e as { message?: string })?.message || "请求失败，请稍后重试");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [schemeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const total = data?.summary.total ?? 0;
  const available = data?.summary.available ?? 0;
  const bySource = data?.summary.by_source ?? {};
  const degraded = data?.degraded ?? [];
  const scopeItems = data?.construction_scope.items ?? [];
  const notAvailable: InputCoverageEntry[] = (data?.entries ?? []).filter(
    (e) => e.status !== "available",
  );
  // 后端固定回传六项来源的计数；再并入调用方未来新增的来源键，避免静默漏显
  const sources = Array.from(new Set([...SOURCE_ORDER, ...Object.keys(bySource)]));

  return (
    <Card
      size="small"
      style={{ marginBottom: 8 }}
      title={
        <Space size={6}>
          <ApartmentOutlined />
          <Text strong style={{ fontSize: 13 }}>
            输入覆盖台账（四项依据）
          </Text>
          {data && (
            <Tag color={available === total ? "green" : "orange"}>
              已覆盖 {available}/{total}
            </Tag>
          )}
        </Space>
      }
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void load()}
        >
          刷新
        </Button>
      }
    >
      {loading && (
        <div style={{ padding: "8px 0" }}>
          <Space size={8}>
            <Spin size="small" />
            <Text type="secondary">加载中…</Text>
          </Space>
        </div>
      )}

      {!loading && error && (
        <Alert
          type="warning"
          showIcon
          message="输入覆盖台账加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      )}

      {!loading && !error && data && total === 0 && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无输入台账：请先解析资料并生成全局事实后再查看"
        />
      )}

      {!loading && !error && data && total > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
            {sources.map((src) => {
              const stat = bySource[src];
              if (!stat) return null;
              return (
                <span key={src} style={{ fontSize: 12 }}>
                  <Text>{src}</Text>
                  <Text type={stat.available === stat.total ? "success" : "warning"}>
                    {" "}
                    {stat.available}/{stat.total}
                  </Text>
                </span>
              );
            })}
          </div>

          {scopeItems.length > 0 && (
            <div style={{ fontSize: 12 }}>
              <Text type="secondary">方案名称解析出的施工内容：</Text>
              <Text>{scopeItems.join("、")}</Text>
            </div>
          )}

          {degraded.length > 0 && (
            <Alert
              type="warning"
              showIcon
              message={`以下数据源读取失败，台账可能不完整：${degraded.join("、")}`}
            />
          )}

          {notAvailable.length === 0 ? (
            <Text type="success" style={{ fontSize: 12 }}>
              全部输入均已覆盖
            </Text>
          ) : (
            <div>
              <Text strong style={{ fontSize: 12 }}>
                未覆盖项（{notAvailable.length}）
              </Text>
              <ul style={{ margin: "4px 0 0", paddingLeft: 20, fontSize: 12 }}>
                {notAvailable.map((e) => (
                  <li key={`${e.source}:${e.key}`}>
                    <Text>{e.label || e.key}</Text>
                    <Tag
                      color={entryStatusColor(e.status)}
                      style={{ marginLeft: 8, fontSize: 11 }}
                    >
                      {statusLabel(e.status)}
                    </Tag>
                    <Text type="secondary" style={{ marginLeft: 6, fontSize: 11 }}>
                      {e.source}
                      {e.note ? ` · ${e.note}` : ""}
                    </Text>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
