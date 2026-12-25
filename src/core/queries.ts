import { entityCell, isBlockedByTerrain, isBoundaryCell } from "./cell";
import type { Cell } from "./cell";
import { Direction, opposite, sameCell } from "./direction";
import type { Orientation, Vec2 } from "./direction";
import {
  enterDirection,
  enterOrientation,
  entryLanding,
  exitOrientation,
  exitStep,
  oracleSpawn,
  stepPortal,
} from "./parabox";
import {
  isClone,
  isConveyor,
  isDoor,
  isKey,
  isMovableEntity,
  isParabox,
  occupiesCell,
} from "./entity";
import type { Entity } from "./entity";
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

/** 从一格朝某方向迈出一步的统一结果（含传送门折叠、传送带入口与地形阻挡） */
export interface EdgeStep {
  cell: Cell;
  direction: Direction;
  viaPortal: boolean;
  conveyor: ConveyorEntry;
  blocked: boolean;
}

/**
 * 从 `from` 朝 `direction` 迈出一步的统一空间原语
 * @description 先经传送门折叠，再检查传送带出口阻挡与地形阻挡。
 */
export function stepEdge(
  state: GameState,
  from: Cell,
  direction: Direction,
): EdgeStep {
  const stepped = stepPortal(state.rules, from, direction);
  const conveyor = conveyorEntry(state, stepped.cell, stepped.direction);
  const blocked = conveyor === "blocked" || blocksTerrain(state, stepped.cell);
  return {
    cell: stepped.cell,
    direction: stepped.direction,
    viaPortal: stepped.viaPortal,
    conveyor,
    blocked,
  };
}

/**
 * 跨打开容器的统一空间步进结果
 * @description 将平地、传送门、进入/离开已打开容器（含嵌套越界、边界续出与 Oracle）统一为同一原语。
 */
export interface UnifiedStep {
  cell: Cell;
  direction: Direction;
  viaParabox: boolean;
  /** 本步最后一段是否经传送门折叠（落传送带不降级为 insert） */
  viaPortal: boolean;
  /** 本步过程中是否经过至少一次传送门（使基色降为 passive） */
  passedPortal: boolean;
  conveyor: ConveyorEntry;
  /** 仅对 player 有效：经由旋转/镜像容器变换后的新朝向 */
  orientation?: Orientation;
  blocked: boolean;
  /** 若在地图边界或嵌套越界中受阻于尚未打开的父箱（且该父箱出口非静态封死/非自落） */
  blockedByParent?: Entity;
  /** 若离开落点落在父图空边界格且外层父箱尚未打开（非静态封死/非自落） */
  touchedBoundaryParent?: Entity;
}

function sameFullCell(a: Cell, b: Cell): boolean {
  return a.mapId === b.mapId && sameCell(a.position, b.position);
}

/** 检查从 `moveDir` 进入容器 `box` 是否静态可行（非墙、非传送带出口、非原地自落） */
export function canStaticEnter(
  state: GameState,
  box: Entity,
  moveDir: Direction,
  origin: Cell,
): boolean {
  const landing = entryLanding(state.rules, state.cutMaps, box, moveDir);
  if (!landing) return false;
  const innerDir = enterDirection(box, moveDir);
  if (conveyorEntry(state, landing, innerDir) === "blocked") return false;
  if (sameFullCell(landing, origin)) return false;
  return true;
}

