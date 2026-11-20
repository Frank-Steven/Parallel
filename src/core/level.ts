import { DIRECTION_BY_NAME, DIRECTION_NAMES, oppositeName } from "./direction";
import type { DirectionName, Orientation, Vec2 } from "./direction";

/**
 * 关卡 JSON 的数据结构，格式见 docs/level-format.md
 */
export interface MapData {
  id: string;
  /** 按行的字符画，W = 墙，. = 空地 */
  tiles: string[];
  /** 列数，由 `tiles` 推导，不写在 JSON 里 */
  width: number;
  /** 行数，由 `tiles` 推导，不写在 JSON 里 */
  height: number;
  /** 运行时生成的 Oracle map 元数据；关卡 JSON 不写 */
  oracle?: {
    kind: OracleKind;
    sourceMapId: string;
  };
}

/** Oracle（神谕）空间的类型 */
export type OracleKind = "epsilon" | "infinity";

/** 运行时 Oracle 模板：5×5，中心是原 Map 箱（墙），边界无墙 */
const ORACLE_TILES = [".....", ".....", "..W..", ".....", "....."];

/** 源地图的运行时 Oracle map id（JSON 里引用 Oracle 空间也用这个名字） */
export function oracleMapId(sourceMapId: string, kind: OracleKind): string {
  return `oracle:${sourceMapId}:${kind}`;
}

/**
 * 生成一张源 map 对应的运行时 Oracle map。
 * 不写在关卡 JSON 的 `maps` 里（由 GameRules 为每张源地图生成），
 * 但对象的 `map` 可以按 id 引用它，把物体配置进 Oracle 空间。
 */
export function makeOracleMap(sourceMapId: string, kind: OracleKind): MapData {
  return {
    id: oracleMapId(sourceMapId, kind),
    tiles: [...ORACLE_TILES],
    width: 5,
    height: 5,
    oracle: { kind, sourceMapId },
  };
}

/** 信号组合模式：any = 或模式，all = 且模式，见 docs/profile.md 信号系统 */
export type SignalMode = "any" | "all";

/**
 * 朝向/镜像声明：rotation 为顺时针 90° 的次数（0–3），
 * mirrored 为是否沿竖直轴镜像，先旋转后镜像。缺省不旋转不镜像。
 */
export interface OrientationSpec {
  rotation?: number;
  mirrored?: boolean;
}

/** 把关卡 JSON 的朝向声明规范化为运行时朝向（rotation 取 0–3，缺省不旋转不镜像） */
export function normalizeOrientation(
  spec: OrientationSpec | undefined,
): Orientation {
  const rotation = (((spec?.rotation ?? 0) % 4) + 4) % 4;
  return {
    rotation: rotation as Orientation["rotation"],
    mirrored: spec?.mirrored ?? false,
  };
}

/** 所有关卡对象共有的字段。 */
export interface BaseObject {
  id: string;
  position: Vec2;
  /** 所属地图 id，缺省为第一张地图 */
  map?: string;
  /** 朝向/镜像。玩家输入变换与 parabox/克隆的进/出几何使用，其余类型保留但不使用。 */
  orientation?: OrientationSpec;
}

/**
 * 传送门的一个「表面」：附着在一堵墙上的一个面。
 * `position` 是那堵墙所在的格，`direction` 是该面的外法线（指向相邻的空地），
 * 工作格就是 `position` 沿 `direction` 的相邻格。
 */
export interface PortalEndSpec {
  /** 所在地图，缺省为对象自身的地图（再缺省为第一张地图） */
  mapId?: string;
  position: Vec2;
  direction: DirectionName;
}

/** 展开后的传送门端点：地图已填好。 */
export interface PortalEnd {
  mapId: string;
  position: Vec2;
  direction: DirectionName;
}

/** 一条单向通道：从 `from` 这个表面进去，从 `to` 这个表面出来。 */
export interface PortalUnitData {
  id: string;
  from: PortalEnd;
  to: PortalEnd;
}

