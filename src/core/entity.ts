import type { Direction, Vec2, Orientation } from "./direction";

export interface BaseEntity {
  /** 该实体的 id，需保证所有 id 各不相同 */
  id: string;
  /** 该实体所在的位置（相对空间） */
  position: Vec2;
  /** 该实体所在的空间的 id */
  mapId: string;
  /** 朝向/镜像。玩家输入按它变换；装置用它表示方位 */
  orientation: Orientation;
}

export type Entity =
  | (BaseEntity & { type: "player" })
  | (BaseEntity & { type: "box" })
  | (BaseEntity & { type: "flag" })
  | (BaseEntity & { type: "conveyor"; entrance: Direction; exit: Direction })
  | (BaseEntity & { type: "door"; open: boolean });

export type EntityType = Entity["type"];

export function isMovableEntity(entity: Entity) {
  return entity.type === "player" || entity.type === "box";
}

export function isConveyor(
  entity: Entity,
): entity is Extract<Entity, { type: "conveyor" }> {
  return entity.type === "conveyor";
}

export function canOccupiedCell(entity: Entity): boolean {
  switch (entity.type) {
    case "flag":
      return false;
    case "conveyor":
      return false;
    case "door":
      return !entity.open;
    default:
      return true;
  }
}
