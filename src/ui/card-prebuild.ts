import type { Group } from "three";
import { parseLevel } from "../core/level";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import type { TerrainSpec } from "../renderer/map-view";
import { disposeGroup } from "../renderer/world";
import { MAP_TINTS, makeTerrain } from "../renderer/theme";
import { planDemoScript } from "./demo-script-plan";
import type { DemoPlanOptions, DemoScriptPlan } from "./demo-script-plan";
import type { DemoSpec } from "./collectible-demo";
import { sliceScheduler, type SliceHandle } from "./slice-scheduler";

export interface CardPrebuildEntry {
  readonly key: string;
  level: LevelData | null;
  plan: DemoScriptPlan | null;
  mapIds: string[] | null;
  tints: Map<string, number>;
  /** 当前可用（未移交所有权）的预建地形组 */
  readonly terrains: Map<string, TerrainSpec>;
  handle: SliceHandle | null;
  lastUsedAt: number;
}

const MAX_CARDS = 10;
const entries = new Map<string, CardPrebuildEntry>();

function touch(e: CardPrebuildEntry): void {
  e.lastUsedAt = Date.now();
  entries.delete(e.key);
  entries.set(e.key, e);
}

function evictIfNeeded(keepKey: string): void {
  while (entries.size > MAX_CARDS) {
    const oldestKey = entries.keys().next().value as string | undefined;
    if (!oldestKey || (oldestKey === keepKey && entries.size === 1)) break;
    const old = entries.get(oldestKey);
    if (old) disposeEntry(old);
    entries.delete(oldestKey);
  }
}

function disposeEntry(e: CardPrebuildEntry): void {
  e.handle?.cancel();
  e.handle = null;
  for (const spec of e.terrains.values()) disposeGroup(spec.group);
  e.terrains.clear();
}

export function peekCardPrebuild(key: string): CardPrebuildEntry | undefined {
  const e = entries.get(key);
  if (e) touch(e);
  return e;
}

/** 消费指定地图的预建地形组（移交所有权给 WorldRenderer；本缓存后续分片会自动补货）。 */
export function consumeCardTerrain(key: string, mapId: string): Group | undefined {
  const e = entries.get(key);
  if (!e) return undefined;
  const spec = e.terrains.get(mapId);
  if (!spec) return undefined;
  e.terrains.delete(mapId);
  touch(e);
  return spec.group;
}

export function prebuiltLevelFor(key: string): LevelData | undefined {
  return peekCardPrebuild(key)?.level ?? undefined;
}

/**
 * 分片预建一张演示卡：LevelData（parseLevel）、DemoScriptPlan（纯预模拟时长/时间表）
 * 与各初始地图的 makeTerrain 地形组（每个分片只建一张图）。已完成的字段与未消费地形
 * 在重复调度或优先级调整时保留，不丢工作成果；未消费地形由 LRU 统一销毁。
 */
export function scheduleCardPrebuild(
  key: string,
  spec: DemoSpec,
  opts: DemoPlanOptions & { priority?: number; group?: string } = {},
): CardPrebuildEntry {
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      key,
      level: null,
      plan: null,
      mapIds: null,
      tints: new Map<string, number>(),
      terrains: new Map(),
      handle: null,
      lastUsedAt: Date.now(),
    };
    entries.set(key, entry);
  }
  touch(entry);
  entry.handle?.cancel();
  evictIfNeeded(key);

  let phase: "level" | "plan" | "terrain" | "done" = entry.level ? (entry.plan ? "terrain" : "plan") : "level";
  let terrainCursor = 0;
  const work = (): boolean => {
    if (entry.level === null) {
      const level = parseLevel(spec.data);
      const state = GameState.fromLevel(level);
      entry.level = level;
      entry.mapIds = [];
      let i = 0;
      for (const mapId of state.rules.maps.keys()) {
        entry.mapIds.push(mapId);
        entry.tints.set(mapId, MAP_TINTS[i++ % MAP_TINTS.length]);
      }
      phase = entry.plan ? "terrain" : "plan";
      if (phase === "plan") return false;
    }
    if (phase === "plan" && entry.plan === null) {
      entry.plan = planDemoScript(entry.level!, spec.moves, opts);
      phase = "terrain";
      return false;
    }
    while (entry.mapIds && terrainCursor < entry.mapIds.length) {
      const mapId = entry.mapIds[terrainCursor++];
      const map = entry.level!.maps.find((m) => m.id === mapId);
      if (!map || entry.terrains.has(mapId)) continue;
      const tint = entry.tints.get(mapId) ?? MAP_TINTS[0];
      entry.terrains.set(mapId, { mapId, group: makeTerrain(map.tiles, "W", tint), tint });
      if (terrainCursor >= (entry.mapIds?.length ?? 0) && phaseDone()) break;
      return false;
    }
    phase = "done";
    entry.handle = null;
    return true;
  };
  const phaseDone = () =>
    entry!.level !== null &&
    entry!.plan !== null &&
    (entry!.mapIds ?? []).every((id) => entry!.terrains.has(id));

  entry.handle = sliceScheduler.schedule(work, {
    priority: opts.priority ?? 0,
    group: opts.group ?? "card-prebuild",
  });
  return entry;
}

export function cancelCardPrebuild(key: string): void {
  const e = entries.get(key);
  if (!e) return;
  disposeEntry(e);
  entries.delete(key);
}

export function clearCardPrebuilds(): void {
  for (const e of entries.values()) disposeEntry(e);
  entries.clear();
}
