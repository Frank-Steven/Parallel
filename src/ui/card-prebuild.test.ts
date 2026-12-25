import { afterEach, describe, expect, it } from "vitest";
import { Direction } from "../core/direction";
import { clearCardPrebuilds, consumeCardTerrain, peekCardPrebuild, scheduleCardPrebuild } from "./card-prebuild";
import { sliceScheduler } from "./slice-scheduler";

const spec = {
  data: {
    maps: [{ id: "m", tiles: ["WWWWW", "W...W", "WWWWW"] }],
    objects: [{ type: "player", id: "A", map: "m", position: { x: 1, y: 1 } }],
    conditions: [],
  },
  moves: [Direction.East, Direction.East],
};

describe("card-prebuild", () => {
  afterEach(() => {
    clearCardPrebuilds();
    sliceScheduler.cancelGroup("card-prebuild");
  });

  it("分片构建 level/plan/terrains，消费后移交所有权且可补货", () => {
    scheduleCardPrebuild("k1", spec, { holdMs: 100, stepGapMs: 200 });
    for (let i = 0; i < 20; i++) sliceScheduler.pump();
    const e = peekCardPrebuild("k1")!;
    expect(e.level).not.toBeNull();
    expect(e.plan).not.toBeNull();
    expect(e.terrains.size).toBe(1);

    const g = consumeCardTerrain("k1", "m");
    expect(g).toBeDefined();
    expect(consumeCardTerrain("k1", "m")).toBeUndefined();
    expect(peekCardPrebuild("k1")!.level).toBe(e.level);

    // 重新调度补货，已解析的 level 复用，只重建缺失地形
    scheduleCardPrebuild("k1", spec, { holdMs: 100, stepGapMs: 200 });
    for (let i = 0; i < 10; i++) sliceScheduler.pump();
    expect(peekCardPrebuild("k1")!.level).toBe(e.level);
    expect(peekCardPrebuild("k1")!.terrains.size).toBe(1);
    // 清理池时销毁补货的新组而不影响已移交的组
    clearCardPrebuilds();
    expect(g!.children.length).toBeGreaterThan(0);
  });
});
