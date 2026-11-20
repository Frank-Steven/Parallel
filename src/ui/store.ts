/** 设置与进度的 localStorage 持久化。 */

import { levelName } from "./levels";

/** 可重绑定的动作。方向键永远是移动的备选键，不占用绑定槽。 */
export type KeyAction =
  | "up"
  | "down"
  | "left"
  | "right"
  | "undo"
  | "reset"
  | "confirm"
  | "back";

export type Keymap = Record<KeyAction, string>;

/** 键位的显示名（内部存储用 event.key；特殊键用图标表示）。 */
export function keyName(key: string): string {
  const special: Record<string, string> = {
    " ": "␣",
    spacebar: "␣",
    escape: "⎋",
    esc: "⎋",
    enter: "↵",
    backspace: "⌫",
    delete: "⌦",
    tab: "⇥",
    shift: "⇧",
    control: "⌃",
    alt: "⌥",
    meta: "⌘",
    arrowup: "↑",
    arrowdown: "↓",
    arrowleft: "←",
    arrowright: "→",
  };
  const named = special[key.toLowerCase()];
  if (named) return named;
  return key.length === 1 ? key.toUpperCase() : key;
}

export const KEY_ACTION_LABELS: Record<KeyAction, string> = {
  up: "上移",
  down: "下移",
  left: "左移",
  right: "右移",
  undo: "撤销",
  reset: "重置",
  confirm: "确认",
  back: "返回",
};

const DEFAULT_KEYMAP: Keymap = {
  up: "w",
  down: "s",
  left: "a",
  right: "d",
  undo: "z",
  reset: "r",
  confirm: " ",
  back: "Escape",
};

export interface Settings {
  /** 音量分组（0–100），见 docs/audio.md：音乐 / 音效 / UI */
  volumes: { music: number; sfx: number; ui: number };
  fullscreen: boolean;
  /** 虚拟按键（gameboy 模式）：true/false 显式开关；"auto" = 移动设备竖屏比例时默认启用 */
  virtualButtons: boolean | "auto";
  keymap: Keymap;
}

/** 一个存档槽：当前进行到的关卡 + 已解锁列表 + 已通关列表 + 最后更新时间。 */
export interface SaveSlot {
  current: string;
  unlocked: string[];
  cleared: string[];
  updatedAt: number;
}

export const SAVE_SLOT_COUNT = 3;

interface SavesData {
  /** 活动槽位（新进度写入这里）；可以指向空槽（新游戏进行中） */
  active: number | null;
  slots: (SaveSlot | null)[];
}

const SETTINGS_KEY = "parallel:settings";
const SAVES_KEY = "parallel:saves";
/** 旧版单存档（仅迁移用） */
const PROGRESS_KEY = "parallel:progress";

const DEFAULT_SETTINGS: Settings = {
  volumes: { music: 80, sfx: 80, ui: 80 },
  fullscreen: false,
  virtualButtons: "auto",
  keymap: DEFAULT_KEYMAP,
};

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as
      | Partial<Settings>
      | null;
    return {
      volumes: { ...DEFAULT_SETTINGS.volumes, ...raw?.volumes },
      fullscreen: raw?.fullscreen ?? DEFAULT_SETTINGS.fullscreen,
      virtualButtons:
        typeof raw?.virtualButtons === "boolean"
          ? raw.virtualButtons
          : DEFAULT_SETTINGS.virtualButtons,
      keymap: { ...DEFAULT_KEYMAP, ...raw?.keymap },
    };
  } catch {
    return {
      volumes: { ...DEFAULT_SETTINGS.volumes },
      fullscreen: DEFAULT_SETTINGS.fullscreen,
      virtualButtons: DEFAULT_SETTINGS.virtualButtons,
      keymap: { ...DEFAULT_KEYMAP },
    };
  }
}

/** 设置变化事件（虚拟按键模式等需要即时重评估的设置用，main.ts 监听）。 */
export const SETTINGS_CHANGED = "parallel:settings-changed";

export function saveSettings(settings: Settings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED));
}

function normalizeSlots(raw: unknown): (SaveSlot | null)[] {
  const list = Array.isArray(raw) ? (raw as (SaveSlot | null)[]) : [];
  return Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => {
    const slot = list[i];
    return slot && typeof slot.current === "string"
      ? {
          // 旧档可能存的是不带斜杠的文件名：统一补成 URL 形式
          current: slot.current.startsWith("/") ? slot.current : `/${slot.current}`,
          unlocked: Array.isArray(slot.unlocked)
            ? slot.unlocked.map((u) => (u.startsWith("/") ? u : `/${u}`))
            : [slot.current],
          cleared: Array.isArray(slot.cleared)
            ? slot.cleared.map((u) => (u.startsWith("/") ? u : `/${u}`))
            : [],
          updatedAt: typeof slot.updatedAt === "number" ? slot.updatedAt : 0,
        }
      : null;
  });
}

