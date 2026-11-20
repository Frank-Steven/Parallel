import {
  DIRECTION_BY_NAME,
  Direction,
  opposite,
  rotateDirectionCCW,
  rotateDirectionCW,
  step,
} from "./direction";
import { entityCell } from "./cell";
import type { Cell } from "./cell";
import { isConveyor } from "./entity";
import type { Entity } from "./entity";
import { moveTypePriority } from "./momentum";
import type { Momentum, MoveType } from "./momentum";
import { acceptsMomentum, canMove, conveyorAt, getEntityAt } from "./queries";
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

/** 链上的一节：实体、前进方向，以及到达与继续传递的动量类型 */
interface ChainMember {
  entity: Entity;
  direction: Direction;
  /** 到达这一节时的类型 */
  type: MoveType;
  /** 继续传给下一节的类型 */
  nextType: MoveType;
}

/** 从初动量源铺开的潜在传递路径 */
interface Chain {
  members: ChainMember[];
}

type Momentums = Map<Entity, Momentum>;

/**
 * 用动量链重算本轮的动量分布
 * @description
 * 初动量源把自身动量与第一跳先送进链；之后每个实体等到它涉及的链都送达或断掉后再仲裁，
 * 保住方向的链继续送下一跳，被清空的方向从该实体断链。这样下游的挤压不会反向污染上游。
 * @param state - 当前状态
 * @param momentums - 本轮的动量表；函数会重写每个实体的 `on`
 */
export function resolveMomentumChains(
  state: GameState,
  momentums: Momentums,
): void {
  const chains = buildChains(state, momentums);
  const incoming = new Map<Entity, Set<number>>();
  chains.forEach((chain, index) => {
    for (const member of chain.members) {
      const set = incoming.get(member.entity) ?? new Set<number>();
      set.add(index);
      incoming.set(member.entity, set);
    }
  });

  const delivered = new Map<Entity, Set<number>>();
  const stopped = new Set<number>();
  const finished = new Set<number>();
  const frontier = chains.map(() => 0);
  const settled = new Set<Entity>();
  const results = new Map<Entity, Map<Direction, MoveType>>();

  const deliver = (
    entity: Entity,
    chainIndex: number,
    memberIndex: number,
  ): void => {
    const set = delivered.get(entity) ?? new Set<number>();
    set.add(chainIndex);
    delivered.set(entity, set);
    frontier[chainIndex] = Math.max(frontier[chainIndex], memberIndex);
  };

  for (const [index, chain] of chains.entries()) {
    deliver(chain.members[0].entity, index, 0);
    if (chain.members.length > 1) {
      deliver(chain.members[1].entity, index, 1);
    } else {
      finished.add(index);
    }
  }

  const isReady = (entity: Entity): boolean => {
    if (settled.has(entity)) return false;
    const set = incoming.get(entity);
    if (!set) return false;
    for (const index of set) {
      if (stopped.has(index) || finished.has(index)) continue;
      if (delivered.get(entity)?.has(index)) continue;
      return false;
    }
    return true;
  };

  const contributionsAt = (entity: Entity): Map<Direction, MoveType> => {
    const on = new Map<Direction, MoveType>();
    for (const index of delivered.get(entity) ?? []) {
      const member = chains[index].members.find(
        (candidate) => candidate.entity === entity,
      );
      if (!member) continue;
      const current = on.get(member.direction);
      if (
        current === undefined ||
        moveTypePriority(current) < moveTypePriority(member.type)
      ) {
        on.set(member.direction, member.type);
      }
    }
    return on;
  };

  const enqueueReady = (queue: Entity[]): void => {
    for (const entity of incoming.keys()) {
      if (isReady(entity)) queue.push(entity);
    }
  };

  const queue: Entity[] = [];
  enqueueReady(queue);

  while (queue.length > 0) {
    const entity = queue.shift()!;
    if (!isReady(entity)) continue;
    settled.add(entity);

    const on = contributionsAt(entity);
    arbitrate(on, momentums.get(entity)?.given);
    results.set(entity, on);

    for (const index of incoming.get(entity) ?? []) {
      if (!delivered.get(entity)?.has(index)) continue;
      const chain = chains[index];
      const memberIndex = chain.members.findIndex(
        (candidate) => candidate.entity === entity,
      );
      if (memberIndex < 0) continue;
      if (!on.has(chain.members[memberIndex].direction)) {
        stopped.add(index);
        continue;
      }
      if (memberIndex === 0) continue;
      if (memberIndex !== frontier[index]) continue;
      if (stopped.has(index) || finished.has(index)) continue;

      const nextIndex = memberIndex + 1;
      if (nextIndex < chain.members.length) {
        deliver(chain.members[nextIndex].entity, index, nextIndex);
      } else {
        finished.add(index);
      }
    }

    enqueueReady(queue);
  }

  for (const [entity, momentum] of momentums) {
    momentum.on = results.get(entity) ?? new Map();
  }
}

