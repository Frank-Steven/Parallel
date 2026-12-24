import {
  Direction,
  opposite,
  rotateDirectionCCW,
  rotateDirectionCW,
} from "./direction";
import { entityCell } from "./cell";
import type { Cell } from "./cell";
import { isConveyor } from "./entity";
import type { Entity } from "./entity";
import { moveTypePriority } from "./momentum";
import type { Momentum, MoveType } from "./momentum";
import {
  acceptsMomentum,
  canMove,
  conveyorEntry,
  getEntityAt,
  stepEdge,
} from "./queries";
import type { ConveyorEntry } from "./queries";
import type { GameState } from "./state";

export { conveyorEntry };
export type { ConveyorEntry };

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

/** 投递到实体上的一条链贡献 */
interface DeliveredToken {
  chainIndex: number;
  memberIndex: number;
  direction: Direction;
  type: MoveType;
}

/** 一趟同步波前跑完后的结果 */
interface WavefrontResult {
  /** 每个实体仲裁后的方向表 */
  on: Map<Entity, Map<Direction, MoveType>>;
  /** 每个实体收到的全部链贡献 */
  delivered: Map<Entity, DeliveredToken[]>;
  /** 本趟实际向下游投递过的边 (chainIndex, memberIndex -> memberIndex + 1) */
  sentEdges: { chainIndex: number; memberIndex: number }[];
}

type Momentums = Map<Entity, Momentum>;

const edgeKey = (chainIndex: number, memberIndex: number): string =>
  `${chainIndex}:${memberIndex}`;

/**
 * 用动量链重算本轮的动量分布
 * @description
 * 按跳数 `hop = 0, 1, 2...` 同步推进所有链，使任意距离的迎面互推都在相遇点自然抵消。
 * 若某节点向下游投递后，在后续跳数被非对向波（第三方链或垂直挤压）抵消，则单调禁用该出边并重跑；
 * 禁用集合只增不减，必然在有限趟内收敛，无死锁与奇偶震荡。
 * @param state - 当前状态
 * @param momentums - 本轮的动量表；函数会重写每个实体的 `on`
 */
export function resolveMomentumChains(
  state: GameState,
  momentums: Momentums,
): void {
  const chains = buildChains(state, momentums);
  const disabled = new Set<string>();
  let result: WavefrontResult = {
    on: new Map(),
    delivered: new Map(),
    sentEdges: [],
  };

  while (true) {
    result = runSynchronousWavefront(momentums, chains, disabled);
    let added = false;

    for (const { chainIndex, memberIndex } of result.sentEdges) {
      const chain = chains[chainIndex];
      const sender = chain.members[memberIndex];
      const receiver = chain.members[memberIndex + 1];
      const finalOn = result.on.get(sender.entity);
      if (finalOn?.has(sender.direction)) continue;

      const tokens = result.delivered.get(sender.entity) ?? [];
      const counterWave = tokens.some(
        (token) =>
          token.direction === opposite(sender.direction) &&
          (token.chainIndex === chainIndex ||
            (token.memberIndex > 0 &&
              chains[token.chainIndex].members[token.memberIndex - 1].entity ===
                receiver.entity)),
      );
      if (!counterWave) {
        const key = edgeKey(chainIndex, memberIndex);
        if (!disabled.has(key)) {
          disabled.add(key);
          added = true;
        }
      }
    }

    if (!added) break;
  }

  for (const [entity, momentum] of momentums) {
    momentum.on = result.on.get(entity) ?? new Map();
  }
}

/**
 * 按跳数同步推进一次波前
 * @description
 * 每轮 tick 先根据上一轮的 `results` 快照找出所有可推进一格的链，同步投递并重新仲裁。
 * 某节点被临时冲突清空或压制时，链停留在当前下标等待；若后续跳数抵消原冲突使方向复活，
 * 该链会在下一 tick 自动恢复向下游投递。
 * @param momentums - 本轮的动量表
 * @param chains - 完整链
 * @param disabled - 已被单调禁用的出边
 */
function runSynchronousWavefront(
  momentums: Momentums,
  chains: readonly Chain[],
  disabled: ReadonlySet<string>,
): WavefrontResult {
  const nextIndex = chains.map(() => 0);
  const delivered = new Map<Entity, DeliveredToken[]>();
  const results = new Map<Entity, Map<Direction, MoveType>>();
  const sentEdges: { chainIndex: number; memberIndex: number }[] = [];

  const contributionsAt = (entity: Entity): Map<Direction, MoveType> => {
    const on = new Map<Direction, MoveType>();
    for (const token of delivered.get(entity) ?? []) {
      const current = on.get(token.direction);
      if (
        current === undefined ||
        moveTypePriority(current) < moveTypePriority(token.type)
      ) {
        on.set(token.direction, token.type);
      }
    }
    return on;
  };

  while (true) {
    const toDeliver: number[] = [];

    for (let chainIndex = 0; chainIndex < chains.length; chainIndex++) {
      const idx = nextIndex[chainIndex];
      const chain = chains[chainIndex];
      if (idx >= chain.members.length) continue;
      if (idx === 0) {
        toDeliver.push(chainIndex);
        continue;
      }
      const prev = chain.members[idx - 1];
      const prevOn = results.get(prev.entity);
      if (
        prevOn?.has(prev.direction) &&
        !disabled.has(edgeKey(chainIndex, idx - 1))
      ) {
        toDeliver.push(chainIndex);
      }
    }

    if (toDeliver.length === 0) break;

    const touched = new Set<Entity>();
    for (const chainIndex of toDeliver) {
      const idx = nextIndex[chainIndex];
      if (idx > 0) {
        sentEdges.push({ chainIndex, memberIndex: idx - 1 });
      }
      const member = chains[chainIndex].members[idx];
      const list = delivered.get(member.entity) ?? [];
      list.push({
        chainIndex,
        memberIndex: idx,
        direction: member.direction,
        type: member.type,
      });
      delivered.set(member.entity, list);
      touched.add(member.entity);
      nextIndex[chainIndex] = idx + 1;
    }

    for (const entity of touched) {
      const on = contributionsAt(entity);
      arbitrate(on, momentums.get(entity)?.given);
      results.set(entity, on);
    }
  }

  return { on: results, delivered, sentEdges };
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
 * @description 通过统一原语 `stepEdge` 延展：经传送门时从出口工作格继续、类型重置为 `passive`；
 * 遇地形/传送带出口阻挡或落点无人接收动量时链结束。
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

    const edge = stepEdge(state, entityCell(entity), heading);
    if (edge.blocked) break;

    const neighbor = firstMover(state, edge.cell);
    if (!neighbor) break;
    entity = neighbor;
    heading = edge.direction;
    if (edge.viaPortal) {
      memberType = "passive";
      passType = "passive";
    } else {
      memberType = passType;
    }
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
