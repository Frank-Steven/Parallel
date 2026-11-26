import { entityCell, isBlockedByTerrain } from "./cell";
import type { Cell } from "./cell";
import { Direction, sameCell, step } from "./direction";
import type { Vec2 } from "./direction";
import { exitLanding, exitSide, sameMapExit } from "./parabox";
import {
  isClone,
  isConveyor,
  isDoor,
  isKey,
  isMovableEntity,
  isParabox,
  occupiesCell,
} from "./entity";
import type { Entity } from "./entity";
import type { GameState } from "./state";

/**
 * 返回落在 `cell` 上的所有实体
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 该格上的静态与动态实体
 */
export function getEntityAt(state: GameState, cell: Cell): Entity[] {
  return [...state.entities.values()].filter(
    (entity) =>
      entity.mapId === cell.mapId && sameCell(entity.position, cell.position),
  );
}

/**
 * 返回 `cell` 上的传送带
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 传送带实体，没有则为 `undefined`
 */
export function conveyorAt(state: GameState, cell: Cell) {
  return getEntityAt(state, cell).find(isConveyor);
}

/**
 * 实体当前是否可以移动或接收动量
 * @description 锁存钥匙在规则层视为不存在，返回 `false`。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 是否可移动
 */
export function canMove(state: GameState, entity: Entity): boolean {
  return (
    isMovableEntity(entity) && !(isKey(entity) && state.isKeyLatched(entity.id))
  );
}

/**
 * 实体是否接收被传递的动量
 * @description 站在传送带上的实体由传送带单独供能，不接收接触链传来的动量。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 不在传送带上时为 `true`
 */
export function acceptsMomentum(state: GameState, entity: Entity): boolean {
  return !getEntityAt(state, entityCell(entity)).some(isConveyor);
}

/**
 * 实体当前是否阻挡落点
 * @description 锁存钥匙没有碰撞箱；门的开合是动态的，由调用方另行判断。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 是否占格
 */
export function blocksCell(state: GameState, entity: Entity): boolean {
  if (isKey(entity) && state.isKeyLatched(entity.id)) return false;
  return occupiesCell(entity);
}

/**
 * 克隆是否仍然是活跃容器
 * @description 父箱不存在（被切/被移除）时，克隆退化为普通箱子。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 克隆且父箱存在时为 `true`
 */
export function isActiveClone(state: GameState, entity: Entity): boolean {
  if (!isClone(entity)) return false;
  const parent = state.entities.get(entity.of);
  return parent !== undefined && isParabox(parent);
}

/**
 * 实体是否按 parabox 规则工作
 * @description 真 parabox 恒为 `true`；克隆在父箱存在时为 `true`，退化后为 `false`。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 可作为容器进/出的实体
 */
export function isParaboxLike(state: GameState, entity: Entity): boolean {
  return isParabox(entity) || isActiveClone(state, entity);
}

/**
 * 实体所在空间的父箱
 * @param state - 当前状态
 * @param entity - 空间内的实体
 * @returns 父箱实体；没有父箱或父箱已退化时为 `undefined`
 */
export function containerParent(
  state: GameState,
  entity: Entity,
): Entity | undefined {
  const parentId = state.rules.parentOfMap(entity.mapId);
  if (parentId === undefined) return undefined;
  const parent = state.entities.get(parentId);
  return parent && isParaboxLike(state, parent) ? parent : undefined;
}

/**
 * 返回 `cell` 上的容器实体
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 该格上的 parabox/活跃克隆，没有则为 `undefined`
 */
export function paraboxAt(
  state: GameState,
  cell: Cell,
): Entity | undefined {
  return getEntityAt(state, cell).find((entity) =>
    isParaboxLike(state, entity),
  );
}

/**
 * 地形是否挡住 `cell`
 * @description 已被切掉的地图按实心处理。
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 被墙、越界、地图缺失或被切时为 `true`
 */
export function blocksTerrain(state: GameState, cell: Cell): boolean {
  return state.isMapCut(cell.mapId) || isBlockedByTerrain(state.rules.maps, cell);
}

