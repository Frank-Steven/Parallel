/** 设置与进度的 localStorage 持久化。 */

import { chapterAllFiles, levelIndex, levelName, levelUrl } from "./levels";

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

/** 键名显示平台：Mac/移动端用图标，Windows/Linux 用文字。 */
export type KeyPlatform = "mac" | "windows" | "linux" | "mobile" | "other";

function detectKeyPlatform(): KeyPlatform {
  if (typeof navigator === "undefined") return "mac";
  const ua = navigator.userAgent ?? "";
  const platform = navigator.platform ?? "";
  // iPadOS 13+ 会把 platform 报成 MacIntel，用触摸点数区分平板与 Mac
  const touchMac = platform === "MacIntel" && (navigator.maxTouchPoints ?? 0) > 1;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua) || touchMac) return "mobile";
  if (/Mac/i.test(platform) || /Mac OS X/i.test(ua)) return "mac";
  if (/Win/i.test(platform) || /Windows/i.test(ua)) return "windows";
  if (/Linux/i.test(platform) || /Linux/i.test(ua)) return "linux";
  return "other";
}

const KEY_PLATFORM = detectKeyPlatform();

/** 其余特殊键的图标；Mac/移动端与 Windows/Linux 共用。 */
const SPECIAL_KEYS: Record<string, string> = {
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
  capslock: "⇪",
  numlock: "⇭",
  scrolllock: "⤓",
  insert: "⎀",
  printscreen: "⎙",
  pause: "⎉",
  home: "⇱",
  end: "⇲",
  pageup: "⇞",
  pagedown: "⇟",
  contextmenu: "☰",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
};

/** 按平台取键名：Mac/移动端保留图标，Windows/Linux 的五个修饰键改文字。 */
export function keyNameForPlatform(key: string, platform: KeyPlatform): string {
  const lower = key.toLowerCase();
  const icons = platform === "mac" || platform === "mobile";
  if (!icons) {
    const text: Record<string, string> = {
      escape: "ESC",
      esc: "ESC",
      shift: "SHIFT",
      control: "CTRL",
      alt: "ALT",
      meta: platform === "windows" ? "WIN" : platform === "linux" ? "SUPER" : "META",
    };
    const namedText = text[lower];
    if (namedText) return namedText;
  }
  const named = SPECIAL_KEYS[lower];
  if (named) return named;
  if (/^f\d{1,2}$/i.test(key)) return key.toUpperCase();
  return key.length === 1 ? key.toUpperCase() : key;
}