/** 传送门块某个面的出口：另一个传送门块及其面。 */
export interface PortalExitSpec {
  block: string;
  face: DirectionName;
}

/** 受信号控制的装置（门、灯）共有的字段。 */
interface Signalled {
  /** 绑定的信号源 id 列表 */
  signals: string[];
  /** 多个信号源的组合模式，缺省为 "any" */
  signalMode?: SignalMode;
}

/**
 * 关卡对象。按 `type` 判别，每种装置只带自己的字段——
 * 传送带必须有入口和出口，传送门必须有配对，这些在类型上就能保证。
 *
 * `portal` 是按格书写的传送门块（糖），`parseLevel` 会把它展开成单向通道单元；
 * `portalUnit` 是不占格的通道本体，由两端的表面定位。
 */
export type LevelObject =
  | (BaseObject & { type: "player" })
  | (BaseObject & { type: "box" })
  | (BaseObject & { type: "flag" })
  | (BaseObject & {
      type: "conveyor";
      entrance: DirectionName;
      exit: DirectionName;
    })
  | (BaseObject & Signalled & { type: "door" })
  | (BaseObject & Signalled & { type: "lamp" })
  | (BaseObject & {
      type: "portal";
      /** 直线对穿的传送门块，与 `routes` 二选一 */
      pair?: string;
      /** 逐个面指定出口，与 `pair` 二选一 */
      routes?: Partial<Record<DirectionName, PortalExitSpec>>;
    })
  | { type: "portalUnit"; id: string; from: PortalEndSpec; to: PortalEndSpec }
  | (BaseObject & { type: "plate" })
  | (BaseObject & { type: "switch" })
  | (BaseObject & { type: "keyhole"; key: string })
  | (BaseObject & { type: "key" })
  | (BaseObject & { type: "parabox"; target: string })
  | (BaseObject & { type: "clone"; of: string });

export type ObjectType = LevelObject["type"];

export interface MatchCondition {
  type: "match";
  player: string;
  flag: string;
}

export type WinCondition = MatchCondition;

export interface LevelData {
  maps: MapData[];
  objects: LevelObject[];
  conditions: WinCondition[];
  /** `parseLevel` 展开出的传送门单元：`portal` 块已按 `pair`/`routes` 展开，`portalUnit` 已归一化 */
  portalUnits: PortalUnitData[];
}

export async function loadLevel(url: string): Promise<LevelData> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`无法加载关卡 ${url}: ${response.status}`);
  }
  return parseLevel(await response.json());
}

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requireString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(`${where} 必须是非空字符串`);
  }
  return value;
}

function requirePosition(value: unknown, where: string): Vec2 {
  if (
    !isRecord(value) ||
    typeof value.x !== "number" ||
    typeof value.y !== "number"
  ) {
    fail(`${where}.position 必须是 { x, y }`);
  }
  return { x: value.x, y: value.y };
}

function requireDirectionName(value: unknown, where: string): DirectionName {
  if (typeof value !== "string" || !Object.hasOwn(DIRECTION_BY_NAME, value)) {
    fail(`${where} 必须是 north / south / east / west`);
  }
  return value as DirectionName;
}

function parseSignalMode(
  value: unknown,
  where: string,
): SignalMode | undefined {
  if (value === undefined) return undefined;
  if (value !== "any" && value !== "all") {
    fail(`${where}.signalMode 必须是 "any" 或 "all"`);
  }
  return value;
}

function parseSignals(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail(`${where}.signals 必须是非空数组`);
  }
  return value.map((signal, index) =>
    requireString(signal, `${where}.signals[${index}]`),
  );
}

function parseOrientation(
  value: unknown,
  where: string,
): OrientationSpec | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail(`${where}.orientation 必须是对象`);

  const rotation = value.rotation;
  if (rotation !== undefined && typeof rotation !== "number") {
    fail(`${where}.orientation.rotation 必须是数字`);
  }
  const mirrored = value.mirrored;
  if (mirrored !== undefined && typeof mirrored !== "boolean") {
    fail(`${where}.orientation.mirrored 必须是布尔值`);
  }
  return { rotation, mirrored };
}