/** 边缘警戒线的四边（固定枚举顺序） */
const EDGE_DIRECTIONS = [
  Direction.North,
  Direction.East,
  Direction.South,
  Direction.West,
] as const;

/** 地图某一边的全部边缘格 */
function edgeCells(
  map: { width: number; height: number },
  direction: Direction,
): Vec2[] {
  const cells: Vec2[] = [];
  if (direction === Direction.North || direction === Direction.South) {
    const y = direction === Direction.North ? 0 : map.height - 1;
    for (let x = 0; x < map.width; x++) cells.push({ x, y });
  } else {
    const x = direction === Direction.West ? 0 : map.width - 1;
    for (let y = 0; y < map.height; y++) cells.push({ x, y });
  }
  return cells;
}

/**
 * 转移落点能否真正落位（与 resolveTransferChain 的「落点按普通移动处理」一致）：
 * 空则落；有静止容器则进入（同样离开了本图）；恰有一个可推物体则推一格——
 * 推格越界或被占则出不去；被静态机关/关着的门/推不动的物体占据即阻挡。
 */
function landingOpen(
  state: GameState,
  landing: Cell,
  landingDirection: Direction,
): boolean {
  const doors = state.openDoors();
  const blocking = (cell: Cell): Entity[] =>
    getEntityAt(state, cell).filter(
      (entity) =>
        isDoor(entity) ? !doors.has(entity.id) : blocksCell(state, entity),
    );
  const occupants = blocking(landing);
  if (occupants.length === 0) return true;
  if (occupants.some((entity) => isParaboxLike(state, entity))) return true;
  if (occupants.length !== 1 || !canMove(state, occupants[0])) return false;
  const pushTo: Cell = {
    mapId: landing.mapId,
    position: step(landing.position, landingDirection),
  };
  if (blocksTerrain(state, pushTo)) return false;
  return blocking(pushTo).length === 0;
}

/**
 * parabox 内图需要拉警戒线的边（边缘有开口、但沿该边向外走无法离开目标空间）
 * @description 能不能走出去是动态状态（父箱位置、落点占据、被切）的函数，需按
 * 状态逐帧求值：
 * - 没有父箱（不是 parabox 内图）返回 `undefined`；
 * - 父箱缺失/退化：四边全部封闭；
 * - 父箱外侧落点是墙、所在地图被切或地图缺失：该边封闭（自指父箱越界进
 *   infinity 视为可离开，不封闭）；
 * - 落点被占据且无法腾挪（静态装置、关着的门、推格被堵或不可推的物体）：
 *   该边封闭；落点是静止容器（进入它同样离开了本图）或可推走的物体则不封闭；
 * - 边缘整排是墙（没有可站立的开口）的边不报告——墙上不需要警戒线。
 * @param state - 当前状态
 * @param mapId - 待判断的地图
 * @returns 封闭边列表；不是 parabox 内图时为 `undefined`
 */
export function sealedEdges(state: GameState, mapId: string): Direction[] | undefined {
  const parentId = state.rules.parentOfMap(mapId);
  if (parentId === undefined) return undefined;
  const map = state.rules.maps.get(mapId);
  if (!map) return undefined;
  const parent = state.entities.get(parentId);
  const sealed: Direction[] = [];
  for (const direction of EDGE_DIRECTIONS) {
    const open = edgeCells(map, direction).some(
      (position) => !isBlockedByTerrain(state.rules.maps, { mapId, position }),
    );
    if (!open) continue;
    if (parent === undefined || !isParaboxLike(state, parent)) {
      sealed.push(direction);
      continue;
    }
    if (parent.mapId === mapId) {
      const exit = sameMapExit(state.rules, state.cutMaps, parent, direction);
      if (
        exit.kind === "blocked" ||
        (exit.kind === "landing" &&
          !landingOpen(state, exit.landing, exit.landingDirection))
      ) {
        sealed.push(direction);
      }
    } else {
      const landing = exitLanding(state.rules, state.cutMaps, parent, direction);
      if (
        landing === undefined ||
        !landingOpen(state, landing, exitSide(parent, direction))
      ) {
        sealed.push(direction);
      }
    }
  }
  return sealed;
}
