import { describe, expect, it } from "vitest";
import { Direction } from "../core/direction";
import { parseLevel } from "../core/level";
import { GameState } from "../core/state";
import { ACHIEVEMENT_BY_ID, isVimKeymap, resolveAchievementSegments } from "./achievements-defs";
import { ACHIEVEMENT_DEMOS } from "./collectible-special-demos";
import { LevelAchievementTracker } from "./level-achievements";
import type { ChapterInfo } from "./levels";

const { North: N, South: S, East: E, West: W } = Direction;

const SIMPLE_ROOM = {
  maps: [{ id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] }],
  objects: [{ type: "player", id: "A", map: "m", position: { x: 2, y: 2 } }],
  conditions: [],
};

describe("LevelAchievementTracker 纯逻辑状态机", () => {
  it("连续 8 次被挡触发 wall-stubborn，有效移动会重置连击", () => {
    const tracker = new LevelAchievementTracker();
    for (let i = 0; i < 7; i++) expect(tracker.onBlocked()).toEqual([]);
    expect(tracker.onBlocked()).toEqual(["wall-stubborn"]);

    const s0 = GameState.fromLevel(parseLevel(SIMPLE_ROOM));
    const s1 = s0.applyMovement(E).states;
    expect(tracker.onMove(E, s0, s1, 1)).toEqual([]);
    for (let i = 0; i < 7; i++) expect(tracker.onBlocked()).toEqual([]);
    expect(tracker.onBlocked()).toEqual(["wall-stubborn"]);
  });

  it("连续 6 次反方向往返触发 back-and-forth", () => {
    const tracker = new LevelAchievementTracker();
    let state = GameState.fromLevel(parseLevel(SIMPLE_ROOM));
    const dirs = [E, W, E, W, E, W];
    const results: string[][] = [];
    dirs.forEach((dir, idx) => {
      const res = state.applyMovement(dir);
      results.push(tracker.onMove(dir, state, res.states, idx + 1));
      state = res.states.at(-1)!;
    });
    expect(results.slice(0, 5)).toEqual([[], [], [], [], []]);
    expect(results[5]).toEqual(["back-and-forth"]);
  });

  it("步深 ≥ 10 且未重置时一路撤空触发 back-to-zero，通关缓冲期撤销触发 last-second-undo", () => {
    const tracker = new LevelAchievementTracker();
    const s0 = GameState.fromLevel(parseLevel(SIMPLE_ROOM));
    const s1 = s0.applyMovement(E).states;
    tracker.onMove(E, s0, s1, 10);

    expect(tracker.onUndo({ hadClearPending: true, remainingHistory: 2 })).toEqual([
      "last-second-undo",
    ]);
    expect(tracker.onUndo({ hadClearPending: false, remainingHistory: 0 })).toEqual([
      "back-to-zero",
    ]);

    tracker.onReset();
    tracker.onMove(E, s0, s1, 12);
    expect(tracker.onUndo({ hadClearPending: false, remainingHistory: 0 })).toEqual([]);
  });

  it("开关切换累计 10 次触发 switch-disco", () => {
    const tracker = new LevelAchievementTracker();
    expect(tracker.onSwitchToggle(9)).toEqual([]);
    expect(tracker.onSwitchToggle(1)).toEqual(["switch-disco"]);
  });

  it("复用真实微缩剧本验证 self-cut / whole-room-cut / orphan-oracle / double-cut / triple-cut / door-escape / portal-dizzy", () => {
    const runDemo = (key: string) => {
      const tracker = new LevelAchievementTracker();
      const demo = ACHIEVEMENT_DEMOS[key];
      let state = GameState.fromLevel(parseLevel(demo.data));
      const allEarned = new Set<string>();
      demo.moves.forEach((m, idx) => {
        const res = state.applyMovement(m);
        if (res.states.length === 0) {
          tracker.onBlocked().forEach((id) => allEarned.add(id));
          return;
        }
        tracker.onMove(m, state, res.states, idx + 1).forEach((id) => allEarned.add(id));
        res.states.forEach((st, i) => {
          const prev = i === 0 ? state : res.states[i - 1];
          tracker.onFrame(prev, st).forEach((id) => allEarned.add(id));
        });
        tracker.onTurnEnd(state, res.states).forEach((id) => allEarned.add(id));
        state = res.states.at(-1)!;
      });
      return allEarned;
    };

    expect(runDemo("self-cut").has("self-cut")).toBe(true);
    expect(runDemo("whole-room-cut").has("whole-room-cut")).toBe(true);
    expect(runDemo("orphan-oracle").has("orphan-oracle")).toBe(true);
    expect(runDemo("double-cut").has("double-cut")).toBe(true);
    expect(runDemo("triple-cut").has("triple-cut")).toBe(true);
    expect(runDemo("door-escape").has("door-escape")).toBe(true);
    expect(runDemo("portal-dizzy").has("portal-dizzy")).toBe(true);
    expect(runDemo("conveyor-brake").has("conveyor-brake")).toBe(true);
  });

  it("conveyor-brake 仅在垂直动量抵消并放行另一条传送带时触发，普通让路或单带抵消不误触", () => {
    // 1. 从北侧向下推抵消绿箱 M，同样触发以静制动
    const fromNorth = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] }],
        objects: [
          { type: "conveyor", id: "cL", map: "m", position: { x: 1, y: 2 }, entrance: "north", exit: "east" },
          { type: "conveyor", id: "cT", map: "m", position: { x: 3, y: 1 }, entrance: "north", exit: "south" },
          { type: "box", id: "X", map: "m", position: { x: 1, y: 2 } },
          { type: "box", id: "M", map: "m", position: { x: 2, y: 2 } },
          { type: "player", id: "B", map: "m", position: { x: 3, y: 1 } },
          { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        ],
        conditions: [],
      }),
    );
    const tracker = new LevelAchievementTracker();
    const resDown = fromNorth.applyMovement(S);
    expect(resDown.states.length).toBeGreaterThan(0);
    expect(tracker.onMove(S, fromNorth, resDown.states, 1)).toContain("conveyor-brake");

    // 2. 仅让开挡在传送带出口前的路（无垂直动量抵消），不触发
    const simpleUnblock = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] }],
        objects: [
          { type: "conveyor", id: "cT", map: "m", position: { x: 3, y: 1 }, entrance: "north", exit: "south" },
          { type: "box", id: "B", map: "m", position: { x: 3, y: 1 } },
          { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        ],
        conditions: [],
      }),
    );
    const resUnblock = simpleUnblock.applyMovement(W);
    expect(resUnblock.states.length).toBeGreaterThan(0);
    expect(tracker.onMove(W, simpleUnblock, resUnblock.states, 2)).not.toContain("conveyor-brake");

    // 3. 单条传送带被墙挡住时侧面抵消箱子（没有另一条传送带脱困），不触发
    const singleConveyor = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: ["WWWWW", "W...W", "W..WW", "W...W", "WWWWW"] }],
        objects: [
          { type: "conveyor", id: "cL", map: "m", position: { x: 1, y: 2 }, entrance: "north", exit: "east" },
          { type: "box", id: "X", map: "m", position: { x: 1, y: 2 } },
          { type: "box", id: "M", map: "m", position: { x: 2, y: 2 } },
          { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
        ],
        conditions: [],
      }),
    );
    const resSingle = singleConveyor.applyMovement(N);
    expect(tracker.onMove(N, singleConveyor, resSingle.states, 3)).not.toContain("conveyor-brake");
  });

  it("onClear 正确判定 250 步、无悔、最优步数、破晓阁楼与终末之诗", () => {
    const chapters: ChapterInfo[] = [
      { id: "10", title: "第 10 章 · 谢幕", levels: ["10-3.json"], challenges: [] },
    ];
    const tracker = new LevelAchievementTracker();
    const res = tracker.onClear({
      url: "/10-3.json",
      steps: 30,
      undos: 0,
      chapters,
      clearedAfter: new Set(["/10-3.json"]),
    });
    expect(res.flawless).toBe(true);
    expect(res.earned).toEqual([
      "no-regret",
      "optimal-clear",
      "attic-flawless",
      "end-poem",
      "all-levels-cleared",
    ]);

    const slowRes = tracker.onClear({
      url: "/1-1.json",
      steps: 250,
      undos: 15,
      chapters,
      clearedAfter: new Set(["/1-1.json"]),
    });
    expect(slowRes.flawless).toBe(false);
    expect(slowRes.earned).toEqual(["time-rewind", "thousand-steps"]);
  });

  it("resolveAchievementSegments 在 Vim 方向键下为 key-rebel 注入彩蛋台词", () => {
    const def = ACHIEVEMENT_BY_ID["key-rebel"];
    const vimKm = { up: "k", down: "j", left: "h", right: "l" };
    const wasdKm = { up: "w", down: "s", left: "a", right: "d" };
    expect(isVimKeymap(vimKm)).toBe(true);
    expect(isVimKeymap(wasdKm)).toBe(false);
    expect(resolveAchievementSegments(def, wasdKm).length).toBe(def.segments.length);
    const vimSegs = resolveAchievementSegments(def, vimKm);
    expect(vimSegs.length).toBe(def.segments.length + 1);
    expect(vimSegs[1].text).toContain("Vim");
  });
});
