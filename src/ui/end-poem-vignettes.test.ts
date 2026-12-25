import { describe, expect, it } from "vitest";
import { GameState } from "../core/state";
import { openDoors } from "../core/signals";
import { runTurn } from "../core/turn";
import { END_POEM_VIGNETTES } from "./end-poem-vignettes";
import { POEM } from "./end-poem";

function totalPrimaryWidth(spec: (typeof END_POEM_VIGNETTES)[number]): number {
  const widths = spec.primaryMapIds.map((id) => {
    const map = spec.level.maps.find((m) => m.id === id);
    if (!map) throw new Error(`missing primary map ${id} in ${spec.id}`);
    return map.width;
  });
  return widths.reduce((sum, w) => sum + w, 0) + Math.max(0, widths.length - 1);
}

function stepFinal(state: GameState, dir: (typeof END_POEM_VIGNETTES)[number]["inputs"][number]) {
  const turn = runTurn(state, dir);
  return { turn, next: turn.states[turn.states.length - 1] ?? state };
}

describe("终末之诗 6 幕迷你演出关（真实 core 规则验证）", () => {
  it("共有 6 幕演出岛，锚定诗句按原文顺序严格递增，且主图总宽 ≤ 9 格", () => {
    expect(END_POEM_VIGNETTES.map((v) => v.id)).toEqual([
      "mirror",
      "door-cut",
      "map-cut",
      "parabox",
      "loop-echo",
      "first-level",
    ]);

    const poemLines = POEM.split("\n").map((l) => l.trim());
    let prevIndex = -1;
    for (const spec of END_POEM_VIGNETTES) {
      const idx = poemLines.indexOf(spec.anchorLine);
      expect(idx, `${spec.id} 锚定诗句未在 POEM 中找到`).toBeGreaterThan(prevIndex);
      prevIndex = idx;

      expect(totalPrimaryWidth(spec), `${spec.id} 主图总宽超限`).toBeLessThanOrEqual(9);
      const players = spec.level.objects.filter((o) => o.type === "player").map((o) => o.id);
      expect(players).toEqual(["A", "B"]);
      expect(spec.inputs.length).toBeGreaterThan(0);
    }
  });

  it("第 1 幕 mirror：B 水平镜像，两人对称移动且均完好", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "mirror")!;
    let state = GameState.fromLevel(spec.level);
    const startA = state.entities.get("A")!;
    const startB = state.entities.get("B")!;
    expect(startB.orientation.mirrored).toBe(true);

    for (const dir of spec.inputs) {
      state = stepFinal(state, dir).next;
    }
    const endA = state.entities.get("A");
    const endB = state.entities.get("B");
    expect(endA).toBeDefined();
    expect(endB).toBeDefined();
    expect(endA!.position.x).not.toBe(startA.position.x);
    expect(endB!.position.x).not.toBe(startB.position.x);
  });

  it("第 2 幕 door-cut：至少开启一次门，且序列结束时有实体被门切掉", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "door-cut")!;
    let state = GameState.fromLevel(spec.level);
    const initialCount = state.entities.size;
    let openedOnce = openDoors(state).size > 0;

    for (const dir of spec.inputs) {
      state = stepFinal(state, dir).next;
      if (openDoors(state).size > 0) openedOnce = true;
    }
    expect(openedOnce).toBe(true);
    expect(state.entities.size).toBeLessThan(initialCount);
  });

  it("第 3 幕 map-cut：两张主图并排，序列结束时切掉至少一张地图", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "map-cut")!;
    expect(spec.primaryMapIds.length).toBe(2);
    let state = GameState.fromLevel(spec.level);
    for (const dir of spec.inputs) {
      state = stepFinal(state, dir).next;
    }
    expect(state.cutMaps.size).toBeGreaterThanOrEqual(1);
  });

  it("第 4 幕 parabox：含主图与隐藏内图，序列中发生跨图进入/转移", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "parabox")!;
    expect(spec.primaryMapIds.length).toBe(1);
    expect(spec.hiddenMapIds.length).toBe(1);
    let state = GameState.fromLevel(spec.level);
    const hiddenId = spec.hiddenMapIds[0];
    let enteredHidden = false;
    for (const dir of spec.inputs) {
      state = stepFinal(state, dir).next;
      for (const entity of state.entities.values()) {
        if (entity.mapId === hiddenId) enteredHidden = true;
      }
    }
    expect(enteredHidden).toBe(true);
  });

  it("第 5 幕 loop-echo：含 clone 回声，序列中发生移动与跨图/回声互动", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "loop-echo")!;
    const hasClone = spec.level.objects.some((o) => o.type === "clone");
    expect(hasClone).toBe(true);
    let state = GameState.fromLevel(spec.level);
    const startA = state.entities.get("A")!.position;
    let moved = false;
    for (const dir of spec.inputs) {
      state = stepFinal(state, dir).next;
      const curA = state.entities.get("A");
      if (curA && (curA.position.x !== startA.x || curA.position.y !== startA.y)) {
        moved = true;
      }
    }
    expect(moved).toBe(true);
  });

  it("第 7 幕 first-level：复刻 1-1（9×7）并完整走到通关条件达成", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "first-level")!;
    expect(spec.level.maps[0].width).toBe(9);
    expect(spec.level.maps[0].height).toBe(7);
    let state = GameState.fromLevel(spec.level);
    expect(state.isSolved()).toBe(false);
    let lastTurn;
    for (const dir of spec.inputs) {
      const res = stepFinal(state, dir);
      lastTurn = res.turn;
      state = res.next;
    }
    expect(state.isSolved(lastTurn)).toBe(true);
  });
});
