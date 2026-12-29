import { Direction, applyOrientation } from "./direction";
import type { Orientation } from "./direction";
import { cellKey, entityCell } from "./cell";
import type { Cell } from "./cell";
import { isDoor, isSwitch } from "./entity";
import type { Entity } from "./entity";
import { compareArrivalKey } from "./momentum";
import type { Momentum, MoveType, MoveVia } from "./momentum";
import {
  chainEdgeKey,
  resolveMomentumChains,
} from "./momentum-chain";
import type { WavefrontResult } from "./momentum-chain";
import {
  blocksCell,
  blocksTerrain,
  canStaticEnter,
  getEntityAt,
  isParaboxLike,
  stepUnified,
} from "./queries";
import type { UnifiedStep } from "./queries";
import { cutClosedDoors } from "./signals";
import type { GameState, MovementResult } from "./state";

type Momentums = Map<Entity, Momentum>;

/** 一轮仲裁里触发过冲突的格子，按格去重并保留首次出现顺序 */
type ConflictSink = Map<string, Cell>;

interface MovePlan {
  cell: Cell;
  type: MoveType;
  /** 这次移动的实际方向；没有单一动量时为 `undefined` */
  direction?: Direction;
  /** 跨 parabox 边界的转移标记 */
  via?: MoveVia;
  /** 这次移动是否经过传送门折叠 */
  viaPortal?: boolean;
  /** 进/出后需要应用的玩家朝向 */
  orientation?: Orientation;
}

interface PlannedTurn {
  final: Map<Entity, MovePlan>;
  moved: Set<Entity>;
  steps: Map<Entity, UnifiedStep>;
}

interface UnifiedPassResult {
  wave: WavefrontResult;
  final: Map<Entity, MovePlan>;
  moved: Set<Entity>;
  steps: Map<Entity, UnifiedStep>;
  conflicts: ConflictSink;
}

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
      via: new Set<Direction>(),
    });
  }
  return momentums;
}

