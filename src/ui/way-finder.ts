import { cellKey, sameCell } from "../core/direction";
import type { Vec2 } from "../core/direction";
import { containsCell } from "../renderer/geometry";
import type { Rect } from "../renderer/geometry";

/**
 * 寻路：舞台上的角色走位、游走、让位、推箱都归结为同一种问题——
 * 在「某些格子被阻挡」的网格上 BFS。阻挡由调用方以谓词给出
 *（墙/边界/动态机关/箱子，统一是一种东西：不可进入的格子）。
 * 注意：谓词必须把可活动范围之外判为阻挡（如场景边界），保证搜索有限。
 */
export type Blocked = (x: number, y: number) => boolean;

const STEP_DELTAS: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

/** BFS 寻路，返回从 from 到 to 的路径（不含起点，含终点）；不可达或重合时返回空。 */
export function findPath(blocked: Blocked, from: Vec2, to: Vec2): Vec2[] {
  return findPathWhere(blocked, from, (p) => sameCell(p, to));
}

// 防御上限：blocked 谓词按约定必须把可活动范围之外判为阻挡、保证搜索有限，
// 但小数起点等意外输入可能让目标永远不可达——搜索爆内存前放弃（返回空）
const SEARCH_LIMIT = 100_000;

/** BFS 寻路到满足条件（如进入某区域）的最近格子；已在目标上或不可达时返回空。 */
export function findPathWhere(blocked: Blocked, from: Vec2, goal: (p: Vec2) => boolean): Vec2[] {
  if (goal(from)) return [];
  const prev = new Map<string, Vec2 | null>([[cellKey(from), null]]);
  const queue: Vec2[] = [from];
  while (queue.length > 0) {
    if (prev.size > SEARCH_LIMIT) return [];
    const current = queue.shift()!;
    for (const delta of STEP_DELTAS) {
      const next = { x: current.x + delta.x, y: current.y + delta.y };
      const key = cellKey(next);
      if (blocked(next.x, next.y) || prev.has(key)) continue;
      prev.set(key, current);
      if (goal(next)) {
        const path: Vec2[] = [next];
        let back: Vec2 | null = current;
        while (back && !sameCell(back, from)) {
          path.unshift(back);
          back = prev.get(cellKey(back)) ?? null;
        }
        return path;
      }
      queue.push(next);
    }
  }
  return [];
}

/** BFS 寻路到区域内最近的空格（avoid 为不可停留的格子，如其他角色的位置）。 */
export function findPathToRegion(blocked: Blocked, from: Vec2, region: Rect, avoid: Vec2[]): Vec2[] {
  const avoided = new Set(avoid.map(cellKey));
  return findPathWhere(
    blocked,
    from,
    (p) => containsCell(region, p) && !avoided.has(cellKey(p)),
  );
}

/** 找到最近的可站格子（让位用）：不被阻挡、不在 forbidden 里。 */
export function nearestOpenCell(blocked: Blocked, from: Vec2, forbidden: ReadonlySet<string>): Vec2 | null {
  if (!blocked(from.x, from.y) && !forbidden.has(cellKey(from))) return from;
  const prev = new Set<string>([cellKey(from)]);
  const queue: Vec2[] = [from];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const delta of STEP_DELTAS) {
      const next = { x: current.x + delta.x, y: current.y + delta.y };
      const key = cellKey(next);
      if (blocked(next.x, next.y) || prev.has(key)) continue;
      if (!forbidden.has(key)) return next;
      prev.add(key);
      queue.push(next);
    }
  }
  return null;
}

/**
 * 矩形周围的候选站位（角色走到块两侧交互）：矩形周界外一圈的格子。
 * 不限定「两侧」——一个或多个角色从这些站位里按需分配（见 stage.walkAround）。
 */
export function stationsAround(rect: Rect): Vec2[] {
  const stations: Vec2[] = [];
  for (let x = rect.minX; x <= rect.maxX; x++) {
    stations.push({ x, y: rect.minY - 1 }, { x, y: rect.maxY + 1 });
  }
  for (let y = rect.minY; y <= rect.maxY; y++) {
    stations.push({ x: rect.minX - 1, y }, { x: rect.maxX + 1, y });
  }
  return stations;
}