function parsePortalEnd(value: unknown, where: string): PortalEndSpec {
  if (!isRecord(value)) fail(`${where} 必须是 { mapId, position, direction }`);

  return {
    direction: requireDirectionName(value.direction, `${where}.direction`),
    position: requirePosition(value.position, where),
    mapId:
      value.mapId === undefined
        ? undefined
        : requireString(value.mapId, `${where}.mapId`),
  };
}

function parsePortalRoutes(
  value: unknown,
  where: string,
): Partial<Record<DirectionName, PortalExitSpec>> {
  if (!isRecord(value)) fail(`${where} 必须是对象`);

  const routes: Partial<Record<DirectionName, PortalExitSpec>> = {};
  for (const [face, exit] of Object.entries(value)) {
    if (!Object.hasOwn(DIRECTION_BY_NAME, face)) {
      fail(`${where} 的键必须是 north / south / east / west：${face}`);
    }
    if (!isRecord(exit)) fail(`${where}.${face} 必须是 { block, face }`);

    routes[face as DirectionName] = {
      block: requireString(exit.block, `${where}.${face}.block`),
      face: requireDirectionName(exit.face, `${where}.${face}.face`),
    };
  }

  if (Object.keys(routes).length === 0) fail(`${where} 至少要指定一个面`);
  return routes;
}

function parseMap(raw: unknown, index: number): MapData {
  if (!isRecord(raw)) fail(`maps[${index}] 必须是对象`);

  const id = requireString(raw.id, `maps[${index}].id`);
  if (!Array.isArray(raw.tiles) || raw.tiles.length === 0) {
    fail(`地图 ${id} 缺少 tiles`);
  }

  const tiles = raw.tiles.map((row, rowIndex) =>
    requireString(row, `地图 ${id} 的 tiles[${rowIndex}]`),
  );
  const width = tiles[0].length;
  if (!tiles.every((row) => row.length === width)) {
    fail(`地图 ${id} 的 tiles 不是等宽字符画`);
  }
  return { id, tiles, width, height: tiles.length };
}

function parseObject(raw: unknown, index: number): LevelObject {
  const where = `objects[${index}]`;
  if (!isRecord(raw)) fail(`${where} 必须是对象`);

  const id = requireString(raw.id, `${where}.id`);
  const type = requireString(raw.type, `${where}.type`);

  // 传送门单元由两端的表面定位，自己不占格，所以没有 position / map 字段
  if (type === "portalUnit") {
    return {
      type,
      id,
      from: parsePortalEnd(raw.from, `${where}.from`),
      to: parsePortalEnd(raw.to, `${where}.to`),
    };
  }

  const base: BaseObject = {
    id,
    position: requirePosition(raw.position, where),
    map:
      raw.map === undefined
        ? undefined
        : requireString(raw.map, `${where}.map`),
    orientation: parseOrientation(raw.orientation, where),
  };

  switch (type) {
    case "player":
    case "box":
    case "flag":
    case "plate":
    case "switch":
    case "key":
      return { ...base, type };
    case "conveyor":
      return {
        ...base,
        type,
        entrance: requireDirectionName(raw.entrance, `${where}.entrance`),
        exit: requireDirectionName(raw.exit, `${where}.exit`),
      };
    case "door":
      return {
        ...base,
        type,
        signals: parseSignals(raw.signals, where),
        signalMode: parseSignalMode(raw.signalMode, where),
      };
    case "lamp":
      return {
        ...base,
        type,
        signals: parseSignals(raw.signals, where),
        signalMode: parseSignalMode(raw.signalMode, where),
      };
    case "portal": {
      const pair =
        raw.pair === undefined
          ? undefined
          : requireString(raw.pair, `${where}.pair`);
      const routes =
        raw.routes === undefined
          ? undefined
          : parsePortalRoutes(raw.routes, `${where}.routes`);

      if (pair === undefined && routes === undefined) {
        fail(`${where} 必须提供 pair 或 routes`);
      }
      if (pair !== undefined && routes !== undefined) {
        fail(`${where} 不能同时提供 pair 和 routes`);
      }
      return { ...base, type, pair, routes };
    }
    case "keyhole":
      return { ...base, type, key: requireString(raw.key, `${where}.key`) };
    case "parabox":
      return {
        ...base,
        type,
        target: requireString(raw.target, `${where}.target`),
      };
    case "clone":
      if (raw.target !== undefined) {
        fail(`${where} 是克隆，不能有 target`);
      }
      return { ...base, type, of: requireString(raw.of, `${where}.of`) };
    default:
      return fail(`${where}.type 未知：${type}`);
  }
}