/** 键位的显示名（内部存储用 event.key；特殊键按平台显示图标或文字）。 */
export function keyName(key: string): string {
  return keyNameForPlatform(key, KEY_PLATFORM);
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

export const DEFAULT_KEYMAP: Keymap = {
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
  /** 虚拟按键的尺寸倍率（设置/画面的「按键尺寸」滑条，见 gameboy.ts vpadSpec） */
  gameboyScale: number;
  keymap: Keymap;
}

/** 一个存档槽：当前进行到的关卡 + 已解锁列表 + 已通关列表 + 最后更新时间。 */
export interface SaveSlot {
  current: string;
  unlocked: string[];
  cleared: string[];
  updatedAt: number;
  /** 已完成收藏品自动入册（首开或盖印揭示）记录的章节 id */
  collectibleSeen?: string[];
  /** 已做过「主线通关印章盖下仪式」的章节 id（解锁下一章时的盖章+新卡入册流程） */
  stampedChapters?: string[];
  /** 已读过的收藏品卡片 id（未在列表中的卡片显示白色小灯未读标记） */
  readCollectibles?: string[];
}

export const SAVE_SLOT_COUNT = 3;

interface SavesData {
  /** 结构版本（见 SAVES_VERSION）；旧档没有该字段 */
  v?: number;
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
  gameboyScale: 1,
  keymap: DEFAULT_KEYMAP,
};

/** 按键尺寸倍率的合法范围（滑条档位 4/9–1，见 settings.ts GB_SCALE_STEPS；
 *  存储值宽松校验，下限须 ≤ 最小档位，否则最小档落回默认值） */
export const GAMEBOY_SCALE_MIN = 0.4;
export const GAMEBOY_SCALE_MAX = 1.5;

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as
      | Partial<Settings>
      | null;
    const scale = raw?.gameboyScale;
    return {
      volumes: { ...DEFAULT_SETTINGS.volumes, ...raw?.volumes },
      fullscreen: raw?.fullscreen ?? DEFAULT_SETTINGS.fullscreen,
      virtualButtons:
        typeof raw?.virtualButtons === "boolean"
          ? raw.virtualButtons
          : DEFAULT_SETTINGS.virtualButtons,
      gameboyScale:
        typeof scale === "number" && scale >= GAMEBOY_SCALE_MIN && scale <= GAMEBOY_SCALE_MAX
          ? scale
          : DEFAULT_SETTINGS.gameboyScale,
      keymap: { ...DEFAULT_KEYMAP, ...raw?.keymap },
    };
  } catch {
    return {
      volumes: { ...DEFAULT_SETTINGS.volumes },
      fullscreen: DEFAULT_SETTINGS.fullscreen,
      virtualButtons: DEFAULT_SETTINGS.virtualButtons,
      gameboyScale: DEFAULT_SETTINGS.gameboyScale,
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

/** 存档结构版本：v2 起带版本号，v3 起关卡换新（8 章 × 8 关）。改名迁移只在版本
 *  升级时跑一次——每次读取都迁移会把新写入的 URL 再次映射走（新旧文件名互相
 *  占用，映射表不是幂等的）；低版本逐级链式迁移（v1 → v2 → v3）。 */
const SAVES_VERSION = 3;

/** 章节重排（全部压缩到五章、每章最多 8 关）改名的关卡：v1 档 URL 迁移到 v2 文件名。 */
const RENAMED_LEVELS: Record<string, string> = {
  "/4-1.json": "/3-5.json",
  "/4-2.json": "/3-6.json",
  "/4-3.json": "/3-7.json",
  "/4-4.json": "/3-8.json",
  "/4-5.json": "/4-1.json",
  "/4-6.json": "/4-2.json",
  "/5-1.json": "/4-3.json",
  "/5-2.json": "/4-4.json",
  "/5-3.json": "/4-5.json",
  "/5-4.json": "/4-6.json",
  "/5-5.json": "/4-7.json",
  "/6-1.json": "/4-5.json",
  "/6-2.json": "/4-6.json",
  "/6-3.json": "/4-7.json",
};

/** v2 流程（五章 29 关，按顺序展开）。 */
const V2_FLOW = [
  "1-1", "1-2", "1-3",
  "2-1", "2-2", "2-3", "2-4",
  "3-1", "3-2", "3-3", "3-4", "3-5", "3-6", "3-7", "3-8",
  "4-1", "4-2", "4-3", "4-4", "4-5", "4-6", "4-7", "4-8",
  "5-1", "5-2", "5-3", "5-4", "5-5", "5-6",
];

/** v2 → v3：关卡全部换新（8 章 × 8 关），旧关不复存在，按流程位置顺移
 *  （旧第 i 关 → 新第 i 关），保住「玩到流程的哪个位置」。 */
const RENAMED_LEVELS_V3: Record<string, string> = Object.fromEntries(
  V2_FLOW.map((name, i) => [`/${name}.json`, `/${Math.floor(i / 8) + 1}-${(i % 8) + 1}.json`]),
);

/** URL 逐级迁移到当前版本（fromVersion = 数据里的版本号，缺失按 v1）。 */
function migrateLevelUrl(url: string, fromVersion: number): string {
  let u = url.startsWith("/") ? url : `/${url}`;
  if (fromVersion < 2) u = RENAMED_LEVELS[u] ?? u;
  if (fromVersion < 3) u = RENAMED_LEVELS_V3[u] ?? u;
  return u;
}

function normalizeSlots(raw: unknown, fromVersion: number): (SaveSlot | null)[] {
  const list = Array.isArray(raw) ? (raw as (SaveSlot | null)[]) : [];
  return Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => {
    const slot = list[i];
    if (!slot || typeof slot.current !== "string") return null;
    const seen = Array.isArray(slot.collectibleSeen)
      ? slot.collectibleSeen.filter((id): id is string => typeof id === "string")
      : [];
    return {
      // 旧档可能存的是不带斜杠的文件名：统一补成 URL 形式；改名迁移按版本号只做一次
      current: migrateLevelUrl(slot.current, fromVersion),
      unlocked: Array.isArray(slot.unlocked)
        ? slot.unlocked.map((u) => migrateLevelUrl(u, fromVersion))
        : [migrateLevelUrl(slot.current, fromVersion)],
      cleared: Array.isArray(slot.cleared)
        ? slot.cleared.map((u) => migrateLevelUrl(u, fromVersion))
        : [],
      updatedAt: typeof slot.updatedAt === "number" ? slot.updatedAt : 0,
      collectibleSeen: seen,
      stampedChapters: Array.isArray(slot.stampedChapters)
        ? slot.stampedChapters.filter((id): id is string => typeof id === "string")
        : [],
      // 旧档无 readCollectibles 时把已展示过的章节主线卡视为已读，其余新卡保持未读
      readCollectibles: Array.isArray(slot.readCollectibles)
        ? slot.readCollectibles.filter((id): id is string => typeof id === "string")
        : seen.map((id) => `main:${id}`),
    };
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
      const fromVersion = typeof raw.v === "number" ? raw.v : 1;
      const data: SavesData = {
        v: SAVES_VERSION,
        active,
        slots: normalizeSlots(raw.slots, fromVersion),
      };
      if (fromVersion !== SAVES_VERSION) saveData(data);
      return data;
    }
  } catch {
    /* 数据损坏按无存档处理 */
  }
  // 旧版单进度迁移到 1 号槽
  try {
    const old = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "null") as SaveSlot | null;
    if (old && typeof old.current === "string") {
      const data: SavesData = { v: SAVES_VERSION, active: 0, slots: normalizeSlots([old], 1) };
      localStorage.removeItem(PROGRESS_KEY);
      saveData(data);
      return data;
    }
  } catch {
    /* 忽略损坏的旧数据 */
  }
  return { v: SAVES_VERSION, active: null, slots: normalizeSlots(null, SAVES_VERSION) };
}

