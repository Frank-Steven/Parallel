import {
  Vec2,
  Direction,
  Orientation,
  DIRECTION_BY_NAME,
  applyOrientation,
  sameCell,
  opposite,
  step,
  rotateDirectionCW,
  rotateDirectionCCW,
} from "./direction";

import { Entity, isMovableEntity, canOccupiedCell, isConveyor } from "./entity";
import { Momentum, MoveType, moveTypePriority, addMomentum } from "./momentum";

import type {
  LevelData,
  LevelObject,
  MapData,
  OrientationSpec,
  WinCondition,
} from "./level";

export function entityCell(entity: Entity): Cell {
  return {
    mapId: entity.mapId,
    position: entity.position,
  };
}

export interface Cell {
  mapId: string;
  position: Vec2;
}

const cellKey = (cell: Cell): string =>
  `${cell.mapId}|${cell.position.x},${cell.position.y}`;

function stateHash(state: GameState): string {
  const parts: string[] = [];
  for (const entity of state.entities.values()) {
    if (!isMovableEntity(entity)) continue;
    parts.push(
      `${entity.id}@${entity.mapId}:${entity.position.x},${entity.position.y}`,
    );
  }
  return parts.join("|");
}

/** 把关卡 JSON 的朝向声明规范化为运行时朝向（rotation 取 0–3，缺省不旋转不镜像）。 */
export function normalizeOrientation(spec: OrientationSpec | undefined): Orientation {
  const rotation = (((spec?.rotation ?? 0) % 4) + 4) % 4;
  return {
    rotation: rotation as Orientation["rotation"],
    mirrored: spec?.mirrored ?? false,
  };
}

function buildEntity(
  object: LevelObject,
  defaultMap: string,
): Entity | undefined {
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
      return { ...base, type: "door", open: object.open };
    case "portal":
    case "parabox":
    case "lamp":
    case "plate":
    case "switch":
    case "key":
    case "keyhole":
      return undefined;
  }
}

export class GameState {
  maps: Map<string, MapData>;
  entities: Map<string, Entity>;
  conditions: WinCondition[] = [];

  constructor() {
    this.maps = new Map<string, MapData>();
    this.entities = new Map<string, Entity>();
  }

  /**
   * 从关卡数据构建初始状态。关卡里尚未建模的对象类型
   * （`portal`/`parabox`/`lamp`/`plate`/`switch`/`key`/`keyhole`）会被跳过。
   */
  static fromLevel(level: LevelData): GameState {
    const state = new GameState();
    state.maps = new Map(level.maps.map((map) => [map.id, map]));
    state.conditions = [...level.conditions];

    const defaultMap = level.maps[0].id;
    for (const object of level.objects) {
      const entity = buildEntity(object, defaultMap);
      if (entity) state.entities.set(entity.id, entity);
    }
    return state;
  }

  getEntityAt(pos: Vec2, mapId: string): Entity[] {
    return [...this.entities.values()].filter(
      (entity) =>
        entity.position.x === pos.x &&
        entity.position.y === pos.y &&
        entity.mapId === mapId,
    );
  }

  conveyorAt(cell: Cell) {
    return this.getEntityAt(cell.position, cell.mapId).find(isConveyor);
  }

  isSolved(): boolean {
    return this.conditions.every((condition) => this.isConditionMet(condition));
  }

  /** 单条通关条件是否在当前状态下达成（HUD 条件指示器亮起用）。 */
  isConditionMet(condition: WinCondition): boolean {
    switch (condition.type) {
      case "match": {
        const subject = this.entities.get(condition.player);
        const flag = this.entities.get(condition.flag);
        return (
          subject !== undefined &&
          flag !== undefined &&
          subject.mapId === flag.mapId &&
          sameCell(subject.position, flag.position)
        );
      }
    }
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

  /**
   * @returns `states`：每轮循环后的帧，不含起始帧，也不含「回到旧状态」的那一帧；
   * `loopFrom`：出现循环时，环在 `states` 里的起始下标（`states[loopFrom..]` 首尾相接），
   * 没有循环则为 `undefined`。
   */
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
    const seen = new Map<string, number>();

    // 动量处理循环
    while (true) {
      // 新动量产生：传送带上的物体获得指向出口方向的被动动量
      for (const conveyor of state.entities.values()) {
        if (!isConveyor(conveyor)) continue;
        for (const entity of state.getEntityAt(
          conveyor.position,
          conveyor.mapId,
        )) {
          if (!isMovableEntity(entity)) continue;
          addMomentum(momentums.get(entity)!, conveyor.exit, "passive");
        }
      }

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
          .some((other) => other.type === "conveyor");

      // 预处理：装置产出的动量沿接触链传递
      const pushNeighbors = (entity: Entity, direction: Direction): void => {
        for (const neighbor of state.getEntityAt(
          step(entity.position, direction),
          entity.mapId,
        )) {
          if (!isMovableEntity(neighbor) || !acceptsMomentum(neighbor))
            continue;
          addMomentum(momentums.get(neighbor)!, direction, "passive");
          pushNeighbors(neighbor, direction);
        }
      };

      for (const [entity, momentum] of momentums) {
        for (const [direction] of [...momentum.on]) {
          pushNeighbors(entity, direction);
        }
      }

      // 预处理：玩家输入的动量沿接触链传递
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
        if (momentum.on.size !== 1 || entry === undefined) {
          return { cell: from, type: "blocked" };
        }

        const [direction, type] = entry;
        const cell: Cell = {
          mapId: from.mapId,
          position: step(from.position, direction),
        };

        const conveyor = state.conveyorAt(cell);
        if (!conveyor) return { cell, type };

        if (direction === opposite(conveyor.exit)) {
          return { cell: from, type: "blocked" };
        }

        // 进入传送带：从主入口那一侧进来是被动移动，其余方向只是挤进去
        return {
          cell,
          type:
            direction === opposite(conveyor.entrance) ? "passive" : "insert",
        };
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
      nextState.conditions = state.conditions;
      nextState.entities = new Map(
        [...state.entities].map(([id, entity]) => [
          id,
          moved.has(entity)
            ? { ...entity, ...final.get(entity)!.cell }
            : entity,
        ]),
      );
      const hash = stateHash(nextState);
      const loopFrom = seen.get(hash);
      if (loopFrom !== undefined) return { states: result, loopFrom };

      result.push(nextState);
      seen.set(hash, result.length - 1);
      state = nextState;

      momentums = new Map(
        [...nextState.entities.values()].map((entity): [Entity, Momentum] => [
          entity,
          { given: undefined, on: new Map<Direction, MoveType>() },
        ]),
      );
    }
  }
}