/** 检查 `entity` 经父箱 `parent` 沿 `outwardDir` 离开是否静态可行（非墙/非传送带出口/非自落/非无父箱越界） */
export function canStaticExit(
  state: GameState,
  entity: Entity,
  parent: Entity,
  outwardDir: Direction,
  origin: Cell,
  fromMapId: string = entity.mapId,
): boolean {
  if (parent.id === entity.id) return false;
  const exit = exitStep(state.rules, state.cutMaps, parent, outwardDir);
  if (exit.kind === "blocked") return false;
  if (exit.kind === "out-of-bounds") {
    if (parent.mapId === fromMapId) {
      const oracleId = state.rules.oracleOf(fromMapId, "infinity");
      if (!oracleId) return false;
      const spawn: Cell = {
        mapId: oracleId,
        position: oracleSpawn("infinity", outwardDir),
      };
      if (
        blocksTerrain(state, spawn) ||
        conveyorEntry(state, spawn, outwardDir) === "blocked"
      ) {
        return false;
      }
      return !sameFullCell(spawn, origin);
    }
    const outerParentId = state.rules.parentOfMap(exit.mapId);
    if (outerParentId === undefined || outerParentId === entity.id) {
      return false;
    }
    const outerParent = state.entities.get(outerParentId);
    return outerParent !== undefined && isParaboxLike(state, outerParent);
  }
  if (conveyorEntry(state, exit.landing, exit.landingDirection) === "blocked") {
    return false;
  }
  if (parent.mapId === fromMapId && sameFullCell(exit.landing, origin)) {
    return false;
  }
  return true;
}

function resolveOracleLanding(
  state: GameState,
  origin: Cell,
  sourceMap: string,
  kind: "epsilon" | "infinity",
  moveDir: Direction,
  isPlayer: boolean,
  orientation: Orientation,
  passedPortal: boolean,
): UnifiedStep {
  const blocked: UnifiedStep = {
    cell: origin,
    direction: moveDir,
    viaParabox: true,
    viaPortal: false,
    passedPortal,
    conveyor: undefined,
    blocked: true,
  };
  const oracleId = state.rules.oracleOf(sourceMap, kind);
  if (!oracleId) return blocked;
  const spawn: Cell = {
    mapId: oracleId,
    position: oracleSpawn(kind, moveDir),
  };
  const conv = conveyorEntry(state, spawn, moveDir);
  if (blocksTerrain(state, spawn) || conv === "blocked") return blocked;
  if (sameFullCell(spawn, origin)) return blocked;
  return {
    cell: spawn,
    direction: moveDir,
    viaParabox: true,
    viaPortal: false,
    passedPortal,
    conveyor: conv,
    orientation: isPlayer ? orientation : undefined,
    blocked: false,
  };
}

/**
 * 在已知 `openContainers` 集合下的统一单步空间转移原语
 * @description
 * - 传送门优先折叠，不误触发边界离开；
 * - 命中 `openContainers` 中的容器或处于已打开父箱的边界时，沿容器链连续解析进/出、嵌套越界、边界续出与 Oracle；
 * - 原地自落（`viaParabox && landing === origin`）一律判 `blocked`，避免假腾空与原地改朝向。
 */
