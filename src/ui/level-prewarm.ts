import type { TerrainSpec } from "../renderer/map-view";
import { disposeGroup } from "../renderer/world";
import { loadLevel } from "../core/level";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import { MAP_TINTS, makeTerrain } from "../renderer/theme";
import { sliceScheduler, type SliceHandle } from "./slice-scheduler";

interface LevelTerrainEntry {
  readonly url: string;
  readonly level: LevelData;
  maps: { id: string; tiles: string[] }[];
  tints: Map<string, number>;
  specs: Map<string, TerrainSpec>;
  handle: SliceHandle | null;
}

const MAX_LEVELS = 4;
const store = new Map<string, LevelTerrainEntry>();
const inflightPrefetch = new Set<string>();

function normalizeUrl(url: string): string {
  return url.startsWith("/") ? url : `/${url}`;
}

function ensureEntry(normalized: string, level: LevelData): LevelTerrainEntry {
  let e = store.get(normalized);
  if (e && e.level === level) {
    store.delete(normalized);
    store.set(normalized, e);
    return e;
  }
  if (e) {
    disposeEntry(e);
    store.delete(normalized);
  }
  const state = GameState.fromLevel(level);
  e = { url: normalized, level, maps: [], tints: new Map(), specs: new Map(), handle: null };
  let i = 0;
  for (const map of state.rules.maps.values()) {
    e.maps.push({ id: map.id, tiles: map.tiles });
    e.tints.set(map.id, MAP_TINTS[i++ % MAP_TINTS.length]);
  }
  store.set(normalized, e);
  evict(normalized);
  return e;
}

function evict(keepKey: string): void {
  while (store.size > MAX_LEVELS) {
    const oldest = store.keys().next().value as string | undefined;
    if (!oldest || (oldest === keepKey && store.size === 1)) break;
    const e = store.get(oldest);
    if (e) disposeEntry(e);
    store.delete(oldest);
  }
}

function disposeEntry(e: LevelTerrainEntry): void {
  e.handle?.cancel();
  e.handle = null;
  for (const spec of e.specs.values()) disposeGroup(spec.group);
  e.specs.clear();
}

/** 分片预建关卡全部规则地图地形（每步一张 makeTerrain，保留已建未消费成果）。 */
export function scheduleLevelTerrainPrebuild(
  url: string,
  level: LevelData,
  priority = 5,
): void {
  const key = normalizeUrl(url);
  const entry = ensureEntry(key, level);
  entry.handle?.cancel();

  entry.handle = sliceScheduler.schedule(
    () => {
      const next = entry.maps.find((m) => !entry.specs.has(m.id));
      if (!next) {
        entry.handle = null;
        return true;
      }
      const tint = entry.tints.get(next.id) ?? MAP_TINTS[0];
      entry.specs.set(next.id, { mapId: next.id, group: makeTerrain(next.tiles, "W", tint), tint });
      if (entry.maps.every((m) => entry.specs.has(m.id))) {
        entry.handle = null;
        return true;
      }
      return false;
    },
    { priority, group: "level-prewarm" },
  );
}

/**
 * 消费某关卡已预建的地形：仅当所有请求的 mapId 都有未消费预建地形时一次性移交所有权
 * 并返回按 mapIds 顺序排列的 TerrainSpec[]；否则返回 null（已建部分留在缓存供下次使用，
 * 同时后台分片补齐缺失项）。
 */
export function consumeLevelTerrains(
  url: string,
  level: LevelData,
  mapIds: readonly string[],
): TerrainSpec[] | null {
  const key = normalizeUrl(url);
  const e = store.get(key);
  if (!e || e.level !== level) return null;
  if (!mapIds.every((id) => e.specs.has(id))) {
    scheduleLevelTerrainPrebuild(key, level, 4);
    return null;
  }
  const out: TerrainSpec[] = [];
  for (const id of mapIds) {
    const spec = e.specs.get(id)!;
    e.specs.delete(id);
    out.push(spec);
  }
  return out;
}

/**
 * 预取关卡 JSON（走 loadLevel LRU 共享缓存）并在后台分片预建地形组。
 * 幂等去重：同一 URL 并发预取只触发一次预建调度；失败吞掉不影响正常加载流程。
 */
export function prefetchLevel(url: string, priority = 6): void {
  const key = normalizeUrl(url);
  if (inflightPrefetch.has(key)) return;
  inflightPrefetch.add(key);
  void loadLevel(key)
    .then((level) => {
      scheduleLevelTerrainPrebuild(key, level, priority);
    })
    .catch(() => {
      /* 预取失败不打扰用户，真正 startLevel 会自行加载并报错 */
    })
    .finally(() => {
      inflightPrefetch.delete(key);
    });
}

export function clearLevelPrewarms(): void {
  for (const e of store.values()) disposeEntry(e);
  store.clear();
}
