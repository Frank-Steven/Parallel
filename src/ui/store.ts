/** 设置与进度的 localStorage 持久化。 */

export const FIRST_LEVEL = "/intro/1.json";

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
  keymap: Keymap;
}

/** 一个存档槽：当前进行到的关卡 + 已解锁列表 + 最后更新时间。 */
export interface SaveSlot {
  current: string;
  unlocked: string[];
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
      keymap: { ...DEFAULT_KEYMAP, ...raw?.keymap },
    };
  } catch {
    return {
      volumes: { ...DEFAULT_SETTINGS.volumes },
      fullscreen: DEFAULT_SETTINGS.fullscreen,
      keymap: { ...DEFAULT_KEYMAP },
    };
  }
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function normalizeSlots(raw: unknown): (SaveSlot | null)[] {
  const list = Array.isArray(raw) ? (raw as (SaveSlot | null)[]) : [];
  return Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => {
    const slot = list[i];
    return slot && typeof slot.current === "string"
      ? {
          current: slot.current,
          unlocked: Array.isArray(slot.unlocked) ? slot.unlocked : [slot.current],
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

/** 「新游戏」使用的槽位：第一个空槽；没有空槽则用活动槽（兜底 1 号槽）。 */
export function pickNewGameSlot(): number {
  const data = loadData();
  const empty = data.slots.findIndex((slot) => slot === null);
  if (empty >= 0) return empty;
  return data.active ?? 0;
}

/** 进入关卡时记录：写入活动槽（未指定则写入最近的槽，兜底 1 号槽）。 */
export function recordLevelStarted(url: string): void {
  const data = loadData();
  let index = data.active;
  if (index === null) {
    let bestIndex = -1;
    let bestTime = -1;
    data.slots.forEach((slot, i) => {
      if (slot && slot.updatedAt > bestTime) {
        bestTime = slot.updatedAt;
        bestIndex = i;
      }
    });
    index = bestIndex >= 0 ? bestIndex : 0;
  }
  const unlocked = new Set(data.slots[index]?.unlocked ?? []);
  unlocked.add(url);
  data.slots[index] = { current: url, unlocked: [...unlocked], updatedAt: Date.now() };
  data.active = index;
  saveData(data);
}

/** 通关时记录（当前与 recordLevelStarted 相同；解锁后续关卡的逻辑随关卡选择加入）。 */
export function recordLevelCleared(url: string): void {
  recordLevelStarted(url);
}