/** 推进一轮后清空所有动量，准备下一轮循环 */
function resetMomentums(entities: Iterable<Entity>): Momentums {
  const momentums: Momentums = new Map();
  for (const entity of entities) {
    momentums.set(entity, {
      given: undefined,
      on: new Map(),
      via: new Set(),
    });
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
 * 统计本轮收敛后挤压开关的动量（经 `stepUnified` 统一支持平地、传送门与跨容器顶开关）
 * @description 抵消后每个实体最多只有一个方向；计数为奇数的开关需要切换。
 */
function collectSwitchPresses(
  state: GameState,
  momentums: Momentums,
  openContainers: ReadonlySet<Entity>,
): Map<string, number> {
  const presses = new Map<string, number>();

  for (const [entity, momentum] of momentums) {
    if (openContainers.has(entity)) continue;
    if (momentum.on.size !== 1) continue;
    const direction = momentum.on.keys().next().value;
    if (direction === undefined) continue;

    const stepped = stepUnified(
      state,
      entity,
      entityCell(entity),
      direction,
      entity.orientation,
      openContainers,
    );
    if (stepped.blocked) continue;
    for (const occupant of getEntityAt(state, stepped.cell)) {
      if (!isSwitch(occupant)) continue;
      presses.set(occupant.id, (presses.get(occupant.id) ?? 0) + 1);
    }
  }

  return presses;
}

/** 从挤压次数表算出本轮需要切换的开关 id（奇数次切换） */
function switchTogglesFromPresses(
  presses: ReadonlyMap<string, number>,
): Set<string> {
  const toggles = new Set<string>();
  for (const [id, count] of presses) {
    if (count % 2 === 1) toggles.add(id);
  }
  return toggles;
}

/** 在本轮移动提交后应用开关状态切换 */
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

/** 单独应用一个动量，经统一原语 `stepUnified` 求出末位置与移动类型 */
function planMove(
  state: GameState,
  entity: Entity,
  momentum: Momentum,
  openContainers: ReadonlySet<Entity>,
): { plan: MovePlan; step?: UnifiedStep } {
  const from = entityCell(entity);
  if (openContainers.has(entity)) {
    return { plan: { cell: from, type: "blocked" } };
  }
  const entry = momentum.on.entries().next();
  if (momentum.on.size !== 1 || entry.done) {
    return { plan: { cell: from, type: "blocked" } };
  }

  const [direction, baseType] = entry.value;
  const step = stepUnified(
    state,
    entity,
    from,
    direction,
    entity.orientation,
    openContainers,
  );
  if (step.blocked) {
    return { plan: { cell: from, type: "blocked" }, step };
  }

  const via: MoveVia | undefined =
    step.viaParabox || momentum.via?.has(direction) ? "parabox" : undefined;

  if (step.viaPortal) {
    return {
      plan: {
        cell: step.cell,
        type: "passive",
        direction: step.direction,
        via,
        viaPortal: true,
        orientation: entity.type === "player" ? step.orientation : undefined,
      },
      step,
    };
  }

  const effectiveBase: MoveType = step.passedPortal ? "passive" : baseType;
  return {
    plan: {
      cell: step.cell,
      type: step.conveyor ?? effectiveBase,
      direction: step.direction,
      via,
      viaPortal: false,
      orientation: entity.type === "player" ? step.orientation : undefined,
    },
    step,
  };
}

/**
 * 应用动量，为每个实体求出末位置
 * @description 静态实体与已打开容器没有动量，用原位置占位参与落点仲裁。
 */
function planMoves(
  state: GameState,
  momentums: Momentums,
  openContainers: ReadonlySet<Entity>,
): PlannedTurn {
  const final = new Map<Entity, MovePlan>();
  const moved = new Set<Entity>();
  const steps = new Map<Entity, UnifiedStep>();

  for (const entity of state.entities.values()) {
    const momentum = momentums.get(entity);
    if (momentum) {
      const { plan, step } = planMove(
        state,
        entity,
        momentum,
        openContainers,
      );
      final.set(entity, plan);
      if (step) steps.set(entity, step);
      if (plan.direction !== undefined) moved.add(entity);
    } else {
      final.set(entity, { cell: entityCell(entity), type: "blocked" });
    }
  }
  return { final, moved, steps };
}

/** 同一落点上的一个占格实体 */
interface Arrival {
  entity: Entity;
  type: MoveType;
  via?: MoveVia;
}

/**
 * 记下本趟仲裁里多个占格实体竞争同一落点的格子
 * @description 同一格在多趟仲裁中重复出现时只记一次，保留首次出现的顺序。
 */
function recordConflicts(
  arrivals: ReadonlyMap<
    string,
    { cell: Cell; candidates: readonly Arrival[] }
  >,
  moved: ReadonlySet<Entity>,
  conflicts: ConflictSink,
): void {
  for (const [key, { cell, candidates }] of arrivals) {
    if (conflicts.has(key)) continue;
    if (candidates.length < 2) continue;
    if (!candidates.some((candidate) => moved.has(candidate.entity))) continue;
    conflicts.set(key, cell);
  }
}

/**
 * 对末位置仲裁：落点按移动类型的赢面竞争，落点撞地形、没有唯一赢家
 * 或输掉竞争的实体退回原位，循环到不再变化为止。
 */
function arbitrateArrivals(
  state: GameState,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
  doors: ReadonlySet<string>,
  conflicts: ConflictSink,
): void {
  const occupies = (entity: Entity): boolean =>
    isDoor(entity) ? !doors.has(entity.id) : blocksCell(state, entity);

  let changed = true;
  while (changed) {
    changed = false;

    const arrivals = new Map<
      string,
      { cell: Cell; candidates: Arrival[] }
    >();

    for (const [entity, { cell, type, via }] of final) {
      if (!occupies(entity)) continue;
      const key = cellKey(cell);
      const group = arrivals.get(key);
      if (group) group.candidates.push({ entity, type, via });
      else arrivals.set(key, { cell, candidates: [{ entity, type, via }] });
    }

    recordConflicts(arrivals, moved, conflicts);

    for (const entity of [...moved]) {
      const { cell } = final.get(entity)!;
      const candidates = arrivals.get(cellKey(cell))?.candidates ?? [];

      const top = candidates.reduce((max, candidate) =>
        compareArrivalKey(candidate, max) > 0 ? candidate : max,
      );
      const winners = candidates.filter(
        (candidate) => compareArrivalKey(candidate, top) === 0,
      );
      const winner = winners.length === 1 ? winners[0] : undefined;
      const isLoser =
        blocksTerrain(state, cell) || winner?.entity !== entity;

      if (!isLoser) continue;
      moved.delete(entity);
      final.set(entity, { cell: entityCell(entity), type: "blocked" });
      changed = true;
    }
  }
}

/**
 * 在给定的 `openContainers` 集合下执行一趟统一动量求解 + 仲裁
 * @description
 * 若某条跨容器推箱边（`sender.step.viaParabox || sender.viaParabox`）的发送者在仲裁中落败，
 * 而接收者仍靠该边移动（幽灵推箱），则将该边加入单调禁用集并重跑，直到无幽灵推箱为止。
 */
function runUnifiedPass(
  state: GameState,
  momentums: Momentums,
  openContainers: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
): UnifiedPassResult {
  const disabledPushEdges = new Set<string>();

  while (true) {
    const wave = resolveMomentumChains(
      state,
      momentums,
      openContainers,
      disabledPushEdges,
    );
    const { final, moved, steps } = planMoves(
      state,
      momentums,
      openContainers,
    );
    const conflicts: ConflictSink = new Map();
    arbitrateArrivals(state, final, moved, doors, conflicts);

    // 幽灵推箱防线：跨容器推箱发送者落败而接收者仍移动时，单调禁用该推箱边并重跑
    let added = false;
    for (const { chainIndex, memberIndex } of wave.sentEdges) {
      const chain = wave.chains[chainIndex];
      const sender = chain.members[memberIndex];
      const receiver = chain.members[memberIndex + 1];
      if (!sender.step.viaParabox && !sender.viaParabox) continue;
      if (moved.has(sender.entity) || !moved.has(receiver.entity)) continue;

      const key = chainEdgeKey(chainIndex, memberIndex);
      if (!disabledPushEdges.has(key)) {
        disabledPushEdges.add(key);
        added = true;
      }
    }

    if (!added) {
      return { wave, final, moved, steps, conflicts };
    }
  }
}

/**
 * 在受触发的未开容器依赖图上求终端强连通分量（用于纯环破局，完全顺序无关）
 */
function terminalSccMembers(
  nodes: ReadonlySet<Entity>,
  deps: ReadonlyMap<Entity, ReadonlySet<Entity>>,
): Set<Entity> {
  const index = new Map<Entity, number>();
  const lowlink = new Map<Entity, number>();
  const onStack = new Set<Entity>();
  const stack: Entity[] = [];
  const sccs: Entity[][] = [];
  const sccOf = new Map<Entity, number>();
  let nextIdx = 0;

  const strongConnect = (v: Entity) => {
    index.set(v, nextIdx);
    lowlink.set(v, nextIdx);
    nextIdx++;
    stack.push(v);
    onStack.add(v);

    for (const w of deps.get(v) ?? []) {
      if (!nodes.has(w)) continue;
      if (!index.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, index.get(w)!));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const comp: Entity[] = [];
      const id = sccs.length;
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        sccOf.set(w, id);
        comp.push(w);
        if (w === v) break;
      }
      sccs.push(comp);
    }
  };

  for (const v of nodes) {
    if (!index.has(v)) strongConnect(v);
  }

  const result = new Set<Entity>();
  for (let id = 0; id < sccs.length; id++) {
    let hasOut = false;
    for (const v of sccs[id]) {
      for (const w of deps.get(v) ?? []) {
        if (nodes.has(w) && sccOf.get(w) !== id) {
          hasOut = true;
          break;
        }
      }
      if (hasOut) break;
    }
    if (!hasOut) {
      for (const v of sccs[id]) result.add(v);
    }
  }
  return result;
}