/**
 * 从初动量源铺出潜在链
 * @description 玩家输入从自身按 `operated` 起步，之后每跳 `pushed`；传送带以带上的可移动实体为起点，全程 `passive`。
 * @param state - 当前状态
 * @param momentums - 本轮的动量表
 * @returns 所有初动量源的链
 */
function buildChains(state: GameState, momentums: Momentums): Chain[] {
  const chains: Chain[] = [];

  for (const [entity, momentum] of momentums) {
    if (momentum.given === undefined) continue;
    if (!acceptsMomentum(state, entity)) continue;
    chains.push(walkChain(state, entity, momentum.given, "operated", "pushed"));
  }

  for (const conveyor of state.rules.staticEntities.values()) {
    if (!isConveyor(conveyor)) continue;
    for (const entity of getEntityAt(state, entityCell(conveyor))) {
      if (!canMove(state, entity)) continue;
      chains.push(walkChain(state, entity, conveyor.exit, "passive", "passive"));
    }
  }

  return chains;
}

/**
 * 从 `start` 沿 `direction` 铺一条链
 * @description 下一跳按接触格找可移动且接收动量的实体；相邻格是传送门表面时改从出口工作格继续，类型重置为 `passive`。出口被传送带出口侧挡住或落点无人时链结束。
 * @param state - 当前状态
 * @param start - 链的起点
 * @param direction - 起点前进方向
 * @param type - 起点收到的类型
 * @param nextType - 起点继续传递的类型
 * @returns 铺好的链
 */
function walkChain(
  state: GameState,
  start: Entity,
  direction: Direction,
  type: MoveType,
  nextType: MoveType,
): Chain {
  const members: ChainMember[] = [];
  const visited = new Set<string>();
  let entity: Entity | undefined = start;
  let heading = direction;
  let memberType = type;
  let passType = nextType;

  while (entity) {
    const key = `${entity.id}:${heading}`;
    if (visited.has(key)) break;
    visited.add(key);
    members.push({
      entity,
      direction: heading,
      type: memberType,
      nextType: passType,
    });

    const target: Cell = {
      mapId: entity.mapId,
      position: step(entity.position, heading),
    };
    const unit = state.rules.unitEntering(target, heading);
    if (unit) {
      const exitDirection = DIRECTION_BY_NAME[unit.to.direction];
      const landing: Cell = {
        mapId: unit.to.mapId,
        position: step(unit.to.position, exitDirection),
      };
      if (conveyorEntry(state, landing, exitDirection) === "blocked") break;

      const neighbor = firstMover(state, landing);
      if (!neighbor) break;
      entity = neighbor;
      heading = exitDirection;
      memberType = "passive";
      passType = "passive";
      continue;
    }

    const neighbor = firstMover(state, target);
    if (!neighbor) break;
    entity = neighbor;
    memberType = passType;
  }

  return { members };
}

/**
 * 落在 `cell` 上、可以接收动量的第一个实体
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 可移动且不在传送带上的实体；没有则为 `undefined`
 */
function firstMover(state: GameState, cell: Cell): Entity | undefined {
  return getEntityAt(state, cell).find(
    (entity) => canMove(state, entity) && acceptsMomentum(state, entity),
  );
}

/**
 * 对实体收到的动量做抵消与仲裁
 * @description 反向成对抵消；主动量在场时删去垂直方向；仍有至少两个方向时全部作废。
 * @param on - 实体的动量方向表，原地修改
 * @param given - 实体的主动量方向
 */
function arbitrate(
  on: Map<Direction, MoveType>,
  given: Direction | undefined,
): void {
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
