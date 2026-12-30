/** 设置与进度的 localStorage 持久化。 */

import { chapterAllFiles, levelIndex, levelName, levelUrl } from "./levels";
import type { ChapterInfo } from "./levels";
import { computeUnlockedUrls, isChapterMainlineCleared, isChapterUnlocked } from "./progression";
import { nonRequiredSpecialIdForFile, reconcileInventoryIds } from "./collectible-data";

/** 可重绑定的动作。按键控制按绑定键生效（方向键需绑定到对应动作）。 */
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

/** 跨关/累计类成就的持久化进度。 */
export interface AchievementProgress {
  oracles?: ("epsilon" | "infinity")[];
  flawlessLevels?: string[];
  flawlessStreak?: string[];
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
  /** 已读过的收藏品卡片 id（白灯依据；与已盖印章集合独立，未盖印主线卡也可已读） */
  readCollectibles?: string[];
  /** 已盖下印章的收藏品卡片 id（特殊卡在未读变已读时入列；主线卡在本章清通且卡已读时入列） */
  stampedCollectibles?: string[];
  /** 已收集（入库）的卡片 id 列表：章节解锁写本章全部必须品；非必须品达成收集条件时直接写入（均不自动盖章/已读） */
  acquiredCollectibles?: string[];
  /** 自上次打开库以来新入库的卡片 id（库进入焦点优先定位其中在列表最靠上的那张） */
  freshCollectibleIds?: string[];
  /** 上次关闭收藏品弹窗时展示的卡片 id（被动弹窗无新获得记录时的回退定位） */
  lastCollectibleId?: string | null;
  /** 已解锁的成就 id 列表（不含 "achievement:" 前缀） */
  achievements?: string[];
  /** 跨关/累计类成就的持久化进度 */
  achievementProgress?: AchievementProgress;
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
import { emitHealthEvent } from "../health/events";
const SAVES_KEY = "parallel:saves";
const SAVES_BACKUP_KEY = "parallel:saves:backup";
const SAVES_CORRUPT_KEY = "parallel:saves:corrupt";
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
/** 收藏品库存/已读/盖章/章节揭示发生变化时广播（供按钮未读白灯等即时刷新）。 */
export const COLLECTIBLES_CHANGED = "parallel:collectibles-changed";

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

/** 历史终末之诗卡片 ID 迁移：special:end-poem → achievement:end-poem。 */
const LEGACY_END_POEM_ID = "special:end-poem";
const MIGRATED_END_POEM_ID = "achievement:end-poem";

function migrateCollectibleId(id: string): string {
  return id === LEGACY_END_POEM_ID ? MIGRATED_END_POEM_ID : id;
}

function normalizeCollectibleIds(raw: unknown): { list: string[]; hadLegacyEndPoem: boolean } {
  if (!Array.isArray(raw)) return { list: [], hadLegacyEndPoem: false };
  let hadLegacyEndPoem = false;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    if (item === LEGACY_END_POEM_ID) hadLegacyEndPoem = true;
    const migrated = migrateCollectibleId(item);
    if (!seen.has(migrated)) {
      seen.add(migrated);
      out.push(migrated);
    }
  }
  return { list: out, hadLegacyEndPoem };
}

function normalizeAchievementProgress(raw: unknown): AchievementProgress {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: AchievementProgress = {};
  if (Array.isArray(obj.oracles)) {
    out.oracles = [
      ...new Set(
        obj.oracles.filter(
          (v): v is "epsilon" | "infinity" => v === "epsilon" || v === "infinity",
        ),
      ),
    ];
  }
  if (Array.isArray(obj.flawlessLevels)) {
    out.flawlessLevels = [
      ...new Set(obj.flawlessLevels.filter((v): v is string => typeof v === "string")),
    ];
  }
  if (Array.isArray(obj.flawlessStreak)) {
    out.flawlessStreak = [
      ...new Set(obj.flawlessStreak.filter((v): v is string => typeof v === "string")),
    ];
  }
  return out;
}

