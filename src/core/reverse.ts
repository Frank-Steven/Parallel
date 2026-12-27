import { centerCell, cellKey, entityCell, isBlockedByTerrain } from "./cell";
import type { Cell } from "./cell";
import {
  Direction,
  DIRECTION_BY_NAME,
  applyOrientation,
  inverseOrientation,
  opposite,
  sameCell,
  step,
} from "./direction";
import type { Orientation } from "./direction";
import {
  isClone,
  isConveyor,
  isDoor,
  isKey,
  isKeyhole,
  isParabox,
  isSwitch,
  occupiesCell,
} from "./entity";
import type { Entity } from "./entity";
import {
  enterOrientation,
  entryLanding,
  exitOrientation,
  exitStep,
  oracleSpawn,
  stepPortal,
} from "./parabox";
import { conveyorEntry, isParaboxLike } from "./queries";
import { GameState } from "./state";
import type { MovementResult } from "./state";
import {
  hasRealCycle,
  stateHash,
  stepAutonomousFrame,
  stepPlayerFrame,
} from "./turn";

const ALL_DIRECTIONS: readonly Direction[] = [
  Direction.North,
  Direction.East,
  Direction.South,
  Direction.West,
];

const ALL_ORIENTATIONS: readonly Orientation[] = [
  { rotation: 0, mirrored: false },
  { rotation: 1, mirrored: false },
  { rotation: 2, mirrored: false },
  { rotation: 3, mirrored: false },
  { rotation: 0, mirrored: true },
  { rotation: 1, mirrored: true },
  { rotation: 2, mirrored: true },
  { rotation: 3, mirrored: true },
];

/** 单实体在相邻两帧间的过渡类型 */
export type EntityTransitionKind =
  | "stay"
  | "move"
  | "transfer"
  | "cut"
  | "restore";

/** 单实体在相邻两帧（`from` → `to`）间的变化描述 */
export interface EntityTransition {
  readonly id: string;
  readonly type: Entity["type"];
  readonly kind: EntityTransitionKind;
  /** `from` 帧中的位置（`restore` 时为 `undefined`） */
  readonly from?: Cell;
  /** `to` 帧中的位置（`cut` 时为 `undefined`） */
  readonly to?: Cell;
  readonly fromOrientation?: Orientation;
  readonly toOrientation?: Orientation;
}

/** 相邻两帧（`from` → `to`）间的完整纯数据差分 */
export interface FrameDiff {
  readonly from: GameState;
  readonly to: GameState;
  /** 本步有位置、朝向或存活变化的动态实体（按实体顺序） */
  readonly entities: readonly EntityTransition[];
  /** 本步新被切掉的地图 id */
  readonly cutMaps: readonly string[];
  /** 本步被恢复的地图 id（倒放时出现） */
  readonly restoredMaps: readonly string[];
  /** 本步锁存态发生翻转的开关 id */
  readonly toggledSwitches: readonly string[];
}

function sameOrientation(a: Orientation, b: Orientation): boolean {
  return a.rotation === b.rotation && a.mirrored === b.mirrored;
}

function isAdjacentMove(a: Cell, b: Cell): boolean {
  if (a.mapId !== b.mapId) return false;
  const dx = Math.abs(a.position.x - b.position.x);
  const dy = Math.abs(a.position.y - b.position.y);
  return dx + dy === 1;
}

/**
 * 计算任意两帧 `from` → `to` 的结构化过渡差分
 * @description 正向播放与倒放撤销共用同一纯函数：实体消失记为 `cut`，实体重现记为 `restore`；同图相邻 1 格移动记为 `move`，跨图或跳格记为 `transfer`；位置不变但朝向变化记为 `stay`。
 * @param from - 过渡前的状态
 * @param to - 过渡后的状态
 * @returns 两帧间的实体过渡、地图切割/恢复与开关翻转差分
 */
export function diffFrame(from: GameState, to: GameState): FrameDiff {
  const entities: EntityTransition[] = [];

  for (const id of from.rules.order) {
    const before = from.entities.get(id);
    const after = to.entities.get(id);
    if (!before && !after) continue;
    const sample = before ?? after!;
    if (
      sample.type !== "player" &&
      sample.type !== "box" &&
      sample.type !== "key" &&
      sample.type !== "parabox" &&
      sample.type !== "clone"
    ) {
      continue;
    }

    if (before && !after) {
      entities.push({
        id,
        type: before.type,
        kind: "cut",
        from: entityCell(before),
        fromOrientation: before.orientation,
      });
      continue;
    }
    if (!before && after) {
      entities.push({
        id,
        type: after.type,
        kind: "restore",
        to: entityCell(after),
        toOrientation: after.orientation,
      });
      continue;
    }
    if (!before || !after) continue;

    const fromCell = entityCell(before);
    const toCell = entityCell(after);
    const moved =
      fromCell.mapId !== toCell.mapId ||
      !sameCell(fromCell.position, toCell.position);
    const orientChanged = !sameOrientation(
      before.orientation,
      after.orientation,
    );
    if (!moved && !orientChanged) continue;

    entities.push({
      id,
      type: after.type,
      kind: !moved
        ? "stay"
        : isAdjacentMove(fromCell, toCell)
          ? "move"
          : "transfer",
      from: fromCell,
      to: toCell,
      fromOrientation: before.orientation,
      toOrientation: after.orientation,
    });
  }

  const cutMaps: string[] = [];
  for (const mapId of to.cutMaps) {
    if (!from.cutMaps.has(mapId)) cutMaps.push(mapId);
  }
  const restoredMaps: string[] = [];
  for (const mapId of from.cutMaps) {
    if (!to.cutMaps.has(mapId)) restoredMaps.push(mapId);
  }

  const toggledSwitches: string[] = [];
  for (const entity of from.rules.staticEntities.values()) {
    if (!isSwitch(entity)) continue;
    if (from.switchActive(entity.id) !== to.switchActive(entity.id)) {
      toggledSwitches.push(entity.id);
    }
  }

  return {
    from,
    to,
    entities,
    cutMaps,
    restoredMaps,
    toggledSwitches,
  };
}

/**
 * 将一次正向回合 `(before, states)` 反转为供平滑撤销播放的逐帧差分序列
 * @description
 * 正向帧链为 `before → states[0] → ... → states[n-1]`；
 * 撤销倒放序列为 `states[n-1] → states[n-2] → ... → states[0] → before`。
 * 适用于单帧移动、多帧传送带连动、关门切割恢复与真循环打断后的逐步回退。
 * @param before - 回合前的起始状态
 * @param states - 该回合正向产生的帧序列（通常来自 `MovementResult.states`）
 * @returns 按倒放顺序排列的帧差分数组；`states` 为空时返回空数组
 */
