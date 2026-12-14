import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import http from "node:http";

/**
 * 自定义中间件：把 /api 路径的 OPTIONS CORS 预检转发到后端
 */
function corsPreflightProxy(): Connect.NextHandleFunction {
  const BACKEND = "http://localhost:8000";
  return (req, res, next) => {
    if (req.method === "OPTIONS" && req.url?.startsWith("/api")) {
      const url = new URL(req.url, BACKEND);
      const proxyReq = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: "OPTIONS",
          headers: req.headers,
        },
        (proxyRes) => {
          for (const [k, v] of Object.entries(proxyRes.headers)) {
            if (v !== undefined && v !== null) {
              res.setHeader(k, v as string);
            }
          }
          res.statusCode = proxyRes.statusCode || 200;
          proxyRes.pipe(res);
        },
      );
      proxyReq.on("error", () => {
        res.setHeader("Access-Control-Allow-Origin", (req.headers.origin as string) || "*");
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
        res.statusCode = 204;
        res.end();
      });
      proxyReq.end();
    } else {
      next();
    }
  };
}

export default defineConfig({
  plugins: [
    react(),
    {
      name: "cors-preflight-patch",
      configureServer(server) {
        // Connect 中间件栈在 .stack 属性里，手动插到第一个位置
        const middleware = corsPreflightProxy();
        server.middlewares.stack.unshift({
          route: "",
          handle: middleware,
        });
      },
    },
  ],
  server: {
    port: 5175,
    host: true,
    proxy: {
      // 前端 F-功能：提示词指标 / 硬编码同步挂根前缀（/system、/admin/prompts），
      // 不在 /api/v1 命名空间，需单独代理到后端 8000。
      "/system": { target: "http://localhost:8000", changeOrigin: true },
      "/admin": { target: "http://localhost:8000", changeOrigin: true },
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
        // SSE 长连接配置：10分钟超时 + ws支持 + 禁止代理缓冲
        timeout: 600_000,
        ws: true,
        configure: (proxy) => {
          // ✅ 判断 SSE 端点的统一函数：
          //   - /api/v1/sse/*        （主 SSE 命名空间，所有长任务）
          //   - /api/v1/*/start-sse  （业务 SSE 命名，如 bid-analysis）
          //   - /api/v1/system/activity/stream （系统状态栏实时推送）
          //   核心判据：路径名含 "sse" 关键字 或 以 "/stream" 结尾的长连接
          const isSSE = (url?: string) => {
            if (!url) return false;
            const lower = url.toLowerCase();
            return lower.includes("sse") || lower.endsWith("/stream") || lower.includes("/stream?");
          };

          // 后端不可达（未启动 / 崩溃 / 端口被占）时，http-proxy 默认直接断开与浏览器的
          // 连接，浏览器只报 net::ERR_ABORTED，看不出真实原因。这里改写成一个明确的
          // 502 响应，前端能正常解析 body，排查时一眼看到"后端不可达"。
          proxy.on("error", (err, _req, res) => {
            // WebSocket 升级失败时 res 是裸 Socket，没有 writeHead，跳过
            if (!res || typeof (res as { writeHead?: unknown }).writeHead !== "function") {
              return;
            }
            const response = res as import("node:http").ServerResponse;
            // 响应头已发出（如 SSE 已开始推流）时无法再改状态码，直接收尾
            if (response.headersSent || response.writableEnded) {
              response.end();
              return;
            }
            response.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
            // ECONNREFUSED 这类 AggregateError 的 message 为空，错误码在 code 上，两个都带上
            const e = err as NodeJS.ErrnoException;
            response.end(
              JSON.stringify({
                detail: "后端服务不可达，请确认 8000 端口已启动",
                target: "http://localhost:8000",
                reason: [e?.code, e?.message].filter(Boolean).join(" ") || String(err),
              }),
            );
          });
          proxy.on("proxyReq", (proxyReq, req) => {
            if (isSSE(req.url)) {
              proxyReq.setHeader("Cache-Control", "no-cache");
              proxyReq.setHeader("x-accel-buffering", "no");
            }
          });
          proxy.on("proxyRes", (proxyRes, req) => {
            if (isSSE(req.url)) {
              proxyRes.headers["cache-control"] = "no-cache";
              proxyRes.headers["x-accel-buffering"] = "no";
              proxyRes.headers["content-encoding"] = "none";
              proxyRes.headers["connection"] = "keep-alive";
            }
          });
        },
      },
    },
  },
  build: {
    outDir: "dist",
    // ✅ 2026-11-11：从 1500 KB 收紧到 800 KB，让「某个 lazy 页面拖入巨型
    //    模块」在构建日志里立刻可见（此前 1500 KB 会把工作台 chunk 的告警吃掉）。
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        // 拆包策略：把稳定不变的第三方依赖与频繁变动的业务代码分离，
        // 升级业务代码时用户浏览器无需重新下载 vendor chunk。
        // 注意：mermaid 故意不列在此处 —— 它内部大量使用动态 import 自行分包
        //      （flowDiagram / ganttDiagram / sequenceDiagram / katex ...），
        //      手动收编反而会把它们合并成一个巨型 chunk，劣化首屏。
        //
        // ✅ R251（2026-12-15）：vendor-antd 单 chunk 1.22MB（gzip 383KB）触顶，
        //    改为按**包边界**切分（不改任何业务导入，纯产物分包）：
        //      vendor-react       React 运行时（必须单例，最稳定）
        //      vendor-antd        antd 本体
        //      vendor-rc          antd 的 rc-* 组件基座（体积大、变动独立）
        //      vendor-antd-icons  图标集（按需 tree-shake 后仍很大）
        //      vendor-markdown    既有分组（marked + dompurify）
        //    其它 node_modules 交给 rollup 默认行为（含 mermaid 的自行分包）。
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) {
            return "vendor-react";
          }
          if (id.includes("@ant-design/icons")) return "vendor-antd-icons";
          if (/[\\/]node_modules[\\/]antd[\\/]/.test(id)) return "vendor-antd";
          if (/[\\/]node_modules[\\/](rc-[^\\/]+|@rc-component[\\/][^\\/]+)[\\/]/.test(id)) return "vendor-rc";
          if (/[\\/]node_modules[\\/](marked|dompurify)[\\/]/.test(id)) return "vendor-markdown";
          return undefined;
        },
      },
    },
  },
});
