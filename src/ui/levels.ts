/**
 * 关卡清单：levels/index.json 经 Vite publicDir 挂载到 /，启动时加载并缓存。
 * 章节顺序即关卡流程顺序（通关一关解锁清单中的下一关）。
 */

export interface ChapterInfo {
  id: string;
  title: string;
  /** 关卡文件名（如 "1-1.json"） */
  levels: string[];
}

export interface LevelIndex {
  chapters: ChapterInfo[];
  /** 关卡文件名 → 关卡名（如 "1-1.json" → "醒来"）；缺失时只显示编号。 */
  names: Record<string, string>;
}

/** 清单加载失败时的兜底：只有第一关。 */
const FALLBACK: LevelIndex = {
  chapters: [{ id: "1", title: "第 1 章", levels: ["1-1.json"] }],
  names: {},
};

let cached: LevelIndex | null = null;

/** 启动时加载一次（main.ts 在登记场景前 await）；失败退回兜底清单。 */
export async function loadLevelIndex(): Promise<LevelIndex> {
  if (cached) return cached;
  try {
    const response = await fetch("/index.json");
    if (!response.ok) throw new Error(String(response.status));
    cached = parseLevelIndex(await response.json());
  } catch (error) {
    console.error("关卡清单加载失败，退回单关兜底", error);
    cached = FALLBACK;
  }
  return cached;
}

function parseLevelIndex(data: unknown): LevelIndex {
  if (typeof data !== "object" || data === null) throw new Error("清单必须是对象");
  const chapters = (data as { chapters?: unknown }).chapters;
  if (!Array.isArray(chapters) || chapters.length === 0) throw new Error("清单缺少 chapters");
  return {
    names: parseNames((data as { names?: unknown }).names),
    chapters: chapters.map((raw, i) => {
      if (typeof raw !== "object" || raw === null) throw new Error(`chapters[${i}] 必须是对象`);
      const chapter = raw as Record<string, unknown>;
      if (typeof chapter.id !== "string" || typeof chapter.title !== "string") {
        throw new Error(`chapters[${i}] 缺少 id/title`);
      }
      if (!Array.isArray(chapter.levels) || chapter.levels.length === 0) {
        throw new Error(`chapters[${i}] 缺少 levels`);
      }
      return {
        id: chapter.id,
        title: chapter.title,
        levels: chapter.levels.map((level, j) => {
          if (typeof level !== "string") throw new Error(`chapters[${i}].levels[${j}] 必须是字符串`);
          return level;
        }),
      };
    }),
  };
}

function parseNames(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") throw new Error("names 必须是对象");
  const names: Record<string, string> = {};
  for (const [file, name] of Object.entries(raw)) {
    if (typeof name !== "string") throw new Error(`names["${file}"] 必须是字符串`);
    names[file] = name;
  }
  return names;
}

/** 已缓存的清单（loadLevelIndex 之后可用）。 */
export function levelIndex(): LevelIndex {
  if (!cached) throw new Error("关卡清单尚未加载（main.ts 启动时加载）");
  return cached;
}

/** 关卡文件名 → URL（levels/ 挂载在 /）。 */
export function levelUrl(file: string): string {
  return `/${file}`;
}

/** 关卡 URL → 显示名（"/1-1.json" → "1-1"）。 */
export function levelName(url: string): string {
  return decodeURIComponent(url.split("/").pop() ?? url).replace(/\.json$/, "");
}

/** 关卡 URL → 带名字的标题（"/2-3.json" → "2-3 · 借光"；无名字时退回 "2-3"）。 */
export function levelTitle(url: string): string {
  const name = levelName(url);
  const title = levelIndex().names[`${name}.json`];
  return title ? `${name} · ${title}` : name;
}

/** 流程上的全部关卡（按章节顺序展开的 URL 列表）。 */
export function allLevelUrls(): string[] {
  return levelIndex().chapters.flatMap((chapter) => chapter.levels.map(levelUrl));
}

/** 第一关的 URL（新游戏的起点）。 */
export function firstLevelUrl(): string {
  return allLevelUrls()[0];
}

/** 清单中的下一关；已是最后一关时为 null。 */
export function nextLevel(url: string): string | null {
  const all = allLevelUrls();
  const index = all.indexOf(url);
  return index >= 0 && index + 1 < all.length ? all[index + 1] : null;
}

/** 两个关卡 URL 是否属于同一章节（通关连跳只限同章，跨章返回选关页）。 */
export function sameChapter(a: string, b: string): boolean {
  return levelIndex().chapters.some((chapter) => {
    const urls = chapter.levels.map(levelUrl);
    return urls.includes(a) && urls.includes(b);
  });
}
