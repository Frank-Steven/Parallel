import { sameOrientation, IDENTITY_ORIENTATION } from "../core/direction";
import type { Orientation, Vec2 } from "../core/direction";
import type { Rect } from "../renderer/geometry";
import { Character, DEFAULT_STEP_INTERVALS } from "./character";
import type { CharacterSpec } from "./character";
import { findPathToRegion } from "./way-finder";

/**
 * 编制差分与进出场规划（转场四步之二「确定角色进出场情况和目标位置」的
 * 全部决策，纯函数、可单测）：planRoster 把「当前角色 → 场景编制」一次
 * 算清——谁留任（连续存在、走位到新站位）、谁退场（径直走出画面外）、
 * 谁进场（黑场中自视野边缘短路入场）；换角色（同 id 不同朝向 = 镜中的
 * 另一个角色）= 一次退场携带一名替代者。pickStation / findEdgeEntry
 * 是进场落点与入口的几何求解。Stage 只消费计划、执行走位，不再各自决策。
 */

/** 进场信息：新角色在黑场掩护下入场的全部参数。 */
export interface Entrance {
  char: Character;
  spec: CharacterSpec;
  orientation: Orientation;
  /** 首选出场侧（换角色时 = 旧角色的退场侧：一个从这边出去、一个从这边进来） */
  preferredSide?: -1 | 1;
}

/** 编制差分计划：一次场景切换中每个角色的去留。 */
export interface RosterPlan {
  /** 新编制（specs 顺序）：留任角色 + 待进场角色（held，放行后才走位） */
  members: { char: Character; spec: CharacterSpec }[];
  /** 退场：径直走出画面外；换角色的退场关联替代者（标记优先进场侧用——
   *  替代者从旧角色的出场侧进场，但两阶段走位下先退完才放行，见
   *  Stage.whenExitsDone） */
  exits: { char: Character; replacement: Entrance | null }[];
  /** 进场：全新角色与换角色的替代者（= members 中 held 的部分） */
  entrances: Entrance[];
}

/** 视野边缘短路进场的偏好步数：≤ 它的入口优先（几格短路读作「上台就位」，
 *  横跨屏幕的长路读作「掠过」）。只是偏好而非回退条件——超预算时仍取最短
 *  可行入口（入场必须从屏幕外走进来；站位完全不可达时由调用方直线兜底） */
export const MAX_ENTER_STEPS = 6;

/**
 * 差分当前角色与场景编制。留任角色的活动范围/脚步间隔就地更新；
 * 进场的替代者沿用旧角色配色（inheritColor）。只读世界状态（orientationOf），
 * 不碰渲染——计划可以在世界仍可见时安全计算。
 */
export function planRoster(
  chars: readonly Character[],
  specs: CharacterSpec[],
  orientationOf: (id: string) => Orientation | undefined,
  inheritColor: (id: string) => number,
): RosterPlan {
  const byId = new Map(chars.map((char) => [char.id, char]));
  const members: RosterPlan["members"] = [];
  const exits: RosterPlan["exits"] = [];
  const entrances: Entrance[] = [];
  specs.forEach((spec, index) => {
    const orientation = spec.orientation ?? IDENTITY_ORIENTATION;
    const char = byId.get(spec.id);
    const current = orientationOf(spec.id) ?? IDENTITY_ORIENTATION;
    if (char && sameOrientation(current, orientation)) {
      char.region = spec.region;
      // 场景未指定脚步间隔时恢复默认（如离开设置岛后 B 不再加速）
      char.stepInterval =
        spec.stepInterval ?? DEFAULT_STEP_INTERVALS[index % DEFAULT_STEP_INTERVALS.length];
      members.push({ char, spec });
      return;
    }
    const replacement = new Character(spec.id, spec, index);
    if (char) replacement.color = inheritColor(spec.id);
    replacement.held = true;
    replacement.offstage = true;
    const entrance: Entrance = { char: replacement, spec, orientation };
    members.push({ char: replacement, spec });
    entrances.push(entrance);
    if (char) {
      // 换角色：旧角色退场，替代者关联到该退场（优先进场侧 = 旧角色出场侧，
      // 两阶段走位下退完才放行进场，见 Stage.startExits/releaseEntrances）
      exits.push({ char, replacement: entrance });
      byId.delete(spec.id);
    }
  });
  // 纯删减：不在新编制中的角色径直走出画面
  const rostered = new Set(specs.map((spec) => spec.id));
  for (const char of chars) {
    if (!rostered.has(char.id)) exits.push({ char, replacement: null });
  }
  return { members, exits, entrances };
}

