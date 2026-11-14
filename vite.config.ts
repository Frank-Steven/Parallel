import { defineConfig } from "vite";

export default defineConfig({
  root: "src",
  // 关卡 JSON 作为静态资源挂载到 /，并随构建拷贝到 dist
  publicDir: "../levels",
  build: {
    outDir: "../dist",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
    // 当前仓库路径含冒号（C:CPP），会被 Vite 的 fs 白名单误判，开发模式下关闭严格检查
    fs: { strict: false },
  },
});