function parseCondition(raw: unknown, index: number): WinCondition {
  const where = `conditions[${index}]`;
  if (!isRecord(raw)) fail(`${where} 必须是对象`);

  const type = requireString(raw.type, `${where}.type`);
  if (type !== "match") fail(`${where}.type 未知：${type}`);

  return {
    type: "match",
    player: requireString(raw.player, `${where}.player`),
    flag: requireString(raw.flag, `${where}.flag`),
  };
}

function normalizePortalEnd(
  spec: PortalEndSpec,
  defaultMap: string,
): PortalEnd {
  return {
    mapId: spec.mapId ?? defaultMap,
    position: spec.position,
    direction: spec.direction,
  };
}

/**
 * 收集传送门单元：`portalUnit` 原样归一化，`portal` 块按 `pair`/`routes` 展开成 4 个面的通道。
 *
 * 这里只做展开所必需的引用检查（目标存在且是传送门块、单元 id 唯一）；
 * 两个端点是否真的落在可以附着的墙上，属于后续校验。
 */
function collectPortalUnits(
  objects: LevelObject[],
  byId: Map<string, LevelObject>,
  defaultMap: string,
): PortalUnitData[] {
  const units: PortalUnitData[] = [];
  const ids = new Set<string>();

  const add = (unit: PortalUnitData, where: string): void => {
    if (ids.has(unit.id)) {
      fail(`${where} 产生的传送门单元 id 重复：${unit.id}`);
    }
    ids.add(unit.id);
    units.push(unit);
  };

  const portalBlock = (id: string, where: string) => {
    const object = byId.get(id);
    if (object === undefined) fail(`${where} 引用了不存在的传送门块：${id}`);
    if (object.type !== "portal") fail(`${where} 引用的 ${id} 不是传送门块`);
    return object;
  };

  for (const object of objects) {
    if (object.type === "portalUnit") {
      add(
        {
          id: object.id,
          from: normalizePortalEnd(object.from, defaultMap),
          to: normalizePortalEnd(object.to, defaultMap),
        },
        `传送门单元 ${object.id}`,
      );
      continue;
    }
    if (object.type !== "portal") continue;

    for (const face of DIRECTION_NAMES) {
      const where = `传送门 ${object.id} 的 ${face} 面`;
      const exit = object.routes
        ? object.routes[face]
        : object.pair === undefined
          ? undefined
          : { block: object.pair, face: oppositeName(face) };
      if (exit === undefined) continue;

      const block = portalBlock(exit.block, where);
      add(
        {
          id: `${object.id}:${face}`,
          from: {
            mapId: object.map ?? defaultMap,
            position: object.position,
            direction: face,
          },
          to: {
            mapId: block.map ?? defaultMap,
            position: block.position,
            direction: exit.face,
          },
        },
        where,
      );
    }
  }

  return units;
}

