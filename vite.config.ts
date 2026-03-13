import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  return {
    plugins: [react()],
    optimizeDeps: {
      include: ["webr"],
    },
    server: {
      proxy: {
        "/api/claude": {
          target: "https://api.anthropic.com",
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/claude/, ""),
          configure: (proxy) => {
            proxy.on("proxyReq", (proxyReq, req) => {
              // Prefer client-supplied key over env var
              const clientKey = req.headers["x-anthropic-key"] as string | undefined;
              proxyReq.setHeader("x-api-key", clientKey || env.ANTHROPIC_API_KEY || "");
              proxyReq.setHeader("anthropic-version", "2023-06-01");
              proxyReq.setHeader("anthropic-dangerous-direct-browser-access", "true");
            });
          },
        },
        "/api/query": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
        "/api/render": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
        "/api/rstat": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
        "/api/r-packages": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
        "/api/httpgd": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
        "/api/sandbox": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
      },
    },
  };
});
