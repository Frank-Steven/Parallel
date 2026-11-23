import {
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

/** 自指父箱的边界离开结果 */
export type SameMapExit =
  | { kind: "blocked" }
  | { kind: "infinity" }
  | { kind: "landing"; landing: Cell; landingDirection: Direction };

/**
 * 计算自指父箱的边界离开结果
 * @description 先算父箱外侧落点：越界才是无限退出；墙或缺失地图则离开不成立；
 * 空地的落点交给转移链按普通落点继续处理。
 */
export function sameMapExit(
  rules: GameRules,
  cutMaps: ReadonlySet<string>,
  box: Entity,
  outwardDirection: Direction,
): SameMapExit {
  if (cutMaps.has(box.mapId)) return { kind: "blocked" };
  const map = rules.maps.get(box.mapId);
  if (!map) return { kind: "blocked" };
  const landingDirection = exitSide(box, outwardDirection);
  const position = step(box.position, landingDirection);
  if (
    position.x < 0 ||
    position.y < 0 ||
    position.x >= map.width ||
    position.y >= map.height
  ) {
    return { kind: "infinity" };
  }
  const landing: Cell = { mapId: box.mapId, position };
  if (isBlockedByTerrain(rules.maps, landing)) return { kind: "blocked" };
  return { kind: "landing", landing, landingDirection };
}

/**
 * 计算从容器内部 `outwardDirection` 离开后的落点
 * @param rules - 静态规则
 * @param cutMaps - 已被切掉的地图
 * @param box - 容器的父箱
 * @param outwardDirection - 离开者在内部地图的实际移动方向
 * @returns 父箱外侧的落点；越界、墙或地图被切时为 `undefined`
 */
export function exitLanding(
  rules: GameRules,
  cutMaps: ReadonlySet<string>,
  box: Entity,
  outwardDirection: Direction,
): Cell | undefined {
  if (cutMaps.has(box.mapId)) return undefined;

  const outerSide = exitSide(box, outwardDirection);
  const cell: Cell = {
    mapId: box.mapId,
    position: step(box.position, outerSide),
  };
  if (isBlockedByTerrain(rules.maps, cell)) return undefined;
  return cell;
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
