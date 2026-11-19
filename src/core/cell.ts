import type { Direction, Vec2 } from "./direction";
import type { MapData } from "./level";

/** 地图上的一格：所在空间 + 坐标 */
export interface Cell {
  mapId: string;
  position: Vec2;
}

export const cellKey = (cell: Cell): string =>
  `${cell.mapId}|${cell.position.x},${cell.position.y}`;

export const surfaceKey = (
  mapId: string,
  position: Vec2,
  normal: Direction,
): string => `${mapId}|${position.x},${position.y}|${normal}`;

export function entityCell(source: { mapId: string; position: Vec2 }): Cell {
  return {
    mapId: source.mapId,
    position: source.position,
  };
}

/**
 * 地形是否挡住落在 `cell` 的实体。地图不存在与越界都按实心处理，
 * 这样调用方不需要区分「墙」和「关卡数据里的洞」
 */
export function isBlockedByTerrain(
  maps: ReadonlyMap<string, MapData>,
  cell: Cell,
): boolean {
  const map = maps.get(cell.mapId);
  if (!map) return true;
  const { x, y } = cell.position;
  if (x < 0 || x >= map.width) return true;
  if (y < 0 || y >= map.height) return true;
  return map.tiles[y][x] === "W";
}
