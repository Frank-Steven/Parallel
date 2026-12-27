import type { ResumeIntent } from "./types";

export const HEALTH_SESSION_KEY = "parallel:health-session";

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface HealthSessionData {
  resume?: ResumeIntent;
  /** L3 自动重载时间戳（滚动窗口 5 分钟） */
  reloadTimes: number[];
  /** 按关卡 URL 统计的自动恢复（L2/L3 回跳）尝试时间戳（滚动窗口 10 分钟） */
  levelAttempts: Record<string, number[]>;
  booting?: boolean;
  lastBootAt?: number;
}

const RELOAD_WINDOW_MS = 5 * 60_000;
const RELOAD_MAX_PER_WINDOW = 2;
const LEVEL_WINDOW_MS = 10 * 60_000;
/** 同一关卡 10 分钟内最多自动重进 2 次（第 3 次起不再自动跳回该关，改回菜单，防 F5/F6 死循环） */
const LEVEL_MAX_AUTO_ATTEMPTS = 2;

export function loadHealthSession(store: KeyValueStore): HealthSessionData {
  try {
    const raw = JSON.parse(store.getItem(HEALTH_SESSION_KEY) ?? "null") as Partial<HealthSessionData> | null;
    if (raw && typeof raw === "object") {
      return {
        resume: raw.resume,
        reloadTimes: Array.isArray(raw.reloadTimes) ? raw.reloadTimes.filter((t): t is number => typeof t === "number") : [],
        levelAttempts:
          raw.levelAttempts && typeof raw.levelAttempts === "object" && !Array.isArray(raw.levelAttempts)
            ? raw.levelAttempts
            : {},
        booting: Boolean(raw.booting),
        lastBootAt: typeof raw.lastBootAt === "number" ? raw.lastBootAt : undefined,
      };
    }
  } catch {
    /* 损坏按空账本处理 */
  }
  return { reloadTimes: [], levelAttempts: {} };
}

export function saveHealthSession(store: KeyValueStore, data: HealthSessionData): void {
  try {
    store.setItem(HEALTH_SESSION_KEY, JSON.stringify(data));
  } catch {
    /* sessionStorage 不可用时降级（无跨刷新记忆但不影响运行） */
  }
}

export function writeResumeIntent(store: KeyValueStore, intent: ResumeIntent): void {
  const data = loadHealthSession(store);
  data.resume = intent;
  saveHealthSession(store, data);
}

export function consumeResumeIntent(store: KeyValueStore, now: number, maxAgeMs = 30_000): ResumeIntent | null {
  const data = loadHealthSession(store);
  const intent = data.resume ?? null;
  if (data.resume !== undefined) {
    delete data.resume;
    saveHealthSession(store, data);
  }
  if (!intent || typeof intent.ts !== "number") return null;
  if (now - intent.ts < 0 || now - intent.ts > maxAgeMs) return null;
  if (intent.kind === "level" && typeof intent.url !== "string") return null;
  return intent;
}

export function canAutoReload(store: KeyValueStore, now: number): boolean {
  const data = loadHealthSession(store);
  const recent = data.reloadTimes.filter((t) => now - t >= 0 && now - t < RELOAD_WINDOW_MS);
  return recent.length < RELOAD_MAX_PER_WINDOW;
}

export function recordAutoReload(store: KeyValueStore, now: number): void {
  const data = loadHealthSession(store);
  data.reloadTimes = data.reloadTimes.filter((t) => now - t >= 0 && now - t < RELOAD_WINDOW_MS);
  data.reloadTimes.push(now);
  saveHealthSession(store, data);
}

export function canAutoEnterLevel(store: KeyValueStore, now: number, url: string): boolean {
  const data = loadHealthSession(store);
  const list = (data.levelAttempts[url] ?? []).filter((t) => now - t >= 0 && now - t < LEVEL_WINDOW_MS);
  return list.length < LEVEL_MAX_AUTO_ATTEMPTS;
}

export function recordAutoLevelAttempt(store: KeyValueStore, now: number, url: string): void {
  const data = loadHealthSession(store);
  for (const k of Object.keys(data.levelAttempts)) {
    const filtered = data.levelAttempts[k].filter((t) => now - t >= 0 && now - t < LEVEL_WINDOW_MS);
    if (filtered.length > 0) data.levelAttempts[k] = filtered;
    else delete data.levelAttempts[k];
  }
  const list = data.levelAttempts[url] ?? [];
  list.push(now);
  data.levelAttempts[url] = list;
  saveHealthSession(store, data);
}

/** 标记本次启动开始；返回上一次启动是否未能完成（用于启动即崩检测）。 */
export function markBootStart(store: KeyValueStore, now: number): boolean {
  const prev = loadHealthSession(store);
  const unclean = prev.booting === true;
  saveHealthSession(store, { ...prev, booting: true, lastBootAt: now });
  return unclean;
}

export function markBootComplete(store: KeyValueStore): void {
  const data = loadHealthSession(store);
  data.booting = false;
  saveHealthSession(store, data);
}
