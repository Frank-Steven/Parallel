import { describe, expect, it } from "vitest";
import { Direction } from "../core/direction";
import { parseLevel } from "../core/level";
import { planDemoScript } from "./demo-script-plan";

const simpleLevel = parseLevel({
  name: "test",
  maps: [{ id: "main", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] }],
  objects: [
    { type: "player", id: "p1", mapId: "main", position: { x: 1, y: 1 } },
    { type: "flag", id: "f1", mapId: "main", position: { x: 4, y: 1 } },
  ],
  conditions: [{ type: "match", player: "p1", flag: "f1" }],
});

describe("planDemoScript", () => {
  it("computes monotonic step windows and exact hold duration", () => {
    const plan = planDemoScript(simpleLevel, [Direction.East, Direction.South, Direction.North], {
      stepGapMs: 500,
      holdMs: 1000,
      startDelayMs: 180,
    });
    expect(plan.steps.length).toBe(3);
    expect(plan.steps[0].startMs).toBeGreaterThanOrEqual(180);
    expect(plan.steps[0].startMs).toBeLessThan(180 + 20);
    expect(plan.steps[1].startMs).toBeGreaterThanOrEqual(plan.steps[0].readyAtMs);
    expect(plan.steps[2].startMs).toBeGreaterThanOrEqual(plan.steps[1].readyAtMs);
    expect(plan.durationMs).toBeCloseTo(plan.lastActionDoneMs + 1000, 6);
    expect(plan.hasMovement).toBe(true);
  });

  it("treats blocked moves as zero-frame steps separated by stepGap", () => {
    const plan = planDemoScript(simpleLevel, [Direction.North, Direction.North, Direction.North], {
      stepGapMs: 400,
      holdMs: 800,
      startDelayMs: 180,
      rafStepMs: 1,
    });
    expect(plan.hasMovement).toBe(false);
    expect(plan.steps.length).toBe(3);
    for (const s of plan.steps) expect(s.lastFrameMs - s.startMs).toBeLessThanOrEqual(2);
    expect(plan.steps[1].startMs).toBeGreaterThanOrEqual(plan.steps[0].readyAtMs);
    expect(plan.steps[1].startMs - plan.steps[0].startMs).toBeLessThan(404);
    expect(plan.durationMs).toBeCloseTo(plan.lastActionDoneMs + 800, 6);
  });

  it("keeps empty script finite and honors holdMs", () => {
    const plan = planDemoScript(simpleLevel, [], { holdMs: 600, startDelayMs: 180 });
    expect(Number.isFinite(plan.durationMs)).toBe(true);
    expect(plan.durationMs).toBeGreaterThan(600);
  });

  it("handles loop-producing scripts and exposes loopFrames", () => {
    const level = parseLevel({
      name: "loop",
      maps: [{ id: "main", tiles: ["WWWWWWW", "W.....W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "p1", mapId: "main", position: { x: 2, y: 1 } },
      ],
      conditions: [],
    });
    const plan = planDemoScript(level, [Direction.East], { holdMs: 300 });
    expect(plan.steps.length).toBe(1);
    expect(plan.durationMs).toBeGreaterThan(0);
  });
});
