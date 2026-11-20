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
  | (BaseEntity & { type: "key" })
  | (BaseEntity & {
      type: "keyhole";
      /** 配对的钥匙 id */
      key: string;
    })
  | (BaseEntity & Signalled & { type: "lamp" })
  | (BaseEntity & {
      type: "parabox";
      /** 目标空间的 id */
      target: string;
    })
  | (BaseEntity & {
      type: "clone";
      /** 父箱 id */
      of: string;
      /** 从父箱解析出的目标空间 id；退化后仍保留 */
      target: string;
    });

export type EntityType = Entity["type"];

function assertNever(value: never): never {
  throw new Error(`未处理的类型：${JSON.stringify(value)}`);
}

/**
 * 把关卡对象转成运行时实体
 * @description 未建模的对象（`portal`）返回 `undefined`；传送门单元由两端的表面定位、不占格，也不会成为实体。
 * 克隆的 `target` 先留空，由 `GameState.fromLevel` 从父箱解析。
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
    case "key":
      return { ...base, type: "key" };
    case "keyhole":
      return { ...base, type: "keyhole", key: object.key };
    case "lamp":
      return {
        ...base,
        type: "lamp",
        signals: object.signals,
        signalMode: object.signalMode ?? "any",
      };
    case "parabox":
      return { ...base, type: "parabox", target: object.target };
    case "clone":
      return { ...base, type: "clone", of: object.of, target: "" };
    case "portal":
      return undefined;
    default:
      return assertNever(object);
  }
}

export function isMovableEntity(
  entity: Entity,
): entity is Extract<
  Entity,
  { type: "player" | "box" | "key" | "parabox" | "clone" }
> {
  return (
    entity.type === "player" ||
    entity.type === "box" ||
    entity.type === "key" ||
    entity.type === "parabox" ||
    entity.type === "clone"
  );
}

/**
 * 实体是否位置固定、可放进静态规则表
 * @description 开关的锁存态在 `GameState.latchStates`；钥匙孔的激活态由钥匙位置推导；可移动实体的位置是本源状态。
 */
export function isStaticEntity(entity: Entity): boolean {
  switch (entity.type) {
    case "flag":
    case "conveyor":
    case "door":
    case "plate":
    case "switch":
    case "keyhole":
    case "lamp":
      return true;
    case "player":
    case "box":
    case "key":
    case "parabox":
    case "clone":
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

/** 可被推动的钥匙 */
export function isKey(
  entity: Entity,
): entity is Extract<Entity, { type: "key" }> {
  return entity.type === "key";
}

/** 真 parabox：拥有 target map 的父箱 */
export function isParabox(
  entity: Entity,
): entity is Extract<Entity, { type: "parabox" }> {
  return entity.type === "parabox";
}

/** 克隆：共享父箱的 target，但不是父箱 */
export function isClone(
  entity: Entity,
): entity is Extract<Entity, { type: "clone" }> {
  return entity.type === "clone";
}

/** 钥匙孔：配对钥匙与其重合时激活 */
export function isKeyhole(
  entity: Entity,
): entity is Extract<Entity, { type: "keyhole" }> {
  return entity.type === "keyhole";
}

/** 输出「激活 / 未激活」信号的机关（压力板、开关、钥匙孔） */
export function isSignalSource(
  entity: Entity,
): entity is Extract<Entity, { type: "plate" | "switch" | "keyhole" }> {
  return (
    entity.type === "plate" ||
    entity.type === "switch" ||
    entity.type === "keyhole"
  );
}

/**
 * 实体静止时是否占格
 * @description 门的开合是关联状态，由调用方按当前信号决定；灯和开关等同墙，角色、箱子与钥匙占格；目标/传送带/压力板/门/钥匙孔不占格。锁存钥匙由 `GameState.blocksCell` 另行过滤。
 */
export function occupiesCell(entity: Entity): boolean {
  switch (entity.type) {
    case "player":
    case "box":
    case "lamp":
    case "switch":
    case "key":
    case "parabox":
    case "clone":
      return true;
    case "flag":
    case "conveyor":
    case "plate":
    case "door":
    case "keyhole":
      return false;
    default:
      return assertNever(entity);
  }
}
