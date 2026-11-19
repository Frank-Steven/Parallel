import { DIRECTION_BY_NAME, opposite } from "./direction";
import type { Direction } from "./direction";
import { surfaceKey } from "./cell";
import type { Cell } from "./cell";
import type { Entity } from "./entity";
import type { LevelData, MapData, PortalUnitData, WinCondition } from "./level";

/** 构造 `GameRules` 所需的静态数据 */
export interface GameRulesOptions {
  /** 地图 id → 地图 */
  maps: ReadonlyMap<string, MapData>;
  /** 通关条件 */
  conditions: readonly WinCondition[];
  /** 传送门单元 id → 单元 */
  units: ReadonlyMap<string, PortalUnitData>;
  /** 位置固定的实体；开关锁存态在 `GameState.latchStates`，钥匙孔激活态由钥匙位置推导 */
  staticEntities: ReadonlyMap<string, Entity>;
  /** 实体 id 的关卡对象顺序 */
  order: readonly string[];
}

/**
 * 一关的静态规则
 * @description 地图、通关条件、传送门单元与没有本源状态的实体；由 `GameState.fromLevel` 构建一次，之后每个 `GameState` 共享同一个实例。
 */
export class GameRules {
  /** 地图 id → 地图 */
  readonly maps: ReadonlyMap<string, MapData>;
  /** 通关条件 */
  readonly conditions: readonly WinCondition[];
  /** 传送门单元 id → 单元 */
  readonly units: ReadonlyMap<string, PortalUnitData>;
  /** 表面 → 以它为入口的单元；一个表面最多一条，见关卡校验 */
  readonly unitFrom: ReadonlyMap<string, PortalUnitData>;
  /** 位置固定的实体：flag/conveyor/door/plate/switch/keyhole/lamp；开关锁存态在 `GameState.latchStates`，钥匙孔激活态由钥匙位置推导 */
  readonly staticEntities: ReadonlyMap<string, Entity>;
  /** 实体 id 的关卡对象顺序，供合并视图保持遍历顺序 */
  readonly order: readonly string[];

  /**
   * 构建静态规则并索引传送门表面
   * @param options - 静态数据
   */
  constructor(options: GameRulesOptions) {
    this.maps = options.maps;
    this.conditions = options.conditions;
    this.units = options.units;
    this.staticEntities = options.staticEntities;
    this.order = options.order;
    this.unitFrom = new Map(
      [...options.units.values()].map((unit) => [
        surfaceKey(
          unit.from.mapId,
          unit.from.position,
          DIRECTION_BY_NAME[unit.from.direction],
        ),
        unit,
      ]),
    );
  }

  /**
   * 从关卡数据构建静态规则
   * @param level - 关卡数据
   * @param staticEntities - 已构建的静态实体
   * @param order - 实体 id 顺序
   * @returns 静态规则
   */
  static fromLevel(
    level: LevelData,
    staticEntities: ReadonlyMap<string, Entity>,
    order: readonly string[],
  ): GameRules {
    return new GameRules({
      maps: new Map(level.maps.map((map) => [map.id, map])),
      conditions: [...level.conditions],
      units: new Map(level.portalUnits.map((unit) => [unit.id, unit])),
      staticEntities,
      order,
    });
  }

  /**
   * 走进 `cell`（朝 `direction`）时会命中的传送门单元
   * @description 表面附着在 `cell` 上，外法线指回来处，所以查表的法线是 `opposite(direction)`。
   * @param cell - 目标格
   * @param direction - 进入方向
   * @returns 命中的单元，没有则为 `undefined`
   */
  unitEntering(cell: Cell, direction: Direction): PortalUnitData | undefined {
    return this.unitFrom.get(
      surfaceKey(cell.mapId, cell.position, opposite(direction)),
    );
  }
}
