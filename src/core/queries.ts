import { entityCell } from "./cell";
import type { Cell } from "./cell";
import { sameCell } from "./direction";
import type { Direction } from "./direction";
import { isConveyor, isKey, isMovableEntity, occupiesCell } from "./entity";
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
