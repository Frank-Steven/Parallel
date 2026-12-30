import type { ChapterInfo } from "./levels";
const mainLvUrl = (file: string): string => `/${file}`;

/**
 * EX 拓展关卡包（levels/ex/ 独立索引，不并入主线 levelIndex().chapters）：
 * 保持主线 10 章、终末之诗 10-3 终关判定、67 关全图制霸与十章无瑕完全不受影响。
 */

export interface ExChapterInfo {
  id: string;
  title: string;
  levels: string[];
}

export interface ExManifest {
  chapters: ExChapterInfo[];
  names: Record<string, string>;
}

const EMPTY_EX: ExManifest = { chapters: [], names: {} };
let cached: ExManifest | null = null;

export async function loadExLevelIndex(): Promise<ExManifest> {
  if (cached) return cached;
  try {
    const response = await fetch("ex/index.json");
    if (!response.ok) throw new Error(String(response.status));
    const data = (await response.json()) as Partial<ExManifest>;
    const chapters = Array.isArray(data.chapters)
      ? data.chapters
          .filter((c): c is ExChapterInfo => Boolean(c) && typeof c.id === "string" && Array.isArray(c.levels))
          .map((c) => ({ id: c.id, title: String(c.title ?? c.id), levels: c.levels.filter((f): f is string => typeof f === "string") }))
      : [];
    const names =
      data.names && typeof data.names === "object"
        ? Object.fromEntries(Object.entries(data.names).filter(([, v]) => typeof v === "string"))
        : {};
    cached = { chapters, names };
  } catch (error) {
    console.error("EX 拓展关卡清单加载失败（本次不开放拓展桥）", error);
    cached = EMPTY_EX;
  }
  return cached;
}

/** 当前已加载 EX 清单（未加载时为空，保证纯函数/单测可独立注入 manifest）。 */
export function exManifest(): ExManifest {
  return cached ?? EMPTY_EX;
}

/** 测试或特殊环境注入 EX 清单（不影响主线清单缓存）。 */
export function setExManifestForTests(manifest: ExManifest | null): void {
  cached = manifest;
}

export function exUrl(file: string): string {
  return `/ex/${file}`;
}

export function isExUrl(url: string): boolean {
  return /^\/ex\/[^/]+\.json$/.test(url);
}

export function exFileOfUrl(url: string): string {
  return url.startsWith("/ex/") ? url.slice(4) : url;
}

export function exChapterIndexOfFile(ex: ExManifest, file: string): number {
  return ex.chapters.findIndex((c) => c.levels.includes(file));
}

export function exChapterIndexOfUrl(ex: ExManifest, url: string): number {
  return exChapterIndexOfFile(ex, exFileOfUrl(url));
}

/** 主线终章文件（取主线清单最后一章最后一关，通常为 10-3.json）。 */
export function finalMainFile(mainChapters: readonly ChapterInfo[]): string {
  const last = mainChapters[mainChapters.length - 1];
  return last?.levels[last.levels.length - 1] ?? "10-3.json";
}

/**
 * 桥裂开的进度档位：
 * - 0：未裂开（主线第 9 章主线未通关）——整座桥藏在选关岛下方，不显示；
 * - 1：首次裂开——主桥 + T 字路口成形，EX-1 分支桥接通，通往 EX-2 的分支桥断裂；
 * - 2：完全接通——主线终章（10-3）通关后，通往 EX-2 的断桥补齐接通。
 */
export function exBridgeStage(mainChapters: readonly ChapterInfo[], ex: ExManifest, cleared: Iterable<string>): 0 | 1 | 2 {
  if (ex.chapters.length < 2) return 0;
  const done = new Set(cleared);
  const ch9 = mainChapters.find((c) => c.id === "9");
  const s1 = ch9 ? ch9.levels.every((f) => done.has(mainLvUrl(f))) : false;
  if (!s1) return 0;
  const s2 = done.has(mainLvUrl(finalMainFile(mainChapters)));
  return s2 ? 2 : 1;
}

export function exPackUnlocked(exChapterIndex: number, stage: 0 | 1 | 2): boolean {
  if (stage === 0) return false;
  return exChapterIndex === 0 || stage >= 2;
}

/** 与主线一致的篇内顺序解锁：篇已解锁且前序各关均已通关。 */
export function exLevelUnlocked(
  ex: ExManifest,
  exChapterIndex: number,
  slotIndex: number,
  stage: 0 | 1 | 2,
  cleared: Iterable<string>,
): boolean {
  if (!exPackUnlocked(exChapterIndex, stage)) return false;
  const ch = ex.chapters[exChapterIndex];
  if (!ch || slotIndex < 0 || slotIndex >= ch.levels.length) return false;
  const done = new Set(cleared);
  return ch.levels.slice(0, slotIndex).every((file) => done.has(exUrl(file)));
}

export function exNextUrl(ex: ExManifest, url: string): string | null {
  const chIdx = exChapterIndexOfUrl(ex, url);
  if (chIdx < 0) return null;
  const ch = ex.chapters[chIdx];
  const file = exFileOfUrl(url);
  const i = ch.levels.indexOf(file);
  return i >= 0 && i + 1 < ch.levels.length ? exUrl(ch.levels[i + 1]) : null;
}

export function exSameChapter(ex: ExManifest, a: string, b: string): boolean {
  const ia = exChapterIndexOfUrl(ex, a);
  return ia >= 0 && ia === exChapterIndexOfUrl(ex, b);
}

/** 关卡内标题：EX1-1 · 让权 */
export function exLevelTitle(ex: ExManifest, url: string): string {
  const file = exFileOfUrl(url);
  const code = file.replace(/\.json$/, "").toUpperCase();
  const name = ex.names[file];
  return name ? `${code} · ${name}` : code;
}

/** 岛上关卡按钮短标签：在 EX-1 岛显示 `1-1 让权`，EX-2 岛显示 `2-1 环套` / `2-10 天枢`。 */
export function exButtonLabel(ex: ExManifest, exChapterIndex: number, slotIndex: number, file: string): string {
  const name = ex.names[file];
  const code = `${exChapterIndex + 1}-${slotIndex + 1}`;
  return name ? `${code} ${name}` : code;
}
