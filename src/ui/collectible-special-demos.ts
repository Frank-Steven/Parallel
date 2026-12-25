import { Direction } from "../core/direction";
import { END_POEM_COLLECTIBLE_ID, chapterDemo } from "./collectible-data";
import type { ChapterDemoSpec, CollectibleItem } from "./collectible-data";
import { SPECIAL_DEMOS_1_4 } from "./demos/special-1-4";
import { SPECIAL_DEMOS_5_7 } from "./demos/special-5-7";
import { SPECIAL_DEMOS_8_10 } from "./demos/special-8-10";

const { East: E, South: S } = Direction;

/** 终末之诗藏品专属微缩演示：两人从两端并肩走到中央踩亮双灯、落位双旗。 */
export const END_POEM_DEMO: ChapterDemoSpec = {
  caption: "终末之诗 · 并肩落位，双灯齐亮",
  data: {
    maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] }],
    objects: [
      { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
      { type: "player", id: "B", map: "m", position: { x: 5, y: 1 }, orientation: { mirrored: true } },
      { type: "plate", id: "pa", map: "m", position: { x: 2, y: 2 } },
      { type: "plate", id: "pb", map: "m", position: { x: 4, y: 2 } },
      { type: "lamp", id: "la", map: "m", position: { x: 2, y: 3 }, signals: ["pa"] },
      { type: "lamp", id: "lb", map: "m", position: { x: 4, y: 3 }, signals: ["pb"] },
      { type: "flag", id: "fa", map: "m", position: { x: 2, y: 2 } },
      { type: "flag", id: "fb", map: "m", position: { x: 4, y: 2 } },
    ],
    conditions: [
      { type: "match", player: "A", flag: "fa" },
      { type: "match", player: "B", flag: "fb" },
      { type: "lamps", on: ["la", "lb"], off: [] },
    ],
  },
  moves: [E, S],
};

/**
 * 全部特殊事件收藏卡的专属微缩剧本：按绑定的关卡文件名（如 `"1-1.json"`）索引，
 * 与 `SPECIAL_EVENTS` 严格一一对应，每套剧本呼应卡片剧情与下方玩法提示小字。
 */
export const SPECIAL_DEMOS: Readonly<Record<string, ChapterDemoSpec>> = {
  ...SPECIAL_DEMOS_1_4,
  ...SPECIAL_DEMOS_5_7,
  ...SPECIAL_DEMOS_8_10,
};

/** 按收藏品卡片取其专属微缩演示：主线卡取章节演示，终末之诗取终幕演示，特殊事件卡取对应关卡文件名专属演示。 */
export function collectibleDemo(
  item: Pick<CollectibleItem, "id" | "kind" | "chapterId">,
): ChapterDemoSpec {
  if (item.id === END_POEM_COLLECTIBLE_ID) return END_POEM_DEMO;
  if (item.kind === "special") {
    const file = item.id.startsWith("special:") ? item.id.slice("special:".length) : item.id;
    const special = SPECIAL_DEMOS[file];
    if (special) return special;
  }
  return chapterDemo(item.chapterId);
}
