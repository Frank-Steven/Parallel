import { END_POEM_COLLECTIBLE_ID, chapterDemo } from "./collectible-data";
import type { ChapterDemoSpec, CollectibleItem } from "./collectible-data";
import { ACHIEVEMENT_DEMOS_1_15 } from "./demos/achievements-1-15";
import { ACHIEVEMENT_DEMOS_16_30 } from "./demos/achievements-16-30";
import { SPECIAL_DEMOS_1_4 } from "./demos/special-1-4";
import { SPECIAL_DEMOS_5_7 } from "./demos/special-5-7";
import { SPECIAL_DEMOS_8_10 } from "./demos/special-8-10";

/**
 * 全部 30 枚成就章的专属微缩剧本：按成就 ID（如 `"end-poem"`、`"wall-stubborn"`）索引，
 * 与 `ACHIEVEMENTS` 严格一一对应。
 */
export const ACHIEVEMENT_DEMOS: Readonly<Record<string, ChapterDemoSpec>> = {
  ...ACHIEVEMENT_DEMOS_1_15,
  ...ACHIEVEMENT_DEMOS_16_30,
};

/** 终末之诗成就章专属微缩演示（向后兼容导出）。 */
export const END_POEM_DEMO: ChapterDemoSpec = ACHIEVEMENT_DEMOS["end-poem"];

/**
 * 全部特殊事件收藏卡的专属微缩剧本：按绑定的关卡文件名（如 `"1-1.json"`）索引，
 * 与 `SPECIAL_EVENTS` 严格一一对应，每套剧本呼应卡片剧情与下方玩法提示小字。
 */
export const SPECIAL_DEMOS: Readonly<Record<string, ChapterDemoSpec>> = {
  ...SPECIAL_DEMOS_1_4,
  ...SPECIAL_DEMOS_5_7,
  ...SPECIAL_DEMOS_8_10,
};

/** 按收藏品卡片取其专属微缩演示：成就章取成就演示，特殊事件卡取对应关卡文件名专属演示，主线卡取章节演示。 */
export function collectibleDemo(
  item: Pick<CollectibleItem, "id" | "kind" | "chapterId">,
): ChapterDemoSpec {
  if (item.id === END_POEM_COLLECTIBLE_ID || item.id === "special:end-poem") {
    return END_POEM_DEMO;
  }
  if (item.kind === "achievement" || item.id.startsWith("achievement:")) {
    const achId = item.id.startsWith("achievement:") ? item.id.slice("achievement:".length) : item.id;
    const ach = ACHIEVEMENT_DEMOS[achId];
    if (ach) return ach;
  }
  if (item.kind === "special") {
    const file = item.id.startsWith("special:") ? item.id.slice("special:".length) : item.id;
    const special = SPECIAL_DEMOS[file];
    if (special) return special;
  }
  return chapterDemo(item.chapterId);
}
