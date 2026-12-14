// @vitest-environment jsdom
/**
 * R253（2026-12-15）：目录模板实例化入口 · 组件级测试。
 *
 * 背景：后端 `POST /api/v1/projects/{project_id}/schemes/{scheme_id}/outline/instantiate`
 * （query `dry_run`，默认 true）是「按名称选模板 → 已确认事实填充 → 返回目录树」的
 * 对外契约端点，受 `outline_instantiate_enabled`（默认关闭）控制；批次 4 端点矩阵
 * 判定为「接入（模板实例化入口）」，但前端零引用。
 *
 * 本文件锁定接线契约（红→绿）：
 *   1. 点击入口先 dry_run 预览，渲染模板键 / 覆盖率统计 / 节点事实状态；
 *   2. 开关关闭（后端 404「未启用」）要给出可操作提示，而不是通用报错；
 *   3. 预览后才允许「应用为当前目录」，apply 必须传 dry_run=false 并回调刷新；
 *   4. 应用失败（如 409 生成中）错误留在弹窗内可读。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { OutlineInstantiateButton } from "../pages/schemeWorkbench/OutlineInstantiateModal";
import { outlineInstanceApi } from "../api";
import type { OutlineInstancePreview } from "../types/outlineInstance";

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
});

const jsdomWindow = window as unknown as { matchMedia?: (query: string) => unknown };
if (!jsdomWindow.matchMedia) {
  jsdomWindow.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}
const jsdomGlobal = globalThis as unknown as {
  ResizeObserver?: new () => { observe(): void; unobserve(): void; disconnect(): void };
};
if (!jsdomGlobal.ResizeObserver) {
  jsdomGlobal.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

vi.mock("../api", () => ({
  outlineInstanceApi: { preview: vi.fn(), apply: vi.fn() },
}));

const mockedPreview = vi.mocked(outlineInstanceApi.preview);
const mockedApply = vi.mocked(outlineInstanceApi.apply);

const PREVIEW: OutlineInstancePreview = {
  enabled: true,
  dry_run: true,
  template_key: "foundation_pit",
  facts_total: 2,
  stats: { nodes: 3, resolved: 1, partial: 1, missing: 1, no_dependency: 0 },
  tree: [
    {
      title: "工程概况",
      content_type: "text",
      fact_deps: [],
      fact_status: "no_dependency",
      children: [],
    },
    {
      title: "地质条件",
      content_type: "text",
      fact_deps: ["地层"],
      fact_values: { 地层: { value: "粉质黏土", source_ref: "地勘#3", fact_id: "f1" } },
      fact_status: "resolved",
      children: [],
    },
    {
      title: "基坑支护",
      content_type: "text",
      fact_deps: ["支护形式", "监测"],
      fact_values: { 支护形式: { value: "桩锚", source_ref: "方案#1", fact_id: "f2" } },
      fact_status: "partial",
      missing_fact_deps: ["监测"],
      children: [],
    },
  ],
};

function renderButton(onApplied = vi.fn()) {
  render(
    <OutlineInstantiateButton
      projectId="p1"
      schemeId="s1"
      msg={{ success: vi.fn(), error: vi.fn() }}
      onApplied={onApplied}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /模板实例化/ }));
  return onApplied;
}

describe("OutlineInstantiateButton · 目录模板实例化", () => {
  it("点击后 dry_run 预览，渲染模板键 / 统计 / 节点事实状态", async () => {
    mockedPreview.mockResolvedValue({ data: PREVIEW } as never);
    renderButton();

    expect(mockedPreview).toHaveBeenCalledWith("p1", "s1");
    expect(await screen.findByText(/foundation_pit/)).toBeTruthy();
    expect(screen.getByText(/节点 3/)).toBeTruthy();
    expect(screen.getByText(/已填充 1/)).toBeTruthy();
    expect(screen.getByText(/缺失 1/)).toBeTruthy();
    expect(screen.getByText("工程概况")).toBeTruthy();
    expect(screen.getByText("地质条件")).toBeTruthy();
    expect(screen.getByText(/缺：监测/)).toBeTruthy();
  });

  it("开关关闭（404 未启用）给出可操作提示，不渲染应用按钮", async () => {
    mockedPreview.mockRejectedValue(
      Object.assign(new Error("目录模板实例化功能未启用"), {
        response: { status: 404 },
      }),
    );
    renderButton();

    expect(await screen.findByText(/目录模板实例化功能未启用/)).toBeTruthy();
    expect(screen.getByText(/outline_instantiate_enabled/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /应用为当前目录/ })).toBeNull();
  });

  it("预览成功后二次确认应用，dry_run=false 并回调刷新", async () => {
    mockedPreview.mockResolvedValue({ data: PREVIEW } as never);
    mockedApply.mockResolvedValue({
      data: { enabled: true, dry_run: false, template_key: "foundation_pit", stats: PREVIEW.stats },
    } as never);
    const onApplied = renderButton();
    await screen.findByText("工程概况");

    fireEvent.click(screen.getByRole("button", { name: /应用为当前目录/ }));
    // Popconfirm 二次确认（整表重建不可撤销）
    fireEvent.click(await screen.findByRole("button", { name: /确认覆盖/ }));

    await waitFor(() => expect(mockedApply).toHaveBeenCalledWith("p1", "s1"));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
  });

  it("应用失败（409 生成中）错误留在弹窗内可读", async () => {
    mockedPreview.mockResolvedValue({ data: PREVIEW } as never);
    mockedApply.mockRejectedValue(
      Object.assign(new Error("本方案正文正在后台生成中（content），请等待生成完成"), {
        response: { status: 409 },
      }),
    );
    renderButton();
    await screen.findByText("工程概况");

    fireEvent.click(screen.getByRole("button", { name: /应用为当前目录/ }));
    fireEvent.click(await screen.findByRole("button", { name: /确认覆盖/ }));

    expect(await screen.findByText(/正文正在后台生成中/)).toBeTruthy();
  });
});
