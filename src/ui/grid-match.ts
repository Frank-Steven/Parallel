import type { Vec2 } from "../core/direction";

/**
 * 地图与公共网格的匹配（黑场走位的两头共用，纯函数、可单测）。
 *
 * 公共网格 = 黑场走位期间的世界整数格点阵：BFS 寻路、占位/预留、镜头
 * 对焦都在它上面。地图网格 = 某张地图自己的格点阵——世界排布镜像槽位
 * 布局时地图原点带小数（world.solveTiling），格线相对公共网格平移一个
 * 亚格偏移；菜单类场景是恒等框架（偏移为 0）。
 *
 * 匹配 = 把世界位置分解为「公共网格最近格 + 残余偏移」（matchGrid）。
 * 走位 = 在两种网格之间过渡：偏移沿途线性收敛（taperPath），逼近终点
 * 收在偏移完全收敛的倒数第二格，扣留的最后一步整齐落位（planWalk）。
 * 退场 = 恒等收敛的特例（straightPath：起终点同一网格、偏移恒定，
 * 角色留在旧地图的网格线上走出——旧岛淡出中仍可见，不能跳格）。
 */

/** 位置对公共网格的匹配分解。 */
export interface GridMatch {
  /** 公共网格上的最近整数格 */
  cell: Vec2;
  /** 残余偏移（位置 − cell，每维 |≤0.5|）：所在地图网格与公共网格的错位量 */
  offset: Vec2;
}

/**
 * 把世界位置匹配到公共网格：进入黑场的一头用它分解角色当前位置（走位
 * 起点），退出黑场的一头用它分解目标站位（走位终点）——同一个匹配，
 * 方向相反。
 */
export function matchGrid(pos: Vec2): GridMatch {
  const cell = { x: Math.round(pos.x), y: Math.round(pos.y) };
  return { cell, offset: { x: pos.x - cell.x, y: pos.y - cell.y } };
}

/**
 * 整数格路径 + 两端偏移沿途线性收敛（首步带 1/n 终点偏移、末步偏移完全
 * 收敛到终点偏移）。startOff = endOff 时即恒等收敛：偏移恒定。
 */
export function taperPath(cells: readonly Vec2[], startOff: Vec2, endOff: Vec2): Vec2[] {
  return cells.map((cell, i) => {
    const t = (i + 1) / cells.length;
    return {
      x: cell.x + startOff.x * (1 - t) + endOff.x * t,
      y: cell.y + startOff.y * (1 - t) + endOff.y * t,
    };
  });
}

/** 走位计划：立即可走的路径 + 扣留的最后一步 + 落点/等待位（他人预留用）。 */
export interface WalkPlan {
  /** 立即可走的路径：逼近终点收在「偏移完全收敛的倒数第二格」（收束点） */
  path: Vec2[];
  /** 扣留的最后一步：落点 = 精确终点，距收束点恰好一整步（揭示前统一落位） */
  finalStep: Vec2 | null;
  /**
   * 最终落点：BFS 验收过的终点格 + 终点偏移。终点格的避人/避墙验收只有
   * 落在它上面才真正生效——收在它前一格会让角色停在未验收的格子上
   * （停墙/重叠的根源）。
   */
  destination: Vec2;
  /** 收束等待位（finalStep 落地前角色停留的位置；他人不得把落点规划到这里） */
  waiting: Vec2;
}

/**
 * 黑场走位规划（进入/退出黑场的两头同一套构造）：
 * - cells：公共网格上的整数格路径（BFS 产物，不含起点、含终点格；空 =
 *   起点取整格已在目标区域内——含寻路失败的兜底，角色原地收敛）；
 * - start：起点的匹配分解（matchGrid(角色当前位置)）；
 * - end：终点的匹配分解（点站位 = matchGrid(精确目标)；范围站位 = null，
 *   偏移收敛为 0，落点 = cells 末格）。
 *
 * 收束构造：逼近路径在倒数第二格就把偏移收敛到终点偏移，扣留的最后一
 * 步因此是整齐的一整步（而非带残余 1/n 偏移的微步），由
 * completeFinalSteps 统一落位，吸收目标网格与公共网格的残余错位。
 */
export function planWalk(cells: readonly Vec2[], start: GridMatch, end: GridMatch | null): WalkPlan {
  const endOff = end?.offset ?? { x: 0, y: 0 };
  if (cells.length === 0) {
    // 起点取整格已在目标区域内：落点修正（点站位滑到精确点、范围站位收敛
    // 掉起点偏移）扣留为最后一步；已在精确位置则原地不动
    const destination = end
      ? { x: end.cell.x + endOff.x, y: end.cell.y + endOff.y }
      : { ...start.cell };
    const arrived =
      destination.x === start.cell.x + start.offset.x &&
      destination.y === start.cell.y + start.offset.y;
    return {
      path: [],
      finalStep: arrived ? null : destination,
      destination,
      waiting: { ...start.cell },
    };
  }
  const last = cells[cells.length - 1];
  const destination = { x: last.x + endOff.x, y: last.y + endOff.y };
  if (cells.length === 1) {
    // 只差一步：没有倒数第二格可收束，整步扣留（走位阶段原地等待）
    return { path: [], finalStep: destination, destination, waiting: { ...start.cell } };
  }
  // ≥2 格：逼近路径收在倒数第二格（偏移全量收敛），最后一步整齐落位
  const path = taperPath(cells.slice(0, -1), start.offset, endOff);
  const approach = cells[cells.length - 2];
  path[path.length - 1] = { x: approach.x + endOff.x, y: approach.y + endOff.y };
  return { path, finalStep: destination, destination, waiting: { ...path[path.length - 1] } };
}

/**
 * 水平直线路径（退场走出画面）：恒等收敛的走位——起终点在同一网格上，
 * 偏移恒定（等价于 taperPath(cells, off, off)），角色沿自己所在的网格线
 * 直出，不跳格。from/to 的 y 视为同一行（绕行换行由调用方先更新 from）。
 */
export function straightPath(from: Vec2, to: Vec2): Vec2[] {
  const start = matchGrid(from);
  const exitX = Math.round(to.x);
  const dir = Math.sign(exitX - start.cell.x);
  if (dir === 0) return [];
  const cells: Vec2[] = [];
  for (let x = start.cell.x + dir; dir > 0 ? x <= exitX : x >= exitX; x += dir) {
    cells.push({ x, y: start.cell.y });
  }
  return taperPath(cells, start.offset, start.offset);
}
