import { entityCell, isBlockedByTerrain, isBoundaryCell } from "./cell";
import type { Cell } from "./cell";
import { Direction, opposite, sameCell } from "./direction";
import type { Vec2 } from "./direction";
import { enterDirection, entryLanding, exitStep, stepPortal } from "./parabox";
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

/** 传送带落点的进入方式；`undefined` 表示落点不是传送带 */
export type ConveyorEntry = "blocked" | "passive" | "insert" | undefined;

/**
 * 落到 `cell`、朝 `direction` 时的传送带规则
 * @description 从出口那一侧进不去；从主入口那一侧进来算被动；其余方向只是挤进去。
 * @param state - 当前状态
 * @param cell - 落点
 * @param direction - 进入方向
 * @returns 进入方式；落点不是传送带时为 `undefined`
 */
export function conveyorEntry(
  state: GameState,
  cell: Cell,
  direction: Direction,
): ConveyorEntry {
  const conveyor = conveyorAt(state, cell);
  if (!conveyor) return undefined;
  if (direction === opposite(conveyor.exit)) return "blocked";
  return direction === opposite(conveyor.entrance) ? "passive" : "insert";
}

/** 从一格朝某方向迈出一步的统一结果（含传送门折叠、传送带入口与地形阻挡） */
export interface EdgeStep {
  cell: Cell;
  direction: Direction;
  viaPortal: boolean;
  conveyor: ConveyorEntry;
  blocked: boolean;
}

/**
 * 从 `from` 朝 `direction` 迈出一步的统一空间原语
 * @description 先经传送门折叠，再检查传送带出口阻挡与地形阻挡。
 */
export function stepEdge(
  state: GameState,
  from: Cell,
  direction: Direction,
): EdgeStep {
  const stepped = stepPortal(state.rules, from, direction);
  const conveyor = conveyorEntry(state, stepped.cell, stepped.direction);
  const blocked = conveyor === "blocked" || blocksTerrain(state, stepped.cell);
  return {
    cell: stepped.cell,
    direction: stepped.direction,
    viaPortal: stepped.viaPortal,
    conveyor,
    blocked,
  };
}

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
 * `cell` 上当前会阻挡落点的实体（考虑动态门开合）
 */
function blockingAt(
  state: GameState,
  doors: ReadonlySet<string>,
  cell: Cell,
): Entity[] {
  return getEntityAt(state, cell).filter((entity) =>
    isDoor(entity) ? !doors.has(entity.id) : blocksCell(state, entity),
  );
}

/**
 * 转移落点能否真正落位（与 resolveTransferChain / collectPushChain 一致）：
 * 落点不可从传送带出口进入；空则落；有静止可推物体时沿 `stepEdge` 延展推箱链直到空地
 * （经传送门折叠、遵守传送带出口阻挡与 `acceptsMomentum`）；推不动时若为容器则检查入口是否可用。
 */
function landingOpen(
  state: GameState,
  landing: Cell,
  landingDirection: Direction,
): boolean {
  if (conveyorEntry(state, landing, landingDirection) === "blocked") {
    return false;
  }
  const doors = state.openDoors();
  const occupants = blockingAt(state, doors, landing);
  if (occupants.length === 0) return true;
  if (occupants.length > 1) return false;

  const first = occupants[0];
  if (canMove(state, first) && acceptsMomentum(state, first)) {
    const visited = new Set<string>();
    let current = first;
    let heading = landingDirection;
    while (true) {
      if (!canMove(state, current) || !acceptsMomentum(state, current)) break;
      const visitKey = `${current.id}:${heading}`;
      if (visited.has(visitKey)) break;
      visited.add(visitKey);

      const edge = stepEdge(state, entityCell(current), heading);
      if (edge.blocked) break;
      const nextOccupants = blockingAt(state, doors, edge.cell);
      if (nextOccupants.length === 0) return true;
      if (nextOccupants.length > 1) break;
      current = nextOccupants[0];
      heading = edge.direction;
    }
  }

  if (isParaboxLike(state, first)) {
    const innerLanding = entryLanding(
      state.rules,
      state.cutMaps,
      first,
      landingDirection,
    );
    if (!innerLanding) return false;
    const innerDirection = enterDirection(first, landingDirection);
    return conveyorEntry(state, innerLanding, innerDirection) !== "blocked";
  }

  return false;
}

