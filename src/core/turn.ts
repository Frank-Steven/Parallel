import {
  DIRECTION_BY_NAME,
  Direction,
  applyOrientation,
  opposite,
  rotateDirectionCCW,
  rotateDirectionCW,
  step,
} from "./direction";
import { cellKey, entityCell, isBlockedByTerrain } from "./cell";
import type { Cell } from "./cell";
import { isConveyor, isDoor, isSwitch } from "./entity";
import type { Entity } from "./entity";
import { addMomentum, moveTypePriority } from "./momentum";
import type { Momentum, MoveType } from "./momentum";
import {
  blocksCell,
  canMove,
  conveyorAt,
  getEntityAt,
  unitEntering,
} from "./queries";
import { cutClosedDoors } from "./signals";
import type { GameState } from "./state";

export interface TurnResult {
  states: GameState[];
  loopFrom: number | undefined;
}

type Momentums = Map<Entity, Momentum>;

interface MovePlan {
  cell: Cell;
  type: MoveType;
}

interface PlannedTurn {
  final: Map<Entity, MovePlan>;
  moved: Set<Entity>;
}

type ConveyorEntry = "blocked" | "passive" | "insert" | undefined;

/** 为本轮输入建立动量表：玩家拿到按自身朝向变换后的主动量，其余实体从零开始 */
function seedMomentums(
  entities: Iterable<Entity>,
  direction: Direction,
): Momentums {
  const momentums: Momentums = new Map();
  for (const entity of entities) {
    momentums.set(entity, {
      given:
        entity.type === "player"
          ? applyOrientation(entity.orientation, direction)
          : undefined,
      on: new Map<Direction, MoveType>(),
    });
  }
  return momentums;
}

/** 推进一轮后清空所有动量，准备下一轮循环 */
function resetMomentums(entities: Iterable<Entity>): Momentums {
  const momentums: Momentums = new Map();
  for (const entity of entities) {
    momentums.set(entity, { given: undefined, on: new Map() });
  }
  return momentums;
}

function hasMomentum(momentums: Momentums): boolean {
  for (const momentum of momentums.values()) {
    if (momentum.given !== undefined || momentum.on.size > 0) return true;
  }
  return false;
}

/**
 * 站在传送带上的实体不接收被传递的动量；传送带自己会在每一轮开头
 * 为它们产生沿出口方向的被动量
 */
function acceptsMomentum(state: GameState, entity: Entity): boolean {
  return !getEntityAt(state, entityCell(entity)).some(isConveyor);
}

/** 新动量产生：传送带上的物体获得指向出口方向的被动动量 */
function addConveyorMomentum(state: GameState, momentums: Momentums): void {
  for (const conveyor of state.rules.staticEntities.values()) {
    if (!isConveyor(conveyor)) continue;
    for (const entity of getEntityAt(state, entityCell(conveyor))) {
      if (!canMove(state, entity)) continue;
      addMomentum(momentums.get(entity)!, conveyor.exit, "passive");
    }
  }
}

/** 把 `entity` 的动量沿接触链传给同方向相邻的可移动实体（装置产出的动量） */
function pushNeighbors(
  state: GameState,
  momentums: Momentums,
  entity: Entity,
  direction: Direction,
): void {
  const next: Cell = {
    mapId: entity.mapId,
    position: step(entity.position, direction),
  };
  for (const neighbor of getEntityAt(state, next)) {
    if (!canMove(state, neighbor) || !acceptsMomentum(state, neighbor)) {
      continue;
    }
    addMomentum(momentums.get(neighbor)!, direction, "passive");
    pushNeighbors(state, momentums, neighbor, direction);
  }
}

/** 预处理：装置产出的动量沿接触链传递。 */
function propagateDeviceMomentum(state: GameState, momentums: Momentums): void {
  for (const [entity, momentum] of momentums) {
    for (const [direction] of [...momentum.on]) {
      pushNeighbors(state, momentums, entity, direction);
    }
  }
}

