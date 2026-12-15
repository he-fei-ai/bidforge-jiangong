// @vitest-environment jsdom
/**
 * R253（2026-12-15）：前端**渲染错误边界**。
 *
 * 缺陷：全仓没有 ErrorBoundary（`componentDidCatch` / `getDerivedStateFromError`
 * 零命中）。任何页面在渲染期抛错（图表渲染、第三方组件、脏数据导致的
 * `Cannot read properties of undefined`）都会被 React 直接卸载整棵树 ——
 * 表现为**整站白屏**，用户连侧边栏和「换个页面」都点不了，也没有任何错误信息
 * 可反馈；`main.tsx` 的 <React.StrictMode> 下也没有兜底。
 *
 * 判定口径：
 *  * 子组件抛错 ⇒ 显示可读的错误面板（不是白屏），并且**不卸载兄弟 UI**；
 *  * 面板上的「重试」必须能真正重置边界状态并重新挂载子树（不是刷新整页）；
 *  * `App.tsx` 必须把页面区（Suspense/Routes）包在错误边界内，侧边栏保持可用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import ErrorBoundary from "../components/ErrorBoundary";
// ✅ 源码锁走 vite ?raw 范式（vitest ESM 下无 __dirname，readFileSync+resolve 会被 tsc 拒）
import appSource from "../App.tsx?raw";

// React 18 在 DEV 下捕获到渲染错误后会**同步重试一次**该组件（便于定位），
// 所以「只抛一次」的桩会被重试成功、边界根本不触发 —— 这里用可切换的开关：
// 需要边界生效时保持抛错，验证「重试按钮」时才在点击前关掉抛错。
let shouldThrow = true;

function Boom() {
  if (shouldThrow) {
    throw new Error("图表渲染崩溃（测试桩）");
  }
  return <div>页面内容正常</div>;
}

beforeEach(() => {
  shouldThrow = true;
  // React 会把边界捕获到的错误打到 console.error，测试里静音避免噪音
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  it("renders healthy children untouched", () => {
    render(
      <ErrorBoundary>
        <div>正常页面</div>
      </ErrorBoundary>,
    );
    expect(screen.getByText("正常页面")).toBeTruthy();
    expect(screen.queryByText(/页面渲染出错/)).toBeNull();
  });

  it("shows a readable panel instead of a blank screen when a child throws", () => {
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByText(/页面渲染出错/)).toBeTruthy();
    expect(screen.getByText(/图表渲染崩溃（测试桩）/)).toBeTruthy();
  });

  it("does not unmount siblings outside the boundary", () => {
    render(
      <div>
        <nav>侧边栏</nav>
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      </div>,
    );
    expect(screen.getByText("侧边栏")).toBeTruthy();
    expect(screen.getByText(/页面渲染出错/)).toBeTruthy();
  });

  it("retry button resets the boundary and re-mounts the subtree", () => {
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByText(/页面渲染出错/)).toBeTruthy();
    // 关掉抛错后再点「重试」：边界重置状态并重新挂载子树（不刷新整页）
    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(screen.getByText("页面内容正常")).toBeTruthy();
  });

  it("calls onError hook with the thrown error", () => {
    const onError = vi.fn();
    render(
      <ErrorBoundary onError={onError}>
        <Boom />
      </ErrorBoundary>,
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).toContain("图表渲染崩溃");
  });
});

describe("App 把页面区包进错误边界（源码锁）", () => {
  it("App.tsx imports and mounts ErrorBoundary around the routed pages", () => {
    expect(appSource).toMatch(/import\s+ErrorBoundary\s+from\s+["']\.\/components\/ErrorBoundary["']/);
    expect(appSource).toMatch(/<ErrorBoundary[\s>]/);
    // 页面区（Suspense/路由）必须在边界内部：出现顺序 = 开标签在 Suspense 之前
    expect(appSource.indexOf("<ErrorBoundary")).toBeLessThan(appSource.indexOf("<Suspense"));
    expect(appSource.lastIndexOf("</ErrorBoundary>")).toBeGreaterThan(appSource.lastIndexOf("</Suspense>"));
  });
});
