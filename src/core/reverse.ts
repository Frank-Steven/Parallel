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
  isKey,
  isKeyhole,
  isParabox,
  isSwitch,
  occupiesCell,
} from "./entity";
import type { Entity } from "./entity";
import {
  enterOrientation,
  exitOrientation,
  exitStep,
  oracleSpawn,
  stepPortal,
} from "./parabox";
import { isParaboxLike } from "./queries";
import { GameState } from "./state";
import type { MovementResult } from "./state";
import { hasRealCycle, stateHash } from "./turn";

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
  const seen = new Set<string>();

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
    seen.add(id);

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
}

interface DirectStepOrigin {
  readonly from: Cell;
  /** 实体在 `from` 处的实际移动方向 */
  readonly moveDir: Direction;
  /** 落到目标格时的到达方向（经传送门时为出口法线，否则等于 `moveDir`） */
  readonly arriveDir: Direction;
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

  // 真父箱列表（只有真 parabox 能作为地图出口的父箱）
  const trueParents: Entity[] = containers.filter(isParabox);
  const parentByCellKey = new Map<string, Entity[]>();
  for (const parent of trueParents) {
    const k = cellKey(entityCell(parent));
    const list = parentByCellKey.get(k);
    if (list) list.push(parent);
    else parentByCellKey.set(k, [parent]);
  }

  // 递归展开离开父箱（含嵌套越界连续离开）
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
      // 嵌套越界：如果边缘格上停着另一个静止父箱，实体可能从其内部连出两层
      const nestedParents = parentByCellKey.get(cellKey(edgeCell));
      if (nestedParents) {
        for (const innerParent of nestedParents) {
          traceBoundaryExits(innerParent, outwardDir, prevOrient);
        }
      }
    }
  };

  // 1. 直接平地 / 传送门到达
  for (const direct of directPredecessorsOf(state, targetCell)) {
    addOrigin(direct.from, targetOrient);
  }

  // 2. 经静止容器链（进箱 / 出箱 / 连锁进出 / 跨门进出 / 神谕）到达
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

    // 2a. Oracle 落点（epsilon / infinity）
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
          // epsilon：沿任意静止容器入口触发循环落入神谕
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

    // 2b. 从某容器外侧进入，落在当前格（当前格必须是目标图某条边的中心格）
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

        // (i) 直接平地或传送门迈入 boxCell
        for (const direct of directPredecessorsOf(state, boxCell)) {
          if (direct.arriveDir === outerMoveDir) {
            addOrigin(direct.from, prevOrient);
          }
        }
        // (ii) 连锁进/出容器后恰好落在 boxCell 上并继续进入 box
        enqueue(boxCell, prevOrient, outerMoveDir);
      }
    }

    // 2c. 从某个真父箱内部离开，落在 cur.cell（直接相邻或出箱直穿传送门）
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

