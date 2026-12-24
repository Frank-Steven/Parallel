import { cellKey, entityCell } from "../core/cell";
import type { Cell } from "../core/cell";
import { isDoor } from "../core/entity";
import type { MapData } from "../core/level";
import type { GameRules } from "../core/rules";
import type { GameState } from "../core/state";

/**
 * 关卡的两层视图：主区（有角色的图 ∪ 焦点图）与顶部缩略条（其余全部图）。
 * 这里只放纯函数：显示集合、空 Oracle 判定、主/缩略划分与缩略卡布局，
 * 不依赖 DOM/渲染，便于测试确定性。
 */

/** 屏幕像素矩形（左上角 + 宽高）。 */
export interface PxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 条件/配色意义上的「箱子」：普通箱、parabox 与 clone 共用同一套身份色。 */
export function isBoxLike(entity: { type: string }): boolean {
  return entity.type === "box" || entity.type === "parabox" || entity.type === "clone";
}

/** HUD 的两种顶部布局：宽屏一行「标题 + 条」，竖屏三行。 */
export type HudMode = "wide" | "stacked";

/** 宽/竖切换比例（初值；与 CSS 一起调）。 */
export const HUD_WIDE_ASPECT = 1.1;

/** 宽屏布局的最小有效宽（CSS px，初值）：更窄的横屏也走三行，
 *  HUD 与缩略条不互相挤压（gameboy 侧带/底部按键带已计入有效区）。 */
export const HUD_MIN_WIDE_WIDTH = 640;

export function hudModeFor(
  width: number,
  height: number,
  minWidth = HUD_MIN_WIDE_WIDTH,
): HudMode {
  return width >= height * HUD_WIDE_ASPECT && width >= minWidth ? "wide" : "stacked";
}

/** 一张图的缩略卡（按输入顺序排列）。 */
export interface ThumbnailCard {
  mapId: string;
  rect: PxRect;
}

/** 缩略条里可布局的图：id + 格数。 */
export interface ThumbnailSource {
  mapId: string;
  cells: { w: number; h: number };
}

/**
 * 空 Oracle：只有地形/墙，没有任何当前实体，也没有 portal 端点。
 * 条件引用本身不算「有东西」；非空 Oracle 和普通图一样显示。
 */
export function isEmptyOracle(map: MapData, state: GameState, rules: GameRules): boolean {
  if (!map.oracle) return false;
  for (const entity of state.entities.values()) {
    if (entity.mapId === map.id) return false;
  }
  for (const pair of rules.pairs.values()) {
    if (pair.a.mapId === map.id || pair.b.mapId === map.id) return false;
  }
  return true;
}

/**
 * 全部显示图：`rules.maps` 的固定顺序，去掉被切图与空 Oracle。
 * 普通地图即使没有物体也保留。
 */
export function displayMaps(rules: GameRules, state: GameState): string[] {
  const out: string[] = [];
  for (const [mapId, map] of rules.maps) {
    if (state.cutMaps.has(mapId)) continue;
    if (isEmptyOracle(map, state, rules)) continue;
    out.push(mapId);
  }
  return out;
}

/**
 * 冲突红叉只落在「空位」：当前帧该格没有占格实体。开着的门不算占格
 * （它只是一条打开的门缝，格子仍可通行/站立），其余实体（开关、踏板、
 * 传送带、目标环、钥匙、箱子、角色、关着的门等）都压住红叉。
 */
export function emptyConflictCells(state: GameState, cells: readonly Cell[]): Cell[] {
  const openDoors = state.openDoors();
  return cells.filter((cell) => {
    const key = cellKey(cell);
    for (const entity of state.entities.values()) {
      if (cellKey(entityCell(entity)) !== key) continue;
      if (isDoor(entity) && openDoors.has(entity.id)) continue;
      return false;
    }
    return true;
  });
}

/** 主区成员：有 player 的图 ∪ 焦点图；被切图不进入主区。 */
export function mainMaps(state: GameState, focusMap: string, rules: GameRules): string[] {
  const out = new Set<string>();
  for (const entity of state.entities.values()) {
    if (entity.type === "player") out.add(entity.mapId);
  }
  if (rules.maps.has(focusMap) && !state.cutMaps.has(focusMap)) out.add(focusMap);
  return [...out];
}

/** 缩略图：显示集合去掉主区，按固定 map 顺序排序。 */
export function thumbMaps(
  display: readonly string[],
  main: readonly string[],
  order: ReadonlyMap<string, number>,
): string[] {
  const mainSet = new Set(main);
  return display
    .filter((mapId) => !mainSet.has(mapId))
    .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

/**
 * 缩略卡布局：统一卡高、宽度按地图宽高比；总宽超出可用宽度时整组等比缩小；
 * 整体在区域内居中。返回的矩形是卡的屏幕像素外框，顺序与输入一致。
 * @param maps - 已按固定顺序排好的缩略图
 * @param zone - 缩略条可用矩形（屏幕 px）
 * @param options - 内边距与卡间距（px）
 */
export function layoutThumbnailCards(
  maps: readonly ThumbnailSource[],
  zone: PxRect,
  options: { padding?: number; gap?: number } = {},
): ThumbnailCard[] {
  if (maps.length === 0) return [];
  const padding = Math.max(0, options.padding ?? 4);
  const gap = Math.max(0, options.gap ?? 6);
  const usableW = Math.max(0, zone.w - padding * 2);
  const usableH = Math.max(0, zone.h - padding * 2);
  if (usableW <= 0 || usableH <= 0) return [];

  const aspects = maps.map((map) => Math.max(map.cells.w, 1) / Math.max(map.cells.h, 1));
  const gaps = gap * (maps.length - 1);
  const unitWidth = aspects.reduce((sum, aspect) => sum + aspect * usableH, 0);
  const availableForCards = usableW - gaps;
  const scale = availableForCards <= 0
    ? 0
    : Math.min(1, availableForCards / unitWidth);
  const height = usableH * scale;
  const widths = aspects.map((aspect) => aspect * height);
  const totalW = widths.reduce((sum, width) => sum + width, 0) + gaps;
  const startX = zone.x + padding + (usableW - totalW) / 2;
  const y = zone.y + padding + (usableH - height) / 2;

  let x = startX;
  return maps.map((map, index) => {
    const rect = { x, y, w: widths[index], h: height };
    x += widths[index] + gap;
    return { mapId: map.mapId, rect };
  });
}

/** 缩略卡放大预览的外框：在可视区域 area 内不超过 maxFrac 占比，保持地图宽高比并居中。 */
export function layoutThumbnailOverlayRect(
  area: PxRect,
  cells: { w: number; h: number },
  maxFrac = 0.65,
): PxRect {
  const maxW = Math.max(area.w * maxFrac, 1);
  const maxH = Math.max(area.h * maxFrac, 1);
  const aspect = Math.max(cells.w, 1) / Math.max(cells.h, 1);
  let w = maxW;
  let h = w / aspect;
  if (h > maxH) {
    h = maxH;
    w = h * aspect;
  }
  return {
    x: area.x + (area.w - w) / 2,
    y: area.y + (area.h - h) / 2,
    w,
    h,
  };
}
