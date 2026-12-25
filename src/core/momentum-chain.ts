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
import { compareArrivalKey } from "./momentum";
import type { Momentum, MoveType, MoveVia } from "./momentum";
import {
  acceptsMomentum,
  canMove,
  conveyorEntry,
  getEntityAt,
  stepUnified,
} from "./queries";
import type { ConveyorEntry, UnifiedStep } from "./queries";
import type { GameState } from "./state";

export { conveyorEntry };
export type { ConveyorEntry };

/** 链上的一节：实体、前进方向、到达动量（含 via），以及经统一原语算出的一步落点 */
export interface ChainMember {
  entity: Entity;
  direction: Direction;
  /** 到达这一节时的类型 */
  type: MoveType;
  /** 到达这一节时是否已经携带 via: "parabox" */
  viaParabox: boolean;
  /** 这一节沿 `direction` 经 `stepUnified` 迈出的结果 */
  step: UnifiedStep;
  /** 继续传给下一节的类型 */
  nextType: MoveType;
}

/** 从初动量源铺开的潜在传递路径 */
export interface Chain {
  members: ChainMember[];
}

/** 投递到实体上的一条链贡献 */
interface DeliveredToken {
  chainIndex: number;
  memberIndex: number;
  direction: Direction;
  type: MoveType;
  viaParabox: boolean;
}

/** 本趟波前实际向下游投递过的一条边 */
export interface SentEdge {
  chainIndex: number;
  memberIndex: number;
}

/** 同步波前收敛后的完整结果 */
export interface WavefrontResult {
  /** 本趟铺出的全部链 */
  chains: Chain[];
  /** 每个实体仲裁后的方向表 */
  on: Map<Entity, Map<Direction, MoveType>>;
  /** 每个实体仲裁后携带 `via: "parabox"` 的方向集合 */
  via: Map<Entity, Set<Direction>>;
  /** 每个实体收到的全部链贡献 */
  delivered: Map<Entity, DeliveredToken[]>;
  /** 本趟实际向下游投递过的边 (chainIndex, memberIndex -> memberIndex + 1) */
  sentEdges: SentEdge[];
}

type Momentums = Map<Entity, Momentum>;

export const chainEdgeKey = (
  chainIndex: number,
  memberIndex: number,
): string => `${chainIndex}:${memberIndex}`;

/**
 * 用统一空间步进铺链并运行同步波前，重算本轮的动量分布
 * @description
 * 按跳数 `hop = 0, 1, 2...` 同步推进所有链，使任意距离的迎面互推都在相遇点自然抵消。
 * 若某节点向下游投递后，在后续跳数被非对向波（第三方链或垂直挤压）抵消，则单调禁用该出边并重跑；
 * 禁用集合只增不减，必然在有限趟内收敛，无死锁与奇偶震荡。
 * @param state - 当前状态
 * @param momentums - 本轮的动量表；函数会重写每个实体的 `on` 与 `via`
 * @param openContainers - 本趟已作为静止通道打开的容器集合
 * @param doors - 当前开着的门
 * @param extraDisabled - 外部持久化的禁用出边集合（例如仲裁落败的跨容器推箱边）
 * @returns 最终波前结果（含链、投递边与方向表）
 */
export function resolveMomentumChains(
  state: GameState,
  momentums: Momentums,
  openContainers: ReadonlySet<Entity> = new Set(),
  doors: ReadonlySet<string> = state.openDoors(),
  extraDisabled: ReadonlySet<string> = new Set(),
): WavefrontResult {
  const chains = buildChains(state, momentums, openContainers, doors);
  const disabled = new Set<string>(extraDisabled);
  let result: WavefrontResult = {
    chains,
    on: new Map(),
    via: new Map(),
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
        const key = chainEdgeKey(chainIndex, memberIndex);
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
    momentum.via = result.via.get(entity) ?? new Set();
  }

  return result;
}

/**
 * 按跳数同步推进一次波前
 * @description
 * 每轮 tick 先根据上一轮的 `results` 快照找出所有可推进一格的链，同步投递并重新仲裁。
 * 某节点被临时冲突清空或压制时，链停留在当前下标等待；若后续跳数抵消原冲突使方向复活，
 * 该链会在下一 tick 自动恢复向下游投递。
 */