function normalizeSlots(raw: unknown, fromVersion: number): (SaveSlot | null)[] {
  const list = Array.isArray(raw) ? (raw as (SaveSlot | null)[]) : [];
  return Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => {
    const slot = list[i];
    if (!slot || typeof slot.current !== "string") return null;
    const seen = Array.isArray(slot.collectibleSeen)
      ? slot.collectibleSeen.filter((id): id is string => typeof id === "string")
      : [];
    const readNorm = Array.isArray(slot.readCollectibles)
      ? normalizeCollectibleIds(slot.readCollectibles)
      : { list: seen.map((id) => `main:${id}`), hadLegacyEndPoem: false };
    const acquiredNorm = normalizeCollectibleIds(slot.acquiredCollectibles);
    const stampedNorm = normalizeCollectibleIds(slot.stampedCollectibles);
    const freshNorm = normalizeCollectibleIds(slot.freshCollectibleIds);
    const hadLegacyLast = slot.lastCollectibleId === LEGACY_END_POEM_ID;
    const lastCollectibleId =
      typeof slot.lastCollectibleId === "string"
        ? migrateCollectibleId(slot.lastCollectibleId)
        : null;
    const achievements = Array.isArray(slot.achievements)
      ? [...new Set(slot.achievements.filter((id): id is string => typeof id === "string"))]
      : [];
    if (
      (readNorm.hadLegacyEndPoem ||
        acquiredNorm.hadLegacyEndPoem ||
        stampedNorm.hadLegacyEndPoem ||
        hadLegacyLast) &&
      !achievements.includes("end-poem")
    ) {
      achievements.push("end-poem");
    }
    const clearedNorm = Array.isArray(slot.cleared)
      ? slot.cleared.map((u) => migrateLevelUrl(u, fromVersion))
      : [];
    // 10-3 已通即已解锁终末之诗成就：对齐 achievements 数组（否则库存补进了 achievement:end-poem 却判不可盖章）
    if (clearedNorm.includes(levelUrl("10-3.json")) && !achievements.includes("end-poem")) {
      achievements.push("end-poem");
    }
    // 读取归一化时一次性对齐库存：已解锁章节必须品补齐入库（不盖章、不改已读），已达成非必须旧档漏记一并保留
    let acquiredList = acquiredNorm.list;
    try {
      const reconciled = reconcileInventoryIds(
        levelIndex().chapters,
        clearedNorm,
        achievements,
        acquiredList,
        { includeEarnedExtras: true, seenChapterIds: seen },
      );
      acquiredList = reconciled.acquired;
    } catch {
      /* 清单未就绪时沿用原库存表 */
    }
    const acquiredSet = new Set(acquiredList);
    return {
      // 旧档可能存的是不带斜杠的文件名：统一补成 URL 形式；改名迁移按版本号只做一次
      current: migrateLevelUrl(slot.current, fromVersion),
      unlocked: Array.isArray(slot.unlocked)
        ? slot.unlocked.map((u) => migrateLevelUrl(u, fromVersion))
        : [migrateLevelUrl(slot.current, fromVersion)],
      cleared: clearedNorm,
      updatedAt: typeof slot.updatedAt === "number" ? slot.updatedAt : 0,
      collectibleSeen: seen,
      stampedChapters: Array.isArray(slot.stampedChapters)
        ? slot.stampedChapters.filter((id): id is string => typeof id === "string")
        : [],
      // 旧档无 readCollectibles 时把已展示过的章节主线卡视为已读，其余新卡保持未读
      readCollectibles: readNorm.list,
      acquiredCollectibles: acquiredList,
      freshCollectibleIds: [...new Set(freshNorm.list)].filter((id) => acquiredSet.has(id)),
      stampedCollectibles: stampedNorm.list,
      lastCollectibleId,
      achievements,
      achievementProgress: normalizeAchievementProgress(slot.achievementProgress),
    };
  });
}

function parseSavesText(rawText: string | null): SavesData | null {
  if (!rawText) return null;
  const raw = JSON.parse(rawText) as Partial<SavesData> | null;
  if (!raw || !Array.isArray(raw.slots)) return null;
  const active =
    typeof raw.active === "number" && raw.active >= 0 && raw.active < SAVE_SLOT_COUNT
      ? raw.active
      : null;
  const fromVersion = typeof raw.v === "number" ? raw.v : 1;
  return {
    v: SAVES_VERSION,
    active,
    slots: normalizeSlots(raw.slots, fromVersion),
  };
}

