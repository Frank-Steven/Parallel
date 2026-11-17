import {
  Direction,
  applyOrientation,
  step,
  rotateDirectionCW,
  rotateDirectionCCW,
} from "./direction";

import type { Vec2, Orientation } from "./direction";

export type EntityType = "player" | "box" | "flag" | "esclator" | "elevator";

export interface Entity {
  /** 该实体的 id，需保证所有 id 各不相同 */
  id: string;
  /** 该实体所在的位置（相对空间） */
  position: Vec2;
  /** 该实体所在的空间的 id */
  mapId: string;
  /** 朝向/镜像，仅玩家输入按它变换；对箱子的接触传递无影响 */
  orientation: Orientation;
  /** 实体的类型 */
  type: EntityType;
}

export function isMovableEntity(entity: Entity) {
  return entity.type === "player" || entity.type === "box";
}

export function canOccupiedCell(entity: Entity): boolean {
  return entity.type !== "flag";
}

export function entityCell(entity: Entity): Cell {
  return {
    mapId: entity.mapId,
    position: entity.position,
  };
}

export interface MapData {
  id: string;
  /** `W` is wall, `.` is air. */
  tiles: string[];
  height: number;
  width: number;
}

export interface Cell {
  mapId: string;
  position: Vec2;
}

const cellKey = (cell: Cell): string =>
  `${cell.mapId}|${cell.position.x},${cell.position.y}`;

/**
 * 移动的类型，颜色仲裁系统中的颜色
 *
 * @description
 * 赢面：
 * blocked > operated = pushed > passive > in/out；
 * parabox 特殊处理。
 */
export type MoveType =
  | "operated"
  | "pushed"
  | "passive"
  | "blocked"
  | "parabox"
  | "in/out";

export function moveTypePriority(type: MoveType) {
  switch (type) {
    case "blocked":
      return 4;
    case "pushed":
    case "operated":
      return 3;
    case "passive":
      return 2;
    case "in/out":
      return 1;
    default:
      return -1;
  }
}

export interface Momentum {
  given: Direction | undefined;
  on: Map<Direction, MoveType>;
}

export function addMomentum(
  momentum: Momentum,
  direction: Direction,
  type: MoveType,
): boolean {
  const current = momentum.on.get(direction);
  if (
    current !== undefined &&
    moveTypePriority(current) >= moveTypePriority(type)
  ) {
    return false;
  }
  momentum.on.set(direction, type);
  return true;
}

export class GameState {
  maps: Map<string, MapData>;
  entities: Map<string, Entity>;

  constructor() {
    this.maps = new Map<string, MapData>();
    this.entities = new Map<string, Entity>();
  }

  getEntityAt(pos: Vec2, mapId: string): Entity[] {
    return [...this.entities.values()].filter(
      (entity) =>
        entity.position.x === pos.x &&
        entity.position.y === pos.y &&
        entity.mapId === mapId,
    );
  }

  /**
   * @returns `ture` = blocked, `false` = not blocked, `undefined` = don't know
   */
  private isBlocked(cell: Cell): boolean | undefined {
    const data = this.maps.get(cell.mapId);
    if (!data) return undefined;
    const { x, y } = cell.position;
    if (x < 0 || x >= data.width) return undefined;
    if (y < 0 || y >= data.height) return undefined;
    if (data.tiles[y][x] === "W") return true;
    return false;
  }

