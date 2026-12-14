/**
 * ✅ R253（2026-12-15）：目录模板实例化入口。
 *
 * 数据源：
 *   `POST /api/v1/projects/{project_id}/schemes/{scheme_id}/outline/instantiate?dry_run=`
 *   - dry_run=true（默认）只预览：按方案名称选模板 → 用**已确认事实**填充 → 返回目录树；
 *   - dry_run=false 整表重建 sections（后端另有目录/正文生成中 409 守卫）。
 *
 * 交互契约：
 *   1. 打开即预览，不直接改库；未命中依赖标「缺：xxx」，不生成「按实际情况确定」；
 *   2. 应用必须二次确认（整表重建不可撤销），成功回调页面刷新目录；
 *   3. 开关关闭（404 未启用）/ 409 生成中等错误留在弹窗内可读，不弹全局错误。
 */
import { useCallback, useState } from "react";
import {
  Alert,
  Button,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Tree,
  Typography,
} from "antd";
import type { TreeDataNode } from "antd";
import { ExperimentOutlined, ReloadOutlined } from "@ant-design/icons";

import { outlineInstanceApi } from "../../api";
import type { OutlineInstanceNode, OutlineInstancePreview } from "../../types/outlineInstance";

const { Text } = Typography;

/** 只注入页面已有的 message 能力，避免把 antd 静态方法引进来。 */
export interface InstantiateMsg {
  success: (content: string) => void;
  error: (content: string) => void;
}

export interface OutlineInstantiateButtonProps {
  projectId: string;
  schemeId: string;
  msg: InstantiateMsg;
  disabled?: boolean;
  /** 应用成功后刷新目录树（页面 load） */
  onApplied?: () => void | Promise<void>;
}

function errText(e: unknown): string {
  return (e as { message?: string })?.message || "请求失败，请稍后重试";
}

/** 后端开关关闭时是 404 +「…功能未启用」；与其它 404（方案不存在）区分开。 */
function isFeatureDisabled(e: unknown): boolean {
  const err = e as { message?: string; response?: { status?: number } };
  return err?.response?.status === 404 && /未启用/.test(err?.message || "");
}

function statusTag(node: OutlineInstanceNode) {
  if (node.fact_status === "resolved") {
    return <Tag color="green">已填充</Tag>;
  }
  if (node.fact_status === "partial") {
    return (
      <Space size={4}>
        <Tag color="orange">部分填充</Tag>
        <Tag color="orange">缺：{(node.missing_fact_deps || []).join("、")}</Tag>
      </Space>
    );
  }
  if (node.fact_status === "missing") {
    return <Tag color="red">缺失：{(node.missing_fact_deps || []).join("、")}</Tag>;
  }
  return null;
}

function toTreeData(nodes: OutlineInstanceNode[], parentKey = ""): TreeDataNode[] {
  return nodes.map((node, idx) => {
    const key = `${parentKey}/${idx}:${node.title}`;
    return {
      key,
      title: (
        <Space size={6}>
          <Text>{node.title}</Text>
          {statusTag(node)}
        </Space>
      ),
      children: node.children?.length ? toTreeData(node.children, key) : undefined,
    };
  });
}

export function OutlineInstantiateButton({
  projectId,
  schemeId,
  msg,
  disabled,
  onApplied,
}: OutlineInstantiateButtonProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<OutlineInstancePreview | null>(null);
  const [error, setError] = useState("");
  const [disabledByFlag, setDisabledByFlag] = useState(false);
  const [applyError, setApplyError] = useState("");

  const load = useCallback(async () => {
    if (!projectId || !schemeId) return;
    setLoading(true);
    setError("");
    setApplyError("");
    setDisabledByFlag(false);
    setPreview(null);
    try {
      const resp = await outlineInstanceApi.preview(projectId, schemeId);
      setPreview(resp.data);
    } catch (e: unknown) {
      if (isFeatureDisabled(e)) {
        setDisabledByFlag(true);
      } else {
        setError(errText(e));
      }
    } finally {
      setLoading(false);
    }
  }, [projectId, schemeId]);

  const openModal = () => {
    setOpen(true);
    void load();
  };

  const apply = async () => {
    setApplying(true);
    setApplyError("");
    try {
      await outlineInstanceApi.apply(projectId, schemeId);
      msg.success("已按模板实例化并写入当前目录（原目录已被整表重建）");
      setOpen(false);
      await onApplied?.();
    } catch (e: unknown) {
      setApplyError(errText(e));
    } finally {
      setApplying(false);
    }
  };

  const stats = preview?.stats;

  return (
    <>
      <Button icon={<ExperimentOutlined />} onClick={openModal} disabled={disabled}>
        模板实例化预览
      </Button>
      <Modal
        title="目录模板实例化（按名称选模板 + 已确认事实填充）"
        open={open}
        onCancel={() => setOpen(false)}
        width={760}
        destroyOnHidden
        footer={[
          <Button key="close" onClick={() => setOpen(false)}>
            关闭
          </Button>,
          <Button key="reload" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
            重新预览
          </Button>,
          preview && preview.tree.length > 0 ? (
            <Popconfirm
              key="apply"
              title="将整表重建当前目录，现有目录结构会被模板覆盖（不可撤销）"
              okText="确认覆盖"
              cancelText="取消"
              onConfirm={() => void apply()}
            >
              <Button type="primary" danger loading={applying}>
                应用为当前目录
              </Button>
            </Popconfirm>
          ) : null,
        ]}
      >
        {loading && (
          <div style={{ padding: "16px 0" }}>
            <Space size={8}>
              <Spin size="small" />
              <Text type="secondary">正在按模板与已确认事实实例化…</Text>
            </Space>
          </div>
        )}

        {!loading && disabledByFlag && (
          <Alert
            type="info"
            showIcon
            message="目录模板实例化功能未启用"
            description={
              <span>
                后端开关 <Text code>outline_instantiate_enabled</Text> 当前为关闭（默认值）。
                启用后可预览标准模板与已确认事实的填充结果；本弹窗不会改动现有目录。
              </span>
            }
          />
        )}

        {!loading && !disabledByFlag && error && (
          <Alert
            type="error"
            showIcon
            message="模板实例化预览失败"
            description={error}
            action={
              <Button size="small" onClick={() => void load()}>
                重试
              </Button>
            }
          />
        )}

        {!loading && !disabledByFlag && preview && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Space wrap size={8}>
              <Tag color="blue">模板：{preview.template_key}</Tag>
              <Text type="secondary" style={{ fontSize: 12 }}>
                参与匹配的已确认事实 {preview.facts_total} 条
              </Text>
            </Space>
            {stats && (
              <Text style={{ fontSize: 12 }}>
                节点 {stats.nodes} · 已填充 {stats.resolved} · 部分 {stats.partial} · 缺失{" "}
                {stats.missing} · 无依赖 {stats.no_dependency}
              </Text>
            )}
            <Alert
              type="warning"
              showIcon
              message="未命中的事实依赖标为「缺：xxx」，生成正文时需人工补齐，不会自动编造"
            />
            {preview.tree.length === 0 ? (
              <Text type="secondary">模板未返回任何节点</Text>
            ) : (
              <div style={{ maxHeight: 380, overflowY: "auto" }}>
                <Tree
                  treeData={toTreeData(preview.tree)}
                  defaultExpandAll
                  selectable={false}
                  showLine={{ showLeafIcon: false }}
                />
              </div>
            )}
            {applyError && (
              <Alert type="error" showIcon message="应用失败" description={applyError} />
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
