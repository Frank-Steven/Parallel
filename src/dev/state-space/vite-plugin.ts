import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { Plugin } from "vite";

export interface DevLevelEntry {
  path: string;
  id: string;
  title: string;
  chapter: string;
  isChallenge: boolean;
}

interface RawChapter {
  id: string;
  title: string;
  levels?: string[];
  challenges?: string[];
}

interface RawIndex {
  chapters?: RawChapter[];
  names?: Record<string, string>;
}

/**
 * 严格校验关卡路径必须位于仓库 levels/ 目录内且以 .json 结尾。
 * 兼容 "levels/1-1.json"、"1-1.json"、"/1-1.json"、"ex/ex1-1.json" 等常见形式。
 */
export function resolveSafeLevelPath(repoRoot: string, relPath: string): string | null {
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("/levels/")) {
    // 兼容前端 publicDir 根路径（如 "/1-1.json"），但拒绝系统绝对路径（如 "/etc/passwd"）
    if (!trimmed.endsWith(".json") || trimmed.includes("..")) return null;
    const stripped = trimmed.slice(1);
    const levelsRoot = resolve(repoRoot, "levels");
    const candidate = resolve(levelsRoot, stripped);
    const rel = relative(levelsRoot, candidate);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    return existsSync(candidate) ? candidate : null;
  }

  const normalized = trimmed.replace(/^\/+/, "");
  if (!normalized.endsWith(".json")) return null;

  const levelsRoot = resolve(repoRoot, "levels");
  const candidate = normalized.startsWith("levels/")
    ? resolve(repoRoot, normalized)
    : resolve(levelsRoot, normalized);
  const rel = relative(levelsRoot, candidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  if (existsSync(candidate)) {
    const st = statSync(candidate);
    if (!st.isFile()) return null;
    const realRoot = realpathSync(levelsRoot);
    const realCand = realpathSync(candidate);
    const realRel = relative(realRoot, realCand);
    if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) return null;
  }
  return candidate;
}

export function findSolverBinary(repoRoot: string): string | null {
  const isWin = process.platform === "win32";
  const candidates = isWin
    ? [
        resolve(repoRoot, "solver/build/parallel_solver.exe"),
        resolve(repoRoot, "solver/build-win/parallel_solver.exe"),
        resolve(repoRoot, "solver/build/Release/parallel_solver.exe"),
      ]
    : [
        resolve(repoRoot, "solver/build/parallel_solver"),
        resolve(repoRoot, "solver/build/Release/parallel_solver"),
      ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function readIndexEntries(
  repoRoot: string,
  indexRelPath: string,
  prefix: string,
): DevLevelEntry[] {
  const abs = resolve(repoRoot, indexRelPath);
  if (!existsSync(abs)) return [];
  const raw = JSON.parse(readFileSync(abs, "utf8")) as RawIndex;
  const names = raw.names ?? {};
  const entries: DevLevelEntry[] = [];

  for (const ch of raw.chapters ?? []) {
    const addFile = (file: string, isChallenge: boolean) => {
      const id = file.replace(/\.json$/i, "");
      const name = names[file] ?? "";
      const title = name ? `${id} · ${name}` : id;
      entries.push({
        path: `${prefix}${file}`,
        id,
        title,
        chapter: ch.title,
        isChallenge,
      });
    };
    for (const file of ch.levels ?? []) addFile(file, false);
    for (const file of ch.challenges ?? []) addFile(file, true);
  }
  return entries;
}

export function listAvailableLevels(repoRoot: string): DevLevelEntry[] {
  return [
    ...readIndexEntries(repoRoot, "levels/index.json", "levels/"),
    ...readIndexEntries(repoRoot, "levels/ex/index.json", "levels/ex/"),
  ];
}

function runSolverExport(
  solverBin: string,
  absLevelPath: string,
  maxStates: number,
  deadDepth: number,
): Promise<Buffer> {
  const args = [
    absLevelPath,
    "--export-graph",
    "--max-graph-states",
    String(maxStates),
  ];
  if (deadDepth >= 0) {
    args.push("--dead-depth", String(deadDepth));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      solverBin,
      args,
      {
        encoding: "buffer",
        maxBuffer: 128 * 1024 * 1024,
        timeout: maxStates > 300000 ? 120000 : 45000,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr?.toString("utf8").trim() || err.message;
          rejectPromise(new Error(detail));
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}

/** 仅在 Vite dev server 生效的本地状态空间导出中间件，不参与生产构建。 */
export function stateSpaceDevPlugin(repoRoot: string): Plugin {
  const cache = new Map<string, Buffer>();
  const MAX_CACHE = 6;

  return {
    name: "parallel-dev-state-space",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? "";
        if (!rawUrl.startsWith("/__dev/state-space/")) {
          next();
          return;
        }

        const url = new URL(rawUrl, "http://localhost");
        if (url.pathname === "/__dev/state-space/levels") {
          try {
            const levels = listAvailableLevels(repoRoot);
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ levels }));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: String(err) }));
          }
          return;
        }

        if (url.pathname === "/__dev/state-space/graph") {
          const levelParam = url.searchParams.get("level") ?? "";
          const absLevel = resolveSafeLevelPath(repoRoot, levelParam);
          if (!absLevel || !existsSync(absLevel)) {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: `无效或不存在的关卡路径：${levelParam}` }));
            return;
          }

          const solverBin = findSolverBinary(repoRoot);
          if (!solverBin) {
            res.statusCode = 503;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(
              JSON.stringify({
                error:
                  "未找到 solver/build/parallel_solver，请先执行 cmake -S solver -B solver/build && cmake --build solver/build -j",
              }),
            );
            return;
          }

          const rawMax = Number(url.searchParams.get("maxStates") ?? "300000");
          const maxStates = Number.isFinite(rawMax)
            ? Math.max(1, Math.min(2000000, Math.floor(rawMax)))
            : 300000;
          const rawDead = url.searchParams.get("deadDepth");
          const parsedDead = rawDead === null || rawDead === "" ? -1 : Number(rawDead);
          const deadDepth =
            Number.isFinite(parsedDead) && parsedDead >= 0
              ? Math.min(1000, Math.floor(parsedDead))
              : -1;

          const levelMtime = statSync(absLevel).mtimeMs;
          const solverMtime = statSync(solverBin).mtimeMs;
          const cacheKey = `${absLevel}|${levelMtime}|${solverMtime}|${maxStates}|${deadDepth}`;

          const cached = cache.get(cacheKey);
          if (cached) {
            cache.delete(cacheKey);
            cache.set(cacheKey, cached);
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/octet-stream");
            res.setHeader("X-Cache", "HIT");
            res.end(cached);
            return;
          }

          runSolverExport(solverBin, absLevel, maxStates, deadDepth)
            .then((buf) => {
              if (cache.size >= MAX_CACHE) {
                const oldestKey = cache.keys().next().value;
                if (oldestKey !== undefined) cache.delete(oldestKey);
              }
              cache.set(cacheKey, buf);
              res.statusCode = 200;
              res.setHeader("Content-Type", "application/octet-stream");
              res.setHeader("X-Cache", "MISS");
              res.end(buf);
            })
            .catch((err) => {
              res.statusCode = 500;
              res.setHeader("Content-Type", "application/json; charset=utf-8");
              res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
            });
          return;
        }

        next();
      });
    },
  };
}
