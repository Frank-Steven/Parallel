import {
  Direction,
  applyOrientation,
} from "./direction";
import type { Orientation } from "./direction";
import { cellKey, entityCell, isBoundaryCell } from "./cell";
import type { Cell } from "./cell";
import { isDoor, isSwitch } from "./entity";
import type { Entity } from "./entity";
import { compareArrivalKey } from "./momentum";
import type { Momentum, MoveType, MoveVia } from "./momentum";
import { resolveMomentumChains } from "./momentum-chain";
import {
  acceptsMomentum,
  blocksCell,
  blocksTerrain,
  canMove,
  containerParent,
  conveyorEntry,
  getEntityAt,
  isParaboxLike,
  stepEdge,
} from "./queries";
import {
  enterDirection,
  enterOrientation,
  entryLanding,
  exitOrientation,
  exitStep,
  oracleSpawn,
  stepPortal,
} from "./parabox";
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

interface Transfer {
  entity: Entity;
  kind: "enter" | "exit" | "exit-oob" | "infinity";
  landing?: Cell;
  landingDirection?: Direction;
  /** `kind === "exit-oob"` 时，刚刚越界的那张地图 */
  oobMapId?: string;
  /** 离开落点落在父图边界格上时，是否允许继续沿父图向外连出（自指回落本图或经传送门折叠时为 `false`） */
  allowBoundaryContinue?: boolean;
  /** 当前转移落点是否经传送门折叠 */
  viaPortal?: boolean;
  box?: Entity;
  parent?: Entity;
  direction: Direction;
  base: MoveType;
  orientation?: Orientation;
}

