import { entityCell } from "./cell";
import {
  isDoor,
  isKeyhole,
  isParabox,
  isSignalSource,
  isSwitch,
} from "./entity";
import type { Entity } from "./entity";
import { canMove, getEntityAt } from "./queries";
import type { GameState } from "./state";
import type { SignalMode } from "./level";

/**
 * 按或/且模式判断一组信号源当前是否满足条件。
 * 空的信号列表视为不满足；「没有绑定信号的门常开」由 `openDoors` 单独处理。
 */
function resolveSignals(
  signals: string[],
  mode: SignalMode,
  active: ReadonlySet<string>,
): boolean {
  if (signals.length === 0) return false;
  return mode === "all"
    ? signals.every((signal) => active.has(signal))
    : signals.some((signal) => active.has(signal));
}

/** 当前处于「激活」的信号源：压力板看占用，开关看锁存态，钥匙孔看配对钥匙位置 */
export function activeSignalSources(state: GameState): Set<string> {
  const active = new Set<string>();
  for (const entity of state.rules.staticEntities.values()) {
    if (state.isMapCut(entity.mapId)) continue;
    if (!isSignalSource(entity)) continue;
    if (isSwitch(entity)) {
      if (state.switchActive(entity.id)) active.add(entity.id);
      continue;
    }
    if (isKeyhole(entity)) {
      if (state.keyholeActive(entity.id)) active.add(entity.id);
      continue;
    }
    const occupied = getEntityAt(state, entityCell(entity)).some((other) =>
      canMove(state, other),
    );
    if (occupied) active.add(entity.id);
  }
  return active;
}

/**
 * 按当前本源推导「现在开着」的门（关联状态，不存储）。
 *
 * 没有绑定信号的门视为常开；绑定信号的门按或/且模式判定。
 */
export function openDoors(state: GameState): ReadonlySet<string> {
  const active = activeSignalSources(state);
  const open = new Set<string>();
  for (const entity of state.rules.staticEntities.values()) {
    if (state.isMapCut(entity.mapId)) continue;
    if (!isDoor(entity)) continue;
    if (
      entity.signals.length === 0 ||
      resolveSignals(entity.signals, entity.signalMode, active)
    ) {
      open.add(entity.id);
    }
  }
  return open;
}

/** 按当前本源推导「现在亮着」的灯（与门同为关联状态；未绑定信号的灯视为常亮） */
export function litLamps(state: GameState): ReadonlySet<string> {
  const active = activeSignalSources(state);
  const lit = new Set<string>();
  for (const entity of state.rules.staticEntities.values()) {
    if (state.isMapCut(entity.mapId)) continue;
    if (entity.type !== "lamp") continue;
    if (
      entity.signals.length === 0 ||
      resolveSignals(entity.signals, entity.signalMode, active)
    ) {
      lit.add(entity.id);
    }
  }
  return lit;
}

/**
 * 切掉一个动态实体
 * @description 真 parabox 继续切它的 target map；克隆与普通实体只删自己。
 */
function cutEntity(
  state: GameState,
  entity: Entity,
  removed: Set<string>,
  cutMaps: Set<string>,
): void {
  if (removed.has(entity.id)) return;
  removed.add(entity.id);
  if (isParabox(entity)) cutMap(state, entity.target, removed, cutMaps);
}

/**
 * 切掉一张 map
 * @description 删除 map 上的所有动态实体、标记 map、切它的父箱；map 上的真 parabox 递归切 target map。
 */
function cutMap(
  state: GameState,
  mapId: string,
  removed: Set<string>,
  cutMaps: Set<string>,
): void {
  if (cutMaps.has(mapId)) return;
  cutMaps.add(mapId);

  for (const entity of state.statefulEntities().values()) {
    if (entity.mapId === mapId) cutEntity(state, entity, removed, cutMaps);
  }

  const parentId = state.rules.parentOfMap(mapId);
  if (parentId === undefined) return;
  const parent = state.entities.get(parentId);
  if (parent) cutEntity(state, parent, removed, cutMaps);
}

/**
 * 把「落在关门格里」的可移动实体切开。门的开合按当前本源推导，所以这一步同样是
 * 纯函数：只要门是关的，里面就不该有东西。没有实体被切开时返回原状态。
 *
 * 切到真 parabox 会切它的 target map；切到 clone 只删 clone。切开可能让别的
 * 信号源失效、进而关掉别的门，所以调用方要循环到不再变化。
 */
export function cutClosedDoors(state: GameState): GameState {
  const open = openDoors(state);
  const removed = new Set<string>();
  const cutMaps = new Set(state.cutMaps);

  for (const entity of state.rules.staticEntities.values()) {
    if (!isDoor(entity) || open.has(entity.id)) continue;
    if (cutMaps.has(entity.mapId)) continue;
    for (const other of getEntityAt(state, entityCell(entity))) {
      if (canMove(state, other)) {
        cutEntity(state, other, removed, cutMaps);
      }
    }
  }

  if (removed.size === 0 && cutMaps.size === state.cutMaps.size) {
    return state;
  }

  const entities = new Map(state.statefulEntities());
  for (const id of removed) entities.delete(id);
  return state.withEntities(entities).withCutMaps(cutMaps);
}