export function reverseTurnFrames(
  before: GameState,
  states: readonly GameState[],
): FrameDiff[] {
  if (states.length === 0) return [];
  const diffs: FrameDiff[] = [];
  for (let i = states.length - 1; i >= 0; i--) {
    const from = states[i];
    const to = i === 0 ? before : states[i - 1];
    diffs.push(diffFrame(from, to));
  }
  return diffs;
}

/** 反图查询选项 */
export interface ReverseOptions {
  /** 候选回溯上限，防止极端高自由度空图组合爆炸；默认 100000 */
  maxCandidates?: number;
  /** 是否恢复本回合被关门切掉的非父箱实体（entity-cut）；默认 true */
  includeEntityCut?: boolean;
  /** 单次切割帧最多同时恢复的被切实体数；默认 2 */
  maxCutEntities?: number;
  /** 多帧传送带与真循环的自主逆闭包最大帧深；0 表示仅单帧，默认 32 */
  maxConveyorFrames?: number;
}

/** 单方向反图查询结果 */
export interface PredecessorResult {
  /** 所有经正向 `applyMovement(direction)` 精确验真后等于目标态的前驱状态（已去重） */
  readonly predecessors: readonly GameState[];
  /** 是否触及 `maxCandidates` 上限而提前截断 */
  readonly truncated: boolean;
}

/** 全方向反图边 */
export interface ReverseEdge {
  readonly direction: Direction;
  readonly state: GameState;
}

interface CandidateOrigin {
  readonly cell: Cell;
  readonly orientation: Orientation;
  /** 可沿静态前向表抵达终态格的出发方向位掩码；原地停留为 0 */
  readonly moveDirMask?: number;
}

interface ForwardHit {
  readonly destKey: string;
  readonly destCell: Cell;
  readonly arriveDir: Direction;
}

interface DirectStepOrigin {
  readonly from: Cell;
  /** 实体在 `from` 处的实际移动方向 */
  readonly moveDir: Direction;
  /** 落到目标格时的到达方向（经传送门时为出口法线，否则等于 `moveDir`） */
  readonly arriveDir: Direction;
}

interface ReverseBudget {
  checked: number;
  readonly maxCandidates: number;
  truncated: boolean;
}

function orientKey(o: Orientation): string {
  return `${o.rotation}${o.mirrored ? "m" : ""}`;
}

function isUsableCell(state: GameState, cell: Cell): boolean {
  const map = state.rules.maps.get(cell.mapId);
  if (!map || state.isMapCut(cell.mapId)) return false;
  const { x, y } = cell.position;
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
  return !isBlockedByTerrain(state.rules.maps, cell);
}

/** 列出一步直接（平地或传送门，不穿容器）能到达 `target` 的所有 `(from, moveDir, arriveDir)` */
function directPredecessorsOf(
  state: GameState,
  target: Cell,
): DirectStepOrigin[] {
  const results: DirectStepOrigin[] = [];
  const rules = state.rules;

  for (const dir of ALL_DIRECTIONS) {
    const from: Cell = {
      mapId: target.mapId,
      position: step(target.position, opposite(dir)),
    };
    if (!isUsableCell(state, from)) continue;
    const stepped = stepPortal(rules, from, dir);
    if (
      !stepped.viaPortal &&
      stepped.cell.mapId === target.mapId &&
      sameCell(stepped.cell.position, target.position)
    ) {
      results.push({ from, moveDir: dir, arriveDir: dir });
    }
  }

  for (const pair of rules.pairs.values()) {
    for (const [entryEnd, exitEnd] of [
      [pair.a, pair.b],
      [pair.b, pair.a],
    ] as const) {
      const exitDir = DIRECTION_BY_NAME[exitEnd.direction];
      if (exitEnd.mapId !== target.mapId) continue;
      const exitWork = step(exitEnd.position, exitDir);
      if (!sameCell(exitWork, target.position)) continue;

      const entryDir = DIRECTION_BY_NAME[entryEnd.direction];
      const entryWork: Cell = {
        mapId: entryEnd.mapId,
        position: step(entryEnd.position, entryDir),
      };
      if (!isUsableCell(state, entryWork)) continue;
      results.push({
        from: entryWork,
        moveDir: opposite(entryDir),
        arriveDir: exitDir,
      });
    }
  }

  return results;
}

/** 收集终态中所有仍存活且可见的静止容器候选（真 parabox 与活跃克隆） */
function visibleContainers(state: GameState): Entity[] {
  const containers: Entity[] = [];
  for (const entity of state.statefulEntities().values()) {
    if (state.isMapCut(entity.mapId)) continue;
    if (isParaboxLike(state, entity)) containers.push(entity);
  }
  return containers;
}

function targetMapOf(box: Entity): string | undefined {
  if (isParabox(box) || isClone(box)) return box.target;
  return undefined;
}

/** 收集某地图某边界上的全部非墙边缘格 */
function boundaryFloorCells(
  state: GameState,
  mapId: string,
  side: Direction,
): Cell[] {
  const map = state.rules.maps.get(mapId);
  if (!map || state.isMapCut(mapId)) return [];
  const cells: Cell[] = [];
  if (side === Direction.North || side === Direction.South) {
    const y = side === Direction.North ? 0 : map.height - 1;
    for (let x = 0; x < map.width; x++) {
      const cell: Cell = { mapId, position: { x, y } };
      if (!isBlockedByTerrain(state.rules.maps, cell)) cells.push(cell);
    }
  } else {
    const x = side === Direction.West ? 0 : map.width - 1;
    for (let y = 0; y < map.height; y++) {
      const cell: Cell = { mapId, position: { x, y } };
      if (!isBlockedByTerrain(state.rules.maps, cell)) cells.push(cell);
    }
  }
  return cells;
}

/**
 * 反向追溯单步 `stepUnified` 的全部可能起点 `(cell, orientation)`
 * @description 基于静止闸门定理：任何本回合开闸的容器在前后两帧位置不变，
 * 因此只需以 `state` 中的容器布局做反向可达闭包，即可完备覆盖平地、传送门、
 * 单层/嵌套容器进出、出箱直穿门、穿门直入箱、自指/无根环与神谕落点。
 */
