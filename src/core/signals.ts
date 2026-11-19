import { entityCell } from "./cell";
import { isDoor, isKeyhole, isSignalSource, isSwitch } from "./entity";
import { canMove, getEntityAt } from "./queries";
import type { GameState } from "./state";
import type { SignalMode } from "./level";

/**
 * 按或/且模式判断一组信号源当前是否满足条件。
 * 空的信号列表视为不满足；「没有绑定信号的门常开」由 `openDoors` 单独处理。
 */
export function resolveSignals(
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
export function activeSignals(state: GameState): Set<string> {
  const active = new Set<string>();
  for (const entity of state.rules.staticEntities.values()) {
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
  const active = activeSignals(state);
  const open = new Set<string>();
  for (const entity of state.rules.staticEntities.values()) {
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

/**
 * 把「落在关门格里」的可移动实体切开。门的开合按当前本源推导，所以这一步同样是
 * 纯函数：只要门是关的，里面就不该有东西。没有实体被切开时返回原状态。
 *
 * 切开可能让别的信号源失效、进而关掉别的门，所以调用方要循环到不再变化。
 */
export function cutClosedDoors(state: GameState): GameState {
  const open = openDoors(state);
  const cut = new Set<string>();
  for (const entity of state.rules.staticEntities.values()) {
    if (!isDoor(entity) || open.has(entity.id)) continue;
    for (const other of getEntityAt(state, entityCell(entity))) {
      if (canMove(state, other)) cut.add(other.id);
    }
  }
  if (cut.size === 0) return state;

  const entities = new Map(state.statefulEntities());
  for (const id of cut) entities.delete(id);
  return state.withEntities(entities);
}
