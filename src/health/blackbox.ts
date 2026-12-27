import type { HealthLogRecord } from "./types";

export const HEALTH_LOG_KEY = "parallel:health-log";
const MAX_LOG_RECORDS = 10;

const recentErrors: { t: number; text: string }[] = [];
const recentInputs: { t: number; key: string }[] = [];
let lastKeyAt = -1;
let installed = false;

function pushBounded<T>(arr: T[], item: T, max: number): void {
  arr.push(item);
  while (arr.length > max) arr.shift();
}

function formatArg(a: unknown): string {
  try {
    if (a instanceof Error) return a.stack || `${a.name}: ${a.message}`;
    if (typeof a === "string") return a;
    return JSON.stringify(a) ?? String(a);
  } catch {
    return String(a);
  }
}

/** 安装黑匣子（幂等）：镜像捕获 console.error/warn、window 未捕获异常与最近按键摘要。 */
export function installBlackbox(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    try {
      pushBounded(recentErrors, { t: performance.now(), text: args.map(formatArg).join(" ").slice(0, 600) }, 50);
    } catch { /* ignore */ }
    origError(...args);
  };
  console.warn = (...args: unknown[]) => {
    try {
      pushBounded(recentErrors, { t: performance.now(), text: `[warn] ${args.map(formatArg).join(" ").slice(0, 400)}` }, 50);
    } catch { /* ignore */ }
    origWarn(...args);
  };

  window.addEventListener(
    "keydown",
    (e) => {
      try {
        lastKeyAt = performance.now();
        if (!e.repeat) pushBounded(recentInputs, { t: Math.round(performance.now()), key: e.key.slice(0, 24) }, 40);
      } catch { /* ignore */ }
    },
    true,
  );

  window.addEventListener("error", (e) => {
    try {
      const text = e.error instanceof Error ? e.error.stack || e.error.message : e.message || "window.error";
      pushBounded(recentErrors, { t: performance.now(), text: String(text).slice(0, 600) }, 50);
    } catch { /* ignore */ }
  });
  window.addEventListener("unhandledrejection", (e) => {
    try {
      const text = formatArg(e.reason).slice(0, 600);
      pushBounded(recentErrors, { t: performance.now(), text: `[unhandledrejection] ${text}` }, 50);
    } catch { /* ignore */ }
  });
}

export function getBlackboxBuffers(): {
  lastKeyAt: number;
  recentErrors: { t: number; text: string }[];
  recentInputs: { t: number; key: string }[];
} {
  return {
    lastKeyAt,
    recentErrors: [...recentErrors],
    recentInputs: [...recentInputs],
  };
}

export function loadHealthLog(store?: Pick<Storage, "getItem"> | null): HealthLogRecord[] {
  try {
    const s = store ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!s) return [];
    const arr = JSON.parse(s.getItem(HEALTH_LOG_KEY) ?? "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

/** 追加一条留证记录（最多保留 10 条；配额满时逐次丢弃最旧条目重试，仍失败静默返回 false）。 */
export function appendHealthLog(record: HealthLogRecord, store?: Storage | null): boolean {
  try {
    const s = store ?? (typeof localStorage !== "undefined" ? localStorage : null);
    if (!s) return false;
    const list = loadHealthLog(s);
    list.push(record);
    while (list.length > MAX_LOG_RECORDS) list.shift();
    while (list.length > 0) {
      try {
        s.setItem(HEALTH_LOG_KEY, JSON.stringify(list));
        return true;
      } catch {
        list.shift();
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** 读取某槽/全部存档摘要（不含完整原文，用于默认报告）。 */
export function collectSavesSummary(): { v: unknown; active: unknown; slots: unknown[] } | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = JSON.parse(localStorage.getItem("parallel:saves") ?? "null");
    if (!raw || !Array.isArray(raw.slots)) return null;
    return {
      v: raw.v,
      active: raw.active,
      slots: raw.slots.map((s: Record<string, unknown> | null) =>
        s
          ? {
              current: s.current ?? null,
              clearedCount: Array.isArray(s.cleared) ? s.cleared.length : 0,
              updatedAt: s.updatedAt ?? null,
              collectibleCount: Array.isArray(s.collectibles) ? s.collectibles.length : undefined,
            }
          : null,
      ),
    };
  } catch {
    return null;
  }
}