function reverseStepOrigins(
  state: GameState,
  targetCell: Cell,
  targetOrient: Orientation,
  isPlayer: boolean,
  containers: readonly Entity[],
  selfEntityId?: string,
): CandidateOrigin[] {
  const out = new Map<string, CandidateOrigin>();
  const addOrigin = (cell: Cell, orientation: Orientation) => {
    if (!isUsableCell(state, cell)) return;
    const key = isPlayer
      ? `${cellKey(cell)}|${orientKey(orientation)}`
      : cellKey(cell);
    if (!out.has(key)) out.set(key, { cell, orientation });
  };

  const trueParents: Entity[] = containers.filter(isParabox);
  const parentByCellKey = new Map<string, Entity[]>();
  for (const parent of trueParents) {
    const k = cellKey(entityCell(parent));
    const list = parentByCellKey.get(k);
    if (list) list.push(parent);
    else parentByCellKey.set(k, [parent]);
  }

  const exitVisited = new Set<string>();
  const traceBoundaryExits = (
    parent: Entity,
    outerSide: Direction,
    orientAfterExit: Orientation,
  ) => {
    if (parent.id === selfEntityId) return;
    const innerMap = targetMapOf(parent);
    if (!innerMap || state.isMapCut(innerMap)) return;
    const outwardDir = applyOrientation(parent.orientation, outerSide);
    const prevOrient = isPlayer
      ? enterOrientation(orientAfterExit, parent)
      : orientAfterExit;
    const vKey = `${parent.id}|${outwardDir}|${isPlayer ? orientKey(prevOrient) : ""}`;
    if (exitVisited.has(vKey)) return;
    exitVisited.add(vKey);

    for (const edgeCell of boundaryFloorCells(state, innerMap, outwardDir)) {
      addOrigin(edgeCell, prevOrient);
      const nestedParents = parentByCellKey.get(cellKey(edgeCell));
      if (nestedParents) {
        for (const innerParent of nestedParents) {
          traceBoundaryExits(innerParent, outwardDir, prevOrient);
        }
      }
    }
  };

  for (const direct of directPredecessorsOf(state, targetCell)) {
    addOrigin(direct.from, targetOrient);
  }

  interface QueueNode {
    cell: Cell;
    orient: Orientation;
    reqArriveDir?: Direction;
  }
  const queue: QueueNode[] = [{ cell: targetCell, orient: targetOrient }];
  const seenQueue = new Set<string>();

  const enqueue = (
    cell: Cell,
    orient: Orientation,
    reqArriveDir?: Direction,
  ) => {
    const qKey = `${cellKey(cell)}|${isPlayer ? orientKey(orient) : ""}|${reqArriveDir ?? ""}`;
    if (seenQueue.has(qKey)) return;
    seenQueue.add(qKey);
    queue.push({ cell, orient, reqArriveDir });
  };

  while (queue.length > 0) {
    const cur = queue.pop()!;
    const curMap = state.rules.maps.get(cur.cell.mapId);
    if (!curMap) continue;

    if (curMap.oracle) {
      const kind = curMap.oracle.kind;
      const sourceMap = curMap.oracle.sourceMapId;
      for (const moveDir of ALL_DIRECTIONS) {
        if (cur.reqArriveDir !== undefined && cur.reqArriveDir !== moveDir) {
          continue;
        }
        const spawn = oracleSpawn(kind, moveDir);
        if (!sameCell(spawn, cur.cell.position)) continue;

        const orients = isPlayer ? ALL_ORIENTATIONS : [cur.orient];
        if (kind === "infinity") {
          for (const ori of orients) {
            for (const edgeCell of boundaryFloorCells(
              state,
              sourceMap,
              moveDir,
            )) {
              addOrigin(edgeCell, ori);
              const nested = parentByCellKey.get(cellKey(edgeCell));
              if (nested) {
                for (const innerParent of nested) {
                  traceBoundaryExits(innerParent, moveDir, ori);
                }
              }
            }
          }
        } else {
          for (const box of containers) {
            const boxCell = entityCell(box);
            for (const ori of orients) {
              for (const direct of directPredecessorsOf(state, boxCell)) {
                addOrigin(direct.from, ori);
              }
              enqueue(boxCell, ori, undefined);
            }
          }
        }
      }
      continue;
    }

    for (const innerSide of ALL_DIRECTIONS) {
      if (
        cur.reqArriveDir !== undefined &&
        opposite(cur.reqArriveDir) !== innerSide
      ) {
        continue;
      }
      const center = centerCell(curMap, innerSide);
      if (!sameCell(center, cur.cell.position)) continue;

      for (const box of containers) {
        if (targetMapOf(box) !== cur.cell.mapId) continue;
        const outerMoveDir = opposite(
          applyOrientation(inverseOrientation(box.orientation), innerSide),
        );
        const prevOrient = isPlayer
          ? exitOrientation(cur.orient, box)
          : cur.orient;
        const boxCell = entityCell(box);

        for (const direct of directPredecessorsOf(state, boxCell)) {
          if (direct.arriveDir === outerMoveDir) {
            addOrigin(direct.from, prevOrient);
          }
        }
        enqueue(boxCell, prevOrient, outerMoveDir);
      }
    }

    for (const parent of trueParents) {
      if (parent.id === selfEntityId) continue;
      for (const outerSide of ALL_DIRECTIONS) {
        const outward = applyOrientation(parent.orientation, outerSide);
        const exit = exitStep(state.rules, state.cutMaps, parent, outward);
        if (exit.kind !== "landing") continue;
        if (
          exit.landing.mapId !== cur.cell.mapId ||
          !sameCell(exit.landing.position, cur.cell.position)
        ) {
          continue;
        }
        if (
          cur.reqArriveDir !== undefined &&
          exit.landingDirection !== cur.reqArriveDir
        ) {
          continue;
        }
        traceBoundaryExits(parent, outerSide, cur.orient);
      }
    }
  }

  return [...out.values()];
}

function visibleConveyors(state: GameState): Entity[] {
  const list: Entity[] = [];
  for (const entity of state.rules.staticEntities.values()) {
    if (!isConveyor(entity) || state.isMapCut(entity.mapId)) continue;
    list.push(entity);
  }
  return list;
}

const DIR_BIT: Record<Direction, number> = {
  [Direction.North]: 1,
  [Direction.East]: 2,
  [Direction.South]: 4,
  [Direction.West]: 8,
};

function dirBit(dir: Direction): number {
  return DIR_BIT[dir];
}