function hasVisibleConveyorAt(state: GameState, cell: Cell): boolean {
  if (state.isMapCut(cell.mapId)) return false;
  for (const entity of state.rules.staticEntities.values()) {
    if (!isConveyor(entity)) continue;
    if (
      entity.mapId === cell.mapId &&
      sameCell(entity.position, cell.position)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 求状态 `state` 在玩家输入 `direction` 下的精确前驱集合
 * @description 覆盖非切割、单帧态，采用静止闸门完备候选超集加正向 `applyMovement` 验真，保证返回前驱的精确率与非切割单帧召回率均为 100%。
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
  const maxCandidates = options.maxCandidates ?? 100000;
  const targetHash = stateHash(state);
  const rules = state.rules;

  // 收集当前可见的动态实体（顺序固定）
  const dynList: Entity[] = [];
  for (const entity of state.statefulEntities().values()) {
    if (state.isMapCut(entity.mapId)) continue;
    dynList.push(entity);
  }
  const containers = visibleContainers(state);

  // 钥匙 → 对应钥匙孔位置（用于允许锁存钥匙与其他占格实体同格）
  const keyholeCellByKeyId = new Map<string, Cell>();
  for (const entity of rules.staticEntities.values()) {
    if (!isKeyhole(entity) || state.isMapCut(entity.mapId)) continue;
    keyholeCellByKeyId.set(entity.key, entityCell(entity));
  }

  // 静态占格实体格集合（仅 switch / lamp 永远占格；door 开合动态不在此拦截）
  const permanentStaticBlocks = new Set<string>();
  const visibleSwitches: Entity[] = [];
  for (const entity of rules.staticEntities.values()) {
    if (state.isMapCut(entity.mapId)) continue;
    if (isSwitch(entity)) {
      visibleSwitches.push(entity);
      permanentStaticBlocks.add(cellKey(entityCell(entity)));
    } else if (occupiesCell(entity) && entity.type !== "door") {
      permanentStaticBlocks.add(cellKey(entityCell(entity)));
    }
  }

  // 预计算每个可见开关的 1 步反向可达格（用于判断哪些开关可能在本回合被挤压翻转）
  const switchReach = visibleSwitches.map((sw) => {
    const origins = reverseStepOrigins(
      state,
      entityCell(sw),
      { rotation: 0, mirrored: false },
      false,
      containers,
    );
    const set = new Set<string>();
    for (const o of origins) set.add(cellKey(o.cell));
    return set;
  });

  // 缓存 cellKey → 1 步反向可达格（用于移动箱子的推手存在性剪枝）
  const reachCache = new Map<string, Set<string>>();
  const reachSetOf = (cell: Cell): Set<string> => {
    const k = cellKey(cell);
    let set = reachCache.get(k);
    if (!set) {
      set = new Set<string>();
      for (const o of reverseStepOrigins(
        state,
        cell,
        { rotation: 0, mirrored: false },
        false,
        containers,
      )) {
        set.add(cellKey(o.cell));
      }
      reachCache.set(k, set);
    }
    return set;
  };

  // 为每个动态实体构建候选 `(cell, orientation)` 列表（原地排第一）
  const candidatesByEntity: CandidateOrigin[][] = dynList.map((entity) => {
    const curCell = entityCell(entity);
    const isPlayer = entity.type === "player";
    const list: CandidateOrigin[] = [
      { cell: curCell, orientation: entity.orientation },
    ];
    const seen = new Set<string>([
      isPlayer
        ? `${cellKey(curCell)}|${orientKey(entity.orientation)}`
        : cellKey(curCell),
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
      const dedup = isPlayer
        ? `${ck}|${orientKey(origin.orientation)}`
        : ck;
      if (seen.has(dedup)) continue;
      seen.add(dedup);
      list.push(origin);
    }
    return list;
  });

  const chosen: CandidateOrigin[] = new Array(dynList.length);
  const occupiedDynamic = new Set<string>();
  const verified = new Map<string, GameState>();
  let checkedCandidates = 0;
  let truncated = false;

  const isLatchedKeyAt = (entity: Entity, cell: Cell): boolean => {
    if (!isKey(entity)) return false;
    const kh = keyholeCellByKeyId.get(entity.id);
    return (
      kh !== undefined &&
      kh.mapId === cell.mapId &&
      sameCell(kh.position, cell.position)
    );
  };

  const verifyAssignment = () => {
    // 强剪枝：所有发生位移、且起点不在传送带上的非玩家实体，起点后方必有另一动态实体充当推手
    const dynCellKeys = new Set<string>();
    for (let i = 0; i < dynList.length; i++) {
      dynCellKeys.add(cellKey(chosen[i].cell));
    }
    for (let i = 0; i < dynList.length; i++) {
      const entity = dynList[i];
      if (entity.type === "player") continue;
      const orig = chosen[i].cell;
      if (
        orig.mapId === entity.mapId &&
        sameCell(orig.position, entity.position)
      ) {
        continue;
      }
      if (hasVisibleConveyorAt(state, orig)) continue;

      const reach = reachSetOf(orig);
      let supported = false;
      for (let j = 0; j < dynList.length; j++) {
        if (j === i) continue;
        if (reach.has(cellKey(chosen[j].cell))) {
          supported = true;
          break;
        }
      }
      if (!supported) return;
    }

    // 找出本组合下可能被挤压的开关（只有附近存在动态实体的开关才需要枚举翻转）
    const activeSwitchIndices: number[] = [];
    for (let s = 0; s < visibleSwitches.length; s++) {
      const reach = switchReach[s];
      for (const ck of dynCellKeys) {
        if (reach.has(ck)) {
          activeSwitchIndices.push(s);
          break;
        }
      }
    }

    // 构造基础动态实体映射（保留被切图中的实体不变）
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

    const switchCombos = 1 << activeSwitchIndices.length;
    for (let mask = 0; mask < switchCombos; mask++) {
      if (checkedCandidates >= maxCandidates) {
        truncated = true;
        return;
      }
      checkedCandidates++;

      const latches = new Map<string, boolean>(state.switchLatches());
      for (let bit = 0; bit < activeSwitchIndices.length; bit++) {
        if ((mask & (1 << bit)) === 0) continue;
        const sw = visibleSwitches[activeSwitchIndices[bit]];
        latches.set(sw.id, !(latches.get(sw.id) ?? false));
      }

      const candidate = GameState.fromParts(
        rules,
        dynMap,
        latches,
        state.cutMaps,
        false,
      );
      const turn: MovementResult = candidate.applyMovement(direction);
      if (turn.states.length === 0) continue;
      const finalState = turn.states[turn.states.length - 1];
      if (hasRealCycle(turn) !== state.looped) continue;
      if (stateHash(finalState) !== targetHash) continue;

      const candHash = stateHash(candidate);
      if (!verified.has(candHash)) {
        verified.set(candHash, candidate);
      }
    }
  };

  const dfs = (index: number) => {
    if (truncated) return;
    if (index === dynList.length) {
      verifyAssignment();
      return;
    }
    const entity = dynList[index];
    const list = candidatesByEntity[index];
    for (const cand of list) {
      if (truncated) return;
      const ck = cellKey(cand.cell);
      const blocks = !isLatchedKeyAt(entity, cand.cell);
      if (blocks && occupiedDynamic.has(ck)) continue;
      if (blocks) occupiedDynamic.add(ck);
      chosen[index] = cand;
      dfs(index + 1);
      if (blocks) occupiedDynamic.delete(ck);
    }
  };

  dfs(0);

  return {
    predecessors: [...verified.values()],
    truncated,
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
