import type { Vec2 } from "../core/direction";
import type { Rect } from "../renderer/geometry";

/**
 * 字符画工具：所有场景（菜单岛/设置岛/关卡）的地图都是同一样东西——
 * 一张按行的字符画。solid 中的字符为实心（默认 "#"/"W"，页面与关卡同一规则）。
 * 岛屿左上角即原点，大小不限，镜头负责适配。
 */

export function boundsOfTiles(tiles: string[]): Rect {
  return { minX: 0, minY: 0, maxX: (tiles[0]?.length ?? 1) - 1, maxY: tiles.length - 1 };
}

export function solidCellsOfTiles(tiles: string[], solid: string = "#W"): Vec2[] {
  const cells: Vec2[] = [];
  tiles.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (solid.includes(row[x])) cells.push({ x, y });
    }
  });
  return cells;
}

/** 带完整周界围墙的矩形岛屿字符画（界面岛不需要缺口），interior 为岛内实心格。 */
export function islandTiles(cols: number, rows: number, interior: (x: number, y: number) => boolean): string[] {
  const tiles: string[] = [];
  for (let y = 0; y < rows; y++) {
    let row = "";
    for (let x = 0; x < cols; x++) {
      row += x === 0 || y === 0 || x === cols - 1 || y === rows - 1 || interior(x, y) ? "#" : ".";
    }
    tiles.push(row);
  }
  return tiles;
}