/** 计算每格上所有可见传送带的出口方向位掩码 */
function buildConveyorExitMask(state: GameState): Map<string, number> {
  const mask = new Map<string, number>();
  for (const entity of state.rules.staticEntities.values()) {
    if (!isConveyor(entity) || state.isMapCut(entity.mapId)) continue;
    const k = cellKey(entityCell(entity));
    mask.set(k, (mask.get(k) ?? 0) | dirBit(entity.exit));
  }
  return mask;
}

/**
 * 静态闸门定理下的单步前向邻接表（按需缓存）
 * @description 给定终态中所有静止容器位置，对任意 `(cell, dir)` 给出 `stepUnified`
 * 可能到达的全部 `(destCell, arriveDir)`（平地、传送门、静止容器进出与神谕），
 * 作为零误杀超集用于传送带定向射线与第 0 帧动量传播剪枝。
 */
class StaticForwardTable {
  private readonly containerByKey = new Map<string, Entity>();
  private readonly cache = new Map<string, ForwardHit[]>();

  constructor(
    private readonly state: GameState,
    containers: readonly Entity[],
  ) {
    for (const box of containers) {
      this.containerByKey.set(cellKey(entityCell(box)), box);
    }
  }

  at(cell: Cell, dir: Direction): readonly ForwardHit[] {
    const ck = `${cellKey(cell)}|${dir}`;
    const cached = this.cache.get(ck);
    if (cached) return cached;

    const out: ForwardHit[] = [];
    this.cache.set(ck, out);
    if (!isUsableCell(this.state, cell)) return out;

    const seenHit = new Set<string>();
    const addHit = (dest: Cell, arriveDir: Direction) => {
      if (!isUsableCell(this.state, dest)) return;
      if (conveyorEntry(this.state, dest, arriveDir) === "blocked") return;
      const destKey = cellKey(dest);
      const hk = `${destKey}|${arriveDir}`;
      if (seenHit.has(hk)) return;
      seenHit.add(hk);
      out.push({ destKey, destCell: dest, arriveDir });
    };

    const emitLandingOrContainer = (land: Cell, moveDir: Direction) => {
      if (!isUsableCell(this.state, land)) return;
      if (conveyorEntry(this.state, land, moveDir) === "blocked") return;
      addHit(land, moveDir);
      let curBox = this.containerByKey.get(cellKey(land));
      if (!curBox) return;

      const visited = new Set<string>();
      let curDir = moveDir;
      while (curBox) {
        const vk = `${curBox.id}:${curDir}`;
        if (visited.has(vk)) {
          const oracleId = this.state.rules.oracleOf(curBox.mapId, "epsilon");
          if (oracleId) {
            addHit(
              { mapId: oracleId, position: oracleSpawn("epsilon", curDir) },
              curDir,
            );
          }
          return;
        }
        visited.add(vk);
        const innerDir = applyOrientation(curBox.orientation, curDir);
        const nextLand = entryLanding(
          this.state.rules,
          this.state.cutMaps,
          curBox,
          curDir,
        );
        if (!nextLand) return;
        if (conveyorEntry(this.state, nextLand, innerDir) === "blocked") return;
        addHit(nextLand, innerDir);
        curBox = this.containerByKey.get(cellKey(nextLand));
        curDir = innerDir;
      }
    };

    const st = stepPortal(this.state.rules, cell, dir);
    if (st.viaPortal) {
      emitLandingOrContainer(st.cell, st.direction);
      return out;
    }

    const map = this.state.rules.maps.get(cell.mapId);
    if (!map) return out;
    const { x, y } = st.cell.position;
    if (x < 0 || y < 0 || x >= map.width || y >= map.height) {
      let curMapId = cell.mapId;
      let outward = dir;
      const oobSeen = new Set<string>();
      while (true) {
        const parentId = this.state.rules.parentOfMap(curMapId);
        if (parentId === undefined) break;
        const parent = this.state.statefulEntities().get(parentId);
        if (
          !parent ||
          !isParabox(parent) ||
          this.state.isMapCut(parent.mapId)
        ) {
          break;
        }
        const exit = exitStep(
          this.state.rules,
          this.state.cutMaps,
          parent,
          outward,
        );
        if (exit.kind === "blocked") break;
        if (exit.kind === "out-of-bounds") {
          const oobKey = `${curMapId}:${outward}`;
          if (parent.mapId === curMapId || oobSeen.has(oobKey)) {
            const oracleId = this.state.rules.oracleOf(curMapId, "infinity");
            if (oracleId) {
              addHit(
                { mapId: oracleId, position: oracleSpawn("infinity", outward) },
                outward,
              );
            }
            break;
          }
          oobSeen.add(oobKey);
          curMapId = exit.mapId;
          outward = exit.direction;
          continue;
        }
        emitLandingOrContainer(exit.landing, exit.landingDirection);
        break;
      }
      return out;
    }

    emitLandingOrContainer(st.cell, dir);
    return out;
  }
}

/** 计算从 orig 沿哪些方向出发可在 fwd 中单步抵达 destKey */
function moveDirMaskBetween(
  fwd: StaticForwardTable,
  orig: Cell,
  destKey: string,
  allowedDirs = 0x0f,
): number {
  let mask = 0;
  for (const d of ALL_DIRECTIONS) {
    const bit = dirBit(d);
    if ((allowedDirs & bit) === 0) continue;
    for (const h of fwd.at(orig, d)) {
      if (h.destKey === destKey) {
        mask |= bit;
        break;
      }
    }
  }
  return mask;
}

/** 按当前静态前向表和占格映射传播 4 向动量位掩码至不动点 */
function propagatePoweredDirs(
  fwd: StaticForwardTable,
  chosen: readonly CandidateOrigin[],
  cellOwner: ReadonlyMap<string, number>,
  poweredDir: number[],
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (let j = 0; j < chosen.length; j++) {
      const mask = poweredDir[j];
      if (mask === 0) continue;
      for (const d of ALL_DIRECTIONS) {
        if ((mask & dirBit(d)) === 0) continue;
        for (const h of fwd.at(chosen[j].cell, d)) {
          const targetIdx = cellOwner.get(h.destKey);
          if (targetIdx === undefined) continue;
          const bit = dirBit(h.arriveDir);
          if ((poweredDir[targetIdx] & bit) === 0) {
            poweredDir[targetIdx] |= bit;
            changed = true;
          }
        }
      }
    }
  }
}

