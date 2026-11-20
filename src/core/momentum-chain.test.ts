import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import { GameState } from "./state";

const OPEN5 = [".....", ".....", ".....", ".....", "....."];

function load(tiles: string[], objects: unknown[]): GameState {
  return GameState.fromLevel(
    parseLevel({
      maps: [{ id: "m", tiles }],
      objects,
      conditions: [],
    }),
  );
}

function step(state: GameState, direction: Direction): GameState {
  return state.applyMovement(direction).states.at(-1) ?? state;
}

const positionOf = (state: GameState, id: string) =>
  state.entities.get(id)?.position;

describe("动量链", () => {
  it("垂直挤压切断下游：被挤压箱子背后的两个箱子都不动", () => {
    const state = load(
      OPEN5,
      [
        { type: "player", id: "A", map: "m", position: { x: 0, y: 2 } },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 1, y: 1 },
          orientation: { rotation: 1 },
        },
        { type: "box", id: "c0", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "c1", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "c2", map: "m", position: { x: 1, y: 3 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "B")).toEqual({ x: 1, y: 1 });
    expect(positionOf(next, "c0")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "c1")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "c2")).toEqual({ x: 1, y: 3 });
  });

  it("实体只保留一个方向时，被抵消方向的链在下游断开", () => {
    const state = load(
      OPEN5,
      [
        { type: "player", id: "A", map: "m", position: { x: 0, y: 1 } },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 1, y: 1 },
          orientation: { rotation: 3 },
        },
        { type: "box", id: "c", map: "m", position: { x: 2, y: 1 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(next, "B")).toEqual({ x: 1, y: 0 });
    expect(positionOf(next, "c")).toEqual({ x: 2, y: 1 });
  });

  it("传送门传递动量：出口处的箱子被推动", () => {
    const state = load(
      [".........", ".........", "..W...W..", ".........", "........."],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "portal", id: "p1", map: "m", position: { x: 2, y: 2 }, pair: "p2" },
        { type: "portal", id: "p2", map: "m", position: { x: 6, y: 2 }, pair: "p1" },
        { type: "box", id: "d", map: "m", position: { x: 7, y: 2 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 7, y: 2 });
    expect(positionOf(next, "d")).toEqual({ x: 8, y: 2 });
  });
});
