import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: "127.0.0.1",
    proxy: {
      // 서버의 Host·Origin 검사를 통과하도록 개발 프록시가 서버 주소로 바꿔 보낸다.
      "/api": { target: "http://127.0.0.1:4800", changeOrigin: true, configure: (p) => p.on("proxyReq", (req) => req.removeHeader("origin")) },
    },
  },
  build: { outDir: "dist", sourcemap: false },
});