/** 收集本帧被有效动量推送触及的可见开关 */
function collectActiveSwitches(
  state: GameState,
  fwd: StaticForwardTable,
  chosen: readonly CandidateOrigin[],
  poweredDir: readonly number[],
  switchesByCell: ReadonlyMap<string, readonly Entity[]>,
): Entity[] {
  if (switchesByCell.size === 0) return [];
  const seen = new Set<string>();
  const active: Entity[] = [];
  for (let j = 0; j < chosen.length; j++) {
    const mask = poweredDir[j];
    if (mask === 0) continue;
    for (const d of ALL_DIRECTIONS) {
      if ((mask & dirBit(d)) === 0) continue;
      for (const h of fwd.at(chosen[j].cell, d)) {
        const list = switchesByCell.get(h.destKey);
        if (!list) continue;
        for (const sw of list) {
          if (!state.isMapCut(sw.mapId) && !seen.has(sw.id)) {
            seen.add(sw.id);
            active.push(sw);
          }
        }
      }
    }
  }
  return active;
}

/**
 * 枚举可通过单次 `cutClosedDoors` 变成 `state` 的前驱（恢复 1..maxCutEntities 个非父箱被切实体）
 */
function autonomousCutPredecessors(
  state: GameState,
  maxCutEntities: number,
  budget: ReverseBudget,
): GameState[] {
  if (maxCutEntities <= 0 || state.rules.dynamicTemplates.size === 0) return [];
  const openDoors = state.openDoors();
  const occupied = new Set<string>();
  for (const entity of state.statefulEntities().values()) {
    if (state.isMapCut(entity.mapId)) continue;
    if (isKey(entity) && state.isKeyLatched(entity.id)) continue;
    if (occupiesCell(entity)) occupied.add(cellKey(entityCell(entity)));
  }

  const closedDoorCells: Cell[] = [];
  for (const entity of state.rules.staticEntities.values()) {
    if (!isDoor(entity) || state.isMapCut(entity.mapId)) continue;
    if (openDoors.has(entity.id)) continue;
    const cell = entityCell(entity);
    if (!occupied.has(cellKey(cell))) closedDoorCells.push(cell);
  }
  if (closedDoorCells.length === 0) return [];

  const deadNonParabox: Entity[] = [];
  for (const [id, tpl] of state.rules.dynamicTemplates) {
    if (state.statefulEntities().has(id)) continue;
    if (isParabox(tpl)) continue;
    deadNonParabox.push(tpl);
  }
  if (deadNonParabox.length === 0) return [];

  const hasOrientedContainer = [...state.rules.dynamicTemplates.values()].some(
    (e) =>
      (isParabox(e) || isClone(e)) &&
      (e.orientation.rotation !== 0 || e.orientation.mirrored),
  );

  const targetHash = stateHash(state);
  const verified = new Map<string, GameState>();
  const limit = Math.min(
    maxCutEntities,
    deadNonParabox.length,
    closedDoorCells.length,
  );
  const usedDoors = new Set<number>();
  const placed: { entity: Entity; cell: Cell; orient: Orientation }[] = [];

  const testPlaced = () => {
    if (budget.checked >= budget.maxCandidates) {
      budget.truncated = true;
      return;
    }
    budget.checked++;
    const dynMap = new Map<string, Entity>(state.statefulEntities());
    for (const p of placed) {
      dynMap.set(p.entity.id, {
        ...p.entity,
        mapId: p.cell.mapId,
        position: p.cell.position,
        orientation: p.orient,
      });
    }
    const cand = GameState.fromParts(
      state.rules,
      dynMap,
      new Map(state.switchLatches()),
      state.cutMaps,
      false,
    );
    const next = stepAutonomousFrame(cand);
    if (!next || stateHash(next) !== targetHash) return;
    const ch = stateHash(cand);
    if (!verified.has(ch)) verified.set(ch, cand);
  };

  const pick = (startIdx: number, remaining: number) => {
    if (budget.truncated) return;
    if (remaining === 0) {
      testPlaced();
      return;
    }
    for (let i = startIdx; i <= deadNonParabox.length - remaining; i++) {
      const entity = deadNonParabox[i];
      const orients =
        entity.type === "player" && hasOrientedContainer
          ? ALL_ORIENTATIONS
          : [entity.orientation];
      for (let d = 0; d < closedDoorCells.length; d++) {
        if (usedDoors.has(d)) continue;
        usedDoors.add(d);
        for (const orient of orients) {
          if (budget.truncated) break;
          placed.push({ entity, cell: closedDoorCells[d], orient });
          pick(i + 1, remaining - 1);
          placed.pop();
        }
        usedDoors.delete(d);
      }
    }
  };

  for (let count = 1; count <= limit; count++) {
    pick(0, count);
  }

  return [...verified.values()];
}

/**
 * 枚举无玩家输入、仅由传送带驱动一步到达 `state` 的精确前驱
 */
