import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Direction, sameCell } from "./direction";
import { parseLevel } from "./level";
import type { LevelData } from "./level";
import { GameState } from "./state";
import { gameStateJson } from "./state-json";
import { stateHash } from "./turn";

const LEVELS_DIR = join(import.meta.dirname, "../../levels");

function loadLevelFile(file: string): LevelData {
  return parseLevel(JSON.parse(readFileSync(join(LEVELS_DIR, file), "utf-8")));
}

function expectRoundTrip(state: GameState, level: LevelData): string {
  const text = gameStateJson(state, level);
  const parsed = parseLevel(JSON.parse(text));
  const restored = GameState.fromLevel(parsed);

  expect(stateHash(restored)).toBe(stateHash(state));
  expect(restored.looped).toBe(state.looped);
  expect([...restored.cutMaps].sort()).toEqual([...state.cutMaps].sort());
  expect(restored.statefulEntities().size).toBe(state.statefulEntities().size);
  for (const entity of state.statefulEntities().values()) {
    const copy = restored.statefulEntities().get(entity.id);
    expect(copy).toBeDefined();
    expect(copy!.mapId).toBe(entity.mapId);
    expect(sameCell(copy!.position, entity.position)).toBe(true);
    expect(copy!.orientation).toEqual(entity.orientation);
  }
  for (const [id, active] of state.switchLatches()) {
    expect(restored.switchLatches().get(id)).toBe(active);
  }
  return text;
}

describe("gameStateJson", () => {
  it("初始与移动后状态可回读（含 parabox / 克隆 / 传送门关卡）", () => {
    const dirs: Direction[] = [
      Direction.North,
      Direction.East,
      Direction.South,
      Direction.West,
    ];
    for (const file of ["1-1.json", "2-3.json", "4-1.json", "4-2.json"]) {
      const level = loadLevelFile(file);
      let state = GameState.fromLevel(level);
      expectRoundTrip(state, level);
      for (const direction of dirs) {
        const result = state.applyMovement(direction);
        state = result.states.at(-1) ?? state;
        expectRoundTrip(state, level);
      }
    }
  });

  it("保留开关锁存、朝向、looped、切图与被切实体 cut", () => {
    const level = parseLevel({
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] }],
      objects: [
        {
          type: "player",
          id: "A",
          position: { x: 1, y: 1 },
          orientation: { rotation: 1, mirrored: true },
        },
        { type: "box", id: "b", position: { x: 2, y: 1 } },
        {
          type: "conveyor",
          id: "c",
          position: { x: 3, y: 1 },
          entrance: "west",
          exit: "north",
        },
        { type: "switch", id: "s", position: { x: 4, y: 1 }, active: true },
        { type: "door", id: "d", position: { x: 5, y: 1 }, signals: ["s"], signalMode: "all" },
      ],
      conditions: [{ type: "map-cut", map: "m" }],
      looped: true,
    });
    const base = GameState.fromLevel(level);
    // 模拟关门切开 b：从动态实体表移除；再切掉一张 Oracle map
    const dynamic = new Map(base.statefulEntities());
    dynamic.delete("b");
    const state = base
      .withEntities(dynamic)
      .withCutMaps(new Set(["oracle:m:epsilon"]));

    const text = expectRoundTrip(state, level);
    expect(text).toContain('"cut": true');
    expect(text).toContain('"looped": true');
    expect(text).toContain('"active": true');
    expect(text).toContain('"mirrored": true');
    expect(text).toContain('"signalMode": "all"');
  });

  it("静态装置与 clone 只输出关卡格式允许的字段", () => {
    const level = loadLevelFile("4-1.json");
    const state = GameState.fromLevel(level);
    const raw = JSON.parse(gameStateJson(state, level)) as {
      maps: Record<string, unknown>[];
      objects: Record<string, unknown>[];
    };
    for (const map of raw.maps) {
      expect(Object.keys(map).sort()).toEqual(["id", "tiles"]);
    }
    for (const obj of raw.objects) {
      if (obj.type === "clone") expect(obj).not.toHaveProperty("target");
      if (obj.type !== "clone") expect(obj).not.toHaveProperty("of");
      if (obj.type === "portal") {
        expect(obj).not.toHaveProperty("position");
        expect(obj).not.toHaveProperty("cut");
      }
      if (obj.orientation) {
        const spec = obj.orientation as { rotation?: number; mirrored?: boolean };
        expect(spec.rotation !== undefined || spec.mirrored === true).toBe(true);
      }
    }
  });
});
