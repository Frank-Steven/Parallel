import {
  DIRECTION_BY_NAME,
  Direction,
  applyOrientation,
  step,
} from "./direction";
import type { Orientation } from "./direction";
import { cellKey, entityCell, isBoundaryCell } from "./cell";
import type { Cell } from "./cell";
import { isDoor, isSwitch } from "./entity";
import type { Entity } from "./entity";
import { compareArrivalKey } from "./momentum";
import type { Momentum, MoveType, MoveVia } from "./momentum";
import { conveyorEntry, resolveMomentumChains } from "./momentum-chain";
import {
  blocksCell,
  blocksTerrain,
  canMove,
  containerParent,
  getEntityAt,
  isParaboxLike,
  unitEntering,
} from "./queries";
import {
  enterOrientation,
  entryLanding,
  exitLanding,
  exitOrientation,
  exitSide,
  oracleSpawn,
} from "./parabox";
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
  /** 这次移动的实际方向；没有单一动量时为 `undefined` */
  direction?: Direction;
  /** 跨 parabox 边界的转移标记 */
  via?: MoveVia;
  /** 进/出后需要应用的玩家朝向 */
  orientation?: Orientation;
}

interface Transfer {
  entity: Entity;
  kind: "enter" | "exit" | "infinity";
  landing?: Cell;
  landingDirection?: Direction;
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
    return { cell: landing, type: "passive", direction: exitDirection };
  }

  const entering = conveyorEntry(state, target, direction);
  if (entering === "blocked") return { cell: from, type: "blocked" };
  return { cell: target, type: entering ?? type, direction };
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

    const arrivals = new Map<
      string,
      { entity: Entity; type: MoveType; via?: MoveVia }[]
    >();

    for (const [entity, { cell, type, via }] of final) {
      if (!occupies(entity)) continue;
      const key = cellKey(cell);
      const list = arrivals.get(key);
      if (list) list.push({ entity, type, via });
      else arrivals.set(key, [{ entity, type, via }]);
    }

    for (const entity of [...moved]) {
      const { cell } = final.get(entity)!;
      const candidates = arrivals.get(cellKey(cell)) ?? [];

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
 * 转移链落点上仍然静止占格的实体
 * @description
 * 按本轮计划判断：已经移动的实体不算占格；仍挂在转移表里的实体乐观视为会腾出原格，
 * 冲突交给第二次仲裁；链实体自身不算占格。
 * @param state - 当前状态
 * @param final - 本轮末位置计划
 * @param moved - 本轮会移动的实体
 * @param pending - 本轮尚未结算的转移实体
 * @param cell - 落点
 * @param self - 正在解析转移链的实体
 * @param doors - 当前开着的门
 * @returns 仍然静止占格的实体
 */
function stationaryOccupants(
  state: GameState,
  final: ReadonlyMap<Entity, MovePlan>,
  moved: ReadonlySet<Entity>,
  pending: ReadonlySet<Entity>,
  cell: Cell,
  self: Entity,
  doors: ReadonlySet<string>,
): Entity[] {
  const key = cellKey(cell);
  const occupants: Entity[] = [];

  for (const [entity, plan] of final) {
    if (entity === self || pending.has(entity)) continue;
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
 * @param sourceMap - 被无限进入/离开的 map
 * @param kind - epsilon 或 infinity
 */
function oraclePlan(
  state: GameState,
  direction: Direction,
  base: MoveType,
  orientation: Orientation,
  kind: "epsilon" | "infinity",
  sourceMap: string,
): { plan: MovePlan; pushed: [Entity, MovePlan][] } | undefined {
  const oracleId = state.rules.oracleOf(sourceMap, kind);
  if (!oracleId) return undefined;
  return {
    plan: {
      cell: { mapId: oracleId, position: oracleSpawn(kind, direction) },
      type: base,
      direction,
      via: "parabox",
      orientation,
    },
    pushed: [],
  };
}

/**
 * 收集本轮可以穿过静止容器的进/出转移
 * @description 只有最终 MoveType 为 `blocked` 的容器才允许被进/出；进入者/离开者的原移动已经被仲裁撤销。
 * 父箱与离开者在同一张 map 时，离开是自指包含关系，直接走 infinity。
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
      if (landing) {
        transfers.push({
          entity,
          kind: "enter",
          landing,
          box,
          direction: plan.direction,
          base: plan.type,
          orientation:
            entity.type === "player"
              ? enterOrientation(entity.orientation, box)
              : undefined,
        });
      }
      continue;
    }

    const map = state.rules.maps.get(entity.mapId);
    if (!map || !isBoundaryCell(map, entity.position, plan.direction)) {
      continue;
    }
    const parent = containerParent(state, entity);
    if (!parent || final.get(parent)?.type !== "blocked") continue;

    const orientation =
      entity.type === "player"
        ? exitOrientation(entity.orientation, parent)
        : undefined;

    if (parent.mapId === entity.mapId) {
      transfers.push({
        entity,
        kind: "infinity",
        parent,
        direction: plan.direction,
        base: plan.type,
        orientation,
      });
      continue;
    }

    const landing = exitLanding(
      state.rules,
      state.cutMaps,
      parent,
      plan.direction,
    );
    if (!landing) continue;
    transfers.push({
      entity,
      kind: "exit",
      landing,
      landingDirection: exitSide(parent, plan.direction),
      parent,
      direction: plan.direction,
      base: plan.type,
      orientation,
    });
  }
  return transfers;
}

/**
 * 解析一条转移链
 * @description 落点按普通移动处理：空则落；静止容器则继续进入；可推箱子则推一格；否则失败。
 * 链状态回到自己时：纯进入链进 epsilon，纯离开链进 infinity，混合链不判 Oracle。
 * @returns 最终移动计划与链中被推的箱子；失败时为 `undefined`
 */
function resolveTransferChain(
  state: GameState,
  initial: Transfer,
  final: ReadonlyMap<Entity, MovePlan>,
  moved: ReadonlySet<Entity>,
  pending: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
): { plan: MovePlan; pushed: [Entity, MovePlan][] } | undefined {
  const entity = initial.entity;
  const base = initial.base;
  let orientation = initial.orientation ?? entity.orientation;
  let direction = initial.direction;
  let action: "enter" | "exit" =
    initial.kind === "enter" ? "enter" : "exit";
  let landing = initial.landing;
  let landingDirection = initial.landingDirection ?? initial.direction;
  let targetId = initial.box?.id ?? initial.parent?.id;
  let sawEnter = action === "enter";
  let sawExit = action === "exit" || initial.kind === "infinity";
  const visited = new Set<string>();

  if (initial.kind === "infinity") {
    return oraclePlan(
      state,
      direction,
      base,
      orientation,
      "infinity",
      entity.mapId,
    );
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
      if (sawEnter && !sawExit) {
        return oraclePlan(
          state,
          moveDirection,
          base,
          orientation,
          "epsilon",
          landing.mapId,
        );
      }
      if (sawExit && !sawEnter) {
        return oraclePlan(
          state,
          moveDirection,
          base,
          orientation,
          "infinity",
          landing.mapId,
        );
      }
      return undefined;
    }
    visited.add(key);

    // 离开落点正好在父层的边界上：继续往外出，直到落到内部格或自指 infinity
    if (action === "exit") {
      const landingMap = state.rules.maps.get(landing.mapId);
      if (
        landingMap &&
        isBoundaryCell(landingMap, landing.position, landingDirection) &&
        stationaryOccupants(
          state,
          final,
          moved,
          pending,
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
            if (parent.mapId === landing.mapId) {
              return oraclePlan(
                state,
                landingDirection,
                base,
                orientation,
                "infinity",
                landing.mapId,
              );
            }
            const nextLanding = exitLanding(
              state.rules,
              state.cutMaps,
              parent,
              landingDirection,
            );
            if (!nextLanding) return undefined;
            orientation = exitOrientation(orientation, parent);
            direction = landingDirection;
            landing = nextLanding;
            landingDirection = exitSide(parent, landingDirection);
            targetId = parent.id;
            sawExit = true;
            continue;
          }
        }
      }
    }

    const occupants = stationaryOccupants(
      state,
      final,
      moved,
      pending,
      landing,
      entity,
      doors,
    );
    if (occupants.length > 1) return undefined;

    const occupant = occupants[0];
    if (!occupant) {
      return {
        plan: {
          cell: landing,
          type: base,
          direction: moveDirection,
          via: "parabox",
          orientation,
        },
        pushed: [],
      };
    }

    if (
      isParaboxLike(state, occupant) &&
      final.get(occupant)?.type === "blocked"
    ) {
      orientation = enterOrientation(orientation, occupant);
      const nextLanding = entryLanding(
        state.rules,
        state.cutMaps,
        occupant,
        moveDirection,
      );
      if (!nextLanding) return undefined;
      direction = moveDirection;
      landing = nextLanding;
      action = "enter";
      targetId = occupant.id;
      sawEnter = true;
      continue;
    }

    if (
      final.get(occupant)?.type === "blocked" &&
      canMove(state, occupant)
    ) {
      const pushCell: Cell = {
        mapId: landing.mapId,
        position: step(occupant.position, moveDirection),
      };
      if (blocksTerrain(state, pushCell)) return undefined;
      if (
        stationaryOccupants(
          state,
          final,
          moved,
          pending,
          pushCell,
          entity,
          doors,
        ).length > 0
      ) {
        return undefined;
      }
      return {
        plan: {
          cell: landing,
          type: base,
          direction: moveDirection,
          via: "parabox",
          orientation,
        },
        pushed: [
          [
            occupant,
            {
              cell: pushCell,
              type: "pushed",
              direction: moveDirection,
            },
          ],
        ],
      };
    }

    return undefined;
  }

  return undefined;
}

/**
 * 让原本被转移者挡住、因此失败的推手跟进到被腾出的格子
 * @description 这是转移后的局部补位；只处理 attempted 目标正好是腾出格子的实体。
 */
function applyFollowers(
  state: GameState,
  attempted: ReadonlyMap<Entity, MovePlan>,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
  vacated: Set<string>,
  doors: ReadonlySet<string>,
): void {
  let changed = true;
  while (changed) {
    changed = false;

    const occupied = new Set<string>();
    for (const [entity, plan] of final) {
      const blocks = isDoor(entity)
        ? !doors.has(entity.id)
        : blocksCell(state, entity);
      if (blocks) occupied.add(cellKey(plan.cell));
    }

    for (const [entity, plan] of attempted) {
      if (moved.has(entity) || plan.direction === undefined) continue;
      const key = cellKey(plan.cell);
      if (!vacated.has(key) || occupied.has(key)) continue;
      if (blocksTerrain(state, plan.cell)) continue;

      final.set(entity, {
        cell: plan.cell,
        type: plan.type,
        direction: plan.direction,
      });
      moved.add(entity);
      occupied.add(key);
      vacated.add(cellKey(entityCell(entity)));
      changed = true;
    }
  }
}

/**
 * 应用转移链：链成功才提交它和被推的箱子；失败则保持第一次仲裁后的原位
 * @description
 * 先结算被推容器或父箱自己的转移：容器腾出原格时，进入者转为补位；
 * 父箱移动时，离开作废。依赖失败留在原地时，进入者/离开者继续按原规则解析。
 * @returns 腾出的格子 → 原本占着它的实体；供转移后的补位使用
 */
function applyTransfers(
  state: GameState,
  final: Map<Entity, MovePlan>,
  moved: Set<Entity>,
  doors: ReadonlySet<string>,
  transfers: readonly Transfer[],
): Map<string, Entity> {
  const vacated = new Map<string, Entity>();
  const byEntity = new Map(
    transfers.map((transfer) => [transfer.entity, transfer]),
  );
  const pending = new Set(byEntity.keys());
  const outcomes = new Map<Entity, "moved" | "follow" | "stay">();
  const resolving = new Set<Entity>();

  const resolve = (transfer: Transfer): "moved" | "follow" | "stay" => {
    const known = outcomes.get(transfer.entity);
    if (known) return known;
    if (resolving.has(transfer.entity)) return "stay";
    resolving.add(transfer.entity);
    pending.delete(transfer.entity);

    const dependency =
      transfer.kind === "enter" ? transfer.box : transfer.parent;
    if (dependency) {
      const dependencyTransfer = byEntity.get(dependency);
      if (dependencyTransfer) {
        const outcome = resolve(dependencyTransfer);
        if (outcome !== "stay") {
          const result = transfer.kind === "enter" ? "follow" : "stay";
          outcomes.set(transfer.entity, result);
          resolving.delete(transfer.entity);
          return result;
        }
      }
    }

    const result = resolveTransferChain(
      state,
      transfer,
      final,
      moved,
      pending,
      doors,
    );
    if (!result) {
      outcomes.set(transfer.entity, "stay");
      resolving.delete(transfer.entity);
      return "stay";
    }

    vacated.set(cellKey(entityCell(transfer.entity)), transfer.entity);
    for (const [entity, plan] of result.pushed) {
      vacated.set(cellKey(entityCell(entity)), entity);
      final.set(entity, plan);
      moved.add(entity);
    }
    final.set(transfer.entity, result.plan);
    moved.add(transfer.entity);
    outcomes.set(transfer.entity, "moved");
    resolving.delete(transfer.entity);
    return "moved";
  };

  for (const transfer of transfers) resolve(transfer);

  return vacated;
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
 */
function stateHash(state: GameState): string {
  const parts: string[] = [];
  for (const entity of state.statefulEntities().values()) {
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

    // 新动量产生与预处理：从初动量源铺出动量链，仲裁后再决定传递到哪
    resolveMomentumChains(state, momentums);
    if (!hasMomentum(momentums)) return { states, loopFrom: undefined };

    // 开关状态：仲裁前计算，本轮提交后应用
    const switchToggles = collectSwitchToggles(state, momentums);

    // 应用动量：求出末位置并处理落点冲突
    const { final, moved } = planMoves(state, momentums);
    const attempted = new Map(final);
    arbitrateArrivals(state, final, moved, doors);

    // 只对最终 blocked 的容器处理进/出
    const transfers = collectTransfers(state, attempted, final, moved);
    const vacated = applyTransfers(state, final, moved, doors, transfers);

    // 转移落点可能与普通移动或其它转移抢格；用同一套颜色规则再仲裁一次
    arbitrateArrivals(state, final, moved, doors);
    const vacatedSet = new Set<string>();
    for (const [key, entity] of vacated) {
      if (moved.has(entity)) vacatedSet.add(key);
    }
    applyFollowers(state, attempted, final, moved, vacatedSet, doors);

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