function autonomousConveyorPredecessors(
  state: GameState,
  budget: ReverseBudget,
): GameState[] {
  const conveyors = visibleConveyors(state);
  if (conveyors.length === 0) return [];

  const rules = state.rules;
  const targetHash = stateHash(state);
  const dynList: Entity[] = [];
  for (const entity of state.statefulEntities().values()) {
    if (!state.isMapCut(entity.mapId)) dynList.push(entity);
  }
  if (dynList.length === 0) return [];

  const containers = visibleContainers(state);
  const fwd = new StaticForwardTable(state, containers);
  const conveyorExitMask = buildConveyorExitMask(state);

  // 沿全部可见传送带出口追踪定向射线（至多 dynList.length 跳），零误杀收敛候选边
  const rayEmitMask = new Map<string, number>();
  const rayDestReached = new Set<string>();
  const minDist = new Map<string, number>();
  const rayQueue: { cell: Cell; key: string; dir: Direction; dist: number }[] =
    [];
  const pushRay = (cell: Cell, dir: Direction, dist: number) => {
    const k = cellKey(cell);
    const dk = `${k}|${dir}`;
    const prev = minDist.get(dk);
    if (prev !== undefined && dist >= prev) return;
    minDist.set(dk, dist);
    rayQueue.push({ cell, key: k, dir, dist });
  };
  for (const cv of conveyors) {
    if (!isConveyor(cv)) continue;
    pushRay(entityCell(cv), cv.exit, 0);
  }
  for (let head = 0; head < rayQueue.length; head++) {
    const node = rayQueue[head];
    rayEmitMask.set(node.key, (rayEmitMask.get(node.key) ?? 0) | dirBit(node.dir));
    if (node.dist >= dynList.length) continue;
    for (const h of fwd.at(node.cell, node.dir)) {
      rayDestReached.add(h.destKey);
      if (node.dist + 1 < dynList.length) {
        pushRay(h.destCell, h.arriveDir, node.dist + 1);
      }
    }
  }

  const keyholeCellByKeyId = new Map<string, Cell>();
  for (const entity of rules.staticEntities.values()) {
    if (!isKeyhole(entity) || state.isMapCut(entity.mapId)) continue;
    keyholeCellByKeyId.set(entity.key, entityCell(entity));
  }

  const permanentStaticBlocks = new Set<string>();
  const switchesByCell = new Map<string, Entity[]>();
  for (const entity of rules.staticEntities.values()) {
    if (state.isMapCut(entity.mapId)) continue;
    const ck = cellKey(entityCell(entity));
    if (isSwitch(entity)) {
      const list = switchesByCell.get(ck);
      if (list) list.push(entity);
      else switchesByCell.set(ck, [entity]);
      permanentStaticBlocks.add(ck);
    } else if (occupiesCell(entity) && entity.type !== "door") {
      permanentStaticBlocks.add(ck);
    }
  }

  const candidatesByEntity: CandidateOrigin[][] = dynList.map((entity) => {
    const curCell = entityCell(entity);
    const curKey = cellKey(curCell);
    const isPlayer = entity.type === "player";
    const list: CandidateOrigin[] = [
      { cell: curCell, orientation: entity.orientation, moveDirMask: 0 },
    ];
    if (!rayDestReached.has(curKey)) return list;

    const seen = new Set<string>([
      isPlayer ? `${curKey}|${orientKey(entity.orientation)}` : curKey,
    ]);
    for (const origin of reverseStepOrigins(
      state,
      curCell,
      entity.orientation,
      isPlayer,
      containers,
      entity.id,
    )) {
      const ck = cellKey(origin.cell);
      if (permanentStaticBlocks.has(ck)) continue;
      const allowed = rayEmitMask.get(ck) ?? 0;
      if (allowed === 0) continue;
      const moveMask = moveDirMaskBetween(fwd, origin.cell, curKey, allowed);
      if (moveMask === 0) continue;
      const dedup = isPlayer ? `${ck}|${orientKey(origin.orientation)}` : ck;
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      list.push({ ...origin, moveDirMask: moveMask });
    }
    return list;
  });

  const isLatchedKeyAt = (entity: Entity, cell: Cell): boolean => {
    if (!isKey(entity)) return false;
    const kh = keyholeCellByKeyId.get(entity.id);
    return (
      kh !== undefined &&
      kh.mapId === cell.mapId &&
      sameCell(kh.position, cell.position)
    );
  };

  const chosen: CandidateOrigin[] = new Array(dynList.length);
  const chosenKeys: string[] = new Array(dynList.length);
  const chosenLatched: boolean[] = new Array(dynList.length);
  const cellOwner = new Map<string, number>();
  const verified = new Map<string, GameState>();

  const verifyAssignment = () => {
    const poweredDir = new Array<number>(dynList.length).fill(0);
    let anyPowered = false;
    for (let i = 0; i < dynList.length; i++) {
      if (chosenLatched[i]) continue;
      const cvMask = conveyorExitMask.get(chosenKeys[i]) ?? 0;
      if (cvMask !== 0) {
        poweredDir[i] = cvMask;
        anyPowered = true;
      }
    }
    if (!anyPowered) return;

    propagatePoweredDirs(fwd, chosen, cellOwner, poweredDir);

    for (let i = 0; i < dynList.length; i++) {
      const need = chosen[i].moveDirMask ?? 0;
      if (need !== 0 && (poweredDir[i] & need) === 0) return;
    }

    const activeSwitches = collectActiveSwitches(
      state,
      fwd,
      chosen,
      poweredDir,
      switchesByCell,
    );

    const dynMap = new Map<string, Entity>(state.statefulEntities());
    for (let i = 0; i < dynList.length; i++) {
      const entity = dynList[i];
      dynMap.set(entity.id, {
        ...entity,
        mapId: chosen[i].cell.mapId,
        position: chosen[i].cell.position,
        orientation: chosen[i].orientation,
      });
    }

    const switchCombos = 1 << activeSwitches.length;
    for (let mask = 0; mask < switchCombos; mask++) {
      if (budget.checked >= budget.maxCandidates) {
        budget.truncated = true;
        return;
      }
      budget.checked++;

      const latches = new Map<string, boolean>(state.switchLatches());
      for (let bit = 0; bit < activeSwitches.length; bit++) {
        if ((mask & (1 << bit)) === 0) continue;
        const sw = activeSwitches[bit];
        latches.set(sw.id, !(latches.get(sw.id) ?? false));
      }

      const cand = GameState.fromParts(
        rules,
        dynMap,
        latches,
        state.cutMaps,
        false,
      );
      const ch = stateHash(cand);
      if (ch === targetHash) continue;
      const next = stepAutonomousFrame(cand);
      if (!next || stateHash(next) !== targetHash) continue;
      if (!verified.has(ch)) verified.set(ch, cand);
    }
  };

  const dfs = (index: number) => {
    if (budget.truncated) return;
    if (index === dynList.length) {
      verifyAssignment();
      return;
    }
    const entity = dynList[index];
    for (const cand of candidatesByEntity[index]) {
      if (budget.truncated) return;
      const ck = cellKey(cand.cell);
      const latched = isLatchedKeyAt(entity, cand.cell);
      if (!latched && cellOwner.has(ck)) continue;
      if (!latched) cellOwner.set(ck, index);
      chosen[index] = cand;
      chosenKeys[index] = ck;
      chosenLatched[index] = latched;
      dfs(index + 1);
      if (!latched) cellOwner.delete(ck);
    }
  };

  dfs(0);
  return [...verified.values()];
}

/**
 * 给定第 0 帧后到达的中间状态 `afterFrame0`，反推第 0 帧输入 `direction` 的候选前驱，
 * 并用完整 `applyMovement(direction)` 精确验真最终状态等于 `(targetHash, targetLooped)`
 */