function loadData(): SavesData {
  let primaryCorrupt = false;
  let fromVersionMismatch = false;
  try {
    const rawText = localStorage.getItem(SAVES_KEY);
    const rawParsed = rawText ? (JSON.parse(rawText) as { v?: unknown }) : null;
    fromVersionMismatch = Boolean(rawParsed && typeof rawParsed.v === "number" && rawParsed.v !== SAVES_VERSION);
    const data = parseSavesText(rawText);
    if (data) {
      if (fromVersionMismatch) saveData(data);
      return data;
    }
    if (rawText !== null) primaryCorrupt = true;
  } catch {
    primaryCorrupt = true;
  }
  if (primaryCorrupt) {
    // 损坏原串先备份到独立键再尝试恢复，绝不直接覆盖抹掉证据与可恢复数据
    try {
      const rawText = localStorage.getItem(SAVES_KEY);
      if (rawText) localStorage.setItem(SAVES_CORRUPT_KEY, rawText);
    } catch { /* 配额不足时尽力而为 */ }
    emitHealthEvent({ kind: "save-corrupt", message: "主存档解析失败，已备份原串并尝试从上次正常备份恢复" });
    try {
      const backupData = parseSavesText(localStorage.getItem(SAVES_BACKUP_KEY));
      if (backupData) {
        try { localStorage.setItem(SAVES_KEY, JSON.stringify(backupData)); } catch { /* 忽略回写失败 */ }
        emitHealthEvent({ kind: "save-restored-from-backup", message: "已从备份恢复存档" });
        return backupData;
      }
    } catch { /* 备份亦不可用时走默认 */ }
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

/** 写入存档（写前轮换上一份到 backup 键；任何异常只上报不抛出，绝不打断通关/盖章流程）。 */
function saveData(data: SavesData): boolean {
  try {
    const serialized = JSON.stringify(data);
    const prev = localStorage.getItem(SAVES_KEY);
    if (prev && prev !== serialized) {
      try { localStorage.setItem(SAVES_BACKUP_KEY, prev); } catch { /* 备份写失败不阻塞主写 */ }
    }
    localStorage.setItem(SAVES_KEY, serialized);
    return true;
  } catch (error) {
    emitHealthEvent({
      kind: "save-write-error",
      message: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function emitCollectiblesChanged(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event(COLLECTIBLES_CHANGED));
  }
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
export function recordLevelCleared(url: string, next: string | null): { newIds: string[] } {
  const data = loadData();
  const index = pickWriteIndex(data);
  const slot = data.slots[index];
  const unlocked = new Set(slot?.unlocked ?? []);
  unlocked.add(url);
  if (next) unlocked.add(next);
  const prevAcquired = slot?.acquiredCollectibles ?? [];
  const cleared = new Set(slot?.cleared ?? []);
  cleared.add(url);
  // 非教程特殊卡在对应关卡通关时直接收集入库，保持未读未盖章（不静默预盖：进库查看播落印动画时才盖章）。
  let acquired = prevAcquired;
  let fresh = slot?.freshCollectibleIds ?? [];
  try {
    const chapters = levelIndex().chapters;
    const reconciled = reconcileInventoryIds(chapters, cleared, slot?.achievements ?? [], acquired, {
      seenChapterIds: slot?.collectibleSeen ?? [],
    });
    acquired = reconciled.acquired;
    fresh = [...fresh.filter((id) => acquired.includes(id))];
    for (const id of reconciled.added) if (!fresh.includes(id)) fresh.push(id);
    const file = url.startsWith("/") ? url.slice(1) : url;
    const nonReqId = nonRequiredSpecialIdForFile(file);
    if (nonReqId) {
      if (!acquired.includes(nonReqId)) {
        acquired = [...acquired, nonReqId];
        if (!fresh.includes(nonReqId)) fresh.push(nonReqId);
      }
    }
  } catch {
    /* 清单未就绪等异常不影响主进度写入 */
  }
  data.slots[index] = {
    ...slot,
    current: next ?? url,
    unlocked: [...unlocked],
    cleared: [...cleared],
    acquiredCollectibles: acquired,
    freshCollectibleIds: fresh,
    updatedAt: Date.now(),
  };
  data.active = index;
  saveData(data);
  emitCollectiblesChanged();
  return { newIds: acquired.filter((id) => !prevAcquired.includes(id)) };
}

export function clearFreshCollectibles(): void {
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot || !slot.freshCollectibleIds?.length) return;
  data.slots[index] = { ...slot, freshCollectibleIds: [] };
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
  emitCollectiblesChanged();
}

/** 把阅读器扫描完成的卡片正式加入库存（只写 acquired/fresh，幂等去重，不动已读/盖章，返回本次新入库 id）。 */
export function addCollectiblesToInventory(ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot) return [];
  const acquired = [...(slot.acquiredCollectibles ?? [])];
  const fresh = [...(slot.freshCollectibleIds ?? [])];
  const added: string[] = [];
  for (const id of ids) {
    if (!acquired.includes(id)) {
      acquired.push(id);
      added.push(id);
    }
    if (!fresh.includes(id)) fresh.push(id);
  }
  if (added.length > 0 || fresh.length !== (slot.freshCollectibleIds ?? []).length) {
    data.slots[index] = { ...slot, acquiredCollectibles: acquired, freshCollectibleIds: fresh };
    saveData(data);
    emitCollectiblesChanged();
  }
  return added;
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
  emitCollectiblesChanged();
}

/** 批量记录已盖印章的收藏品卡片 id（不改 updatedAt）。 */
export function markCollectiblesStamped(ids: readonly string[]): void {
  if (ids.length === 0) return;
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot) return;
  const set = new Set(slot.stampedCollectibles ?? []);
  let changed = false;
  for (const id of ids) {
    if (!set.has(id)) {
      set.add(id);
      changed = true;
    }
  }
  if (!changed) return;
  data.slots[index] = { ...slot, stampedCollectibles: [...set] };
  saveData(data);
  emitCollectiblesChanged();
}

/** 记录上次关闭收藏品弹窗时展示的卡片 id（不改 updatedAt）。 */
export function markLastCollectible(id: string): void {
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot || slot.lastCollectibleId === id) return;
  data.slots[index] = { ...slot, lastCollectibleId: id };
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

/**
 * 批量解锁成就（幂等，不改 updatedAt）：
 * 新解锁的成就写入 slot.achievements 并直接收集入 acquiredCollectibles（保持未读，未读白灯提示；
 * 之后在库中查看时由库直接记已读并自动盖章），不写已读/盖章；无活动存档槽时安全返回空数组。
 */
export function unlockAchievements(ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot) return [];
  const existing = new Set(slot.achievements ?? []);
  const newlyUnlocked: string[] = [];
  for (const id of ids) {
    if (!existing.has(id)) {
      existing.add(id);
      newlyUnlocked.push(id);
    }
  }
  if (newlyUnlocked.length === 0) return [];
  // 成就属非必须收藏品：解锁达成即满足收集与盖章条件，直接写入已收集库存（未读、未盖章由各自逻辑决定）
  const newCollectibleIds = newlyUnlocked.map((id) => `achievement:${id}`);
  const prevAcquired = slot.acquiredCollectibles ?? [];
  const prevFresh = slot.freshCollectibleIds ?? [];
  const nextAcquired = [...prevAcquired];
  const nextFresh = [...prevFresh];
  for (const cid of newCollectibleIds) {
    if (!nextAcquired.includes(cid)) nextAcquired.push(cid);
    if (!nextFresh.includes(cid)) nextFresh.push(cid);
  }
  data.slots[index] = {
    ...slot,
    achievements: [...existing],
    acquiredCollectibles: nextAcquired,
    freshCollectibleIds: nextFresh,
  };
  saveData(data);
  emitCollectiblesChanged();
  return newlyUnlocked;
}

/** 更新活动存档槽的跨关/累计成就进度（不改 updatedAt）；无活动存档槽时返回 null。 */
export function updateAchievementProgress(
  updater: (prev: AchievementProgress) => AchievementProgress,
): AchievementProgress | null {
  const data = loadData();
  const index = data.active ?? pickWriteIndex(data);
  const slot = data.slots[index];
  if (!slot) return null;
  const prev: AchievementProgress = slot.achievementProgress ?? {};
  const next = normalizeAchievementProgress(updater(prev));
  data.slots[index] = { ...slot, achievementProgress: next };
  saveData(data);
  return next;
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
    collectibleSeen: [],
    stampedChapters: [],
    readCollectibles: [],
    stampedCollectibles: [],
    // 必须品在阅读器扫描完成时才逐张入库；新档初始库存为空
    acquiredCollectibles: [],
    freshCollectibleIds: [],
    lastCollectibleId: null,
    achievements: [],
    achievementProgress: {},
  };
  data.active = index;
  saveData(data);
  emitCollectiblesChanged();
}