function runSynchronousWavefront(
  momentums: Momentums,
  chains: readonly Chain[],
  disabled: ReadonlySet<string>,
): WavefrontResult {
  const nextIndex = chains.map(() => 0);
  const delivered = new Map<Entity, DeliveredToken[]>();
  const results = new Map<Entity, Map<Direction, MoveType>>();
  const resultVias = new Map<Entity, Set<Direction>>();
  const sentEdges: SentEdge[] = [];

  const contributionsAt = (
    entity: Entity,
  ): { on: Map<Direction, MoveType>; via: Set<Direction> } => {
    const on = new Map<Direction, MoveType>();
    const via = new Set<Direction>();
    for (const token of delivered.get(entity) ?? []) {
      const current = on.get(token.direction);
      const tokenVia: MoveVia | undefined = token.viaParabox
        ? "parabox"
        : undefined;
      if (current === undefined) {
        on.set(token.direction, token.type);
        if (token.viaParabox) via.add(token.direction);
      } else {
        const currentVia: MoveVia | undefined = via.has(token.direction)
          ? "parabox"
          : undefined;
        if (
          compareArrivalKey(
            { type: token.type, via: tokenVia },
            { type: current, via: currentVia },
          ) > 0
        ) {
          on.set(token.direction, token.type);
          if (token.viaParabox) via.add(token.direction);
          else via.delete(token.direction);
        }
      }
    }
    return { on, via };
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
        !disabled.has(chainEdgeKey(chainIndex, idx - 1))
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
        viaParabox: member.viaParabox,
      });
      delivered.set(member.entity, list);
      touched.add(member.entity);
      nextIndex[chainIndex] = idx + 1;
    }

    for (const entity of touched) {
      const { on, via } = contributionsAt(entity);
      arbitrate(on, via, momentums.get(entity)?.given);
      results.set(entity, on);
      resultVias.set(entity, via);
    }
  }

  return {
    chains: [...chains],
    on: results,
    via: resultVias,
    delivered,
    sentEdges,
  };
}

/**
 * 从初动量源铺出潜在链
 * @description 玩家输入从自身按 `operated` 起步，之后每跳 `pushed`；
 * 传送带以带上的可移动且未锁定为静止通道的实体为起点，全程 `passive`。
 */
function buildChains(
  state: GameState,
  momentums: Momentums,
  openContainers: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
): Chain[] {
  const chains: Chain[] = [];

  for (const [entity, momentum] of momentums) {
    if (momentum.given === undefined) continue;
    if (openContainers.has(entity)) continue;
    if (!acceptsMomentum(state, entity)) continue;
    chains.push(
      walkChain(
        state,
        entity,
        momentum.given,
        "operated",
        "pushed",
        openContainers,
        doors,
      ),
    );
  }

  for (const conveyor of state.rules.staticEntities.values()) {
    if (!isConveyor(conveyor)) continue;
    for (const entity of getEntityAt(state, entityCell(conveyor))) {
      if (!canMove(state, entity) || openContainers.has(entity)) continue;
      chains.push(
        walkChain(
          state,
          entity,
          conveyor.exit,
          "passive",
          "passive",
          openContainers,
          doors,
        ),
      );
    }
  }

  return chains;
}

/**
 * 从 `start` 沿 `direction` 铺一条链
 * @description 通过统一原语 `stepUnified` 延展：穿透已打开容器、传送门并传播 `viaParabox`；
 * 遇阻挡或落点无人接收动量时链结束。
 */
function walkChain(
  state: GameState,
  start: Entity,
  direction: Direction,
  type: MoveType,
  nextType: MoveType,
  openContainers: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
): Chain {
  const members: ChainMember[] = [];
  const visited = new Set<string>();
  let entity: Entity | undefined = start;
  let heading = direction;
  let memberType = type;
  let passType = nextType;
  let viaParabox = false;

  while (entity) {
    const key = `${entity.id}:${heading}`;
    if (visited.has(key)) break;
    visited.add(key);

    const step = stepUnified(
      state,
      entity,
      entityCell(entity),
      heading,
      entity.orientation,
      openContainers,
      doors,
    );

    members.push({
      entity,
      direction: heading,
      type: memberType,
      viaParabox,
      step,
      nextType: passType,
    });

    if (step.blocked) break;

    const neighbor = firstMover(state, step.cell, openContainers);
    if (!neighbor) break;

    entity = neighbor;
    heading = step.direction;
    viaParabox = viaParabox || step.viaParabox;
    if (step.passedPortal || step.viaPortal) {
      memberType = "passive";
      passType = "passive";
    } else {
      memberType = passType;
    }
  }

  return { members };
}

/**
 * 落在 `cell` 上、可以接收动量的第一个实体（已打开的静止容器不接收推动动量）
 */
function firstMover(
  state: GameState,
  cell: Cell,
  openContainers: ReadonlySet<Entity>,
): Entity | undefined {
  return getEntityAt(state, cell).find(
    (entity) =>
      canMove(state, entity) &&
      acceptsMomentum(state, entity) &&
      !openContainers.has(entity),
  );
}

/**
 * 对实体收到的动量做抵消与仲裁
 * @description 反向成对抵消；主动量在场时删去垂直方向；仍有至少两个方向时全部作废。
 */
function arbitrate(
  on: Map<Direction, MoveType>,
  via: Set<Direction>,
  given: Direction | undefined,
): void {
  const remove = (dir: Direction) => {
    on.delete(dir);
    via.delete(dir);
  };

  if (on.has(Direction.North) && on.has(Direction.South)) {
    remove(Direction.North);
    remove(Direction.South);
  }

  if (on.has(Direction.East) && on.has(Direction.West)) {
    remove(Direction.East);
    remove(Direction.West);
  }

  if (given !== undefined && on.has(given)) {
    remove(rotateDirectionCW(given));
    remove(rotateDirectionCCW(given));
  }

  if (on.size >= 2) {
    on.clear();
    via.clear();
  }
}