export function stepUnified(
  state: GameState,
  entity: Entity,
  from: Cell,
  direction: Direction,
  orientation: Orientation,
  openContainers: ReadonlySet<Entity>,
  doors: ReadonlySet<string>,
): UnifiedStep {
  const isPlayer = entity.type === "player";
  const blockedResult = (
    extra?: Pick<UnifiedStep, "blockedByParent">,
  ): UnifiedStep => ({
    cell: from,
    direction,
    viaParabox: false,
    viaPortal: false,
    passedPortal: false,
    conveyor: undefined,
    blocked: true,
    ...extra,
  });

  const openContainerAt = (cell: Cell): Entity | undefined =>
    getEntityAt(state, cell).find((e) => openContainers.has(e));

  const portal = stepPortal(state.rules, from, direction);

  let action: "enter" | "exit" | undefined;
  let landing: Cell | undefined;
  let curDirection = direction;
  let landingDirection = direction;
  let curOrientation = orientation;
  let curViaPortal = false;
  let passedPortal = false;
  let allowBoundaryContinue = false;
  let targetId = "";
  const oobVisited = new Set<string>();
  let pendingExitOobMap: string | undefined;

  if (portal.viaPortal) {
    const conv = conveyorEntry(state, portal.cell, portal.direction);
    if (conv === "blocked" || blocksTerrain(state, portal.cell)) {
      return blockedResult();
    }
    const box = openContainerAt(portal.cell);
    if (!box) {
      return {
        cell: portal.cell,
        direction: portal.direction,
        viaParabox: false,
        viaPortal: true,
        passedPortal: true,
        conveyor: conv,
        orientation: isPlayer ? orientation : undefined,
        blocked: false,
      };
    }
    const innerDir = enterDirection(box, portal.direction);
    const nextLanding = entryLanding(
      state.rules,
      state.cutMaps,
      box,
      portal.direction,
    );
    if (!nextLanding || conveyorEntry(state, nextLanding, innerDir) === "blocked") {
      return blockedResult();
    }
    action = "enter";
    landing = nextLanding;
    curDirection = innerDir;
    landingDirection = innerDir;
    if (isPlayer) curOrientation = enterOrientation(curOrientation, box);
    curViaPortal = false;
    passedPortal = true;
    allowBoundaryContinue = false;
    targetId = box.id;
  } else {
    const map = state.rules.maps.get(from.mapId);
    if (map && isBoundaryCell(map, from.position, direction)) {
      const parent = containerParent(state, entity);
      if (!parent || parent.id === entity.id) return blockedResult();
      if (!openContainers.has(parent)) {
        return canStaticExit(state, entity, parent, direction, from, from.mapId)
          ? blockedResult({ blockedByParent: parent })
          : blockedResult();
      }
      if (isPlayer) curOrientation = exitOrientation(curOrientation, parent);
      const exit = exitStep(state.rules, state.cutMaps, parent, direction);
      if (exit.kind === "blocked") return blockedResult();
      if (exit.kind === "out-of-bounds") {
        if (parent.mapId === from.mapId) {
          return resolveOracleLanding(
            state,
            from,
            from.mapId,
            "infinity",
            direction,
            isPlayer,
            curOrientation,
            false,
          );
        }
        oobVisited.add(`${from.mapId}:${direction}`);
        action = "exit";
        pendingExitOobMap = exit.mapId;
        landingDirection = exit.direction;
        targetId = parent.id;
      } else {
        if (
          conveyorEntry(state, exit.landing, exit.landingDirection) === "blocked"
        ) {
          return blockedResult();
        }
        action = "exit";
        landing = exit.landing;
        curDirection = exit.viaPortal ? exit.landingDirection : direction;
        landingDirection = exit.landingDirection;
        curViaPortal = exit.viaPortal;
        if (exit.viaPortal) passedPortal = true;
        allowBoundaryContinue = !exit.viaPortal && parent.mapId !== from.mapId;
        targetId = parent.id;
      }
    } else {
      const conv = conveyorEntry(state, portal.cell, direction);
      if (conv === "blocked" || blocksTerrain(state, portal.cell)) {
        return blockedResult();
      }
      const box = openContainerAt(portal.cell);
      if (!box) {
        return {
          cell: portal.cell,
          direction,
          viaParabox: false,
          viaPortal: false,
          passedPortal: false,
          conveyor: conv,
          orientation: isPlayer ? orientation : undefined,
          blocked: false,
        };
      }
      const innerDir = enterDirection(box, direction);
      const nextLanding = entryLanding(
        state.rules,
        state.cutMaps,
        box,
        direction,
      );
      if (!nextLanding || conveyorEntry(state, nextLanding, innerDir) === "blocked") {
        return blockedResult();
      }
      action = "enter";
      landing = nextLanding;
      curDirection = innerDir;
      landingDirection = innerDir;
      if (isPlayer) curOrientation = enterOrientation(curOrientation, box);
      curViaPortal = false;
      allowBoundaryContinue = false;
      targetId = box.id;
    }
  }

  /** 沿外层已打开父箱链离开 `fromMapId` */
  const advanceOutOfMap = (
    fromMapId: string,
    outwardDir: Direction,
  ):
    | { kind: "landing" }
    | { kind: "blocked" }
    | { kind: "need-parent"; parent: Entity }
    | { kind: "infinity"; sourceMap: string; direction: Direction } => {
    let mapId = fromMapId;
    let outward = outwardDir;
    while (true) {
      const parentId = state.rules.parentOfMap(mapId);
      if (parentId === undefined) return { kind: "blocked" };
      const parent = state.entities.get(parentId);
      if (!parent || !isParaboxLike(state, parent) || parent.id === entity.id) {
        return { kind: "blocked" };
      }
      if (!openContainers.has(parent)) {
        return canStaticExit(state, entity, parent, outward, from, mapId)
          ? { kind: "need-parent", parent }
          : { kind: "blocked" };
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
        if (isPlayer) curOrientation = exitOrientation(curOrientation, parent);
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
      if (isPlayer) curOrientation = exitOrientation(curOrientation, parent);
      curViaPortal = exit.viaPortal;
      if (exit.viaPortal) passedPortal = true;
      curDirection = exit.viaPortal ? exit.landingDirection : outward;
      landing = exit.landing;
      landingDirection = exit.landingDirection;
      allowBoundaryContinue = !exit.viaPortal && parent.mapId !== mapId;
      targetId = parent.id;
      return { kind: "landing" };
    }
  };

  if (pendingExitOobMap !== undefined) {
    const stepped = advanceOutOfMap(pendingExitOobMap, landingDirection);
    if (stepped.kind === "blocked") return blockedResult();
    if (stepped.kind === "need-parent") {
      return blockedResult({ blockedByParent: stepped.parent });
    }
    if (stepped.kind === "infinity") {
      return resolveOracleLanding(
        state,
        from,
        stepped.sourceMap,
        "infinity",
        stepped.direction,
        isPlayer,
        curOrientation,
        passedPortal,
      );
    }
  }

  const visited = new Set<string>();
  let touchedBoundaryParent: Entity | undefined;

  while (landing && action) {
    const moveDir = action === "enter" ? curDirection : landingDirection;
    const visitKey = `${action};${landing.mapId};${landing.position.x},${landing.position.y};${moveDir};${curOrientation.rotation}${curOrientation.mirrored ? "m" : ""};${targetId}`;
    if (visited.has(visitKey)) {
      return resolveOracleLanding(
        state,
        from,
        landing.mapId,
        action === "enter" ? "epsilon" : "infinity",
        moveDir,
        isPlayer,
        curOrientation,
        passedPortal,
      );
    }
    visited.add(visitKey);

    if (action === "exit" && allowBoundaryContinue) {
      const landingMap = state.rules.maps.get(landing.mapId);
      if (
        landingMap &&
        isBoundaryCell(landingMap, landing.position, landingDirection) &&
        blockingAt(state, doors, landing).every((e) => e === entity)
      ) {
        const outerParentId = state.rules.parentOfMap(landing.mapId);
        const outerParent =
          outerParentId !== undefined
            ? state.entities.get(outerParentId)
            : undefined;
        if (outerParent && isParaboxLike(state, outerParent)) {
          if (outerParent.id === entity.id) {
            return blockedResult();
          }
          if (openContainers.has(outerParent)) {
            const stepped = advanceOutOfMap(landing.mapId, landingDirection);
            if (stepped.kind === "blocked") return blockedResult();
            if (stepped.kind === "need-parent") {
              return blockedResult({ blockedByParent: stepped.parent });
            }
            if (stepped.kind === "infinity") {
              return resolveOracleLanding(
                state,
                from,
                stepped.sourceMap,
                "infinity",
                stepped.direction,
                isPlayer,
                curOrientation,
                passedPortal,
              );
            }
            continue;
          }
          if (
            canStaticExit(
              state,
              entity,
              outerParent,
              landingDirection,
              from,
              landing.mapId,
            )
          ) {
            touchedBoundaryParent = outerParent;
          }
        }
      }
    }

    const nextBox = openContainerAt(landing);
    if (nextBox) {
      const innerDir = enterDirection(nextBox, moveDir);
      if (isPlayer) curOrientation = enterOrientation(curOrientation, nextBox);
      const nextLanding = entryLanding(
        state.rules,
        state.cutMaps,
        nextBox,
        moveDir,
      );
      if (
        !nextLanding ||
        conveyorEntry(state, nextLanding, innerDir) === "blocked"
      ) {
        return blockedResult();
      }
      curDirection = innerDir;
      landingDirection = innerDir;
      landing = nextLanding;
      action = "enter";
      allowBoundaryContinue = false;
      curViaPortal = false;
      targetId = nextBox.id;
      touchedBoundaryParent = undefined;
      continue;
    }

    // 原地自落严格判为受阻：不允许穿容器落回自己原格
    if (sameFullCell(landing, from)) {
      return blockedResult();
    }

    const conv = conveyorEntry(state, landing, moveDir);
    if (conv === "blocked") return blockedResult();
    return {
      cell: landing,
      direction: moveDir,
      viaParabox: true,
      viaPortal: curViaPortal,
      passedPortal,
      conveyor: conv,
      orientation: isPlayer ? curOrientation : undefined,
      blocked: false,
      touchedBoundaryParent,
    };
  }

  return blockedResult();
}

/**
 * 返回落在 `cell` 上的所有实体
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 该格上的静态与动态实体
 */
export function getEntityAt(state: GameState, cell: Cell): Entity[] {
  return [...state.entities.values()].filter(
    (entity) =>
      entity.mapId === cell.mapId && sameCell(entity.position, cell.position),
  );
}

/**
 * 返回 `cell` 上的传送带
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 传送带实体，没有则为 `undefined`
 */
export function conveyorAt(state: GameState, cell: Cell) {
  return getEntityAt(state, cell).find(isConveyor);
}

/**
 * 实体当前是否可以移动或接收动量
 * @description 锁存钥匙在规则层视为不存在，返回 `false`。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 是否可移动
 */
export function canMove(state: GameState, entity: Entity): boolean {
  return (
    isMovableEntity(entity) && !(isKey(entity) && state.isKeyLatched(entity.id))
  );
}

/**
 * 实体是否接收被传递的动量
 * @description 站在传送带上的实体由传送带单独供能，不接收接触链传来的动量。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 不在传送带上时为 `true`
 */
export function acceptsMomentum(state: GameState, entity: Entity): boolean {
  return !getEntityAt(state, entityCell(entity)).some(isConveyor);
}

/**
 * 实体当前是否阻挡落点
 * @description 锁存钥匙没有碰撞箱；门的开合是动态的，由调用方另行判断。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 是否占格
 */
export function blocksCell(state: GameState, entity: Entity): boolean {
  if (isKey(entity) && state.isKeyLatched(entity.id)) return false;
  return occupiesCell(entity);
}

/**
 * 克隆是否仍然是活跃容器
 * @description 父箱不存在（被切/被移除）时，克隆退化为普通箱子。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 克隆且父箱存在时为 `true`
 */
export function isActiveClone(state: GameState, entity: Entity): boolean {
  if (!isClone(entity)) return false;
  const parent = state.entities.get(entity.of);
  return parent !== undefined && isParabox(parent);
}

/**
 * 实体是否按 parabox 规则工作
 * @description 真 parabox 恒为 `true`；克隆在父箱存在时为 `true`，退化后为 `false`。
 * @param state - 当前状态
 * @param entity - 待判断的实体
 * @returns 可作为容器进/出的实体
 */
export function isParaboxLike(state: GameState, entity: Entity): boolean {
  return isParabox(entity) || isActiveClone(state, entity);
}

/**
 * 实体所在空间的父箱
 * @param state - 当前状态
 * @param entity - 空间内的实体
 * @returns 父箱实体；没有父箱或父箱已退化时为 `undefined`
 */
export function containerParent(
  state: GameState,
  entity: Entity,
): Entity | undefined {
  const parentId = state.rules.parentOfMap(entity.mapId);
  if (parentId === undefined) return undefined;
  const parent = state.entities.get(parentId);
  return parent && isParaboxLike(state, parent) ? parent : undefined;
}

/**
 * 返回 `cell` 上的容器实体
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 该格上的 parabox/活跃克隆，没有则为 `undefined`
 */
export function paraboxAt(
  state: GameState,
  cell: Cell,
): Entity | undefined {
  return getEntityAt(state, cell).find((entity) =>
    isParaboxLike(state, entity),
  );
}

/**
 * 地形是否挡住 `cell`
 * @description 已被切掉的地图按实心处理。
 * @param state - 当前状态
 * @param cell - 目标格
 * @returns 被墙、越界、地图缺失或被切时为 `true`
 */
export function blocksTerrain(state: GameState, cell: Cell): boolean {
  return state.isMapCut(cell.mapId) || isBlockedByTerrain(state.rules.maps, cell);
}

/** 边缘警戒线的四边（固定枚举顺序） */
const EDGE_DIRECTIONS = [
  Direction.North,
  Direction.East,
  Direction.South,
  Direction.West,
] as const;

/** 地图某一边的全部边缘格 */
function edgeCells(
  map: { width: number; height: number },
  direction: Direction,
): Vec2[] {
  const cells: Vec2[] = [];
  if (direction === Direction.North || direction === Direction.South) {
    const y = direction === Direction.North ? 0 : map.height - 1;
    for (let x = 0; x < map.width; x++) cells.push({ x, y });
  } else {
    const x = direction === Direction.West ? 0 : map.width - 1;
    for (let y = 0; y < map.height; y++) cells.push({ x, y });
  }
  return cells;
}

/**
 * `cell` 上当前会阻挡落点的实体（考虑动态门开合）
 */
function blockingAt(
  state: GameState,
  doors: ReadonlySet<string>,
  cell: Cell,
): Entity[] {
  return getEntityAt(state, cell).filter((entity) =>
    isDoor(entity) ? !doors.has(entity.id) : blocksCell(state, entity),
  );
}

/**
 * 转移落点能否真正落位（与统一引擎 `stepUnified` + 前沿容器扩张一致）：
 * 落点不可从传送带出口进入；空则落；有静止可推物体时沿 `stepEdge` 延展推箱链直到空地
 * （经传送门折叠、遵守传送带出口阻挡与 `acceptsMomentum`）；推不动时若链上任一容器入口可用，
 * 上游推手即可进入该容器腾出空间。
 */
function landingOpen(
  state: GameState,
  landing: Cell,
  landingDirection: Direction,
): boolean {
  if (conveyorEntry(state, landing, landingDirection) === "blocked") {
    return false;
  }
  const doors = state.openDoors();
  const occupants = blockingAt(state, doors, landing);
  if (occupants.length === 0) return true;
  if (occupants.length > 1) return false;

  const first = occupants[0];
  const chain: { entity: Entity; dir: Direction }[] = [];
  if (canMove(state, first) && acceptsMomentum(state, first)) {
    const visited = new Set<string>();
    let current = first;
    let heading = landingDirection;
    while (true) {
      if (!canMove(state, current) || !acceptsMomentum(state, current)) break;
      const visitKey = `${current.id}:${heading}`;
      if (visited.has(visitKey)) break;
      visited.add(visitKey);
      chain.push({ entity: current, dir: heading });

      const edge = stepEdge(state, entityCell(current), heading);
      if (edge.blocked) break;
      const nextOccupants = blockingAt(state, doors, edge.cell);
      if (nextOccupants.length === 0) return true;
      if (nextOccupants.length > 1) break;
      current = nextOccupants[0];
      heading = edge.direction;
    }
  } else {
    chain.push({ entity: first, dir: landingDirection });
  }

  for (const { entity, dir } of chain) {
    if (!isParaboxLike(state, entity)) continue;
    const innerLanding = entryLanding(state.rules, state.cutMaps, entity, dir);
    if (!innerLanding) continue;
    const innerDirection = enterDirection(entity, dir);
    if (conveyorEntry(state, innerLanding, innerDirection) !== "blocked") {
      return true;
    }
  }

  return false;
}

/**
 * 沿父箱链检查从 `mapId` 朝 `direction` 离开是否可行（用于警戒线判定）
 */
function canExitMap(
  state: GameState,
  mapId: string,
  direction: Direction,
): boolean {
  const visited = new Set<string>();
  const doors = state.openDoors();
  let currentMap = mapId;
  let outward = direction;

  while (true) {
    const key = `${currentMap}:${outward}`;
    if (visited.has(key)) return true;
    visited.add(key);

    const parentId = state.rules.parentOfMap(currentMap);
    if (parentId === undefined) return false;
    const parent = state.entities.get(parentId);
    if (parent === undefined || !isParaboxLike(state, parent)) return false;

    const exit = exitStep(state.rules, state.cutMaps, parent, outward);
    if (exit.kind === "blocked") return false;
    if (exit.kind === "out-of-bounds") {
      if (parent.mapId === currentMap) return true;
      currentMap = exit.mapId;
      outward = exit.direction;
      continue;
    }

    if (
      conveyorEntry(state, exit.landing, exit.landingDirection) === "blocked"
    ) {
      return false;
    }

    if (!exit.viaPortal && parent.mapId !== currentMap) {
      const landingMap = state.rules.maps.get(exit.landing.mapId);
      if (
        landingMap &&
        isBoundaryCell(landingMap, exit.landing.position, exit.landingDirection) &&
        blockingAt(state, doors, exit.landing).length === 0
      ) {
        const outerParentId = state.rules.parentOfMap(exit.landing.mapId);
        const outerParent =
          outerParentId !== undefined
            ? state.entities.get(outerParentId)
            : undefined;
        if (outerParent && isParaboxLike(state, outerParent)) {
          currentMap = exit.landing.mapId;
          outward = exit.landingDirection;
          continue;
        }
      }
    }

    return landingOpen(state, exit.landing, exit.landingDirection);
  }
}

/**
 * parabox 内图需要拉警戒线的边（边缘有开口、但沿该边向外走无法离开目标空间）
 * @description 能不能走出去是动态状态（父箱位置、落点占据、被切）的函数，需按
 * 状态逐帧求值：
 * - 没有父箱（不是 parabox 内图）返回 `undefined`；
 * - 父箱缺失/退化：四边全部封闭；
 * - 父箱外侧（含传送门折叠）是墙、传送带出口侧、所在地图被切或地图缺失：该边封闭
 *   （自指父箱越界进 infinity 视为可离开，不封闭；嵌套父箱越界时继续沿外层父箱检查）；
 * - 落点被占据且无法腾挪（静态装置、关着的门、推箱链被堵或不可推的物体）：
 *   该边封闭；落点是静止容器（进入它同样离开了本图）或可推走的箱链则不封闭；
 * - 边缘整排是墙（没有可站立的开口）的边不报告——墙上不需要警戒线。
 * @param state - 当前状态
 * @param mapId - 待判断的地图
 * @returns 封闭边列表；不是 parabox 内图时为 `undefined`
 */
export function sealedEdges(
  state: GameState,
  mapId: string,
): Direction[] | undefined {
  const parentId = state.rules.parentOfMap(mapId);
  if (parentId === undefined) return undefined;
  const map = state.rules.maps.get(mapId);
  if (!map) return undefined;
  const sealed: Direction[] = [];
  for (const direction of EDGE_DIRECTIONS) {
    const open = edgeCells(map, direction).some(
      (position) => !isBlockedByTerrain(state.rules.maps, { mapId, position }),
    );
    if (!open) continue;
    if (!canExitMap(state, mapId, direction)) {
      sealed.push(direction);
    }
  }
  return sealed;
}