/**
 * 从一趟统一求解的结果中计算下一批要打开的前沿容器（纯集合操作，严格顺序无关）
 * @description
 * 收集所有尚未打开、本趟最终 `blocked` 且存在有效进/出触发的容器 `T`，
 * 并在所有未移动实体上构建 1 步阻挡依赖图（穿透中间箱子，使 `A -> p1 -> X -> p2 -> #`
 * 能正确推导出 `p1` 传递依赖 `p2`）：
 * - 优先打开所有不传递依赖 `T` 内其他容器的汇点 `S`；
 * - 若 `T` 非空但 `S` 为空（纯成环），对称打开所有终端强连通分量。
 */
function findNextApertureFrontier(
  state: GameState,
  pass: UnifiedPassResult,
  openContainers: ReadonlySet<Entity>,
): Set<Entity> {
  const triggered = new Set<Entity>();
  const rawDeps = new Map<Entity, Set<Entity>>();

  const addRawDep = (from: Entity, to: Entity) => {
    if (from === to) return;
    let set = rawDeps.get(from);
    if (!set) {
      set = new Set();
      rawDeps.set(from, set);
    }
    set.add(to);
  };

  const isUnopenedBlockedContainer = (entity: Entity): boolean =>
    isParaboxLike(state, entity) &&
    !openContainers.has(entity) &&
    pass.final.get(entity)?.type === "blocked";

  for (const [entity, step] of pass.steps) {
    const entityMoved = pass.moved.has(entity);

    // 触发 1：未移动实体在地图边界/嵌套越界处受阻于未开父箱
    if (!entityMoved && step.blocked && step.blockedByParent) {
      const parent = step.blockedByParent;
      if (isUnopenedBlockedContainer(parent)) {
        triggered.add(parent);
        addRawDep(entity, parent);
      }
      continue;
    }

    // 触发 2：未移动实体尝试步入某格
    // - 格内是未开静止容器且该侧入口静态可用 -> 触发该容器并记录依赖；
    // - 格内是其他未移动且正在尝试移动的实体（如中间箱子 X）-> 记录传递阻挡边，
    //   确保 `A -> p1 -> X -> p2 -> #` 先开下游 `p2` 而非误开 `p1`
    if (!entityMoved && !step.blocked) {
      const occupants = getEntityAt(state, step.cell);
      const box = occupants.find(isUnopenedBlockedContainer);
      if (
        box &&
        box !== entity &&
        canStaticEnter(state, box, step.direction, entityCell(entity))
      ) {
        triggered.add(box);
        addRawDep(entity, box);
      } else {
        for (const occ of occupants) {
          if (occ === entity) continue;
          if (!pass.moved.has(occ) && pass.steps.has(occ)) {
            addRawDep(entity, occ);
          }
        }
      }
    }
  }

  if (triggered.size === 0) return triggered;

  // 在全实体阻挡图上求每个受触发容器可达的其他受触发容器，投影成容器间依赖图
  const containerDeps = new Map<Entity, Set<Entity>>();
  for (const start of triggered) {
    const reachable = new Set<Entity>();
    const seen = new Set<Entity>([start]);
    const queue: Entity[] = [start];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const next of rawDeps.get(cur) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        if (triggered.has(next)) reachable.add(next);
        queue.push(next);
      }
    }
    if (reachable.size > 0) containerDeps.set(start, reachable);
  }

  const sinks = new Set<Entity>();
  for (const container of triggered) {
    if (!containerDeps.has(container)) sinks.add(container);
  }

  if (sinks.size > 0) return sinks;
  return terminalSccMembers(triggered, containerDeps);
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
    const plan = final.get(entity)!;
    entities.set(id, {
      ...entity,
      mapId: plan.cell.mapId,
      position: plan.cell.position,
      orientation: plan.orientation ?? entity.orientation,
    });
  }
  return state.withEntities(entities);
}