export interface ReconciledProgress {
  current: string;
  unlocked: string[];
  cleared: string[];
  collectibleSeen: string[];
  stampedChapters: string[];
}

/**
 * 纯函数：按给定通关集合调和出彼此一致的进度/收藏字段——
 * - cleared 只保留当前清单内关卡并按清单顺序去重排列（剔除已失效 URL）；
 * - unlocked 严格走 isMainlineUnlocked/isChallengeUnlocked 同一规则；
 * - current 取流程中第一个未通关主线（即首个未通关且已解锁主线），全通则停最后一主线；
 * - stampedChapters 按本章主线全通集合调和（仅作历史仪式元数据保留；卡片红印已改由已读状态决定）；
 * - collectibleSeen 同步为当前已解锁（列表可见）的章节 id 集合。
 */
export function reconcileDevClearedProgress(
  chapters: readonly ChapterInfo[],
  cleared: Iterable<string>,
): ReconciledProgress {
  const allUrls: string[] = [];
  for (const ch of chapters) {
    for (const file of chapterAllFiles(ch)) allUrls.push(levelUrl(file));
  }
  const valid = new Set(allUrls);
  const done = new Set([...cleared].filter((u) => valid.has(u)));
  const orderedCleared = allUrls.filter((u) => done.has(u));
  // EX 拓展关通关记录不参与主线重算，但原样保留不被 dev 调整抹掉
  const extraExCleared = [...new Set(cleared)].filter((u): u is string => typeof u === "string" && u.startsWith("/ex/") && u.endsWith(".json"));
  for (const u of extraExCleared) orderedCleared.push(u);
  const unlocked = computeUnlockedUrls(chapters, done);
  const mainUrls = chapters.flatMap((ch) => ch.levels.map(levelUrl));
  const firstUnfinished = mainUrls.find((u) => !done.has(u));
  const current = firstUnfinished ?? mainUrls[mainUrls.length - 1] ?? "";
  const stampedChapters = chapters
    .filter((ch) => isChapterMainlineCleared(ch, done))
    .map((ch) => ch.id);
  const collectibleSeen = chapters
    .filter((_, i) => isChapterUnlocked(chapters, i, done))
    .map((ch) => ch.id);
  return { current, unlocked, cleared: orderedCleared, collectibleSeen, stampedChapters };
}

