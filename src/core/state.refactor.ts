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

export enum MoveType {
  Operated,
  Pushed,
  Passive,
  Blocked,
  Parabox,
}

export interface Momentum {
  given: Direction | undefined;
  on: Set<Direction>;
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
          on: new Set<Direction>(),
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

      // 预处理：沿接触链传递起始动量
      const passMomentum = (
        momentums: Map<Entity, Momentum>,
        entity: Entity,
        direction: Direction,
      ): void => {
        const momentum = momentums.get(entity);
        if (!momentum || momentum.on.has(direction)) return;
        momentum.on.add(direction); // `given` would transfer to `on` here.
        for (const neighbor of state.getEntityAt(
          step(entity.position, direction),
          entity.mapId,
        )) {
          if (isMovableEntity(neighbor)) {
            passMomentum(momentums, neighbor, direction);
          }
        }
      };

      for (const [entity, momentum] of momentums) {
        if (momentum.given !== undefined) {
          passMomentum(momentums, entity, momentum.given);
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
      const applyMomentum = (from: Cell, momentum: Momentum): Cell => {
        const [direction] = [...momentum.on];
        return momentum.on.size === 1 && direction !== undefined
          ? { mapId: from.mapId, position: step(from.position, direction) }
          : from;
      };

      const final = new Map<Entity, Cell>(
        [...momentums.entries()].map(([entity, momentum]) => [
          entity,
          applyMomentum(entity, momentum),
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

        const arrivals = new Map<string, number>();
        for (const [, destination] of final) {
          const key = cellKey(destination);
          arrivals.set(key, (arrivals.get(key) ?? 0) + 1);
        }

        for (const entity of [...moved]) {
          const destination = final.get(entity)!;
          const blocked =
            state.isBlocked(destination) !== false ||
            (arrivals.get(cellKey(destination)) ?? 0) > 1;

          if (!blocked) continue;
          moved.delete(entity);
          final.set(entity, { mapId: entity.mapId, position: entity.position });
          changed = true;
        }
      }

      // 构建新 state
      const nextState = new GameState();
      nextState.maps = state.maps;
      nextState.entities = new Map(
        [...state.entities].map(([id, entity]) => [
          id,
          moved.has(entity) ? { ...entity, ...final.get(entity)! } : entity,
        ]),
      );
      result.push(nextState);
      state = nextState;

      const produced = new Map<Entity, Momentum>(); // 被动动量移动装置待实现
      momentums = new Map(
        [...nextState.entities.values()].map((entity): [Entity, Momentum] => [
          entity,
          produced.get(entity) ?? { given: undefined, on: new Set<Direction>() },
        ]),
      );
    }
  }
}
