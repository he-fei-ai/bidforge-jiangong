// @vitest-environment jsdom
/**
 * R254（2026-12-15）：omp 挂起任务看板（人工介入）· 组件级测试。
 *
 * 背景：后端三个端点（GET /omp/agent/paused、GET /omp/agent/paused/{task_id}、
 * POST /omp/agent/paused/{task_id}/resume）是「omp 全链失败 → 挂起 → 人工介入」
 * 的唯一入口，批次 4 端点矩阵判定为「接入（人工介入看板）」，但前端零引用。
 *
 * 本文件锁定接线契约（红→绿）：
 *   1. 列表只展示当前方案的挂起任务（其它方案的任务不得混入）；
 *   2. 空态 / 加载失败（可重试）各自独立，不把失败伪装成「无任务」；
 *   3. 「查看现场」调用单任务详情端点，渲染 manual_review / 错误列表；
 *   4. 「恢复」必须二次确认，成功后回调页面刷新并重新拉列表。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { OmpPausedPanel } from "../pages/schemeWorkbench/OmpPausedPanel";
import { ompAgentApi } from "../api";
import type { OmpPausedRecord } from "../types/ompAgent";
import outlineTabSource from "../pages/schemeWorkbench/tabs/OutlineTab.tsx?raw";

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
  ompAgentApi: { listPaused: vi.fn(), getPaused: vi.fn(), resume: vi.fn() },
}));

const mockedList = vi.mocked(ompAgentApi.listPaused);
const mockedGet = vi.mocked(ompAgentApi.getPaused);
const mockedResume = vi.mocked(ompAgentApi.resume);

function record(taskId: string, schemeId: string): OmpPausedRecord {
  return {
    task_id: taskId,
    paused_at: 1765771200,
    engine: "omp",
    resume_url: `/api/v1/omp/agent/paused/${taskId}/resume`,
    task: {
      task_id: taskId,
      task_type: "outline",
      scheme_id: schemeId,
      instruction: "生成目录",
      workspace: "/tmp/omp-ws-1",
    },
    result: {
      ok: false,
      task_id: taskId,
      task_type: "outline",
      engine: "omp",
      requested_engine: "omp",
      status: "paused",
      paused: true,
      attempts: 2,
      errors: ["omp 超时", "降级链未启用"],
      reason: "omp 主路径与降级链均失败 ⇒ 任务挂起，待人工介入",
      manual_review: "请检查 omp 二进制与模型配置后重试",
      scene_preserved: true,
      meta: { workspace: "/tmp/omp-ws-1" },
    },
  };
}

const S1 = record("task-s1", "s1");
const S2 = record("task-s2", "s2");

describe("OmpPausedPanel · 挂起任务看板", () => {
  it("只展示当前方案的挂起任务", async () => {
    mockedList.mockResolvedValue({ data: { items: [S1, S2] } } as never);
    render(<OmpPausedPanel schemeId="s1" msg={{ success: vi.fn(), error: vi.fn() }} />);

    expect(await screen.findByText(/task-s1/)).toBeTruthy();
    expect(screen.queryByText(/task-s2/)).toBeNull();
    expect(mockedList).toHaveBeenCalledTimes(1);
  });

  it("空列表渲染空态，不显示错误", async () => {
    mockedList.mockResolvedValue({ data: { items: [] } } as never);
    render(<OmpPausedPanel schemeId="s1" msg={{ success: vi.fn(), error: vi.fn() }} />);

    expect(await screen.findByText(/本方案暂无挂起任务/)).toBeTruthy();
    expect(screen.queryByText(/挂起任务加载失败/)).toBeNull();
  });

  it("加载失败显示错误并可重试恢复", async () => {
    mockedList.mockRejectedValueOnce(new Error("网络中断"));
    mockedList.mockResolvedValueOnce({ data: { items: [S1] } } as never);
    render(<OmpPausedPanel schemeId="s1" msg={{ success: vi.fn(), error: vi.fn() }} />);

    expect(await screen.findByText(/挂起任务加载失败/)).toBeTruthy();
    expect(screen.getByText("网络中断")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText(/task-s1/)).toBeTruthy();
    expect(mockedList).toHaveBeenCalledTimes(2);
  });

  it("查看现场调用单任务详情端点，渲染人工介入指引", async () => {
    mockedList.mockResolvedValue({ data: { items: [S1] } } as never);
    mockedGet.mockResolvedValue({ data: S1 } as never);
    render(<OmpPausedPanel schemeId="s1" msg={{ success: vi.fn(), error: vi.fn() }} />);
    await screen.findByText(/task-s1/);

    fireEvent.click(screen.getByRole("button", { name: /查看现场/ }));
    expect(await screen.findByText(/请检查 omp 二进制与模型配置后重试/)).toBeTruthy();
    expect(mockedGet).toHaveBeenCalledWith("task-s1");
    expect(screen.getByText(/omp 超时/)).toBeTruthy();
  });

  it("恢复需二次确认，成功后回调刷新并重拉列表", async () => {
    mockedList.mockResolvedValue({ data: { items: [S1] } } as never);
    mockedResume.mockResolvedValue({
      data: { ...S1.result, ok: true, status: "completed", paused: false },
    } as never);
    const onResumed = vi.fn();
    render(
      <OmpPausedPanel
        schemeId="s1"
        msg={{ success: vi.fn(), error: vi.fn() }}
        onResumed={onResumed}
      />,
    );
    await screen.findByText(/task-s1/);

    fireEvent.click(screen.getByRole("button", { name: /恢\s*复/ }));
    fireEvent.click(await screen.findByRole("button", { name: /确认恢复/ }));

    await waitFor(() => expect(mockedResume).toHaveBeenCalledWith("task-s1"));
    await waitFor(() => expect(onResumed).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockedList).toHaveBeenCalledTimes(2));
  });

  it("入口挂在「目录生成」Tab，并沿用 ompTaskEnabled 显隐", () => {
    const src: string = outlineTabSource;
    expect(src).toContain("<OmpPausedPanel");
    expect(src).toContain("{ompTaskEnabled && (");
    expect(src).toContain("onResumed={onOutlineRestored}");
  });
});
