import { describe, expect, it } from "vitest";
import { Direction } from "../core/direction";
import { parseLevel } from "../core/level";
import { DEMO_THUMB_OPEN_MS, planDemoActions, planDemoScript } from "./demo-script-plan";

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

  it("动作序列预模拟：真循环形成后锁定后续动作，非移动动作按各自时长推进", () => {
    const loopLevel = parseLevel({
      name: "ring",
      maps: [{ id: "main", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "p1", map: "main", position: { x: 1, y: 2 } },
        { type: "box", id: "b", map: "main", position: { x: 2, y: 2 } },
        { type: "conveyor", id: "c1", map: "main", position: { x: 3, y: 2 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "c2", map: "main", position: { x: 4, y: 2 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "c3", map: "main", position: { x: 4, y: 3 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "c4", map: "main", position: { x: 3, y: 3 }, entrance: "east", exit: "north" },
      ],
      conditions: [],
    });
    const plan = planDemoActions(loopLevel, [
      { type: "move", direction: Direction.East },
      { type: "move", direction: Direction.North },
      { type: "thumbOpen", mapId: "main" },
    ], { stepGapMs: 100, holdMs: 200 });
    expect(plan.steps.length).toBe(1);
    expect(plan.steps[0].loopFrames).toBeGreaterThanOrEqual(2);

    const thumbPlan = planDemoActions(loopLevel, [
      { type: "thumbOpen", mapId: "main" },
      { type: "wander", durationMs: 3000 },
      { type: "move", direction: Direction.East },
    ], { stepGapMs: 100, holdMs: 200, rafStepMs: 1 });
    expect(thumbPlan.steps.length).toBe(2);
    expect(thumbPlan.steps[0].lastFrameMs - thumbPlan.steps[0].startMs).toBeGreaterThanOrEqual(DEMO_THUMB_OPEN_MS - 2);
    expect(thumbPlan.steps[1].lastFrameMs - thumbPlan.steps[1].startMs).toBeGreaterThanOrEqual(3000 - 2);
  });
});
