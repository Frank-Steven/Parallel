import type { Vec2 } from "./direction";

/**
 * 关卡 JSON 的数据结构，格式见 docs/architecture.md 的「关卡格式」一节。
 */

export interface MapData {
  id: string;
  /** 按行的字符画，W = 墙，. = 空地 */
  tiles: string[];
}

export type ObjectType =
  | "player"
  | "box"
  | "flag"
  | "conveyor"
  | "elevator"
  | "door"
  | "portal"
  | "plate"
  | "switch"
  | "keyhole"
  | "key"
  | "lamp"
  | "parabox";

/** 信号组合模式：any = 或模式，all = 且模式，见 docs/profile.md 信号系统 */
export type SignalMode = "any" | "all";

export interface LevelObject {
  type: ObjectType;
  id: string;
  position: Vec2;
  /** 所属地图 id，缺省为第一张地图 */
  map?: string;
  /** 绑定的信号源 id 列表（门、灯等受控装置使用） */
  signals?: string[];
  /** 多个信号源的组合模式，缺省为 "any" */
  signalMode?: SignalMode;
  /** 传送带等带朝向的装置使用 */
  facing?: string;
  /**
   * 角色朝向/镜像（仅 player 有效）：rotation 为顺时针 90° 的次数（0–3），
   * mirrored 为是否沿竖直轴镜像，先旋转后镜像。缺省不旋转不镜像。
   */
  orientation?: { rotation?: number; mirrored?: boolean };
}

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
}

export async function loadLevel(url: string): Promise<LevelData> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`无法加载关卡 ${url}: ${response.status}`);
  }
  return parseLevel(await response.json());
}

export function parseLevel(data: unknown): LevelData {
  const level = data as LevelData;
  if (!Array.isArray(level.maps) || level.maps.length === 0) {
    throw new Error("关卡缺少 maps");
  }
  for (const map of level.maps) {
    const width = map.tiles[0]?.length ?? 0;
    if (width === 0 || !map.tiles.every((row) => row.length === width)) {
      throw new Error(`地图 ${map.id} 的 tiles 不是等宽字符画`);
    }
  }
  if (!Array.isArray(level.objects)) {
    throw new Error("关卡缺少 objects");
  }
  if (!Array.isArray(level.conditions)) {
    throw new Error("关卡缺少 conditions");
  }
  return level;
}