/**
 * 转场站位：点站位返回精确点；范围站位取中心格，被占时取范围内
 * 离中心最近的空格（都被占则仍取中心格，走位时绕行收束）。
 */
export function pickStation(spec: CharacterSpec, taken: (cell: Vec2) => boolean): Vec2 {
  if (spec.target.minX === spec.target.maxX && spec.target.minY === spec.target.maxY) {
    return { x: spec.target.minX, y: spec.target.minY };
  }
  const center = {
    x: Math.round((spec.target.minX + spec.target.maxX) / 2),
    y: Math.round((spec.target.minY + spec.target.maxY) / 2),
  };
  if (!taken(center)) return center;
  let best: Vec2 | null = null;
  let bestDist = Infinity;
  for (let x = Math.round(spec.target.minX); x <= Math.round(spec.target.maxX); x++) {
    for (let y = Math.round(spec.target.minY); y <= Math.round(spec.target.maxY); y++) {
      const cell = { x, y };
      if (taken(cell)) continue;
      const dist = Math.abs(x - center.x) + Math.abs(y - center.y);
      if (dist < bestDist) {
        bestDist = dist;
        best = cell;
      }
    }
  }
  return best ?? center;
}

/** findEdgeEntry 的输入包（视野边缘短路入场的几何与约束）。 */
export interface EdgeEntryQuery {
  /** 不可进入判定（转场走位中无墙，主要是新岛地形外的让位） */
  blocked: (x: number, y: number) => boolean;
  /** 揭示视野：进场的「视野边缘」基准 */
  view: Rect;
  /** 站位（pickStation 的产物） */
  station: Vec2;
  /** 编制的站位范围（寻路目标区域） */
  target: Rect;
  /** 候选入口格被占（小数占位判定） */
  taken: (cell: Vec2) => boolean;
  /** 其他角色的取整位置（寻路避让） */
  others: Vec2[];
  preferredSide: -1 | 1;
  maxSteps: number;
}

/**
 * 视野边缘短路入场：首选侧（换角色 = 旧角色退场侧，新角色 = 近侧）沿边缘
 * 按离站位由近及远，找不被占据、≤maxSteps 步可达站位的入口格；首选侧找
 * 不到试另一侧（仍读作上台就位，好过原地淡入）。两侧都没有 ≤maxSteps 的
 * 入口时取最短可行入口（站位深/走廊被预留挡住时长走进来也比原地淡入好
 * ——入场必须从屏幕外走进来）；完全不可达才返回 null（调用方回退为自视野
 * 边缘直线走位，见 Stage.startEnter 的 directCells 兜底）。
 */
export function findEdgeEntry(query: EdgeEntryQuery): { entry: Vec2; path: Vec2[] } | null {
  const { blocked, view, station, target, taken, others, preferredSide, maxSteps } = query;
  const outOfReach = (x: number, y: number) =>
    x < view.minX - 5 || x > view.maxX + 5 || y < view.minY - 5 || y > view.maxY + 5;
  const entryBlocked = (x: number, y: number) => outOfReach(x, y) || blocked(x, y);
  const region = {
    minX: Math.round(target.minX),
    minY: Math.round(target.minY),
    maxX: Math.round(target.maxX),
    maxY: Math.round(target.maxY),
  };
  const edgeMinY = Math.floor(view.minY);
  const edgeMaxY = Math.ceil(view.maxY);
  const y0 = Math.min(Math.max(Math.round(station.y), edgeMinY), edgeMaxY);
  const sides: (-1 | 1)[] = [preferredSide, preferredSide === -1 ? 1 : -1];
  // 超预算的兜底：最短可行入口（路径长 0 = 入口格已在站位区域内——角色会
  // 停在画面外，不可用）
  let overflow: { entry: Vec2; path: Vec2[] } | null = null;
  for (const side of sides) {
    const edgeX = side < 0 ? Math.floor(view.minX) - 1 : Math.ceil(view.maxX) + 1;
    for (let dy = 0; dy <= Math.max(y0 - edgeMinY, edgeMaxY - y0); dy++) {
      for (const y of dy === 0 ? [y0] : [y0 - dy, y0 + dy]) {
        if (y < edgeMinY || y > edgeMaxY) continue;
        const candidate = { x: edgeX, y };
        if (taken(candidate)) continue;
        const path = findPathToRegion(entryBlocked, candidate, region, others);
        if (path.length === 0) continue;
        if (path.length <= maxSteps) return { entry: candidate, path };
        if (!overflow || path.length < overflow.path.length) overflow = { entry: candidate, path };
      }
    }
  }
  return overflow;
}