  applyMovement(direction: Direction): {
    states: GameState[];
    loopFrom: number | undefined;
  } {
    // 应用主动量
    let state: GameState = this;
    let momentums = new Map(
      [...this.entities.values()].map((entity): [Entity, Momentum] => [
        entity,
        {
          given:
            entity.type === "player"
              ? applyOrientation(entity.orientation, direction)
              : undefined,
          on: new Map<Direction, MoveType>(),
        },
      ]),
    );
    const result: GameState[] = [];

    // 动量处理循环
    while (true) {
      if (
        [...momentums.values()].every(
          (momentum) => momentum.given === undefined && momentum.on.size === 0,
        )
      ) {
        return { states: result, loopFrom: undefined };
      }

      const acceptsMomentum = (entity: Entity): boolean =>
        !state
          .getEntityAt(entity.position, entity.mapId)
          .some((other) => other.type === "esclator");

      // 预处理：沿接触链传递起始动量
      const passMomentum = (
        momentums: Map<Entity, Momentum>,
        entity: Entity,
        direction: Direction,
        type: MoveType,
      ): void => {
        const momentum = momentums.get(entity);
        if (!momentum) return;

        if (!addMomentum(momentum, direction, type)) return;

        for (const neighbor of state.getEntityAt(
          step(entity.position, direction),
          entity.mapId,
        )) {
          if (!isMovableEntity(neighbor) || !acceptsMomentum(neighbor))
            continue;
          passMomentum(momentums, neighbor, direction, "pushed");
        }
      };

      for (const [entity, momentum] of momentums) {
        if (momentum.given !== undefined && acceptsMomentum(entity)) {
          passMomentum(momentums, entity, momentum.given, "operated");
        }
      }

      // 预处理：相反动量相抵，垂直动量中主动量胜出
      for (const momentum of momentums.values()) {
        const { given, on } = momentum;

        if (on.has(Direction.North) && on.has(Direction.South)) {
          on.delete(Direction.North);
          on.delete(Direction.South);
        }

        if (on.has(Direction.East) && on.has(Direction.West)) {
          on.delete(Direction.East);
          on.delete(Direction.West);
        }

        if (given && on.has(given)) {
          on.delete(rotateDirectionCW(given));
          on.delete(rotateDirectionCCW(given));
        }

        if (on.size >= 2) on.clear();
      }

      // 单独应用每个动量，求出末位置
      const applyMomentum = (
        from: Cell,
        momentum: Momentum,
      ): { cell: Cell; type: MoveType } => {
        const [entry] = [...momentum.on];
        if (momentum.on.size === 1 && entry !== undefined) {
          const [direction, type] = entry;
          // 以后要在这里看它前面是不是传送带之类的，然后给它不同的 type，cell 也要算成末位置。
          return {
            cell: {
              mapId: from.mapId,
              position: step(from.position, direction),
            },
            type,
          };
        } else return { cell: from, type: "blocked" };
      };

      const final = new Map<Entity, { cell: Cell; type: MoveType }>(
        [...momentums.entries()].map(([entity, momentum]) => [
          entity,
          applyMomentum(entityCell(entity), momentum),
        ]),
      );

      const moved = new Set<Entity>(
        [...momentums.entries()]
          .filter(([, momentum]) => momentum.on.size === 1)
          .map(([entity]) => entity),
      );

      // 对末位置仲裁
      let changed = true;
      while (changed) {
        changed = false;

        const arrivals = new Map<
          string,
          { entity: Entity; type: MoveType }[]
        >();

        for (const [entity, { cell, type }] of final) {
          if (!canOccupiedCell(entity)) continue;
          const key = cellKey(cell);
          const list = arrivals.get(key);
          if (list) list.push({ entity, type });
          else arrivals.set(key, [{ entity, type }]);
        }

        for (const entity of [...moved]) {
          const { cell } = final.get(entity)!;
          const candidates = arrivals.get(cellKey(cell)) ?? [];

          const topPriority = Math.max(
            ...candidates.map((c) => moveTypePriority(c.type)),
          );

          const winners = candidates.filter(
            (c) => moveTypePriority(c.type) === topPriority,
          );

          const isLoser =
            state.isBlocked(cell) !== false ||
            winners.length !== 1 ||
            winners[0].entity !== entity;

          if (!isLoser) continue;
          moved.delete(entity);
          final.set(entity, {
            cell: entityCell(entity),
            type: "blocked",
          });
          changed = true;
        }
      }

      // 构建新 state
      const nextState = new GameState();
      nextState.maps = state.maps;
      nextState.entities = new Map(
        [...state.entities].map(([id, entity]) => [
          id,
          moved.has(entity)
            ? { ...entity, ...final.get(entity)!.cell }
            : entity,
        ]),
      );
      result.push(nextState);
      state = nextState;

      const produced = new Map<Entity, Momentum>(); // 被动动量移动装置待实现
      momentums = new Map(
        [...nextState.entities.values()].map((entity): [Entity, Momentum] => [
          entity,
          produced.get(entity) ?? {
            given: undefined,
            on: new Map<Direction, MoveType>(),
          },
        ]),
      );
    }
  }
}
