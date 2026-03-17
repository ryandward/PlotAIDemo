import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(() => {
  return {
    plugins: [react()],
    optimizeDeps: {
      include: ["webr"],
    },
    server: {
      proxy: {
        "/api/claude": {
          target: "http://localhost:3000",
          changeOrigin: true,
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
        "/api/advisor-status": {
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