/**
 * 开发用（设置页「开发」子页，仅开发模式可见）：把通关集合整体替换为给定集合。
 * 结果同步覆盖到所有非空存档槽（平时各槽位独立游玩进度不受影响，只有 dev 调整做全槽同步）；
 * 没有任何非空槽时新建一个兜底槽并设为活动槽。各槽原有 updatedAt 与已读记录保留，
 * 避免一次 dev 调整重排「最近存档」顺序或丢失已读灯状态。
 */
export function devSetCleared(cleared: Iterable<string>): void {
  const data = loadData();
  const patch = reconcileDevClearedProgress(levelIndex().chapters, cleared);
  const applyTo = (slot?: SaveSlot): SaveSlot => ({
    ...(slot ?? {}),
    current: patch.current,
    unlocked: [...patch.unlocked],
    cleared: [...patch.cleared],
    collectibleSeen: [...patch.collectibleSeen],
    stampedChapters: [...patch.stampedChapters],
    readCollectibles: slot?.readCollectibles ?? [],
    ...(() => {
      const inv = reconcileInventoryIds(
        levelIndex().chapters,
        patch.cleared,
        slot?.achievements ?? [],
        slot?.acquiredCollectibles ?? [],
        { seenChapterIds: patch.collectibleSeen },
      );
      return {
        acquiredCollectibles: inv.acquired,
        freshCollectibleIds: inv.added,
      };
    })(),
    // dev 同步后主线印章与主线全通状态保持一致；特殊卡印章一旦盖过不因取消特殊关进度而回退
    stampedCollectibles: (slot?.stampedCollectibles ?? []).filter((id) => {
      if (!id.startsWith("main:")) return true;
      return patch.stampedChapters.includes(id.slice(5));
    }),
    updatedAt: slot ? slot.updatedAt : Date.now(),
  });

  const indices = data.slots.map((s, i) => (s !== null ? i : -1)).filter((i) => i >= 0);
  if (indices.length === 0) {
    const targetIdx =
      data.active !== null && data.active >= 0 && data.active < SAVE_SLOT_COUNT ? data.active : 0;
    data.slots[targetIdx] = applyTo(undefined);
    data.active = targetIdx;
  } else {
    for (const i of indices) data.slots[i] = applyTo(data.slots[i] ?? undefined);
    if (data.active === null || data.slots[data.active] === null) {
      data.active = indices[0];
    }
  }
  saveData(data);
  emitCollectiblesChanged();
}