/** 校验并规范化关卡 JSON。任何结构或引用错误都会在加载阶段抛出。 */
export function parseLevel(data: unknown): LevelData {
  if (!isRecord(data)) fail("关卡必须是对象");

  const {
    maps: rawMaps,
    objects: rawObjects,
    conditions: rawConditions,
  } = data;

  if (!Array.isArray(rawMaps) || rawMaps.length === 0) {
    fail("关卡缺少 maps");
  }
  const maps = rawMaps.map((map, index) => parseMap(map, index));

  for (const map of maps) {
    if (map.width % 2 === 0 || map.height % 2 === 0) {
      fail(`地图 ${map.id} 的宽高必须是奇数：${map.width}×${map.height}`);
    }
  }

  if (!Array.isArray(rawObjects)) fail("关卡缺少 objects");
  const objects = rawObjects.map((object, index) => parseObject(object, index));

  const byId = new Map<string, LevelObject>();
  for (const object of objects) {
    if (byId.has(object.id)) fail(`对象 id 重复：${object.id}`);
    byId.set(object.id, object);
  }

  const mapIds = new Set(maps.map((map) => map.id));
  // 对象的 map 除关卡地图外，还可以引用运行时 Oracle map
  // （GameRules 为每张源地图生成 epsilon/infinity 两种，见 makeOracleMap）
  const placeableMaps = new Map(maps.map((map) => [map.id, map]));
  for (const source of maps) {
    for (const kind of ["epsilon", "infinity"] as const) {
      const oracle = makeOracleMap(source.id, kind);
      if (!placeableMaps.has(oracle.id)) placeableMaps.set(oracle.id, oracle);
    }
  }
  for (const object of objects) {
    if (object.type === "portalUnit") continue;
    if (object.map !== undefined && !placeableMaps.has(object.map)) {
      fail(`对象 ${object.id} 引用了不存在的地图：${object.map}`);
    }
  }

  const parentByMap = new Map<string, string>();
  for (const object of objects) {
    if (object.type !== "parabox") continue;
    if (!mapIds.has(object.target)) {
      fail(`parabox ${object.id} 的 target 不是已存在的地图：${object.target}`);
    }
    const existing = parentByMap.get(object.target);
    if (existing !== undefined) {
      fail(`地图 ${object.target} 有多个父箱：${existing} 和 ${object.id}`);
    }
    parentByMap.set(object.target, object.id);
  }

  for (const object of objects) {
    if (object.type !== "clone") continue;
    const parent = byId.get(object.of);
    if (parent?.type !== "parabox") {
      fail(`克隆 ${object.id} 的 of 不是 parabox：${object.of}`);
    }
  }

  for (const object of objects) {
    if (
      object.type !== "player" &&
      object.type !== "box" &&
      object.type !== "key" &&
      object.type !== "parabox" &&
      object.type !== "clone"
    ) {
      continue;
    }
    const map = placeableMaps.get(object.map ?? maps[0].id);
    if (!map) continue;
    const { x, y } = object.position;
    if (x < 0 || y < 0 || x >= map.width || y >= map.height) {
      fail(`对象 ${object.id} 的位置超出地图 ${map.id}`);
    }
    if (map.tiles[y][x] === "W") {
      fail(`对象 ${object.id} 不能放在墙上`);
    }
  }

  const keyholeKeys = new Set<string>();
  for (const object of objects) {
    if (object.type !== "keyhole") continue;
    const key = byId.get(object.key);
    if (key?.type !== "key") {
      fail(`钥匙孔 ${object.id} 引用的不是钥匙：${object.key}`);
    }
    if (keyholeKeys.has(object.key)) {
      fail(`钥匙 ${object.key} 被多个钥匙孔引用`);
    }
    keyholeKeys.add(object.key);
  }

  if (!Array.isArray(rawConditions)) fail("关卡缺少 conditions");
  const conditions = rawConditions.map((condition, index) =>
    parseCondition(condition, index),
  );

  for (const condition of conditions) {
    if (!byId.has(condition.player)) {
      fail(`通关条件引用了不存在的实体：${condition.player}`);
    }
    if (byId.get(condition.flag)?.type !== "flag") {
      fail(`通关条件的 flag 不是目标点：${condition.flag}`);
    }
  }

  return {
    maps,
    objects,
    conditions,
    portalUnits: collectPortalUnits(objects, byId, maps[0].id),
  };
}
