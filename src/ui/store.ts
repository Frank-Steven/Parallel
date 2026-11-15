/** 设置与进度的 localStorage 持久化。 */

export const FIRST_LEVEL = "/intro/1.json";

export interface Settings {
  /** 音量分组（0–100），见 docs/audio.md：音乐 / 音效 / UI */
  volumes: { music: number; sfx: number; ui: number };
  fullscreen: boolean;
}

export interface Progress {
  /** 当前进行到的关卡 URL */
  current: string;
  /** 已解锁的关卡 URL */
  unlocked: string[];
  updatedAt: number;
}

const SETTINGS_KEY = "parallel:settings";
const PROGRESS_KEY = "parallel:progress";

const DEFAULT_SETTINGS: Settings = {
  volumes: { music: 80, sfx: 80, ui: 80 },
  fullscreen: false,
};

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as
      | Partial<Settings>
      | null;
    return {
      volumes: { ...DEFAULT_SETTINGS.volumes, ...raw?.volumes },
      fullscreen: raw?.fullscreen ?? DEFAULT_SETTINGS.fullscreen,
    };
  } catch {
    return { ...DEFAULT_SETTINGS, volumes: { ...DEFAULT_SETTINGS.volumes } };
  }
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadProgress(): Progress | null {
  try {
    const raw = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "null") as Progress | null;
    return raw && typeof raw.current === "string" ? raw : null;
  } catch {
    return null;
  }
}

export function saveProgress(progress: Progress): void {
  localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
}

export function clearProgress(): void {
  localStorage.removeItem(PROGRESS_KEY);
}

/** 进入关卡时记录：当前关卡 + 解锁列表。 */
export function recordLevelStarted(url: string): void {
  const progress = loadProgress();
  const unlocked = new Set(progress?.unlocked ?? []);
  unlocked.add(url);
  saveProgress({ current: url, unlocked: [...unlocked], updatedAt: Date.now() });
}

/** 通关时记录（当前与 recordLevelStarted 相同；解锁后续关卡的逻辑随关卡选择加入）。 */
export function recordLevelCleared(url: string): void {
  recordLevelStarted(url);
}
