import { chapterDemo } from "./collectible-data";
import type { ChapterDemoSpec, CollectibleItem } from "./collectible-data";
import { SPECIAL_DEMOS_1_4 } from "./demos/special-1-4";
import { SPECIAL_DEMOS_5_7 } from "./demos/special-5-7";
import { SPECIAL_DEMOS_8_10 } from "./demos/special-8-10";

/**
 * 全部特殊事件收藏卡的专属微缩剧本：按绑定的关卡文件名（如 `"1-1.json"`）索引，
 * 与 `SPECIAL_EVENTS` 严格一一对应，每套剧本呼应卡片剧情与下方玩法提示小字。
 */
export const SPECIAL_DEMOS: Readonly<Record<string, ChapterDemoSpec>> = {
  ...SPECIAL_DEMOS_1_4,
  ...SPECIAL_DEMOS_5_7,
  ...SPECIAL_DEMOS_8_10,
};

/** 按收藏品卡片取其专属微缩演示：主线卡取章节演示，特殊事件卡取对应关卡文件名专属演示。 */
export function collectibleDemo(
  item: Pick<CollectibleItem, "id" | "kind" | "chapterId">,
): ChapterDemoSpec {
  if (item.kind === "special") {
    const file = item.id.startsWith("special:") ? item.id.slice("special:".length) : item.id;
    const special = SPECIAL_DEMOS[file];
    if (special) return special;
  }
  return chapterDemo(item.chapterId);
}
