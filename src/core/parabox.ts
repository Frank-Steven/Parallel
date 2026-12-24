import {
  DIRECTION_BY_NAME,
  Direction,
  applyOrientation,
  composeOrientation,
  inverseOrientation,
  opposite,
  step,
} from "./direction";
import type { Orientation, Vec2 } from "./direction";
import { centerCell, isBlockedByTerrain } from "./cell";
import type { Cell } from "./cell";
import { isClone, isParabox } from "./entity";
import type { Entity } from "./entity";
import type { OracleKind } from "./level";
import type { GameRules } from "./rules";

/** 经传送门折叠（或普通相邻）迈出一步的结果 */
export interface PortalStep {
  cell: Cell;
  direction: Direction;
  viaPortal: boolean;
}

/**
 * 从 `from` 朝 `direction` 迈出一步，若命中传送门表面则折到出口工作格
 * @description 仅做空间几何与传送门折叠，不检查地形阻挡与传送带规则。
 */
export function stepPortal(
  rules: GameRules,
  from: Cell,
  direction: Direction,
): PortalStep {
  const target: Cell = {
    mapId: from.mapId,
    position: step(from.position, direction),
  };
  const exit = rules.portalExit(target, direction);
  if (exit) {
    const exitDirection = DIRECTION_BY_NAME[exit.direction];
    return {
      cell: {
        mapId: exit.mapId,
        position: step(exit.position, exitDirection),
      },
      direction: exitDirection,
      viaPortal: true,
    };
  }
  return { cell: target, direction, viaPortal: false };
}

/**
 * 进入者移动方向对应的箱子侧
 * @param moveDirection - 进入者的实际移动方向
 * @returns 它进入的箱子侧
 */
function entrySide(moveDirection: Direction): Direction {
  return opposite(moveDirection);
}

/**
 * 容器实体指向的目标空间
 * @param box - parabox 或克隆
 * @returns 目标 map id；不是容器时为 `undefined`
 */
function targetOf(box: Entity): string | undefined {
  if (isParabox(box) || isClone(box)) return box.target;
  return undefined;
}

/**
 * 计算从 `moveDirection` 进入容器后的落点
 * @param rules - 静态规则
 * @param cutMaps - 已被切掉的地图
 * @param box - 被进入的 parabox/克隆
 * @param moveDirection - 进入者的实际移动方向
 * @returns 目标空间对应边的中心格；中心格是墙、地图缺失或被切时为 `undefined`
 */
export function entryLanding(
  rules: GameRules,
  cutMaps: ReadonlySet<string>,
  box: Entity,
  moveDirection: Direction,
): Cell | undefined {
  const target = targetOf(box);
  if (target === undefined || cutMaps.has(target)) return undefined;

  const map = rules.maps.get(target);
  if (!map) return undefined;

  const innerSide = applyOrientation(box.orientation, entrySide(moveDirection));
  const cell: Cell = { mapId: target, position: centerCell(map, innerSide) };
  if (isBlockedByTerrain(rules.maps, cell)) return undefined;
  return cell;
}

/**
 * 进入容器后在目标空间内的运动方向
 * @description 容器有旋转/镜像时，外层的 `moveDirection` 需按容器朝向变换为内部方向。
 * @param box - 被进入的 parabox/克隆
 * @param moveDirection - 进入者在外层的移动方向
 * @returns 进入者在目标空间内的移动方向
 */
export function enterDirection(
  box: Entity,
  moveDirection: Direction,
): Direction {
  return applyOrientation(box.orientation, moveDirection);
}

/**
 * 离开者在父箱所在 map 的移动方向
 * @param box - 容器的父箱
 * @param outwardDirection - 离开者在内部地图的实际移动方向
 * @returns 父箱外侧的出口方向
 */
export function exitSide(box: Entity, outwardDirection: Direction): Direction {
  return applyOrientation(
    inverseOrientation(box.orientation),
    outwardDirection,
  );
}