function loadData(): SavesData {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVES_KEY) ?? "null") as Partial<SavesData> | null;
    if (raw && Array.isArray(raw.slots)) {
      const active =
        typeof raw.active === "number" && raw.active >= 0 && raw.active < SAVE_SLOT_COUNT
          ? raw.active
          : null;
      return { active, slots: normalizeSlots(raw.slots) };
    }
  } catch {
    /* 数据损坏按无存档处理 */
  }
  // 旧版单进度迁移到 1 号槽
  try {
    const old = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "null") as SaveSlot | null;
    if (old && typeof old.current === "string") {
      const data: SavesData = { active: 0, slots: normalizeSlots([old]) };
      localStorage.removeItem(PROGRESS_KEY);
      saveData(data);
      return data;
    }
  } catch {
    /* 忽略损坏的旧数据 */
  }
  return { active: null, slots: normalizeSlots(null) };
}

function saveData(data: SavesData): void {
  localStorage.setItem(SAVES_KEY, JSON.stringify(data));
}

export function loadSaves(): (SaveSlot | null)[] {
  return loadData().slots;
}

export function setActiveSlot(index: number): void {
  const data = loadData();
  data.active = index;
  saveData(data);
}

/** 最近更新的存档（主菜单「继续」用）。 */
export function latestSave(): { index: number; slot: SaveSlot } | null {
  const { slots } = loadData();
  let best: { index: number; slot: SaveSlot } | null = null;
  slots.forEach((slot, index) => {
    if (slot && (!best || slot.updatedAt > best.slot.updatedAt)) best = { index, slot };
  });
  return best;
}

/** 写入进度的槽位：活动槽（未指定则最近的槽，兜底 1 号槽）。 */
function pickWriteIndex(data: SavesData): number {
  if (data.active !== null) return data.active;
  let bestIndex = -1;
  let bestTime = -1;
  data.slots.forEach((slot, i) => {
    if (slot && slot.updatedAt > bestTime) {
      bestTime = slot.updatedAt;
      bestIndex = i;
    }
  });
  return bestIndex >= 0 ? bestIndex : 0;
}

/** 进入关卡时记录：写入活动槽（未指定则写入最近的槽，兜底 1 号槽）。 */
export function recordLevelStarted(url: string): void {
  const data = loadData();
  const index = pickWriteIndex(data);
  const slot = data.slots[index];
  const unlocked = new Set(slot?.unlocked ?? []);
  unlocked.add(url);
  data.slots[index] = {
    current: url,
    unlocked: [...unlocked],
    cleared: slot?.cleared ?? [],
    updatedAt: Date.now(),
  };
  data.active = index;
  saveData(data);
}

/**
 * 通关时记录：标记已通关并解锁下一关（流程顺序由关卡清单决定，
 * 见 ui/levels.ts），当前进度推进到下一关；已是最后一关则停在原关。
 */
export function recordLevelCleared(url: string, next: string | null): void {
  const data = loadData();
  const index = pickWriteIndex(data);
  const slot = data.slots[index];
  const unlocked = new Set(slot?.unlocked ?? []);
  unlocked.add(url);
  if (next) unlocked.add(next);
  const cleared = new Set(slot?.cleared ?? []);
  cleared.add(url);
  data.slots[index] = {
    current: next ?? url,
    unlocked: [...unlocked],
    cleared: [...cleared],
    updatedAt: Date.now(),
  };
  data.active = index;
  saveData(data);
}

/** 活动存档（关卡选择页展示进度用）。 */
export function activeSlot(): { index: number; slot: SaveSlot } | null {
  const data = loadData();
  if (data.active === null) return null;
  const slot = data.slots[data.active];
  return slot ? { index: data.active, slot } : null;
}

/** 活动存档的一行简介（主菜单/关卡进度页展示用）：「存档 N · 当前关」，无活动存档为 null。 */
export function activeSaveLabel(): string | null {
  const active = activeSlot();
  return active ? `存档 ${active.index + 1} · ${levelName(active.slot.current)}` : null;
}

/** 在指定槽位开始全新游戏：覆盖该槽为初始进度（只解锁起始关）并设为活动槽。 */
export function startNewGame(index: number, firstUrl: string): void {
  const data = loadData();
  data.slots[index] = {
    current: firstUrl,
    unlocked: [firstUrl],
    cleared: [],
    updatedAt: Date.now(),
  };
  data.active = index;
  saveData(data);
}
