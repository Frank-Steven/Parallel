import type { Direction, Vec2, Orientation } from "./direction";
import type { SignalMode } from "./level";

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

/** 受信号控制的装置共有的字段，字段含义见 `core/level.ts` 的同名类型。 */
export interface Signalled {
  /** 绑定的信号源 id；为空表示不受信号控制，保持声明的状态 */
  signals: string[];
  /** 多个信号源的组合模式 */
  signalMode: SignalMode;
}

export type Entity =
  | (BaseEntity & { type: "player" })
  | (BaseEntity & { type: "box" })
  | (BaseEntity & { type: "flag" })
  | (BaseEntity & { type: "conveyor"; entrance: Direction; exit: Direction })
  | (BaseEntity & {
      type: "door";
      /** 开合是**关联状态**：由绑定的信号推导，不存储在实体上 */
    } & Signalled)
  | (BaseEntity & { type: "plate" })
  | (BaseEntity & Signalled & { type: "lamp" });

export type EntityType = Entity["type"];

export function isMovableEntity(entity: Entity) {
  return entity.type === "player" || entity.type === "box";
}

export function isConveyor(
  entity: Entity,
): entity is Extract<Entity, { type: "conveyor" }> {
  return entity.type === "conveyor";
}

export function isDoor(
  entity: Entity,
): entity is Extract<Entity, { type: "door" }> {
  return entity.type === "door";
}

/** 输出「激活 / 未激活」信号的机关（目前只有压力板）。 */
export function isSignalSource(entity: Entity): boolean {
  return entity.type === "plate";
}

export function canOccupiedCell(entity: Entity): boolean {
  switch (entity.type) {
    case "flag":
      return false;
    case "conveyor":
      return false;
    case "plate":
      return false;
    case "door":
      return false;
    case "lamp":
      return true;
    default:
      return true;
  }
}