/**
 * 把 `entity` 的动量沿接触链传给同方向相邻的可移动实体（玩家输入的动量），
 * 动量的优先级没有提升时停止传播，避免低优先级动量覆盖已有结果
 */
function passMomentum(
  state: GameState,
  momentums: Momentums,
  entity: Entity,
  direction: Direction,
  type: MoveType,
): void {
  const momentum = momentums.get(entity);
  if (!momentum) return;

  if (!addMomentum(momentum, direction, type)) return;

  const next: Cell = {
    mapId: entity.mapId,
    position: step(entity.position, direction),
  };
  for (const neighbor of getEntityAt(state, next)) {
    if (!canMove(state, neighbor) || !acceptsMomentum(state, neighbor)) {
      continue;
    }
    passMomentum(state, momentums, neighbor, direction, "pushed");
  }
}

/** 预处理：玩家输入的动量沿接触链传递 */
function transmitInputMomentum(state: GameState, momentums: Momentums): void {
  for (const [entity, momentum] of momentums) {
    if (momentum.given === undefined) continue;
    if (!acceptsMomentum(state, entity)) continue;
    passMomentum(state, momentums, entity, momentum.given, "operated");
  }
}

/** 抵消和仲裁：相反动量相抵，垂直动量中主动量胜出，残余多向动量作废 */
function cancelMomentum(momentums: Momentums): void {
  for (const { given, on } of momentums.values()) {
    if (on.has(Direction.North) && on.has(Direction.South)) {
      on.delete(Direction.North);
      on.delete(Direction.South);
    }

    if (on.has(Direction.East) && on.has(Direction.West)) {
      on.delete(Direction.East);
      on.delete(Direction.West);
    }

    if (given !== undefined && on.has(given)) {
      on.delete(rotateDirectionCW(given));
      on.delete(rotateDirectionCCW(given));
    }

    if (on.size >= 2) on.clear();
  }
}

/**
 * 统计本轮挤压开关的动量
 * @description 抵消后每个实体最多只有一个方向；计数为奇数的开关需要切换。
 * @param state - 当前状态
 * @param momentums - 抵消后的动量表
 * @returns 需要切换的开关 id
 */
function collectSwitchToggles(
  state: GameState,
  momentums: Momentums,
): Set<string> {
  const presses = new Map<string, number>();

  for (const [entity, momentum] of momentums) {
    if (momentum.on.size !== 1) continue;
    const direction = momentum.on.keys().next().value;
    if (direction === undefined) continue;

    const target: Cell = {
      mapId: entity.mapId,
      position: step(entity.position, direction),
    };
    for (const occupant of getEntityAt(state, target)) {
      if (!isSwitch(occupant)) continue;
      presses.set(occupant.id, (presses.get(occupant.id) ?? 0) + 1);
    }
  }

  const toggles = new Set<string>();
  for (const [id, count] of presses) {
    if (count % 2 === 1) toggles.add(id);
  }
  return toggles;
}

/**
 * 在本轮移动提交后应用开关状态切换
 * @param state - 已提交的状态
 * @param toggles - 需要切换的开关 id
 * @returns 应用切换后的状态
 */
function applySwitchToggles(
  state: GameState,
  toggles: ReadonlySet<string>,
): GameState {
  if (toggles.size === 0) return state;

  const latches = new Map(state.switchLatches());
  for (const id of toggles) {
    latches.set(id, !(latches.get(id) ?? false));
  }
  return state.withLatches(latches);
}

/**
 * 落到 `cell`、朝 `direction` 时的传送带规则：从出口那一侧进不去，
 * 从主入口那一侧进来算被动，其余方向只是挤进去。
 * 返回 `undefined` 表示落点不是传送带
 */
