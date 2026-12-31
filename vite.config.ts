import { defineConfig } from "vite";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stateSpaceDevPlugin } from "./src/dev/state-space/vite-plugin";

const REPO_ROOT = fileURLToPath(new URL(".", import.meta.url));

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version?: string };

function resolveGitSha(): string {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    const envSha = process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA || "";
    return envSha ? envSha.slice(0, 7) : "unknown";
  }
}

export default defineConfig({
  root: "src",
  plugins: [stateSpaceDevPlugin(REPO_ROOT)],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version ?? "0.0.0"),
    __GIT_SHA__: JSON.stringify(resolveGitSha()),
  },
  // 相对基座：web 版可从子路径/任意目录被伺服（Tauri 下同样适用）
  base: "./",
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
