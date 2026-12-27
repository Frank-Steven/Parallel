import { isWallChar } from "./cell";
import { DIRECTION_BY_NAME, step } from "./direction";
import type { DirectionName, Orientation, Vec2 } from "./direction";

/**
 * 关卡 JSON 的数据结构，格式见 docs/level-format.md
 */
export interface MapData {
  id: string;
  /** 按行的字符画，W/# = 墙，其余字符 = 空地 */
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
  /** 状态快照：该可移动实体已被切掉；只在存档 JSON 中出现 */
  cut?: boolean;
}

/**
 * 传送门的一个「表面」：附着在一堵墙上的一个面。
 * `position` 是那堵墙所在的格，`direction` 是该面的外法线（指向相邻的空地），
 * 工作格就是 `position` 沿 `direction` 的相邻格。
 */
export interface PortalEndSpec {
  /** 所在地图，缺省为第一张地图 */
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

/** 一对双向传送门：从任一表面进去，从另一个表面出来。每一对一种颜色。 */
export interface PortalPairData {
  id: string;
  a: PortalEnd;
  b: PortalEnd;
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
 * 传送带必须有入口和出口，这些在类型上就能保证。
 *
 * `portal` 是一对双向传送门：由两端的表面定位，自己不占格，
 * 所以没有 position / map 字段；从任一表面进去，从另一个表面出来。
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
  | { type: "portal"; id: string; a: PortalEndSpec; b: PortalEndSpec }
  | (BaseObject & { type: "plate" })
  | (BaseObject & { type: "switch"; active?: boolean })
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

export interface EnterOracleCondition {
  type: "enter-oracle";
  player: string;
  /** 源地图 id（必须是关卡里声明的地图，不能是 oracle） */
  source: string;
  kind: OracleKind;
}

export interface LampsCondition {
  type: "lamps";
  /** 必须亮着的灯 */
  on: string[];
  /** 必须灭着的灯 */
  off: string[];
}

export interface MapCutCondition {
  type: "map-cut";
  map: string;
}

export interface EntityCutCondition {
  type: "entity-cut";
  player: string;
}

export interface SelfContainCondition {
  type: "self-contain";
  player: string;
}

export interface LoopCondition {
  type: "loop";
}

export type WinCondition =
  | MatchCondition
  | EnterOracleCondition
  | LampsCondition
  | MapCutCondition
  | EntityCutCondition
  | SelfContainCondition
  | LoopCondition;

export interface LevelData {
  maps: MapData[];
  objects: LevelObject[];
  conditions: WinCondition[];
  /** `parseLevel` 归一化出的双向传送门对：地图已填好，表面唯一性已校验 */
  portalPairs: PortalPairData[];
  /** 状态快照：已被切掉的地图 id（可包含 Oracle map） */
  cutMaps?: string[];
  /** 状态快照：当前状态是否由真循环产生 */
  looped?: boolean;
}

const LEVEL_CACHE_MAX = 12;
const levelCache = new Map<string, Promise<LevelData>>();

/** 清空关卡缓存（供测试隔离或清档重置用）。 */
export function clearLevelCache(): void {
  levelCache.clear();
}

/**
 * 加载关卡（带 LRU Promise 缓存，默认上限 12 个）：
 * 并发重复调用共享同一 Promise；失败（网络/解析异常）自动从缓存移除以便重试。
 * 返回的 LevelData 视为只读共享，调用方不得原地改写其地图/对象数组。
 */
export function loadLevel(url: string): Promise<LevelData> {
  const key = url.startsWith("/") ? url : `/${url}`;
  const hit = levelCache.get(key);
  if (hit) {
    // 触碰刷新 LRU 次序
    levelCache.delete(key);
    levelCache.set(key, hit);
    return hit;
  }
  const p = (async () => {
    // url 的带斜杠形式（"/1-1.json"）是存档/清单用的标识符；候选请求地址依次尝试相对文档基座与站点根路径，
    // 兼容子路径伺服、自定义协议下相对 URL 解析异常，以及静态服务器把错误路径回退成 index.html（200 但非 JSON）的情况
    const rel = key.startsWith("/") ? key.slice(1) : key;
    const rootPath = key.startsWith("/") ? key : `/${key}`;
    const candidates = /^(https?|tauri):/.test(key)
      ? [key]
      : [...new Set([rel, rootPath])];
    let lastError: unknown = null;
    for (const src of candidates) {
      try {
        const response = await fetch(src);
        if (!response.ok) {
          lastError = new Error(`无法加载关卡 ${key}: HTTP ${response.status} (${src})`);
          continue;
        }
        const data = await response.json();
        return parseLevel(data);
      } catch (err) {
        lastError = err instanceof Error ? new Error(`无法加载关卡 ${key} (${src}): ${err.message}`) : new Error(`无法加载关卡 ${key}`);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`无法加载关卡 ${key}`);
  })();
  levelCache.set(key, p);
  while (levelCache.size > LEVEL_CACHE_MAX) {
    const oldest = levelCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    levelCache.delete(oldest);
  }
  void p.catch(() => {
    if (levelCache.get(key) === p) levelCache.delete(key);
  });
  return p;
}

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requireBoolean(value: unknown, where: string): boolean {
  if (typeof value !== "boolean") {
    fail(`${where} 必须是布尔值`);
  }
  return value;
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
    !Number.isInteger(value.x) ||
    !Number.isInteger(value.y)
  ) {
    fail(`${where}.position 必须是整数 { x, y }`);
  }
  return { x: value.x as number, y: value.y as number };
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

  let rotation: number | undefined;
  if (value.rotation !== undefined) {
    if (
      typeof value.rotation !== "number" ||
      !Number.isInteger(value.rotation) ||
      value.rotation < 0 ||
      value.rotation > 3
    ) {
      fail(`${where}.orientation.rotation 必须是 0–3 的整数`);
    }
    rotation = value.rotation;
  }
  let mirrored: boolean | undefined;
  if (value.mirrored !== undefined) {
    if (typeof value.mirrored !== "boolean") {
      fail(`${where}.orientation.mirrored 必须是布尔值`);
    }
    mirrored = value.mirrored;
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

  // 传送门由两端的表面定位，自己不占格，所以没有 position / map 字段
  if (type === "portal") {
    if (raw.cut !== undefined) fail(`${where} 是传送门，不能有 cut`);
    return {
      type,
      id,
      a: parsePortalEnd(raw.a, `${where}.a`),
      b: parsePortalEnd(raw.b, `${where}.b`),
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
    cut:
      raw.cut === undefined ? undefined : requireBoolean(raw.cut, `${where}.cut`),
  };

  switch (type) {
    case "player":
    case "box":
    case "flag":
    case "plate":
    case "key":
      return { ...base, type };
    case "switch":
      return {
        ...base,
        type,
        active:
          raw.active === undefined
            ? undefined
            : requireBoolean(raw.active, `${where}.active`),
      };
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
  switch (type) {
    case "match":
      return {
        type,
        player: requireString(raw.player, `${where}.player`),
        flag: requireString(raw.flag, `${where}.flag`),
      };
    case "enter-oracle": {
      const kind = requireString(raw.kind, `${where}.kind`);
      if (kind !== "epsilon" && kind !== "infinity") {
        fail(`${where}.kind 必须是 epsilon 或 infinity`);
      }
      return {
        type,
        player: requireString(raw.player, `${where}.player`),
        source: requireString(raw.source, `${where}.source`),
        kind,
      };
    }
    case "lamps": {
      const parseList = (value: unknown, field: string): string[] => {
        if (value === undefined) return [];
        if (!Array.isArray(value)) fail(`${where}.${field} 必须是字符串数组`);
        return value.map((item, itemIndex) =>
          requireString(item, `${where}.${field}[${itemIndex}]`),
        );
      };
      return {
        type,
        on: parseList(raw.on, "on"),
        off: parseList(raw.off, "off"),
      };
    }
    case "map-cut":
      return { type, map: requireString(raw.map, `${where}.map`) };
    case "entity-cut":
    case "self-contain":
      return { type, player: requireString(raw.player, `${where}.player`) };
    case "loop":
      return { type };
    default:
      return fail(`${where}.type 未知：${type}`);
  }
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
 * 收集双向传送门对：归一化两端（地图缺省填第一张），并校验表面唯一——
 * 一个表面最多属于一对传送门（同一对的两端也不能是同一表面）。
 * 两个端点是否真的落在可以附着的墙上，属于后续校验。
 */
function collectPortalPairs(objects: LevelObject[], defaultMap: string): PortalPairData[] {
  const pairs: PortalPairData[] = [];
  const surfaces = new Map<string, string>();

  for (const object of objects) {
    if (object.type !== "portal") continue;
    const a = normalizePortalEnd(object.a, defaultMap);
    const b = normalizePortalEnd(object.b, defaultMap);
    for (const [name, end] of [
      ["a", a],
      ["b", b],
    ] as const) {
      const key = `${end.mapId}|${end.position.x},${end.position.y}|${end.direction}`;
      const owner = surfaces.get(key);
      if (owner !== undefined) {
        fail(`传送门 ${object.id} 的 ${name} 端与 ${owner} 占用同一表面`);
      }
      surfaces.set(key, `${object.id} 的 ${name} 端`);
    }
    pairs.push({ id: object.id, a, b });
  }

  return pairs;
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

  // 门格只允许空地、钥匙孔、flag 和可移动物体；静态机关不能与门重合。
  const movableTypes = new Set(["player", "box", "key", "parabox", "clone"]);
  for (const object of objects) {
    if (object.type !== "portal" && object.cut && !movableTypes.has(object.type)) {
      fail(`对象 ${object.id} 不是可移动实体，不能单独 cut`);
    }
  }
  for (const door of objects) {
    if (door.type !== "door") continue;
    const doorMap = door.map ?? maps[0].id;
    for (const other of objects) {
      if (other === door || other.type === "portal") continue;
      const otherMap = other.map ?? maps[0].id;
      if (
        otherMap !== doorMap ||
        other.position.x !== door.position.x ||
        other.position.y !== door.position.y
      ) {
        continue;
      }
      if (movableTypes.has(other.type)) continue;
      if (other.type === "flag" || other.type === "keyhole") continue;
      fail(
        `门 ${door.id} 的格子里不能放置 ${other.type} ${other.id}；` +
          "只允许空地、钥匙孔、flag 和可移动物体",
      );
    }
  }

  // 同一格最多一个占格对象。非占格装置（flag/conveyor/plate/keyhole）和门格
  // 可以和占格对象同格；cut 的实体和已锁存的钥匙不在状态里，跳过。
  const keyholeByKey = new Map<
    string,
    Extract<LevelObject, { type: "keyhole" }>
  >();
  for (const object of objects) {
    if (object.type === "keyhole") keyholeByKey.set(object.key, object);
  }
  const occupyingTypes = new Set([...movableTypes, "switch", "lamp"]);
  const occupiedCells = new Map<string, LevelObject>();
  for (const object of objects) {
    if (object.type === "portal" || object.cut) continue;
    if (!occupyingTypes.has(object.type)) continue;
    const mapId = object.map ?? maps[0].id;
    const { x, y } = object.position;
    if (object.type === "key") {
      const keyhole = keyholeByKey.get(object.id);
      if (
        keyhole &&
        (keyhole.map ?? maps[0].id) === mapId &&
        keyhole.position.x === x &&
        keyhole.position.y === y
      ) {
        continue;
      }
    }
    const key = `${mapId}|${x},${y}`;
    const existing = occupiedCells.get(key);
    if (existing) {
      fail(
        `占格对象 ${existing.id} 与 ${object.id} 不能在同一格：` +
          `${mapId} (${x}, ${y})`,
      );
    }
    occupiedCells.set(key, object);
  }

  const mapIds = new Set<string>();
  for (const map of maps) {
    if (mapIds.has(map.id)) fail(`地图 id 重复：${map.id}`);
    mapIds.add(map.id);
  }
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
    if (object.type === "portal") continue;
    if (object.map !== undefined && !placeableMaps.has(object.map)) {
      fail(`对象 ${object.id} 引用了不存在的地图：${object.map}`);
    }
  }

  const cutMaps: string[] = [];
  if (data.cutMaps !== undefined) {
    if (!Array.isArray(data.cutMaps)) fail("cutMaps 必须是字符串数组");
    const seenCut = new Set<string>();
    data.cutMaps.forEach((value, index) => {
      const id = requireString(value, `cutMaps[${index}]`);
      if (seenCut.has(id)) fail(`cutMaps 重复引用地图：${id}`);
      if (!placeableMaps.has(id)) fail(`cutMaps 引用了不存在的地图：${id}`);
      seenCut.add(id);
      cutMaps.push(id);
    });
  }
  const looped =
    data.looped === undefined ? false : requireBoolean(data.looped, "looped");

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
    if (object.type === "portal") continue;
    const map = placeableMaps.get(object.map ?? maps[0].id);
    if (!map) continue;
    const { x, y } = object.position;
    if (x < 0 || y < 0 || x >= map.width || y >= map.height) {
      fail(`对象 ${object.id} 的位置超出地图 ${map.id}`);
    }
    if (isWallChar(map.tiles[y][x])) {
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
    switch (condition.type) {
      case "match":
        if (!byId.has(condition.player)) {
          fail(`通关条件引用了不存在的实体：${condition.player}`);
        }
        if (byId.get(condition.flag)?.type !== "flag") {
          fail(`通关条件的 flag 不是目标点：${condition.flag}`);
        }
        break;
      case "enter-oracle":
        if (!byId.has(condition.player)) {
          fail(`通关条件引用了不存在的实体：${condition.player}`);
        }
        if (!mapIds.has(condition.source)) {
          fail(`通关条件的 source 不是声明地图：${condition.source}`);
        }
        break;
      case "lamps": {
        if (condition.on.length === 0 && condition.off.length === 0) {
          fail("通关条件 lamps 至少需要一盏灯");
        }
        const lamps = new Set<string>();
        for (const id of [...condition.on, ...condition.off]) {
          if (lamps.has(id)) {
            fail(`通关条件 lamps 重复引用了灯：${id}`);
          }
          lamps.add(id);
          if (byId.get(id)?.type !== "lamp") {
            fail(`通关条件 lamps 引用的不是灯：${id}`);
          }
        }
        break;
      }
      case "map-cut":
        if (!placeableMaps.has(condition.map)) {
          fail(`通关条件 map-cut 引用了不存在的地图：${condition.map}`);
        }
        break;
      case "entity-cut":
        if (!byId.has(condition.player)) {
          fail(`通关条件引用了不存在的实体：${condition.player}`);
        }
        break;
      case "self-contain":
        if (byId.get(condition.player)?.type !== "parabox") {
          fail(
            `通关条件 self-contain 引用的不是 parabox：${condition.player}`,
          );
        }
        break;
      case "loop":
        break;
    }
  }

  const portalPairs = collectPortalPairs(objects, maps[0].id);
  for (const pair of portalPairs) {
    for (const [name, end] of [
      ["a", pair.a],
      ["b", pair.b],
    ] as const) {
      const map = placeableMaps.get(end.mapId);
      if (!map) {
        fail(`传送门 ${pair.id} 的端点引用了不存在的地图：${end.mapId}`);
      }
      const { x, y } = end.position;
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) {
        fail(`传送门 ${pair.id} 的 ${name} 端超出地图 ${map.id}`);
      }
      if (!isWallChar(map.tiles[y][x])) {
        fail(`传送门 ${pair.id} 的 ${name} 端必须附着在墙上`);
      }
      const work = step(end.position, DIRECTION_BY_NAME[end.direction]);
      if (
        work.x < 0 ||
        work.y < 0 ||
        work.x >= map.width ||
        work.y >= map.height
      ) {
        fail(`传送门 ${pair.id} 的 ${name} 端工作格超出地图 ${map.id}`);
      }
      if (isWallChar(map.tiles[work.y][work.x])) {
        fail(`传送门 ${pair.id} 的 ${name} 端工作格不能是墙`);
      }
    }
  }

  return {
    maps,
    objects,
    conditions,
    portalPairs,
    cutMaps,
    looped,
  };
}
