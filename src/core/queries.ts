import { entityCell, isBlockedByTerrain } from "./cell";
import type { Cell } from "./cell";
import { sameCell } from "./direction";
import type { Direction } from "./direction";
import {
  isClone,
  isConveyor,
  isKey,
  isMovableEntity,
  isParabox,
  occupiesCell,
} from "./entity";
import type { Entity } from "./entity";
import type { PortalUnitData } from "./level";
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
 * 走进 `cell`（朝 `direction`）时会命中的传送门单元
 * @param state - 当前状态
 * @param cell - 目标格
 * @param direction - 进入方向
 * @returns 命中的单元，没有则为 `undefined`
 */
export function unitEntering(
  state: GameState,
  cell: Cell,
  direction: Direction,
): PortalUnitData | undefined {
  return state.rules.unitEntering(cell, direction);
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