/**
 * 状态哈希，只含**本源状态**：有位置的状态实体与锁存型信号源的激活态
 * @internal 仅供 core 内部循环检测与测试使用
 */
export function stateHash(state: GameState): string {
  const parts: string[] = [];
  for (const entity of state.statefulEntities().values()) {
    if (state.isMapCut(entity.mapId)) continue;
    parts.push(
      `${entity.id}@${entity.mapId}:${entity.position.x},${entity.position.y}`,
    );
    if (entity.type === "player") {
      parts.push(
        `${entity.id}@o:${entity.orientation.rotation}${
          entity.orientation.mirrored ? "m" : ""
        }`,
      );
    }
  }
  for (const [id, active] of state.switchLatches()) {
    const entity = state.rules.staticEntities.get(id);
    if (entity && state.isMapCut(entity.mapId)) continue;
    parts.push(`${id}@latch:${active ? 1 : 0}`);
  }
  for (const mapId of state.cutMaps) {
    parts.push(`cut:${mapId}`);
  }
  parts.sort();
  return parts.join("|");
}

/**
 * 每轮循环开始时推导关联状态：关门切开实体可能让别的信号源失效、
 * 进而关掉别的门，所以重复到不再变化。返回切开产生的帧。
 * @internal 仅供 core 内部循环推进与测试使用
 */