function conveyorEntry(
  state: GameState,
  cell: Cell,
  direction: Direction,
): ConveyorEntry {
  const conveyor = conveyorAt(state, cell);
  if (!conveyor) return undefined;
  if (direction === opposite(conveyor.exit)) return "blocked";
  return direction === opposite(conveyor.entrance) ? "passive" : "insert";
}

/** 单独应用一个动量，求出末位置与移动类型 */
function planMove(state: GameState, from: Cell, momentum: Momentum): MovePlan {
  const entry = momentum.on.entries().next();
  if (momentum.on.size !== 1 || entry.done) {
    return { cell: from, type: "blocked" };
  }

  const [direction, type] = entry.value;
  const target: Cell = {
    mapId: from.mapId,
    position: step(from.position, direction),
  };

  // 传送门：目标格上有正对着来处的表面，就把落点换成配对出口的工作格
  const unit = unitEntering(state, target, direction);
  if (unit) {
    const exitDirection = DIRECTION_BY_NAME[unit.to.direction];
    const landing: Cell = {
      mapId: unit.to.mapId,
      position: step(unit.to.position, exitDirection),
    };
    // 经过传送门的移动一律算被动，不会因为落点是传送带而变成「挤进去」
    if (conveyorEntry(state, landing, exitDirection) === "blocked") {
      return { cell: from, type: "blocked" };
    }
    return { cell: landing, type: "passive" };
  }

  const entering = conveyorEntry(state, target, direction);
  if (entering === "blocked") return { cell: from, type: "blocked" };
  return { cell: target, type: entering ?? type };
}

/**
 * 应用动量，为每个实体求出末位置
 * @description 记下真正带着单一动量的实体；静态实体没有动量，用自己的位置占位，继续参与落点仲裁。
 */
function planMoves(state: GameState, momentums: Momentums): PlannedTurn {
  const final = new Map<Entity, MovePlan>();
  const moved = new Set<Entity>();
  for (const entity of state.entities.values()) {
    const momentum = momentums.get(entity);
    if (momentum) {
      final.set(entity, planMove(state, entityCell(entity), momentum));
      if (momentum.on.size === 1) moved.add(entity);
    } else {
      final.set(entity, { cell: entityCell(entity), type: "blocked" });
    }
  }
  return { final, moved };
}

/**
 * 对末位置仲裁：落点按移动类型的赢面竞争，落点撞地形、没有唯一赢家
 * 或输掉竞争的实体退回原位。仲裁可能让其他实体的落点重新变得合法，
 * 所以循环到不再变化为止
 */
function arbitrateArrivals(
  state: GameState,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
  doors: ReadonlySet<string>,
): void {
  const occupies = (entity: Entity): boolean =>
    isDoor(entity) ? !doors.has(entity.id) : blocksCell(state, entity);

  let changed = true;
  while (changed) {
    changed = false;

    const arrivals = new Map<string, { entity: Entity; type: MoveType }[]>();

    for (const [entity, { cell, type }] of final) {
      if (!occupies(entity)) continue;
      const key = cellKey(cell);
      const list = arrivals.get(key);
      if (list) list.push({ entity, type });
      else arrivals.set(key, [{ entity, type }]);
    }

    for (const entity of [...moved]) {
      const { cell } = final.get(entity)!;
      const candidates = arrivals.get(cellKey(cell)) ?? [];

      const topPriority = candidates.reduce(
        (max, candidate) => Math.max(max, moveTypePriority(candidate.type)),
        -Infinity,
      );
      const winners = candidates.filter(
        (candidate) => moveTypePriority(candidate.type) === topPriority,
      );
      const winner = winners.length === 1 ? winners[0] : undefined;
      const isLoser =
        isBlockedByTerrain(state.rules.maps, cell) || winner?.entity !== entity;

      if (!isLoser) continue;
      moved.delete(entity);
      final.set(entity, { cell: entityCell(entity), type: "blocked" });
      changed = true;
    }
  }
}

