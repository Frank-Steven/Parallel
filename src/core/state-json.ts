import { normalizeOrientation } from "./level";
import type { LevelData, LevelObject, PortalEndSpec } from "./level";
import type { GameState } from "./state";

const MOVABLE_TYPES = new Set(["player", "box", "key", "parabox", "clone"]);

function portalEndJson(end: PortalEndSpec, defaultMap: string) {
  return {
    mapId: end.mapId ?? defaultMap,
    position: { x: end.position.x, y: end.position.y },
    direction: end.direction,
  };
}

function objectJson(
  object: LevelObject,
  state: GameState,
  defaultMap: string,
): Record<string, unknown> {
  if (object.type === "portal") {
    return {
      type: object.type,
      id: object.id,
      a: portalEndJson(object.a, defaultMap),
      b: portalEndJson(object.b, defaultMap),
    };
  }

  const entity =
    state.statefulEntities().get(object.id) ??
    state.rules.staticEntities.get(object.id);
  const position = entity?.position ?? object.position;
  const orientation =
    entity?.orientation ?? normalizeOrientation(object.orientation);
  const out: Record<string, unknown> = {
    type: object.type,
    id: object.id,
    map: entity?.mapId ?? object.map ?? defaultMap,
    position: { x: position.x, y: position.y },
  };
  // 被切掉的实体已从状态表中移除；静态装置不可单独 cut（parseLevel 限制）
  if (!entity && MOVABLE_TYPES.has(object.type)) out.cut = true;
  if (orientation.rotation !== 0 || orientation.mirrored) {
    out.orientation = {
      ...(orientation.rotation !== 0 ? { rotation: orientation.rotation } : {}),
      ...(orientation.mirrored ? { mirrored: true } : {}),
    };
  }

  switch (object.type) {
    case "conveyor":
      out.entrance = object.entrance;
      out.exit = object.exit;
      break;
    case "door":
    case "lamp":
      out.signals = [...object.signals];
      if (object.signalMode === "all") out.signalMode = "all";
      break;
    case "switch":
      if (state.switchLatches().get(object.id)) out.active = true;
      break;
    case "keyhole":
      out.key = object.key;
      break;
    case "parabox":
      out.target = object.target;
      break;
    case "clone":
      out.of = object.of;
      break;
    default:
      break;
  }
  return out;
}

/**
 * 把当前游戏状态导出成可直接作为关卡文件打开的 JSON 字符串
 * @description 与后端 solver 的 `levelStateJson`（solver/src/cli/state-json.cpp）格式一致：
 * 地图、静态装置参数与通关条件沿用原关卡；动态实体输出当前位置、朝向、
 * 开关锁存（`active`）、实体 `cut`、`cutMaps` 与 `looped`。
 */
export function gameStateJson(state: GameState, level: LevelData): string {
  const defaultMap = level.maps[0].id;
  const snapshot: Record<string, unknown> = {
    maps: level.maps.map((map) => ({ id: map.id, tiles: [...map.tiles] })),
    objects: level.objects.map((object) =>
      objectJson(object, state, defaultMap),
    ),
    conditions: level.conditions,
  };
  if (state.cutMaps.size > 0) snapshot.cutMaps = [...state.cutMaps];
  if (state.looped) snapshot.looped = true;
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}