function searchFrame0Predecessors(
  afterFrame0: GameState,
  direction: Direction,
  targetHash: string,
  targetLooped: boolean,
  seenIntermediate: ReadonlySet<string>,
  useFrame0PreFilter: boolean,
  triedCand: Set<string>,
  verified: Map<string, GameState>,
  budget: ReverseBudget,
): void {
  const rules = afterFrame0.rules;
  const dynList: Entity[] = [];
  for (const entity of afterFrame0.statefulEntities().values()) {
    if (!afterFrame0.isMapCut(entity.mapId)) dynList.push(entity);
  }
  const containers = visibleContainers(afterFrame0);
  const fwd = new StaticForwardTable(afterFrame0, containers);
  const conveyorExitMask = buildConveyorExitMask(afterFrame0);

  const keyholeCellByKeyId = new Map<string, Cell>();
  for (const entity of rules.staticEntities.values()) {
    if (!isKeyhole(entity) || afterFrame0.isMapCut(entity.mapId)) continue;
    keyholeCellByKeyId.set(entity.key, entityCell(entity));
  }

  const permanentStaticBlocks = new Set<string>();
  const switchesByCell = new Map<string, Entity[]>();
  for (const entity of rules.staticEntities.values()) {
    if (afterFrame0.isMapCut(entity.mapId)) continue;
    const ck = cellKey(entityCell(entity));
    if (isSwitch(entity)) {
      const list = switchesByCell.get(ck);
      if (list) list.push(entity);
      else switchesByCell.set(ck, [entity]);
      permanentStaticBlocks.add(ck);
    } else if (occupiesCell(entity) && entity.type !== "door") {
      permanentStaticBlocks.add(ck);
    }
  }

  const isLatchedKeyAt = (entity: Entity, cell: Cell): boolean => {
    if (!isKey(entity)) return false;
    const kh = keyholeCellByKeyId.get(entity.id);
    return (
      kh !== undefined &&
      kh.mapId === cell.mapId &&
      sameCell(kh.position, cell.position)
    );
  };

  const possibleCell = new Map<string, Cell>();
  const cellEmitMask = new Map<string, number>();

  const candidatesByEntity: CandidateOrigin[][] = dynList.map((entity) => {
    const curCell = entityCell(entity);
    const curKey = cellKey(curCell);
    const isPlayer = entity.type === "player";
    const list: CandidateOrigin[] = [
      { cell: curCell, orientation: entity.orientation, moveDirMask: 0 },
    ];
    const seen = new Set<string>([
      isPlayer ? `${curKey}|${orientKey(entity.orientation)}` : curKey,
    ]);

    for (const origin of reverseStepOrigins(
      afterFrame0,
      curCell,
      entity.orientation,
      isPlayer,
      containers,
      entity.id,
    )) {
      const ck = cellKey(origin.cell);
      if (permanentStaticBlocks.has(ck)) continue;
      const moveMask = moveDirMaskBetween(fwd, origin.cell, curKey);
      if (moveMask === 0) continue;
      const dedup = isPlayer ? `${ck}|${orientKey(origin.orientation)}` : ck;
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      list.push({ ...origin, moveDirMask: moveMask });
    }

    for (const cand of list) {
      if (isLatchedKeyAt(entity, cand.cell)) continue;
      const ck = cellKey(cand.cell);
      possibleCell.set(ck, cand.cell);
      let emit = cellEmitMask.get(ck) ?? 0;
      if (isPlayer) {
        emit |= dirBit(applyOrientation(cand.orientation, direction));
      }
      emit |= conveyorExitMask.get(ck) ?? 0;
      if (emit !== 0) cellEmitMask.set(ck, emit);
    }
    return list;
  });

  // 预剪枝不动点：在全部候选格超集上传播玩家与传送带动量，剔除必无动力驱动的候选边
  const propQueue: { cell: Cell; dir: Direction }[] = [];
  for (const [ck, emit] of cellEmitMask) {
    const cell = possibleCell.get(ck);
    if (!cell) continue;
    for (const d of ALL_DIRECTIONS) {
      if ((emit & dirBit(d)) !== 0) propQueue.push({ cell, dir: d });
    }
  }
  for (let head = 0; head < propQueue.length; head++) {
    const { cell, dir } = propQueue[head];
    for (const h of fwd.at(cell, dir)) {
      if (!possibleCell.has(h.destKey)) continue;
      const bit = dirBit(h.arriveDir);
      const prev = cellEmitMask.get(h.destKey) ?? 0;
      if ((prev & bit) === 0) {
        cellEmitMask.set(h.destKey, prev | bit);
        propQueue.push({ cell: h.destCell, dir: h.arriveDir });
      }
    }
  }
  for (let i = 0; i < candidatesByEntity.length; i++) {
    candidatesByEntity[i] = candidatesByEntity[i].filter((cand) => {
      const need = cand.moveDirMask ?? 0;
      if (need === 0) return true;
      const emit = cellEmitMask.get(cellKey(cand.cell)) ?? 0;
      return (emit & need) !== 0;
    });
  }

  const chosen: CandidateOrigin[] = new Array(dynList.length);
  const chosenKeys: string[] = new Array(dynList.length);
  const chosenLatched: boolean[] = new Array(dynList.length);
  const cellOwner = new Map<string, number>();

  const verifyAssignment = () => {
    const poweredDir = new Array<number>(dynList.length).fill(0);
    for (let i = 0; i < dynList.length; i++) {
      if (chosenLatched[i]) continue;
      const entity = dynList[i];
      if (entity.type === "player") {
        poweredDir[i] |= dirBit(
          applyOrientation(chosen[i].orientation, direction),
        );
      }
      poweredDir[i] |= conveyorExitMask.get(chosenKeys[i]) ?? 0;
    }

    propagatePoweredDirs(fwd, chosen, cellOwner, poweredDir);

    for (let i = 0; i < dynList.length; i++) {
      const need = chosen[i].moveDirMask ?? 0;
      if (need !== 0 && (poweredDir[i] & need) === 0) return;
    }

    const activeSwitches = collectActiveSwitches(
      afterFrame0,
      fwd,
      chosen,
      poweredDir,
      switchesByCell,
    );

    const dynMap = new Map<string, Entity>(afterFrame0.statefulEntities());
    for (let i = 0; i < dynList.length; i++) {
      const entity = dynList[i];
      dynMap.set(entity.id, {
        ...entity,
        mapId: chosen[i].cell.mapId,
        position: chosen[i].cell.position,
        orientation: chosen[i].orientation,
      });
    }

    const switchCombos = 1 << activeSwitches.length;
    for (let mask = 0; mask < switchCombos; mask++) {
      const latches = new Map<string, boolean>(afterFrame0.switchLatches());
      for (let bit = 0; bit < activeSwitches.length; bit++) {
        if ((mask & (1 << bit)) === 0) continue;
        const sw = activeSwitches[bit];
        latches.set(sw.id, !(latches.get(sw.id) ?? false));
      }

      const candidate = GameState.fromParts(
        rules,
        dynMap,
        latches,
        afterFrame0.cutMaps,
        false,
      );
      const candHash = stateHash(candidate);
      if (triedCand.has(candHash)) continue;
      triedCand.add(candHash);

      if (budget.checked >= budget.maxCandidates) {
        budget.truncated = true;
        return;
      }
      budget.checked++;

      if (useFrame0PreFilter) {
        const frame0 = stepPlayerFrame(candidate, direction);
        if (!frame0 || !seenIntermediate.has(stateHash(frame0))) continue;
      }

      const turn: MovementResult = candidate.applyMovement(direction);
      if (turn.states.length === 0) continue;
      const finalState = turn.states[turn.states.length - 1];
      if (hasRealCycle(turn) !== targetLooped) continue;
      if (stateHash(finalState) !== targetHash) continue;

      if (!verified.has(candHash)) {
        verified.set(candHash, candidate);
      }
    }
  };

  const dfs = (index: number) => {
    if (budget.truncated) return;
    if (index === dynList.length) {
      verifyAssignment();
      return;
    }
    const entity = dynList[index];
    for (const cand of candidatesByEntity[index]) {
      if (budget.truncated) return;
      const ck = cellKey(cand.cell);
      const latched = isLatchedKeyAt(entity, cand.cell);
      if (!latched && cellOwner.has(ck)) continue;
      if (!latched) cellOwner.set(ck, index);
      chosen[index] = cand;
      chosenKeys[index] = ck;
      chosenLatched[index] = latched;
      dfs(index + 1);
      if (!latched) cellOwner.delete(ck);
    }
  };

  dfs(0);
}

