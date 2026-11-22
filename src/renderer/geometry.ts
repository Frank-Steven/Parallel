import type { Vec2 } from "../core/direction";

/**
 * 格子空间中的矩形（含端点的格子范围）。
 * 显示逻辑的基本单位：镜头追踪一个矩形、块覆盖一个矩形、
 * 角色走位/游以一个矩形为范围——凡是「一片区域」都用 Rect 表达。
 */
export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function rect(minX: number, minY: number, maxX: number, maxY: number): Rect {
  return { minX, minY, maxX, maxY };
}

/** 以某格为中心、向四周伸展 margin 的矩形（如角色附近、块的可交互范围）。 */
export function rectAround(center: Vec2, marginX: number, marginY = marginX): Rect {
  return {
    minX: center.x - marginX,
    minY: center.y - marginY,
    maxX: center.x + marginX,
    maxY: center.y + marginY,
  };
}

/** 覆盖若干格子的最小矩形（如所有角色的包围盒）。空列表返回原点处的退化矩形。 */
export function boundingRect(cells: readonly Vec2[]): Rect {
  if (cells.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const cell of cells) {
    minX = Math.min(minX, cell.x);
    minY = Math.min(minY, cell.y);
    maxX = Math.max(maxX, cell.x);
    maxY = Math.max(maxY, cell.y);
  }
  return { minX, minY, maxX, maxY };
}

export function unionRects(a: Rect, b: Rect): Rect {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function padRect(r: Rect, padding: number): Rect {
  return {
    minX: r.minX - padding,
    minY: r.minY - padding,
    maxX: r.maxX + padding,
    maxY: r.maxY + padding,
  };
}

/** 四边各内缩 d 的矩形（镜头精确复刻取景框用：fit 的 +1 格端点约定
 *  由 0.5 内缩抵消，见 Camera.fit）。 */
export function insetRect(r: Rect, d: number): Rect {
  return {
    minX: r.minX + d,
    minY: r.minY + d,
    maxX: r.maxX - d,
    maxY: r.maxY - d,
  };
}

/** 矩形中心（浮点世界坐标，格子中心为整数坐标）。 */
export function rectCenter(r: Rect): Vec2 {
  return { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 };
}

export function rectWidth(r: Rect): number {
  return r.maxX - r.minX + 1;
}

export function rectHeight(r: Rect): number {
  return r.maxY - r.minY + 1;
}

export function containsCell(r: Rect, p: Vec2): boolean {
  return p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
}

/** 矩形覆盖的所有格子。 */
export function cellsOfRect(r: Rect): Vec2[] {
  const cells: Vec2[] = [];
  for (let y = r.minY; y <= r.maxY; y++) {
    for (let x = r.minX; x <= r.maxX; x++) cells.push({ x, y });
  }
  return cells;
}

/** 矩形覆盖的所有格子（边可以是小数：取整到最近覆盖的格子，文本块等非整格矩形用）。 */
export function cellsOfRectSnapped(r: Rect): Vec2[] {
  return cellsOfRect({
    minX: Math.round(r.minX),
    minY: Math.round(r.minY),
    maxX: Math.round(r.maxX),
    maxY: Math.round(r.maxY),
  });
}
