import express from "express";
import { createProxyMiddleware } from "http-proxy-middleware";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// Proxy /api/claude → api.anthropic.com (API key stays server-side)
app.use(
  "/api/claude",
  createProxyMiddleware({
    target: "https://api.anthropic.com",
    changeOrigin: true,
    pathRewrite: { "^/api/claude": "" },
    on: {
      proxyReq: (proxyReq) => {
        proxyReq.setHeader("x-api-key", process.env.ANTHROPIC_API_KEY || "");
        proxyReq.setHeader("anthropic-version", "2023-06-01");
        proxyReq.setHeader(
          "anthropic-dangerous-direct-browser-access",
          "true",
        );
      },
    },
  }),
);

// Serve Vite build output
app.use(express.static(join(__dirname, "dist")));

// SPA fallback — all non-API routes serve index.html
app.get("/{*splat}", (_req, res) => {
  res.sendFile(join(__dirname, "dist", "index.html"));
});

app.listen(PORT, () => {
  console.log(`NurtureBioDemo running on port ${PORT}`);
});
