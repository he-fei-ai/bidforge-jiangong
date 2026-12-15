import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Result, Typography } from "antd";

/**
 * 页面级渲染错误边界（R253）。
 *
 * 为什么需要：全仓此前**没有任何** `componentDidCatch` / `getDerivedStateFromError`，
 * 页面在渲染期抛错（图表渲染、第三方组件、脏数据引发的 undefined 访问）会被 React
 * 直接卸载整棵树 ⇒ **整站白屏**，用户看不到侧边栏、没有错误信息、也无法反馈。
 *
 * 边界放在「页面区」而不是最外层：`Layout`（侧边栏 / 顶栏）保持挂载，用户可以直接
 * 切到其它页面，不必刷新整站。
 *
 * ⚠️ 只兜**渲染期**异常；事件回调 / 异步请求里的异常仍由各自的 try/catch 与
 *    axios 拦截器负责（错误边界捕获不到它们，这是 React 的既定边界）。
 */
export interface ErrorBoundaryProps {
  children: ReactNode;
  /** 面板标题（默认「页面渲染出错」）。 */
  title?: string;
  /** 捕获回调（默认 console.error 记账）；用于上报或埋点。 */
  onError?: (error: unknown, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (this.props.onError) {
      this.props.onError(error, info);
      return;
    }
    // 默认记账：保留组件栈，便于从控制台/日志定位到具体页面组件
    console.error("[ErrorBoundary] 页面渲染异常：", error, info?.componentStack);
  }

  private handleRetry = (): void => {
    // 只重置边界状态并重新挂载子树，不刷新整页（保留当前路由与未保存的交互状态）
    this.setState({ error: null });
  };

  private handleBackHome = (): void => {
    window.location.assign("/");
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <Result
        status="error"
        title={this.props.title ?? "页面渲染出错"}
        subTitle={
          <>
            <Typography.Paragraph style={{ marginBottom: 4 }}>
              该页面在渲染时发生异常，已隔离，不影响其它页面。你可以重试，或返回首页继续操作。
            </Typography.Paragraph>
            <Typography.Paragraph type="secondary" copyable={{ text: error.message }} style={{ marginBottom: 0 }}>
              {error.message}
            </Typography.Paragraph>
          </>
        }
        extra={[
          <Button key="retry" type="primary" onClick={this.handleRetry}>
            重试
          </Button>,
          <Button key="home" onClick={this.handleBackHome}>
            返回首页
          </Button>,
        ]}
      />
    );
  }
}
