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

import {
  Entity,
  isMovableEntity,
  canOccupiedCell,
  isConveyor,
  isDoor,
  isSignalSource,
} from "./entity";
import { Momentum, MoveType, moveTypePriority, addMomentum } from "./momentum";

import type {
  LevelData,
  LevelObject,
  MapData,
  OrientationSpec,
  PortalUnitData,
  SignalMode,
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

const surfaceKey = (mapId: string, position: Vec2, normal: Direction): string =>
  `${mapId}|${position.x},${position.y}|${normal}`;

/**
 * 状态哈希，只含**本源状态**：可移动实体的位置。
 *
 * 压力板激活、门开合、灯亮灭都是**关联状态**——由本源推导出来的值（见
 * `settleSignals`），同一个本源不会推出两个不同的关联状态，所以它们不进哈希，
 * 循环检测比较的也正是本源状态。锁存型信号源（开关的开关态、钥匙孔的激活态）
 * 推不出来，属于本源，以后加在这里。
 */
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

function resolveSignals(
  signals: string[],
  mode: SignalMode,
  active: ReadonlySet<string>,
): boolean {
  if (signals.length === 0) return false;
  return mode === "all"
    ? signals.every((signal) => active.has(signal))
    : signals.some((signal) => active.has(signal));
}

/** 把关卡 JSON 的朝向声明规范化为运行时朝向（rotation 取 0–3，缺省不旋转不镜像）。 */
export function normalizeOrientation(
  spec: OrientationSpec | undefined,
): Orientation {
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
  // 传送门单元由两端的表面定位，不占格，因此不会成为实体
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
    case "lamp":
      return {
        ...base,
        type: "lamp",
        signals: object.signals,
        signalMode: object.signalMode ?? "any",
      };
    case "portal":
    case "parabox":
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
  /** 传送门单元：静态数据，不参与状态哈希 */
  units: Map<string, PortalUnitData> = new Map();
  /** 表面 → 以它为入口的单元；一个表面最多一条，见关卡校验 */
  private unitFrom = new Map<string, PortalUnitData>();

  constructor() {
    this.maps = new Map<string, MapData>();
    this.entities = new Map<string, Entity>();
  }

  /**
   * 从关卡数据构建初始状态。关卡里尚未建模的对象类型
   * （`parabox`/`switch`/`key`/`keyhole`）会被跳过；
   * 传送门不占格，只进入 `units` 表。初始状态按关卡声明，信号在第一次移动的稳定态才结算。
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

    state.units = new Map(level.portalUnits.map((unit) => [unit.id, unit]));
    state.unitFrom = new Map(
      level.portalUnits.map((unit) => [
        surfaceKey(
          unit.from.mapId,
          unit.from.position,
          DIRECTION_BY_NAME[unit.from.direction],
        ),
        unit,
      ]),
    );
    return state;
  }

  getEntityAt(cell: Cell): Entity[] {
    return [...this.entities.values()].filter(
      (entity) =>
        entity.position.x === cell.position.x &&
        entity.position.y === cell.position.y &&
        entity.mapId === cell.mapId,
    );
  }

  conveyorAt(cell: Cell) {
    return this.getEntityAt(cell).find(isConveyor);
  }

  /**
   * 走进 `cell`（朝 `direction`）时会命中的传送门单元。
   * 表面附着在 `cell` 上，外法线指回来处，所以查表的法线是 `opposite(direction)`。
   */
  unitEntering(cell: Cell, direction: Direction): PortalUnitData | undefined {
    return this.unitFrom.get(
      surfaceKey(cell.mapId, cell.position, opposite(direction)),
    );
  }

  isSolved(): boolean {
    return this.conditions.every((condition): boolean => {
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
    });
  }

  /** 共用同一份静态数据，只换实体表。 */
  private withEntities(entities: Map<string, Entity>): GameState {
    const next = new GameState();
    next.maps = this.maps;
    next.conditions = this.conditions;
    next.units = this.units;
    next.unitFrom = this.unitFrom;
    next.entities = entities;
    return next;
  }

  /** 当前处于「激活」的信号源：压力板被可移动物体占住即激活。 */
  private activeSignals(): Set<string> {
    const active = new Set<string>();
    for (const entity of this.entities.values()) {
      if (!isSignalSource(entity)) continue;
      const occupied = this.getEntityAt(entityCell(entity)).some(
        isMovableEntity,
      );
      if (occupied) active.add(entity.id);
    }
    return active;
  }

  /**
   * 按当前本源推导「现在开着」的门（关联状态，不存储）。
   *
   * 没有绑定信号的门视为常开；绑定信号的门按或/且模式判定。
   */
  openDoors(): ReadonlySet<string> {
    const active = this.activeSignals();
    const open = new Set<string>();
    for (const entity of this.entities.values()) {
      if (!isDoor(entity)) continue;
      if (
        entity.signals.length === 0 ||
        resolveSignals(entity.signals, entity.signalMode, active)
      ) {
        open.add(entity.id);
      }
    }
    return open;
  }

  /**
   * 把「落在关门格里」的可移动实体切开。门的开合按当前本源推导，所以这一步同样是
   * 纯函数：只要门是关的，里面就不该有东西。没有实体被切开时返回 `this`。
   *
   * 切开可能让别的信号源失效、进而关掉别的门，所以调用方要循环到不再变化。
   */
  private cutClosedDoors(): GameState {
    const open = this.openDoors();
    const cut: string[] = [];
    for (const entity of this.entities.values()) {
      if (!isDoor(entity) || open.has(entity.id)) continue;
      for (const other of this.getEntityAt(entityCell(entity))) {
        if (isMovableEntity(other)) cut.push(other.id);
      }
    }
    if (cut.length === 0) return this;

    const entities = new Map(this.entities);
    for (const id of cut) entities.delete(id);
    return this.withEntities(entities);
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
      // 推导关联状态
      while (true) {
        const cut = state.cutClosedDoors();
        if (cut === state) break;
        for (const entity of momentums.keys()) {
          if (!cut.entities.has(entity.id)) momentums.delete(entity);
        }
        result.push(cut);
        state = cut;
      }

      const doors = state.openDoors();
      const occupiesCell = (entity: Entity): boolean =>
        isDoor(entity) ? !doors.has(entity.id) : canOccupiedCell(entity);

      // 新动量产生：传送带上的物体获得指向出口方向的被动动量
      for (const conveyor of state.entities.values()) {
        if (!isConveyor(conveyor)) continue;
        for (const entity of state.getEntityAt(entityCell(conveyor))) {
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
          .getEntityAt(entityCell(entity))
          .some((other) => other.type === "conveyor");

      // 预处理：装置产出的动量沿接触链传递
      const pushNeighbors = (entity: Entity, direction: Direction): void => {
        for (const neighbor of state.getEntityAt({
          position: step(entity.position, direction),
          mapId: entity.mapId,
        })) {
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

        for (const neighbor of state.getEntityAt({
          position: step(entity.position, direction),
          mapId: entity.mapId,
        })) {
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

      /**
       * 落到 `cell`、朝 `direction` 时的传送带规则：从出口那一侧进不去，
       * 从主入口那一侧进来算被动，其余方向只是挤进去。
       * 返回 `undefined` 表示落点不是传送带。
       */
      const conveyorEntry = (
        cell: Cell,
        direction: Direction,
      ): "blocked" | "passive" | "insert" | undefined => {
        const conveyor = state.conveyorAt(cell);
        if (!conveyor) return undefined;
        if (direction === opposite(conveyor.exit)) return "blocked";
        return direction === opposite(conveyor.entrance) ? "passive" : "insert";
      };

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
        const target: Cell = {
          mapId: from.mapId,
          position: step(from.position, direction),
        };

        // 传送门：目标格上有正对着来处的表面，就把落点换成配对出口的工作格
        const unit = state.unitEntering(target, direction);
        if (unit) {
          const exitDirection = DIRECTION_BY_NAME[unit.to.direction];
          const landing: Cell = {
            mapId: unit.to.mapId,
            position: step(unit.to.position, exitDirection),
          };
          // 经过传送门的移动一律算被动，不会因为落点是传送带而变成「挤进去」
          if (conveyorEntry(landing, exitDirection) === "blocked") {
            return { cell: from, type: "blocked" };
          }
          return { cell: landing, type: "passive" };
        }

        const entering = conveyorEntry(target, direction);
        if (entering === "blocked") return { cell: from, type: "blocked" };
        return { cell: target, type: entering ?? type };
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
          if (!occupiesCell(entity)) continue;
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
      const nextState = state.withEntities(
        new Map(
          [...state.entities].map(([id, entity]) => [
            id,
            moved.has(entity)
              ? { ...entity, ...final.get(entity)!.cell }
              : entity,
          ]),
        ),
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
