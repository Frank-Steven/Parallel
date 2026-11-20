import { DIRECTION_BY_NAME, opposite } from "./direction";
import type { Direction } from "./direction";
import { surfaceKey } from "./cell";
import type { Cell } from "./cell";
import type { Entity } from "./entity";
import type {
  LevelData,
  MapData,
  OracleKind,
  PortalUnitData,
  WinCondition,
} from "./level";

/**
 * 真 parabox / 克隆 / 每图父箱的静态索引
 * @internal 仅供 core 内部与测试使用
 */
export interface ParaboxIndex {
  /** 真 parabox id → target map id */
  readonly targets: ReadonlyMap<string, string>;
  /** 克隆 id → 父箱 id */
  readonly cloneParents: ReadonlyMap<string, string>;
  /** target map id → 真父箱 id */
  readonly parentBoxByMap: ReadonlyMap<string, string>;
}

/** 没有 parabox 的关卡使用的空索引 */
const EMPTY_PARABOX_INDEX: ParaboxIndex = {
  targets: new Map(),
  cloneParents: new Map(),
  parentBoxByMap: new Map(),
};

/**
 * 从关卡对象构建 parabox 索引
 * @param level - 关卡数据
 * @returns 真 parabox / 克隆 / 每图父箱的索引
 * @internal 仅供 core 内部构建静态规则使用
 */
export function buildParaboxIndex(level: LevelData): ParaboxIndex {
  const targets = new Map<string, string>();
  const cloneParents = new Map<string, string>();
  const parentBoxByMap = new Map<string, string>();
  for (const object of level.objects) {
    if (object.type === "parabox") {
      targets.set(object.id, object.target);
      parentBoxByMap.set(object.target, object.id);
    } else if (object.type === "clone") {
      cloneParents.set(object.id, object.of);
    }
  }
  return { targets, cloneParents, parentBoxByMap };
}

/** 运行时 Oracle 模板：5×5，中心是原 Map 箱，边界无墙 */
const ORACLE_TILES = [".....", ".....", "..W..", ".....", "....."];

/**
 * 生成一张源 map 对应的 Oracle map
 * @param sourceMapId - 源 map id
 * @param kind - Oracle 类型
 * @returns 运行时 Oracle map
 */
function makeOracleMap(sourceMapId: string, kind: OracleKind): MapData {
  return {
    id: `oracle:${sourceMapId}:${kind}`,
    tiles: [...ORACLE_TILES],
    width: 5,
    height: 5,
    oracle: { kind, sourceMapId },
  };
}

/**
 * 构造 `GameRules` 所需的静态数据
 * @internal 仅供 core 内部与测试使用
 */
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
  /** parabox 静态索引；没有 parabox 的关卡可省略 */
  parabox?: ParaboxIndex;
}

/**
 * 一关的静态规则
 * @description 地图、通关条件、传送门单元与没有本源状态的实体；由 `GameState.fromLevel` 构建一次，之后每个 `GameState` 共享同一个实例。
 * 每张源 map 的 epsilon/infinity Oracle map 在 `fromLevel` 时生成，不写在关卡 JSON 里。
 * @internal 仅供 core 内部与测试使用
 */
export class GameRules {
  /** 地图 id → 地图（含运行时生成的 Oracle map） */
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
  /** 真 parabox / 克隆 / 每图父箱的静态索引 */
  readonly parabox: ParaboxIndex;
  /** 源 map id → 运行时 Oracle map id；缺省表示该类型没有生成 */
  readonly oraclesBySource: ReadonlyMap<
    string,
    { epsilon?: string; infinity?: string }
  >;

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
    this.parabox = options.parabox ?? EMPTY_PARABOX_INDEX;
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

    const oracles = new Map<
      string,
      { epsilon?: string; infinity?: string }
    >();
    for (const map of options.maps.values()) {
      if (!map.oracle) continue;
      const entry = oracles.get(map.oracle.sourceMapId) ?? {};
      entry[map.oracle.kind] = map.id;
      oracles.set(map.oracle.sourceMapId, entry);
    }
    this.oraclesBySource = oracles;
  }

  /**
   * 从关卡数据构建静态规则
   * @param level - 关卡数据
   * @param staticEntities - 已构建的静态实体
   * @param order - 实体 id 顺序
   * @param parabox - parabox 静态索引；缺省时从关卡对象构建
   * @returns 静态规则
   */
  static fromLevel(
    level: LevelData,
    staticEntities: ReadonlyMap<string, Entity>,
    order: readonly string[],
    parabox: ParaboxIndex = buildParaboxIndex(level),
  ): GameRules {
    const maps = new Map(level.maps.map((map) => [map.id, map]));
    for (const source of level.maps) {
      for (const kind of ["epsilon", "infinity"] as const) {
        const oracle = makeOracleMap(source.id, kind);
        if (maps.has(oracle.id)) {
          throw new Error(`运行时 Oracle map id 与关卡地图冲突：${oracle.id}`);
        }
        maps.set(oracle.id, oracle);
      }
    }

    return new GameRules({
      maps,
      conditions: [...level.conditions],
      units: new Map(level.portalUnits.map((unit) => [unit.id, unit])),
      staticEntities,
      order,
      parabox,
    });
  }

  /**
   * `mapId` 的父箱 id
   * @param mapId - 空间 id
   * @returns 该空间对应真 parabox 的 id；没有父箱时为 `undefined`
   */
  parentOfMap(mapId: string): string | undefined {
    return this.parabox.parentBoxByMap.get(mapId);
  }

  /**
   * 真 parabox 的 target map id
   * @param boxId - 真 parabox id
   * @returns 目标空间 id；不是真 parabox 时为 `undefined`
   */
  targetOf(boxId: string): string | undefined {
    return this.parabox.targets.get(boxId);
  }

  /**
   * 克隆的父箱 id
   * @param cloneId - 克隆 id
   * @returns 父箱 id；不是克隆时为 `undefined`
   */
  cloneParent(cloneId: string): string | undefined {
    return this.parabox.cloneParents.get(cloneId);
  }

  /**
   * 源 map 对应的 Oracle map id
   * @param mapId - 源 map id
   * @param kind - Oracle 类型
   * @returns Oracle map id；没有生成时为 `undefined`
   */
  oracleOf(mapId: string, kind: OracleKind): string | undefined {
    return this.oraclesBySource.get(mapId)?.[kind];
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