/** 从容器边界向外迈出一步的结果（统一普通父箱与自指父箱，含传送门折叠） */
export type ExitStep =
  | { kind: "blocked" }
  | { kind: "out-of-bounds"; mapId: string; direction: Direction }
  | {
      kind: "landing";
      landing: Cell;
      landingDirection: Direction;
      viaPortal: boolean;
    };

/**
 * 计算从容器内部 `outwardDirection` 离开父箱外侧一步的结果
 * @description 先经 `stepPortal` 做传送门折叠：
 * - 命中传送门表面时，折到配对出口工作格并检查目标图是否被切/撞墙；
 * - 未命中传送门时，越界返回 `out-of-bounds`（自指父箱走 infinity，嵌套父箱可继续向外层父箱连出），
 *   撞墙返回 `blocked`，其余返回 `landing`。
 */
export function exitStep(
  rules: GameRules,
  cutMaps: ReadonlySet<string>,
  box: Entity,
  outwardDirection: Direction,
): ExitStep {
  if (cutMaps.has(box.mapId)) return { kind: "blocked" };
  const map = rules.maps.get(box.mapId);
  if (!map) return { kind: "blocked" };

  const outerSide = exitSide(box, outwardDirection);
  const stepped = stepPortal(
    rules,
    { mapId: box.mapId, position: box.position },
    outerSide,
  );

  if (stepped.viaPortal) {
    if (
      cutMaps.has(stepped.cell.mapId) ||
      isBlockedByTerrain(rules.maps, stepped.cell)
    ) {
      return { kind: "blocked" };
    }
    return {
      kind: "landing",
      landing: stepped.cell,
      landingDirection: stepped.direction,
      viaPortal: true,
    };
  }

  const { x, y } = stepped.cell.position;
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) {
    return { kind: "out-of-bounds", mapId: box.mapId, direction: outerSide };
  }
  if (isBlockedByTerrain(rules.maps, stepped.cell)) {
    return { kind: "blocked" };
  }
  return {
    kind: "landing",
    landing: stepped.cell,
    landingDirection: outerSide,
    viaPortal: false,
  };
}

/**
 * 进入容器后的玩家朝向
 * @param player - 进入前的玩家朝向
 * @param box - 被进入的容器
 * @returns 与容器朝向组合后的朝向
 */
export function enterOrientation(
  player: Orientation,
  box: Entity,
): Orientation {
  return composeOrientation(player, box.orientation);
}

/**
 * 离开容器后的玩家朝向
 * @param player - 离开前的玩家朝向
 * @param box - 容器的父箱
 * @returns 与父箱朝向的逆组合后的朝向
 */
export function exitOrientation(player: Orientation, box: Entity): Orientation {
  return composeOrientation(player, inverseOrientation(box.orientation));
}

/** Oracle map 的边长；模板见 `level.ts` 的 `makeOracleMap` */
const ORACLE_SIZE = 5;

/**
 * Oracle map 中对应运动方向的 spawn 格
 * @description 5×5 模板，中心是原地图箱。epsilon 落在运动方向的反侧边中心；infinity 从中心沿运动方向外移一格。
 * @param kind - Oracle 类型
 * @param direction - 本轮运动方向
 * @returns spawn 格坐标
 */
export function oracleSpawn(kind: OracleKind, direction: Direction): Vec2 {
  const center = Math.floor((ORACLE_SIZE - 1) / 2);
  const distance = kind === "epsilon" ? center : 1;
  const spawnDirection =
    kind === "epsilon" ? opposite(direction) : direction;
  switch (spawnDirection) {
    case Direction.North:
      return { x: center, y: center - distance };
    case Direction.South:
      return { x: center, y: center + distance };
    case Direction.West:
      return { x: center - distance, y: center };
    case Direction.East:
      return { x: center + distance, y: center };
  }
}