interface PlannedTurn {
  final: Map<Entity, MovePlan>;
  moved: Set<Entity>;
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
 * 统计本轮挤压开关的动量（经 `stepPortal` 支持跨传送门顶开关）
 * @description 抵消后每个实体最多只有一个方向；计数为奇数的开关需要切换。
 * @param state - 当前状态
 * @param momentums - 抵消后的动量表
 * @returns 每个开关本轮收到的挤压次数
 */
function collectSwitchPresses(
  state: GameState,
  momentums: Momentums,
): Map<string, number> {
  const presses = new Map<string, number>();

  for (const [entity, momentum] of momentums) {
    if (momentum.on.size !== 1) continue;
    const direction = momentum.on.keys().next().value;
    if (direction === undefined) continue;

    const stepped = stepPortal(state.rules, entityCell(entity), direction);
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

/** 单独应用一个动量，经统一原语 `stepEdge` 求出末位置与移动类型 */
function planMove(state: GameState, from: Cell, momentum: Momentum): MovePlan {
  const entry = momentum.on.entries().next();
  if (momentum.on.size !== 1 || entry.done) {
    return { cell: from, type: "blocked" };
  }

  const [direction, type] = entry.value;
  const edge = stepEdge(state, from, direction);
  if (edge.conveyor === "blocked") {
    return { cell: from, type: "blocked" };
  }
  if (edge.viaPortal) {
    return {
      cell: edge.cell,
      type: "passive",
      direction: edge.direction,
      viaPortal: true,
    };
  }
  return {
    cell: edge.cell,
    type: edge.conveyor ?? type,
    direction: edge.direction,
    viaPortal: false,
  };
}

/**
 * 应用动量，为每个实体求出末位置
 * @description 记下真正带着单一动量且未被传送带出口阻挡的实体；静态实体没有动量，用自己的位置占位，继续参与落点仲裁。
 */
function planMoves(state: GameState, momentums: Momentums): PlannedTurn {
  const final = new Map<Entity, MovePlan>();
  const moved = new Set<Entity>();
  for (const entity of state.entities.values()) {
    const momentum = momentums.get(entity);
    if (momentum) {
      const plan = planMove(state, entityCell(entity), momentum);
      final.set(entity, plan);
      if (plan.direction !== undefined) moved.add(entity);
    } else {
      final.set(entity, { cell: entityCell(entity), type: "blocked" });
    }
  }
  return { final, moved };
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
 * 至少一方本趟会移动才算竞争：两个静止实体叠在一起不会触发仲裁。
 * @param arrivals - 按落点分组的占格实体
 * @param moved - 本趟开始时会移动的实体
 * @param conflicts - 冲突格累积表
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
 * 或输掉竞争的实体退回原位。仲裁可能让其他实体的落点重新变得合法，
 * 所以循环到不再变化为止
 * @param conflicts - 多实体争同一落点的格子会累积到这里
 */
function arbitrateArrivals(
  state: GameState,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
  doors: ReadonlySet<string>,
  conflicts: ConflictSink,
  pushedByTransfer?: ReadonlyMap<Entity, readonly Entity[]>,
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

      // 转移主体落败时，同步回滚其附属推箱链，杜绝「人未出来、箱被推走」的幽灵推箱
      const pushed = pushedByTransfer?.get(entity);
      if (pushed) {
        for (const pushedEntity of pushed) {
          if (!moved.has(pushedEntity)) continue;
          moved.delete(pushedEntity);
          final.set(pushedEntity, {
            cell: entityCell(pushedEntity),
            type: "blocked",
          });
        }
      }
    }
  }
}

/**
 * 转移链落点上仍然静止占格的实体
 * @description
 * 按本轮计划判断：已经移动的实体不算占格；链实体自身不算占格；未结算的转移实体仍按 blocked 原格挡路。
 * @param state - 当前状态
 * @param final - 本轮末位置计划
 * @param moved - 本轮会移动的实体
 * @param cell - 落点
 * @param self - 正在解析转移链的实体
 * @param doors - 当前开着的门
 * @returns 仍然静止占格的实体
 */
function stationaryOccupants(
  state: GameState,
  final: ReadonlyMap<Entity, MovePlan>,
  moved: ReadonlySet<Entity>,
  cell: Cell,
  self: Entity,
  doors: ReadonlySet<string>,
): Entity[] {
  const key = cellKey(cell);
  const occupants: Entity[] = [];

  for (const [entity, plan] of final) {
    if (entity === self) continue;
    if (cellKey(plan.cell) !== key) continue;
    if (moved.has(entity)) continue;
    if (isDoor(entity) ? doors.has(entity.id) : !blocksCell(state, entity)) {
      continue;
    }
    occupants.push(entity);
  }

  return occupants;
}

/**
 * 转移链的循环检测键
 * @description 链实体自身的 map/格/方向/朝向/动作，加上其它动态实体的位置与 cutMaps；
 * 不含链实体自己的位置快照，避免把“落点相同”误判成别的状态。
 */
function chainKey(
  state: GameState,
  entity: Entity,
  action: "enter" | "exit",
  cell: Cell,
  direction: Direction,
  orientation: Orientation,
  targetId: string | undefined,
): string {
  const background = [...state.statefulEntities().values()]
    .filter((other) => other.id !== entity.id)
    .map(
      (other) =>
        `${other.id}@${other.mapId}:${other.position.x},${other.position.y}`,
    )
    .sort()
    .join("|");
  return [
    entity.id,
    action,
    cell.mapId,
    `${cell.position.x},${cell.position.y}`,
    direction,
    `${orientation.rotation}${orientation.mirrored ? "m" : ""}`,
    targetId ?? "",
    background,
    [...state.cutMaps].sort().join(","),
  ].join(";");
}

/**
 * 生成 Oracle 转移
 * @description 落点按普通移动处理：空则落；恰有一个静止 movable 时沿本轮方向推一格；推格越界或被占则整条 Oracle 转移失败。
 * @param state - 当前状态
 * @param final - 本轮末位置计划
 * @param moved - 本轮会移动的实体
 * @param doors - 当前开着的门
 * @param entity - 正在解析转移链的实体
 * @param direction - 本轮运动方向
 * @param base - 转移前的移动类型
 * @param orientation - 转移后的玩家朝向
 * @param kind - epsilon 或 infinity
 * @param sourceMap - 被无限进入/离开的 map
 * @returns 最终计划与链中被推的箱子；spawn 不可用时为 `undefined`
 */
function oraclePlan(
  state: GameState,
  final: ReadonlyMap<Entity, MovePlan>,
  moved: ReadonlySet<Entity>,
  transferEntities: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
  switchPresses: Map<string, number>,
  entity: Entity,
  direction: Direction,
  base: MoveType,
  orientation: Orientation,
  kind: "epsilon" | "infinity",
  sourceMap: string,
): { plan: MovePlan; pushed: [Entity, MovePlan][] } | undefined {
  const oracleId = state.rules.oracleOf(sourceMap, kind);
  if (!oracleId) return undefined;

  const spawn: Cell = {
    mapId: oracleId,
    position: oracleSpawn(kind, direction),
  };
  const entering = conveyorEntry(state, spawn, direction);
  if (blocksTerrain(state, spawn) || entering === "blocked") {
    return undefined;
  }

  const occupants = stationaryOccupants(
    state,
    final,
    moved,
    spawn,
    entity,
    doors,
  );
  if (occupants.length > 1) return undefined;

  let pushed: [Entity, MovePlan][] = [];
  if (occupants.length === 1) {
    if (isSwitch(occupants[0])) {
      switchPresses.set(
        occupants[0].id,
        (switchPresses.get(occupants[0].id) ?? 0) + 1,
      );
      return undefined;
    }
    const chain = collectPushChain(
      state,
      final,
      moved,
      transferEntities,
      doors,
      switchPresses,
      occupants[0],
      direction,
      entity,
    );
    if (!chain) return undefined;
    pushed = chain;
  }

  return {
    plan: {
      cell: spawn,
      type: entering ?? base,
      direction,
      via: "parabox",
      orientation: entity.type === "player" ? orientation : undefined,
    },
    pushed,
  };
}

/**
 * 收集本轮可以穿过静止容器的进/出转移
 * @description 只有最终 MoveType 为 `blocked` 的容器才允许被进/出；进入者/离开者的原移动已经被仲裁撤销。
 * 父箱与离开者在同一张 map 时，离开是自指包含关系，直接走 infinity；父箱本身不能这样离开自己的空间。
 */
function collectTransfers(
  state: GameState,
  attempted: ReadonlyMap<Entity, MovePlan>,
  final: ReadonlyMap<Entity, MovePlan>,
  moved: ReadonlySet<Entity>,
): Transfer[] {
  const transfers: Transfer[] = [];
  for (const [entity, plan] of attempted) {
    if (plan.direction === undefined || moved.has(entity)) continue;

    const box = getEntityAt(state, plan.cell).find((occupant) =>
      isParaboxLike(state, occupant),
    );
    if (box && final.get(box)?.type === "blocked") {
      const landing = entryLanding(
        state.rules,
        state.cutMaps,
        box,
        plan.direction,
      );
      const innerDirection = enterDirection(box, plan.direction);
      if (
        landing &&
        conveyorEntry(state, landing, innerDirection) !== "blocked"
      ) {
        transfers.push({
          entity,
          kind: "enter",
          landing,
          viaPortal: false,
          box,
          direction: innerDirection,
          base: plan.type,
          orientation:
            entity.type === "player"
              ? enterOrientation(entity.orientation, box)
              : undefined,
        });
      }
      continue;
    }

    if (plan.viaPortal) continue;

    const map = state.rules.maps.get(entity.mapId);
    if (!map || !isBoundaryCell(map, entity.position, plan.direction)) {
      continue;
    }
    const parent = containerParent(state, entity);
    if (!parent || parent.id === entity.id) continue;
    if (final.get(parent)?.type !== "blocked") continue;

    const orientation =
      entity.type === "player"
        ? exitOrientation(entity.orientation, parent)
        : undefined;

    const exit = exitStep(state.rules, state.cutMaps, parent, plan.direction);
    if (exit.kind === "blocked") continue;
    if (exit.kind === "out-of-bounds") {
      if (parent.mapId === entity.mapId) {
        transfers.push({
          entity,
          kind: "infinity",
          parent,
          direction: plan.direction,
          base: plan.type,
          orientation,
        });
      } else {
        transfers.push({
          entity,
          kind: "exit-oob",
          oobMapId: exit.mapId,
          landingDirection: exit.direction,
          parent,
          direction: plan.direction,
          base: plan.type,
          orientation,
        });
      }
      continue;
    }

    if (conveyorEntry(state, exit.landing, exit.landingDirection) === "blocked") {
      continue;
    }
    transfers.push({
      entity,
      kind: "exit",
      landing: exit.landing,
      landingDirection: exit.landingDirection,
      allowBoundaryContinue: !exit.viaPortal && parent.mapId !== entity.mapId,
      viaPortal: exit.viaPortal,
      parent,
      direction: plan.direction,
      base: exit.viaPortal ? "passive" : plan.type,
      orientation,
    });
  }
  return transfers;
}

/**
 * 沿同一方向经统一原语 `stepEdge` 收集一条推箱链：首个实体先动，后面的实体依次补位。
 * 支持经传送门继续传递，遵守传送带出口阻挡；任何一格被阻挡、多于一个实体、形成环或含本轮已在转移的
 * 实体，整条链失败。
 */
function collectPushChain(
  state: GameState,
  final: ReadonlyMap<Entity, MovePlan>,
  moved: ReadonlySet<Entity>,
  transferEntities: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
  switchPresses: Map<string, number>,
  first: Entity,
  direction: Direction,
  movingEntity: Entity,
): [Entity, MovePlan][] | undefined {
  if (transferEntities.has(first)) return undefined;
  const result: [Entity, MovePlan][] = [];
  const visited = new Set<string>();
  let current = first;
  let heading = direction;
  while (true) {
    if (
      !canMove(state, current) ||
      !acceptsMomentum(state, current) ||
      final.get(current)?.type !== "blocked"
    ) {
      return undefined;
    }
    const visitKey = `${current.id}:${heading}`;
    if (visited.has(visitKey)) return undefined;
    visited.add(visitKey);

    const edge = stepEdge(state, entityCell(current), heading);
    if (edge.blocked) return undefined;
    result.push([
      current,
      {
        cell: edge.cell,
        type: edge.viaPortal ? "passive" : (edge.conveyor ?? "pushed"),
        direction: edge.direction,
        viaPortal: edge.viaPortal,
      },
    ]);

    const occupants = stationaryOccupants(
      state,
      final,
      moved,
      edge.cell,
      movingEntity,
      doors,
    );
    if (occupants.length > 1) return undefined;
    if (occupants.length === 0) break;
    const next = occupants[0];
    if (isSwitch(next)) {
      switchPresses.set(next.id, (switchPresses.get(next.id) ?? 0) + 1);
      return undefined;
    }
    if (transferEntities.has(next)) return undefined;
    current = next;
    heading = edge.direction;
  }
  return result;
}

/**
 * 解析一条转移链
 * @description 落点按普通移动处理：空则落；静止容器则继续进入；可推箱子则推一格；转移实体不作为推箱目标；否则失败。
 * 链重复到同一状态时，按重复键的 action 判 epsilon 或 infinity。
 * @param state - 当前状态
 * @param initial - 链头的转移
 * @param final - 本轮末位置计划
 * @param moved - 本轮会移动的实体
 * @param transferEntities - 本轮参与转移的实体，不作为推箱目标
 * @param doors - 当前开着的门
 * @returns 最终移动计划与链中被推的箱子；失败时为 `undefined`
 */
function resolveTransferChain(
  state: GameState,
  initial: Transfer,
  final: ReadonlyMap<Entity, MovePlan>,
  moved: ReadonlySet<Entity>,
  transferEntities: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
  switchPresses: Map<string, number>,
): { plan: MovePlan; pushed: [Entity, MovePlan][] } | undefined {
  const entity = initial.entity;
  const isPlayer = entity.type === "player";
  let base = initial.base;
  let orientation = initial.orientation ?? entity.orientation;
  let direction = initial.direction;
  let action: "enter" | "exit" =
    initial.kind === "enter" ? "enter" : "exit";
  let landing = initial.landing;
  let landingDirection = initial.landingDirection ?? initial.direction;
  let allowBoundaryContinue = initial.allowBoundaryContinue ?? false;
  let viaPortal = initial.viaPortal ?? false;
  let targetId = initial.box?.id ?? initial.parent?.id;
  const visited = new Set<string>();
  const oobVisited = new Set<string>();

  if (initial.kind === "infinity") {
    return oraclePlan(
      state,
      final,
      moved,
      transferEntities,
      doors,
      switchPresses,
      entity,
      direction,
      base,
      orientation,
      "infinity",
      entity.mapId,
    );
  }

  /**
   * 沿外层父箱链离开 `fromMapId`（处理嵌套边界连出、自指回落与传送门折叠）
   * @returns `"landing"` 表示更新了 `landing`；`"infinity"` 表示触发无限退出；`"blocked"` 表示无法离开
   */
  const advanceOutOfMap = (
    fromMapId: string,
    outwardDir: Direction,
  ):
    | { kind: "landing" }
    | { kind: "blocked" }
    | { kind: "infinity"; sourceMap: string; direction: Direction } => {
    let mapId = fromMapId;
    let outward = outwardDir;
    while (true) {
      const parentId = state.rules.parentOfMap(mapId);
      if (parentId === undefined) return { kind: "blocked" };
      const parent = state.entities.get(parentId);
      if (
        !parent ||
        !isParaboxLike(state, parent) ||
        final.get(parent)?.type !== "blocked"
      ) {
        return { kind: "blocked" };
      }
      if (parent.id === entity.id) {
        return { kind: "blocked" };
      }

      const exit = exitStep(state.rules, state.cutMaps, parent, outward);
      if (exit.kind === "blocked") return { kind: "blocked" };

      if (exit.kind === "out-of-bounds") {
        if (parent.mapId === mapId) {
          return { kind: "infinity", sourceMap: mapId, direction: outward };
        }
        const oobKey = `${mapId}:${outward}`;
        if (oobVisited.has(oobKey)) {
          return { kind: "infinity", sourceMap: mapId, direction: outward };
        }
        oobVisited.add(oobKey);
        if (isPlayer) orientation = exitOrientation(orientation, parent);
        targetId = parent.id;
        mapId = exit.mapId;
        outward = exit.direction;
        continue;
      }

      if (
        conveyorEntry(state, exit.landing, exit.landingDirection) === "blocked"
      ) {
        return { kind: "blocked" };
      }
      if (isPlayer) orientation = exitOrientation(orientation, parent);
      if (exit.viaPortal) base = "passive";
      viaPortal = exit.viaPortal;
      direction = exit.viaPortal ? exit.landingDirection : outward;
      landing = exit.landing;
      landingDirection = exit.landingDirection;
      allowBoundaryContinue = !exit.viaPortal && parent.mapId !== mapId;
      targetId = parent.id;
      return { kind: "landing" };
    }
  };

  if (initial.kind === "exit-oob" && initial.oobMapId !== undefined) {
    oobVisited.add(`${entity.mapId}:${initial.direction}`);
    const stepped = advanceOutOfMap(initial.oobMapId, landingDirection);
    if (stepped.kind === "blocked") return undefined;
    if (stepped.kind === "infinity") {
      return oraclePlan(
        state,
        final,
        moved,
        transferEntities,
        doors,
        switchPresses,
        entity,
        stepped.direction,
        base,
        orientation,
        "infinity",
        stepped.sourceMap,
      );
    }
  }

  while (landing) {
    const moveDirection =
      action === "enter" ? direction : landingDirection;
    const key = chainKey(
      state,
      entity,
      action,
      landing,
      moveDirection,
      orientation,
      targetId,
    );
    if (visited.has(key)) {
      return oraclePlan(
        state,
        final,
        moved,
        transferEntities,
        doors,
        switchPresses,
        entity,
        moveDirection,
        base,
        orientation,
        action === "enter" ? "epsilon" : "infinity",
        landing.mapId,
      );
    }
    visited.add(key);

    // 离开落点正好在父层的边界上：继续往外出，直到落到内部格、经传送门折叠或触发 infinity
    if (action === "exit" && allowBoundaryContinue) {
      const landingMap = state.rules.maps.get(landing.mapId);
      if (
        landingMap &&
        isBoundaryCell(landingMap, landing.position, landingDirection) &&
        stationaryOccupants(
          state,
          final,
          moved,
          landing,
          entity,
          doors,
        ).length === 0
      ) {
        const parentId = state.rules.parentOfMap(landing.mapId);
        if (parentId !== undefined) {
          const parent = state.entities.get(parentId);
          if (
            parent &&
            isParaboxLike(state, parent) &&
            final.get(parent)?.type === "blocked"
          ) {
            const stepped = advanceOutOfMap(landing.mapId, landingDirection);
            if (stepped.kind === "blocked") return undefined;
            if (stepped.kind === "infinity") {
              return oraclePlan(
                state,
                final,
                moved,
                transferEntities,
                doors,
                switchPresses,
                entity,
                stepped.direction,
                base,
                orientation,
                "infinity",
                stepped.sourceMap,
              );
            }
            continue;
          }
        }
      }
    }

    const occupants = stationaryOccupants(
      state,
      final,
      moved,
      landing,
      entity,
      doors,
    );
    if (occupants.length > 1) return undefined;

    const landingType = viaPortal
      ? "passive"
      : (conveyorEntry(state, landing, moveDirection) ?? base);

    const occupant = occupants[0];
    if (!occupant) {
      return {
        plan: {
          cell: landing,
          type: landingType,
          direction: moveDirection,
          via: "parabox",
          viaPortal,
          orientation: isPlayer ? orientation : undefined,
        },
        pushed: [],
      };
    }

    if (isSwitch(occupant)) {
      switchPresses.set(occupant.id, (switchPresses.get(occupant.id) ?? 0) + 1);
      return undefined;
    }

    const blocked = final.get(occupant)?.type === "blocked";
    const container = isParaboxLike(state, occupant);

    // 落点上的可移动实体优先推走；推不动时才进入容器。这样从
    // 容器入口落到 clone 或父箱上时，先传递动量，而不是直接
    // 连锁进 epsilon。
    if (blocked && canMove(state, occupant)) {
      const pushed = collectPushChain(
        state,
        final,
        moved,
        transferEntities,
        doors,
        switchPresses,
        occupant,
        moveDirection,
        entity,
      );
      if (pushed) {
        return {
          plan: {
            cell: landing,
            type: landingType,
            direction: moveDirection,
            via: "parabox",
            viaPortal,
            orientation: isPlayer ? orientation : undefined,
          },
          pushed,
        };
      }
      if (!container) return undefined;
    }

    if (container && blocked) {
      const innerDirection = enterDirection(occupant, moveDirection);
      if (isPlayer) orientation = enterOrientation(orientation, occupant);
      const nextLanding = entryLanding(
        state.rules,
        state.cutMaps,
        occupant,
        moveDirection,
      );
      if (!nextLanding) return undefined;
      if (conveyorEntry(state, nextLanding, innerDirection) === "blocked") {
        return undefined;
      }
      direction = innerDirection;
      landing = nextLanding;
      action = "enter";
      allowBoundaryContinue = false;
      viaPortal = false;
      targetId = occupant.id;
      continue;
    }

    return undefined;
  }

  return undefined;
}

/**
 * 转移结算后，重试所有仍被挡住的 attempted 移动
 * @description
 * 反复扫描没有移动、但有 attempted 方向的实体；目标格现在为空且地形合法时按尝试计划移动。
 * 每一轮后跑一次落点仲裁（含转移推箱链级联回滚），输掉仲裁的实体不再重试，避免死循环。
 * @param state - 当前状态
 * @param attempted - 第一次仲裁前的尝试计划
 * @param final - 本轮末位置计划
 * @param moved - 本轮会移动的实体
 * @param doors - 当前开着的门
 * @param conflicts - 多实体争同一落点的格子会累积到这里
 * @param pushedByTransfer - 每个转移主体在本轮推走的箱子，落败时级联回滚
 */
function retryBlockedMoves(
  state: GameState,
  attempted: ReadonlyMap<Entity, MovePlan>,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
  doors: ReadonlySet<string>,
  conflicts: ConflictSink,
  pushedByTransfer: ReadonlyMap<Entity, readonly Entity[]>,
): void {
  const tried = new Set<Entity>();
  let changed = true;

  while (changed) {
    changed = false;

    for (const [entity, plan] of attempted) {
      if (moved.has(entity) || tried.has(entity)) continue;
      if (plan.direction === undefined) continue;
      if (blocksTerrain(state, plan.cell)) continue;
      if (
        stationaryOccupants(state, final, moved, plan.cell, entity, doors)
          .length > 0
      ) {
        continue;
      }

      final.set(entity, {
        cell: plan.cell,
        type: plan.type,
        direction: plan.direction,
        viaPortal: plan.viaPortal,
      });
      moved.add(entity);
      changed = true;
    }

    if (!changed) break;

    const before = new Set(moved);
    arbitrateArrivals(
      state,
      final,
      moved,
      doors,
      conflicts,
      pushedByTransfer,
    );
    for (const entity of before) {
      if (!moved.has(entity)) tried.add(entity);
    }
  }
}

/**
 * 应用转移链：分「快照解析 -> 对称预仲裁 -> 提交」三阶段，确保结果不依赖对象声明顺序。
 * @description
 * Phase 1 在进入转移前的只读快照 `baseFinal` 上解析每条转移链（仅记录正在转移的实体自身离开原格，
 * 不把某条转移推走的箱子提前写入 `effectiveMoved`）；
 * Phase 2 先对落点相同的暂存转移按 `compareArrivalKey` 仲裁，再剔除争抢同一被推箱子的冲突转移；
 * Phase 3 将存活转移与附属推箱链统一提交至 `final`、`moved` 和 `pushedByTransfer`。
 */
function applyTransfers(
  state: GameState,
  attempted: ReadonlyMap<Entity, MovePlan>,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
  doors: ReadonlySet<string>,
  transfers: readonly Transfer[],
  switchPresses: Map<string, number>,
  conflicts: ConflictSink,
): Map<Entity, Entity[]> {
  const byEntity = new Map(
    transfers.map((transfer) => [transfer.entity, transfer]),
  );
  const transferEntities = new Set(byEntity.keys());
  const baseFinal = new Map(final);
  const effectiveMoved = new Set(moved);
  const outcomes = new Map<Entity, "moved" | "stay">();
  const resolving = new Set<Entity>();
  const staged = new Map<
    Entity,
    { plan: MovePlan; pushed: [Entity, MovePlan][] }
  >();
  const pushedByTransfer = new Map<Entity, Entity[]>();

  /**
   * 容器本轮转移走后，把进入者的 attempted 目标当普通落点暂存
   * @param entity - 进入者
   * @returns 落点可用并已暂存时为 `true`
   */
  const stageAttempted = (entity: Entity): boolean => {
    const plan = attempted.get(entity);
    if (!plan || plan.direction === undefined) return false;
    if (blocksTerrain(state, plan.cell)) return false;
    if (
      stationaryOccupants(
        state,
        baseFinal,
        effectiveMoved,
        plan.cell,
        entity,
        doors,
      ).length > 0
    ) {
      return false;
    }
    staged.set(entity, {
      plan: {
        cell: plan.cell,
        type: plan.type,
        direction: plan.direction,
        viaPortal: plan.viaPortal,
      },
      pushed: [],
    });
    effectiveMoved.add(entity);
    return true;
  };

  const resolve = (transfer: Transfer): "moved" | "stay" => {
    const known = outcomes.get(transfer.entity);
    if (known) return known;
    if (resolving.has(transfer.entity)) return "stay";
    resolving.add(transfer.entity);

    const dependency =
      transfer.kind === "enter" ? transfer.box : transfer.parent;
    if (dependency) {
      const dependencyTransfer = byEntity.get(dependency);
      if (dependencyTransfer) {
        const outcome = resolve(dependencyTransfer);
        if (outcome === "moved") {
          if (transfer.kind === "enter") {
            const result = stageAttempted(transfer.entity) ? "moved" : "stay";
            outcomes.set(transfer.entity, result);
            resolving.delete(transfer.entity);
            return result;
          }
          outcomes.set(transfer.entity, "stay");
          resolving.delete(transfer.entity);
          return "stay";
        }
      }
    }

    if (transfer.landing) {
      for (const occupant of getEntityAt(state, transfer.landing)) {
        if (occupant === transfer.entity) continue;
        const occupantTransfer = byEntity.get(occupant);
        if (occupantTransfer) resolve(occupantTransfer);
      }
    }

    const result = resolveTransferChain(
      state,
      transfer,
      baseFinal,
      effectiveMoved,
      transferEntities,
      doors,
      switchPresses,
    );
    if (!result) {
      outcomes.set(transfer.entity, "stay");
      resolving.delete(transfer.entity);
      return "stay";
    }

    staged.set(transfer.entity, result);
    effectiveMoved.add(transfer.entity);
    outcomes.set(transfer.entity, "moved");
    resolving.delete(transfer.entity);
    return "moved";
  };

  for (const transfer of transfers) resolve(transfer);

  // Phase 2a: 对落点相同的暂存转移按颜色规则对称仲裁，先剔除输家与平局
  const byLanding = new Map<
    string,
    { cell: Cell; entries: [Entity, { plan: MovePlan; pushed: [Entity, MovePlan][] }][] }
  >();
  for (const entry of staged) {
    const key = cellKey(entry[1].plan.cell);
    const group = byLanding.get(key);
    if (group) group.entries.push(entry);
    else byLanding.set(key, { cell: entry[1].plan.cell, entries: [entry] });
  }
  for (const [key, { cell, entries }] of byLanding) {
    if (entries.length < 2) continue;
    if (!conflicts.has(key)) conflicts.set(key, cell);
    const top = entries.reduce((max, entry) =>
      compareArrivalKey(entry[1].plan, max[1].plan) > 0 ? entry : max,
    );
    const winners = entries.filter(
      (entry) => compareArrivalKey(entry[1].plan, top[1].plan) === 0,
    );
    const winner = winners.length === 1 ? winners[0][0] : undefined;
    for (const [entity] of entries) {
      if (entity !== winner) staged.delete(entity);
    }
  }

  // Phase 2b: 若多个存活转移争抢推动同一个箱子，全部作废以避免写入覆盖依赖顺序
  const pushClaimCount = new Map<Entity, number>();
  for (const { pushed } of staged.values()) {
    for (const [pushedEntity] of pushed) {
      pushClaimCount.set(
        pushedEntity,
        (pushClaimCount.get(pushedEntity) ?? 0) + 1,
      );
    }
  }
  const contestedPushed = new Set<Entity>();
  for (const [pushedEntity, count] of pushClaimCount) {
    if (count >= 2) {
      contestedPushed.add(pushedEntity);
      const cell = entityCell(pushedEntity);
      const key = cellKey(cell);
      if (!conflicts.has(key)) conflicts.set(key, cell);
    }
  }
  if (contestedPushed.size > 0) {
    for (const [entity, { pushed }] of [...staged]) {
      if (pushed.some(([pushedEntity]) => contestedPushed.has(pushedEntity))) {
        staged.delete(entity);
      }
    }
  }

  // Phase 3: 提交所有存活转移与附属推箱链
  for (const [entity, result] of staged) {
    if (result.pushed.length > 0) {
      pushedByTransfer.set(
        entity,
        result.pushed.map(([pushedEntity]) => pushedEntity),
      );
    }
    for (const [pushedEntity, plan] of result.pushed) {
      final.set(pushedEntity, plan);
      moved.add(pushedEntity);
    }
    final.set(entity, result.plan);
    moved.add(entity);
  }

  return pushedByTransfer;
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
 *
 * 压力板激活、门开合、灯亮灭都是**关联状态**——由本源推导出来的值（见
 * `openDoors`），同一个本源不会推出两个不同的关联状态，所以它们不进哈希，
 * 循环检测比较的也正是本源状态。开关的锁存态推不出来，属于本源；钥匙孔的
 * 激活态由钥匙位置推导，钥匙位置已经在下面的位置段中，不单独入哈希。
 *
 * 各段排序后拼接，使哈希与实体表的插入顺序无关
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
 * @param result - 一次玩家输入的推进结果
 */
export function hasRealCycle(result: MovementResult): boolean {
  return (
    result.loopFrom !== undefined &&
    result.states.length - result.loopFrom >= 2
  );
}

/**
 * 执行一次玩家输入，按文档的四个阶段反复推进直到稳定。
 *
 * @returns `states`：每轮循环后的帧，不含起始帧，也不含「回到旧状态」的那一帧；
 * `loopFrom`：出现循环时，环在 `states` 里的起始下标（`states[loopFrom..]` 首尾相接），
 * 没有循环则为 `undefined`；单帧自环（`loopFrom === states.length - 1`）表示装置顶住物体，
 * 是否算无限循环由消费方判断；`conflicts[i]`：产生 `states[i]` 的那一轮里触发过
 * 落点仲裁的格子，帧内按首次触发顺序去重。关门切开等不经过仲裁的帧为空数组。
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

    // 新动量产生与预处理：从初动量源铺出动量链，仲裁后再决定传递到哪
    resolveMomentumChains(state, momentums);
    if (!hasMomentum(momentums)) return finish(undefined);

    // 开关状态：动量链仲裁后先统计直接/跨传送门挤压，转移落点挤压会在 applyTransfers 中追加
    const switchPresses = collectSwitchPresses(state, momentums);

    // 应用动量：求出末位置并处理落点冲突
    const { final, moved } = planMoves(state, momentums);
    const attempted = new Map(final);
    const frameConflicts: ConflictSink = new Map();
    arbitrateArrivals(state, final, moved, doors, frameConflicts);

    // 只对最终 blocked 的容器处理进/出
    const transfers = collectTransfers(state, attempted, final, moved);
    const pushedByTransfer = applyTransfers(
      state,
      attempted,
      final,
      moved,
      doors,
      transfers,
      switchPresses,
      frameConflicts,
    );

    // 转移落点可能与普通移动或其它转移抢格；用同一套颜色规则再仲裁一次，
    // 转移主体落败时同步回滚其附属推箱链
    arbitrateArrivals(
      state,
      final,
      moved,
      doors,
      frameConflicts,
      pushedByTransfer,
    );

    // 转移后统一重试被挡的 attempted 移动（含转移推箱链级联回滚）
    retryBlockedMoves(
      state,
      attempted,
      final,
      moved,
      doors,
      frameConflicts,
      pushedByTransfer,
    );

    let next = commit(state, final, moved);
    next = applySwitchToggles(next, switchTogglesFromPresses(switchPresses));
    const hash = stateHash(next);
    const loopFrom = seen.get(hash);
    if (loopFrom !== undefined) return finish(loopFrom);

    states.push(next);
    conflicts.push([...frameConflicts.values()]);
    seen.set(hash, states.length - 1);
    state = next;
    momentums = resetMomentums(state.statefulEntities().values());
  }
}
