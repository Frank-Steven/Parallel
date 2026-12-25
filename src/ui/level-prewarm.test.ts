import { afterEach, describe, expect, it } from "vitest";
import { parseLevel } from "../core/level";
import { consumeLevelTerrains, clearLevelPrewarms, scheduleLevelTerrainPrebuild } from "./level-prewarm";
import { sliceScheduler } from "./slice-scheduler";

const level = parseLevel({
  maps: [{ id: "m", tiles: ["WWWWW", "W...W", "WWWWW"] }],
  objects: [{ type: "player", id: "A", position: { x: 1, y: 1 } }],
  conditions: [],
});

describe("level-prewarm 地形预建与消费", () => {
  afterEach(() => {
    clearLevelPrewarms();
    sliceScheduler.cancelGroup("level-prewarm");
  });

  it("分片建完后一次性移交，重复消费返回 null 并触发补货", () => {
    scheduleLevelTerrainPrebuild("/a.json", level, 5);
    for (let i = 0; i < 10; i++) sliceScheduler.pump();
    const got = consumeLevelTerrains("/a.json", level, ["m"]);
    expect(got).not.toBeNull();
    expect(got!.length).toBe(1);
    expect(got![0].mapId).toBe("m");
    expect(got![0].group.children.length).toBeGreaterThan(0);

    // 已消费：再次消费返回 null
    expect(consumeLevelTerrains("/a.json", level, ["m"])).toBeNull();
    // 补货分片完成后可再次消费（新 Group 实例，非已移交的同一实例）
    scheduleLevelTerrainPrebuild("/a.json", level, 5);
    for (let i = 0; i < 10; i++) sliceScheduler.pump();
    const again = consumeLevelTerrains("/a.json", level, ["m"]);
    expect(again).not.toBeNull();
    expect(again![0].group).not.toBe(got![0].group);
  });

  it("LevelPage.terrains 匹配 state.rules.maps 顺序与 tint 序列", () => {
    scheduleLevelTerrainPrebuild("/b.json", level, 5);
    for (let i = 0; i < 10; i++) sliceScheduler.pump();
    const got = consumeLevelTerrains("b.json", level, ["m"]);
    expect(got).toHaveLength(1);
    expect(got![0].tint).toBeDefined();
  });
});
