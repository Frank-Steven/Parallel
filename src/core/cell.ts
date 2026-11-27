import { Direction } from "./direction";
import type { Vec2 } from "./direction";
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
 * 地图某条边的中心格
 * @description 容器 map 的宽高都是奇数，所以中心格唯一。
 * @param map - 地图
 * @param side - 边的外法线方向
 * @returns 该边的中心格
 */
export function centerCell(map: MapData, side: Direction): Vec2 {
  const cx = Math.floor((map.width - 1) / 2);
  const cy = Math.floor((map.height - 1) / 2);
  switch (side) {
    case Direction.North:
      return { x: cx, y: 0 };
    case Direction.South:
      return { x: cx, y: map.height - 1 };
    case Direction.West:
      return { x: 0, y: cy };
    case Direction.East:
      return { x: map.width - 1, y: cy };
  }
}

/**
 * `position` 是否在 `direction` 对应的边界上
 * @param map - 地图
 * @param position - 格子坐标
 * @param direction - 朝外的方向
 * @returns 在该方向的边界上时为 `true`
 */
export function isBoundaryCell(
  map: MapData,
  position: Vec2,
  direction: Direction,
): boolean {
  switch (direction) {
    case Direction.North:
      return position.y === 0;
    case Direction.South:
      return position.y === map.height - 1;
    case Direction.West:
      return position.x === 0;
    case Direction.East:
      return position.x === map.width - 1;
  }
}

/** 字符画里的墙字符 */
export function isWallChar(char: string): boolean {
  return char === "W" || char === "#";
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
  return isWallChar(map.tiles[y][x]);
}