/**
 * 求状态 `state` 在玩家输入 `direction` 下的精确前驱集合
 * @description
 * 支持非 `map-cut` 的全部转移，包括单帧步进、单/多实体关门切割恢复（`entity-cut`）、
 * 多帧传送带连动与真循环（`loop`）入口反推；所有结果均经正向 `applyMovement` 精确验真。
 * @param state - 目标终态
 * @param direction - 玩家输入方向
 * @param options - 反图查询选项
 * @returns 去重后的精确前驱列表与截断标记
 */
export function predecessors(
  state: GameState,
  direction: Direction,
  options: ReverseOptions = {},
): PredecessorResult {
  const budget: ReverseBudget = {
    checked: 0,
    maxCandidates: options.maxCandidates ?? 100000,
    truncated: false,
  };
  const includeEntityCut = options.includeEntityCut ?? true;
  const maxCutEntities = options.maxCutEntities ?? 2;
  const maxConveyorFrames = options.maxConveyorFrames ?? 32;
  const maxIntermediateStates = 2048;

  const targetHash = stateHash(state);
  const targetLooped = state.looped;

  // 第一阶段：从目标态反向做自主帧闭包（关门切割恢复与传送带单步逆推）
  const baseFrame = GameState.fromParts(
    state.rules,
    new Map(state.statefulEntities()),
    new Map(state.switchLatches()),
    state.cutMaps,
    false,
  );
  const intermediate: { state: GameState; depth: number }[] = [
    { state: baseFrame, depth: 0 },
  ];
  const seenIntermediate = new Set<string>([stateHash(baseFrame)]);

  const hasConveyors = visibleConveyors(baseFrame).length > 0;
  const maxAutoDepth = Math.max(
    hasConveyors ? maxConveyorFrames : 0,
    includeEntityCut ? 2 : 0,
  );

  for (
    let head = 0;
    head < intermediate.length && !budget.truncated;
    head++
  ) {
    const { state: cur, depth } = intermediate[head];
    if (depth >= maxAutoDepth) continue;

    if (includeEntityCut) {
      for (const prev of autonomousCutPredecessors(cur, maxCutEntities, budget)) {
        const h = stateHash(prev);
        if (!seenIntermediate.has(h)) {
          if (intermediate.length >= maxIntermediateStates) {
            budget.truncated = true;
            break;
          }
          seenIntermediate.add(h);
          intermediate.push({ state: prev, depth: depth + 1 });
        }
      }
    }

    if (hasConveyors && depth < maxConveyorFrames && !budget.truncated) {
      for (const prev of autonomousConveyorPredecessors(cur, budget)) {
        const h = stateHash(prev);
        if (!seenIntermediate.has(h)) {
          if (intermediate.length >= maxIntermediateStates) {
            budget.truncated = true;
            break;
          }
          seenIntermediate.add(h);
          intermediate.push({ state: prev, depth: depth + 1 });
        }
      }
    }
  }

  // 第二阶段：对每个自主闭包中间态反推第 0 帧玩家输入，并用完整回合验真
  const verified = new Map<string, GameState>();
  const triedCand = new Set<string>();
  const useFrame0PreFilter = intermediate.length > 1 || targetLooped;
  for (const { state: afterFrame0 } of intermediate) {
    if (budget.truncated) break;
    searchFrame0Predecessors(
      afterFrame0,
      direction,
      targetHash,
      targetLooped,
      seenIntermediate,
      useFrame0PreFilter,
      triedCand,
      verified,
      budget,
    );
  }

  // 第三阶段：兼容极少数开局即停在关门格的合成态（第 0 帧移动前先发生关门切割）
  if (includeEntityCut && !budget.truncated) {
    const snapshot = [...verified.values()];
    for (const pred of snapshot) {
      if (budget.truncated) break;
      for (const preCut of autonomousCutPredecessors(
        pred,
        maxCutEntities,
        budget,
      )) {
        const turn = preCut.applyMovement(direction);
        if (turn.states.length === 0) continue;
        const finalState = turn.states[turn.states.length - 1];
        if (hasRealCycle(turn) !== targetLooped) continue;
        if (stateHash(finalState) !== targetHash) continue;
        const h = stateHash(preCut);
        if (!verified.has(h)) verified.set(h, preCut);
      }
    }
  }

  return {
    predecessors: [...verified.values()],
    truncated: budget.truncated,
  };
}

/**
 * 求状态 `state` 在全部四个输入方向下的精确前驱边
 * @param state - 目标终态
 * @param options - 反图查询选项
 * @returns 按 N/E/S/W 汇总的精确前驱边列表
 */
export function allPredecessors(
  state: GameState,
  options: ReverseOptions = {},
): ReverseEdge[] {
  const edges: ReverseEdge[] = [];
  for (const direction of ALL_DIRECTIONS) {
    const { predecessors: preds } = predecessors(state, direction, options);
    for (const prev of preds) {
      edges.push({ direction, state: prev });
    }
  }
  return edges;
}
