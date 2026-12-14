// @vitest-environment jsdom
/**
 * R252（2026-12-15）：输入覆盖台账面板 · 组件级测试。
 *
 * 背景：后端 `GET /api/v1/sse/input-coverage/{scheme_id}` 是「四项依据输入台账」
 * 的对外契约端点，批次 4 端点矩阵判定为「接入（面板直接可用）」，但前端零引用。
 *
 * 本文件锁定接线契约（红→绿）：
 *   1. 挂载即拉取台账，渲染四项来源的「已覆盖 / 总数」；
 *   2. 未覆盖项逐条可见（状态原因不得被吞掉），读取失败的数据源要显式告警；
 *   3. 空台账与请求失败各有独立状态，失败可重试；
 *   4. 刷新按钮重新拉取（不缓存旧快照）。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { InputCoveragePanel } from "../pages/schemeWorkbench/InputCoveragePanel";
import { inputCoverageApi } from "../api";
import type { InputCoverageResponse } from "../types/inputCoverage";

// vitest 未开 globals，RTL 自动清理不生效 —— 显式清理
afterEach(cleanup);
// 每个用例独立计数（mock 实现保留，仅清调用记录）
beforeEach(() => {
  vi.clearAllMocks();
});

// jsdom 缺 matchMedia / ResizeObserver，antd 会用到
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
  inputCoverageApi: { get: vi.fn() },
}));

const mockedGet = vi.mocked(inputCoverageApi.get);

const SNAPSHOT: InputCoverageResponse = {
  scheme_id: "s1",
  construction_scope: { items: ["深基坑开挖及支护"] },
  entries: [
    {
      source: "解析提取",
      key: "item-1",
      label: "工程概况",
      chars: 120,
      status: "available",
      note: "",
    },
    {
      source: "全局事实",
      key: "地层条件",
      label: "地层条件",
      chars: 80,
      status: "available",
      note: "",
    },
    {
      source: "方案名称施工内容",
      key: "深基坑开挖及支护",
      label: "深基坑开挖及支护",
      chars: 0,
      status: "empty",
      note: "无有效内容",
    },
    {
      source: "编制要求",
      key: "req-1",
      label: "危大工程清单",
      chars: 24,
      status: "filtered_conflict",
      note: "存在未裁决矛盾",
    },
  ],
  degraded: ["编制依据规范"],
  summary: {
    total: 4,
    available: 2,
    by_source: {
      解析提取: { total: 1, available: 1 },
      全局事实: { total: 1, available: 1 },
      方案名称施工内容: { total: 1, available: 0 },
      编制要求: { total: 1, available: 0 },
    },
  },
};

describe("InputCoveragePanel · 输入覆盖台账", () => {
  it("挂载即拉取，渲染来源覆盖数与未覆盖项原因", async () => {
    mockedGet.mockResolvedValue({ data: SNAPSHOT } as never);
    render(<InputCoveragePanel schemeId="s1" />);

    expect(mockedGet).toHaveBeenCalledWith("s1");
    // 来源摘要：四条来源各自显示「已覆盖 / 总数」
    expect(await screen.findByText("解析提取")).toBeTruthy();
    expect(screen.getAllByText("1/1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0/1").length).toBeGreaterThan(0);
    // 未覆盖项逐条可见（含状态原因）
    expect(screen.getByText("未覆盖项（2）")).toBeTruthy();
    expect(screen.getAllByText("深基坑开挖及支护").length).toBeGreaterThan(0);
    expect(screen.getByText("无有效内容")).toBeTruthy();
    expect(screen.getByText("矛盾未裁决已过滤")).toBeTruthy();
    // 读取失败的数据源显式告警
    expect(screen.getByText(/编制依据规范/)).toBeTruthy();
  });

  it("空台账渲染空态，不误报「全部覆盖」", async () => {
    mockedGet.mockResolvedValue({
      data: {
        scheme_id: "s2",
        construction_scope: { items: [] },
        entries: [],
        degraded: [],
        summary: { total: 0, available: 0, by_source: {} },
      } satisfies InputCoverageResponse,
    } as never);
    render(<InputCoveragePanel schemeId="s2" />);
    expect(await screen.findByText(/暂无输入台账/)).toBeTruthy();
    expect(screen.queryByText(/全部输入均已覆盖/)).toBeNull();
  });

  it("请求失败显示错误与重试入口，重试成功后恢复", async () => {
    mockedGet.mockRejectedValueOnce(new Error("方案不存在"));
    mockedGet.mockResolvedValueOnce({ data: SNAPSHOT } as never);
    render(<InputCoveragePanel schemeId="s1" />);

    expect(await screen.findByText(/输入覆盖台账加载失败/)).toBeTruthy();
    expect(screen.getByText("方案不存在")).toBeTruthy();
    // antd Button 会给两字中文自动插空格（「重 试」）
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect((await screen.findAllByText("1/1")).length).toBeGreaterThan(0);
    expect(mockedGet).toHaveBeenCalledTimes(2);
  });

  it("刷新按钮重新拉取（方案 id 变化时也重取）", async () => {
    mockedGet.mockResolvedValue({ data: SNAPSHOT } as never);
    const { rerender } = render(<InputCoveragePanel schemeId="s1" />);
    await screen.findAllByText("1/1");

    fireEvent.click(screen.getByRole("button", { name: /刷新/ }));
    await waitFor(() => expect(mockedGet).toHaveBeenCalledTimes(2));

    rerender(<InputCoveragePanel schemeId="s3" />);
    await waitFor(() => expect(mockedGet).toHaveBeenLastCalledWith("s3"));
    expect(mockedGet).toHaveBeenCalledTimes(3);
  });
});