/**
 * 沿父箱链检查从 `mapId` 朝 `direction` 离开是否可行（用于警戒线判定）
 */
function canExitMap(
  state: GameState,
  mapId: string,
  direction: Direction,
): boolean {
  const visited = new Set<string>();
  const doors = state.openDoors();
  let currentMap = mapId;
  let outward = direction;

  while (true) {
    const key = `${currentMap}:${outward}`;
    if (visited.has(key)) return true;
    visited.add(key);

    const parentId = state.rules.parentOfMap(currentMap);
    if (parentId === undefined) return false;
    const parent = state.entities.get(parentId);
    if (parent === undefined || !isParaboxLike(state, parent)) return false;

    const exit = exitStep(state.rules, state.cutMaps, parent, outward);
    if (exit.kind === "blocked") return false;
    if (exit.kind === "out-of-bounds") {
      if (parent.mapId === currentMap) return true;
      currentMap = exit.mapId;
      outward = exit.direction;
      continue;
    }

    if (
      conveyorEntry(state, exit.landing, exit.landingDirection) === "blocked"
    ) {
      return false;
    }

    if (!exit.viaPortal && parent.mapId !== currentMap) {
      const landingMap = state.rules.maps.get(exit.landing.mapId);
      if (
        landingMap &&
        isBoundaryCell(landingMap, exit.landing.position, exit.landingDirection) &&
        blockingAt(state, doors, exit.landing).length === 0
      ) {
        const outerParentId = state.rules.parentOfMap(exit.landing.mapId);
        const outerParent =
          outerParentId !== undefined
            ? state.entities.get(outerParentId)
            : undefined;
        if (outerParent && isParaboxLike(state, outerParent)) {
          currentMap = exit.landing.mapId;
          outward = exit.landingDirection;
          continue;
        }
      }
    }

    return landingOpen(state, exit.landing, exit.landingDirection);
  }
}

/**
 * parabox 内图需要拉警戒线的边（边缘有开口、但沿该边向外走无法离开目标空间）
 * @description 能不能走出去是动态状态（父箱位置、落点占据、被切）的函数，需按
 * 状态逐帧求值：
 * - 没有父箱（不是 parabox 内图）返回 `undefined`；
 * - 父箱缺失/退化：四边全部封闭；
 * - 父箱外侧（含传送门折叠）是墙、传送带出口侧、所在地图被切或地图缺失：该边封闭
 *   （自指父箱越界进 infinity 视为可离开，不封闭；嵌套父箱越界时继续沿外层父箱检查）；
 * - 落点被占据且无法腾挪（静态装置、关着的门、推箱链被堵或不可推的物体）：
 *   该边封闭；落点是静止容器（进入它同样离开了本图）或可推走的箱链则不封闭；
 * - 边缘整排是墙（没有可站立的开口）的边不报告——墙上不需要警戒线。
 * @param state - 当前状态
 * @param mapId - 待判断的地图
 * @returns 封闭边列表；不是 parabox 内图时为 `undefined`
 */
export function sealedEdges(
  state: GameState,
  mapId: string,
): Direction[] | undefined {
  const parentId = state.rules.parentOfMap(mapId);
  if (parentId === undefined) return undefined;
  const map = state.rules.maps.get(mapId);
  if (!map) return undefined;
  const sealed: Direction[] = [];
  for (const direction of EDGE_DIRECTIONS) {
    const open = edgeCells(map, direction).some(
      (position) => !isBlockedByTerrain(state.rules.maps, { mapId, position }),
    );
    if (!open) continue;
    if (!canExitMap(state, mapId, direction)) {
      sealed.push(direction);
    }
  }
  return sealed;
}