export function settleClosedDoors(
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
 * 回合是否形成真循环（环长至少为 2）
 * @description 单帧自环表示装置把物体顶住，不算真循环。
 */
export function hasRealCycle(result: MovementResult): boolean {
  return (
    result.loopFrom !== undefined &&
    result.states.length - result.loopFrom >= 2
  );
}

/**
 * 在无玩家输入的情况下推进单帧自主演化（关门切割或传送带单步）
 * @description 与 `runTurn` 第 1 帧之后的单轮迭代严格一致；若既无切割也无传送带动量，返回 `undefined`。
 * @param state - 当前帧状态
 * @returns 推进后的下一帧状态，或无自主演化时返回 `undefined`
 * @internal 供反图多帧传送带与切割逆闭包验真使用
 */
export function stepAutonomousFrame(state: GameState): GameState | undefined {
  const cut = cutClosedDoors(state);
  if (cut !== state) return cut;

  const momentums = resetMomentums(state.statefulEntities().values());
  const doors = state.openDoors();
  const openContainers = new Set<Entity>();

  let pass = runUnifiedPass(state, momentums, openContainers, doors);
  if (!hasMomentum(momentums)) return undefined;

  while (true) {
    const nextFrontier = findNextApertureFrontier(state, pass, openContainers);
    if (nextFrontier.size === 0) break;
    for (const container of nextFrontier) openContainers.add(container);
    pass = runUnifiedPass(state, momentums, openContainers, doors);
  }

  const switchPresses = collectSwitchPresses(state, momentums, openContainers);
  let next = commit(state, pass.final, pass.moved);
  next = applySwitchToggles(next, switchTogglesFromPresses(switchPresses));
  return next;
}

/**
 * 仅执行玩家输入 `direction` 的第 0 帧（不含前置关门切割与后续自主帧）
 * @description 若该状态不存在前置关门切割，返回值与 `runTurn(state, direction).states[0]` 严格一致；
 * 若存在前置关门切割或无任何初动量，返回 `undefined`。
 * @param state - 起始状态
 * @param direction - 玩家输入方向
 * @returns 第 0 帧演化后的状态，或无第 0 帧演化时返回 `undefined`
 * @internal 供反图第 0 帧预过滤加速多帧与真循环验真使用
 */
export function stepPlayerFrame(
  state: GameState,
  direction: Direction,
): GameState | undefined {
  if (cutClosedDoors(state) !== state) return undefined;

  const momentums = seedMomentums(state.statefulEntities().values(), direction);
  const doors = state.openDoors();
  const openContainers = new Set<Entity>();

  let pass = runUnifiedPass(state, momentums, openContainers, doors);
  if (!hasMomentum(momentums)) return undefined;

  while (true) {
    const nextFrontier = findNextApertureFrontier(state, pass, openContainers);
    if (nextFrontier.size === 0) break;
    for (const container of nextFrontier) openContainers.add(container);
    pass = runUnifiedPass(state, momentums, openContainers, doors);
  }

  const switchPresses = collectSwitchPresses(state, momentums, openContainers);
  let next = commit(state, pass.final, pass.moved);
  next = applySwitchToggles(next, switchTogglesFromPresses(switchPresses));
  return next;
}

/**
 * 执行一次玩家输入，按统一迭代动量引擎反复推进直到稳定。
 * @internal 仅供 `GameState.applyMovement` 使用
 */
export function runTurn(start: GameState, direction: Direction): MovementResult {
  let state = start;
  let momentums = seedMomentums(state.statefulEntities().values(), direction);
  const states: GameState[] = [];
  const conflicts: Cell[][] = [];
  const seen = new Map<string, number>();
  const finish = (loopFrom: number | undefined): MovementResult => ({
    states,
    loopFrom,
    conflicts,
  });

  while (true) {
    const settled = settleClosedDoors(state, momentums);
    state = settled.state;
    for (const frame of settled.frames) {
      const hash = stateHash(frame);
      const loopFrom = seen.get(hash);
      if (loopFrom !== undefined) return finish(loopFrom);
      states.push(frame);
      conflicts.push([]);
      seen.set(hash, states.length - 1);
    }

    const doors = state.openDoors();
    const openContainers = new Set<Entity>();

    // 第一趟求解；若全局没有任何初动量（玩家输入或传送带），本回合结束
    let pass = runUnifiedPass(state, momentums, openContainers, doors);
    if (!hasMomentum(momentums)) return finish(undefined);

    // 单调前沿扩张：不断同步打开确实无法移动的前沿容器并重算，直到不动点收敛
    while (true) {
      const nextFrontier = findNextApertureFrontier(
        state,
        pass,
        openContainers,
      );
      if (nextFrontier.size === 0) break;
      for (const container of nextFrontier) openContainers.add(container);
      pass = runUnifiedPass(state, momentums, openContainers, doors);
    }

    // 仅在不动点彻底收敛后统计一次开关挤压，避免任何投机泄漏
    const switchPresses = collectSwitchPresses(
      state,
      momentums,
      openContainers,
    );

    let next = commit(state, pass.final, pass.moved);
    next = applySwitchToggles(next, switchTogglesFromPresses(switchPresses));
    const hash = stateHash(next);
    const loopFrom = seen.get(hash);
    if (loopFrom !== undefined) return finish(loopFrom);

    states.push(next);
    conflicts.push([...pass.conflicts.values()]);
    seen.set(hash, states.length - 1);
    state = next;
    momentums = resetMomentums(state.statefulEntities().values());
  }
}
