import { DIRECTION_BY_NAME } from "./direction";
import type { Direction, Orientation, Vec2 } from "./direction";
import { normalizeOrientation } from "./level";
import type { LevelObject, SignalMode } from "./level";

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
  | (BaseEntity & {
      type: "switch";
      /** 激活态是**本源状态**：存放在 `GameState.latchStates`，不存储在实体上 */
    })
  | (BaseEntity & Signalled & { type: "lamp" });

export type EntityType = Entity["type"];

function assertNever(value: never): never {
  throw new Error(`未处理的类型：${JSON.stringify(value)}`);
}

/**
 * 把关卡对象转成运行时实体
 * @description 未建模的对象（`portal`/`parabox`/`key`/`keyhole`）返回 `undefined`；传送门单元由两端的表面定位、不占格，也不会成为实体。
 */
export function buildEntity(
  object: LevelObject,
  defaultMap: string,
): Entity | undefined {
  if (object.type === "portalUnit") return undefined;

  const base = {
    id: object.id,
    position: object.position,
    mapId: object.map ?? defaultMap,
    orientation: normalizeOrientation(object.orientation),
  };
  switch (object.type) {
    case "player":
    case "box":
    case "flag":
      return { ...base, type: object.type };
    case "conveyor":
      return {
        ...base,
        type: "conveyor",
        entrance: DIRECTION_BY_NAME[object.entrance],
        exit: DIRECTION_BY_NAME[object.exit],
      };
    case "door":
      return {
        ...base,
        type: "door",
        signals: object.signals,
        signalMode: object.signalMode ?? "any",
      };
    case "plate":
      return { ...base, type: "plate" };
    case "switch":
      return { ...base, type: "switch" };
    case "lamp":
      return {
        ...base,
        type: "lamp",
        signals: object.signals,
        signalMode: object.signalMode ?? "any",
      };
    case "portal":
    case "parabox":
    case "key":
    case "keyhole":
      return undefined;
    default:
      return assertNever(object);
  }
}

export function isMovableEntity(
  entity: Entity,
): entity is Extract<Entity, { type: "player" | "box" }> {
  return entity.type === "player" || entity.type === "box";
}

/**
 * 实体是否位置固定、可放进静态规则表
 * @description 开关的锁存态在 `GameState.latchStates`，不改变实体本身；可移动实体的位置是本源状态。
 */
export function isStaticEntity(entity: Entity): boolean {
  switch (entity.type) {
    case "flag":
    case "conveyor":
    case "door":
    case "plate":
    case "switch":
    case "lamp":
      return true;
    case "player":
    case "box":
      return false;
    default:
      return assertNever(entity);
  }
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

/** 锁存型信号源：被挤压时切换激活态。 */
export function isSwitch(
  entity: Entity,
): entity is Extract<Entity, { type: "switch" }> {
  return entity.type === "switch";
}

/** 输出「激活 / 未激活」信号的机关（压力板、开关） */
export function isSignalSource(
  entity: Entity,
): entity is Extract<Entity, { type: "plate" | "switch" }> {
  return entity.type === "plate" || entity.type === "switch";
}

/**
 * 实体静止时是否占格
 * @description 门的开合是关联状态，由调用方按当前信号决定；灯和开关等同墙，角色与箱子占格，目标/传送带/压力板/门不占格。
 */
export function occupiesCell(entity: Entity): boolean {
  switch (entity.type) {
    case "player":
    case "box":
    case "lamp":
    case "switch":
      return true;
    case "flag":
    case "conveyor":
    case "plate":
    case "door":
      return false;
    default:
      return assertNever(entity);
  }
}
