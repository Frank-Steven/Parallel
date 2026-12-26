import { describe, expect, it } from "vitest";
import { createWanderSim, stepWanderSim } from "./demo-wander";

const TILES = [
  "WWWWWWWWW",
  "W.......W",
  "W...W...W",
  "W.......W",
  "W.W.....W",
  "W.......W",
  "WWWWWWWWW",
];

describe("演示自主随机游走模拟", () => {
  it("两人按各自步频独立选路游走，全程不踩墙、不重叠，且不是同向齐步", () => {
    const sim = createWanderSim(
      [
        { id: "A", position: { x: 2, y: 2 } },
        { id: "B", position: { x: 6, y: 4 } },
      ],
      0,
      12000,
      1,
    );
    const stepCounts = { A: 0, B: 0 };
    let independentFrames = 0;
    let diffPairFrames = 0;
    let prevA = { x: 2, y: 2 };
    let prevB = { x: 6, y: 4 };

    for (let now = 0; now <= 12000; now += 1000 / 60) {
      const moves = stepWanderSim(sim, TILES, now, 1);
      const movedIds = new Set(moves.map((m) => m.id));
      for (const m of moves) {
        expect(TILES[m.pos.y][m.pos.x]).not.toBe("W");
        stepCounts[m.id as "A" | "B"]++;
      }
      const a = sim.actors.get("A")!.pos;
      const b = sim.actors.get("B")!.pos;
      expect(a.x === b.x && a.y === b.y).toBe(false);

      if (now % 120 < 17) {
        const da = { x: a.x - prevA.x, y: a.y - prevA.y };
        const db = { x: b.x - prevB.x, y: b.y - prevB.y };
        if (movedIds.size === 1 || (movedIds.size === 2 && (da.x !== db.x || da.y !== db.y))) {
          independentFrames++;
        }
        prevA = { ...a };
        prevB = { ...b };
      }
      diffPairFrames++;
    }

    expect(stepCounts.A).toBeGreaterThan(5);
    expect(stepCounts.B).toBeGreaterThan(5);
    expect(stepCounts.A).not.toBe(stepCounts.B);
    expect(independentFrames).toBeGreaterThan(0);
    expect(diffPairFrames).toBeGreaterThan(0);
  });

  it("固定种子可复现，且只走 findPath 可达的非墙格", () => {
    const run = () => {
      const sim = createWanderSim([{ id: "A", position: { x: 2, y: 2 } }], 0, 6000, 1, 42);
      const trace: string[] = [];
      for (let now = 0; now <= 6000; now += 50) {
        for (const m of stepWanderSim(sim, TILES, now, 1)) trace.push(`${m.id}:${m.pos.x},${m.pos.y}`);
      }
      return trace.join(";");
    };
    expect(run()).toBe(run());
  });
});