function saveData(data: SavesData): void {
  localStorage.setItem(SAVES_KEY, JSON.stringify(data));
}

export function loadSaves(): (SaveSlot | null)[] {
  return loadData().slots;
}

/** 删除指定槽位的存档（置空槽）；若删的是活动槽则切到最近更新的剩余槽（无剩余则置 null）。 */
export function deleteSaveSlot(index: number): void {
  if (index < 0 || index >= SAVE_SLOT_COUNT) return;
  const data = loadData();
  if (!data.slots[index]) return;
  data.slots[index] = null;
  if (data.active === index) {
    let bestIndex = -1;
    let bestTime = -1;
    data.slots.forEach((slot, i) => {
      if (slot && slot.updatedAt > bestTime) {
        bestTime = slot.updatedAt;
        bestIndex = i;
      }
    });
    data.active = bestIndex >= 0 ? bestIndex : null;
  }
  saveData(data);
}

export function setActiveSlot(index: number): void {
  const data = loadData();
  data.active = index;
  saveData(data);
}

/** 最近更新的存档（主菜单「继续」在活动槽为空时的兜底、无存档判定用）。 */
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
    ...slot,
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
    ...slot,
    current: next ?? url,
    unlocked: [...unlocked],
    cleared: [...cleared],
    updatedAt: Date.now(),
  };
  data.active = index;
  saveData(data);
}

/** 记录某章节的收藏品首次自动展示已看过（不改动进度时间戳，避免重排最近存档）。 */
export function markChapterCollectibleSeen(chapterId: string): void {
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot) return;
  const seen = new Set(slot.collectibleSeen ?? []);
  if (seen.has(chapterId)) return;
  seen.add(chapterId);
  data.slots[index] = { ...slot, collectibleSeen: [...seen] };
  saveData(data);
}

/** 批量把收藏品卡片记为已读（不改动进度时间戳；已存在的 id 幂等跳过）。 */
export function markCollectiblesRead(ids: readonly string[]): void {
  if (ids.length === 0) return;
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot) return;
  const set = new Set(slot.readCollectibles ?? []);
  let changed = false;
  for (const id of ids) {
    if (!set.has(id)) {
      set.add(id);
      changed = true;
    }
  }
  if (!changed) return;
  data.slots[index] = { ...slot, readCollectibles: [...set] };
  saveData(data);
}

/** 记录某章节已做过主线通关印章盖下仪式（不改 updatedAt）。 */
export function markChapterStamped(chapterId: string): void {
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot) return;
  const stamped = new Set(slot.stampedChapters ?? []);
  if (stamped.has(chapterId)) return;
  stamped.add(chapterId);
  data.slots[index] = { ...slot, stampedChapters: [...stamped] };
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

/**
 * 开发用（设置页「开发」子页，仅开发模式可见）：把活动存档的通关集合整体
 * 替换为给定集合，再按章节解锁规则重算——第一章始终解锁，其余章节要求上一章
 * 全部通关；当前关取流程中第一个未通关的关卡（全部通关则停在最后一关）。
 * 没有活动槽时写入兜底槽位（与 recordLevelStarted 同一规则）。
 */
export function devSetCleared(cleared: Iterable<string>): void {
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  const clearedSet = new Set(cleared);
  const chapters = levelIndex().chapters;
  const unlocked: string[] = [];
  let current: string | null = null;
  chapters.forEach((chapter, i) => {
    const chapterUnlocked =
      i === 0 || chapters[i - 1].levels.every((file) => clearedSet.has(levelUrl(file)));
    if (chapterUnlocked) unlocked.push(...chapterAllFiles(chapter).map(levelUrl));
    for (const file of chapter.levels) {
      const url = levelUrl(file);
      if (current === null && !clearedSet.has(url)) current = url;
    }
  });
  const all = chapters.flatMap((chapter) => chapter.levels.map(levelUrl));
  data.slots[index] = {
    ...slot,
    current: current ?? all[all.length - 1],
    unlocked,
    cleared: [...clearedSet],
    updatedAt: Date.now(),
  };
  data.active = index;
  saveData(data);
}
