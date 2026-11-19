import { DIRECTION_BY_NAME, Direction, opposite, sameCell } from "./direction";
import type { Entity } from "./entity";
import { buildEntity, isConveyor } from "./entity";
import { surfaceKey } from "./cell";
import type { Cell } from "./cell";
import { openDoors as computeOpenDoors } from "./signals";
import { runTurn } from "./turn";
import type { LevelData, MapData, PortalUnitData, WinCondition } from "./level";

export { entityCell } from "./cell";
export type { Cell } from "./cell";
export { normalizeOrientation } from "./level";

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
        entity.mapId === cell.mapId && sameCell(entity.position, cell.position),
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

  /**
   * 共享同一份静态数据，只换实体表
   * @internal 仅供 core 内部的信号结算与回合推进使用
   */
  withEntities(entities: Map<string, Entity>): GameState {
    const next = new GameState();
    next.maps = this.maps;
    next.conditions = this.conditions;
    next.units = this.units;
    next.unitFrom = this.unitFrom;
    next.entities = entities;
    return next;
  }

  /** 按当前本源推导「现在开着」的门（关联状态，不存储） */
  openDoors(): ReadonlySet<string> {
    return computeOpenDoors(this);
  }

  /**
   * 执行一次玩家输入，按动量处理循环反复推进直到稳定
   *
   * @returns `states`：每轮循环后的帧，不含起始帧，也不含「回到旧状态」的那一帧；
   * `loopFrom`：出现循环时，环在 `states` 里的起始下标（`states[loopFrom..]` 首尾相接），
   * 没有循环则为 `undefined`。
   */
  applyMovement(direction: Direction): {
    states: GameState[];
    loopFrom: number | undefined;
  } {
    return runTurn(this, direction);
  }
}