/** 把仲裁后的末位置提交为新状态；只复制本帧的可移动实体 */
function commit(
  state: GameState,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
): GameState {
  const entities = new Map(state.statefulEntities());
  for (const [id, entity] of entities) {
    if (!moved.has(entity)) continue;
    const { cell } = final.get(entity)!;
    entities.set(id, { ...entity, mapId: cell.mapId, position: cell.position });
  }
  return state.withEntities(entities);
}

/**
 * 状态哈希，只含**本源状态**：有位置的状态实体与锁存型信号源的激活态
 *
 * 压力板激活、门开合、灯亮灭都是**关联状态**——由本源推导出来的值（见
 * `openDoors`），同一个本源不会推出两个不同的关联状态，所以它们不进哈希，
 * 循环检测比较的也正是本源状态。开关的锁存态推不出来，属于本源；钥匙孔的
 * 激活态由钥匙位置推导，钥匙位置已经在下面的位置段中，不单独入哈希。
 *
 * 各段排序后拼接，使哈希与实体表的插入顺序无关
 */
function stateHash(state: GameState): string {
  const parts: string[] = [];
  for (const entity of state.statefulEntities().values()) {
    parts.push(
      `${entity.id}@${entity.mapId}:${entity.position.x},${entity.position.y}`,
    );
  }
  for (const [id, active] of state.switchLatches()) {
    parts.push(`${id}@latch:${active ? 1 : 0}`);
  }
  parts.sort();
  return parts.join("|");
}

/**
 * 每轮循环开始时推导关联状态：关门切开实体可能让别的信号源失效、
 * 进而关掉别的门，所以重复到不再变化。返回切开产生的帧。
 */
function settleClosedDoors(
  state: GameState,
  momentums: Momentums,
): { state: GameState; frames: GameState[] } {
  const frames: GameState[] = [];
  let current = state;
  while (true) {
    const cut = cutClosedDoors(current);
    if (cut === current) return { state: current, frames };
    for (const entity of momentums.keys()) {
      if (!cut.entities.has(entity.id)) momentums.delete(entity);
    }
    frames.push(cut);
    current = cut;
  }
}

/**
 * 执行一次玩家输入，按文档的四个阶段反复推进直到稳定。
 *
 * @returns `states`：每轮循环后的帧，不含起始帧，也不含「回到旧状态」的那一帧；
 * `loopFrom`：出现循环时，环在 `states` 里的起始下标（`states[loopFrom..]` 首尾相接），
 * 没有循环则为 `undefined`。
 */
export function runTurn(start: GameState, direction: Direction): TurnResult {
  let state = start;
  let momentums = seedMomentums(state.statefulEntities().values(), direction);
  const states: GameState[] = [];
  const seen = new Map<string, number>();

  while (true) {
    const settled = settleClosedDoors(state, momentums);
    state = settled.state;
    states.push(...settled.frames);

    const doors = state.openDoors();

    // 新动量产生
    addConveyorMomentum(state, momentums);
    if (!hasMomentum(momentums)) return { states, loopFrom: undefined };

    // 预处理：动量沿接触链传递
    propagateDeviceMomentum(state, momentums);
    transmitInputMomentum(state, momentums);

    // 抵消和仲裁
    cancelMomentum(momentums);

    // 开关状态：仲裁前计算，本轮提交后应用
    const switchToggles = collectSwitchToggles(state, momentums);

    // 应用动量：求出末位置并处理落点冲突
    const { final, moved } = planMoves(state, momentums);
    arbitrateArrivals(state, final, moved, doors);

    let next = commit(state, final, moved);
    next = applySwitchToggles(next, switchToggles);
    const hash = stateHash(next);
    const loopFrom = seen.get(hash);
    if (loopFrom !== undefined) return { states, loopFrom };

    states.push(next);
    seen.set(hash, states.length - 1);
    state = next;
    momentums = resetMomentums(state.statefulEntities().values());
  }
}
