import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import { cutClosedDoors } from "./signals";
import { GameState } from "./state";

const OPEN5 = [".....", ".....", ".....", ".....", "....."];
const HALL9 = ["WWWWWWWWW", "W.......W", "W.......W", "W.......W", "WWWWWWWWW"];

function load(maps: unknown[], objects: unknown[]): GameState {
  return GameState.fromLevel(parseLevel({ maps, objects, conditions: [] }));
}

function step(state: GameState, direction: Direction): GameState {
  return state.applyMovement(direction).states.at(-1) ?? state;
}

const positionOf = (state: GameState, id: string) =>
  state.entities.get(id)?.position;

const mapIdOf = (state: GameState, id: string) => state.entities.get(id)?.mapId;

describe("闸门只约束 via parabox", () => {
  it("parabox 本轮被推走时，出口在它内部地图的传送门仍然放行", () => {
    const state = load(
      [
        { id: "m", tiles: HALL9 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
        },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          to: { mapId: "t", position: { x: 0, y: 2 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "p")).toEqual({ x: 4, y: 2 });
    expect(mapIdOf(next, "A")).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 3, y: 2 });
    expect(mapIdOf(next, "B")).toBe("t");
    expect(positionOf(next, "B")).toEqual({ x: 1, y: 2 });
  });

  it("parabox 本轮被推走时，从它内部地图经传送门出去仍然放行", () => {
    const state = load(
      [
        { id: "m", tiles: HALL9 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
        },
        { type: "player", id: "B", map: "t", position: { x: 1, y: 3 } },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "t", position: { x: 2, y: 3 }, direction: "west" },
          to: { mapId: "m", position: { x: 6, y: 3 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "p")).toEqual({ x: 4, y: 2 });
    expect(mapIdOf(next, "B")).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 7, y: 3 });
  });

  it("传送门落点是本轮移动中的 parabox：不进入，停在入口侧", () => {
    const state = load(
      [
        { id: "m", tiles: HALL9 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
        },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          // 落点 (4,2) 正是 p 本轮被推到的新格
          to: { mapId: "m", position: { x: 3, y: 2 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "p")).toEqual({ x: 4, y: 2 });
    expect(mapIdOf(next, "B")).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 1, y: 3 });
  });
});

describe("传送门与自指", () => {
  it("parabox 被推进通往自己 target 的传送门：落在自己的内部地图", () => {
    const state = load(
      [
        { id: "m", tiles: HALL9 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 2 },
          target: "t",
        },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "m", position: { x: 3, y: 2 }, direction: "west" },
          to: { mapId: "t", position: { x: 0, y: 2 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(mapIdOf(next, "p")).toBe("t");
    expect(positionOf(next, "p")).toEqual({ x: 1, y: 2 });
    expect(mapIdOf(next, "A")).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
  });

  it("已自指的 parabox 在内部地图里穿传送门：仍是同一张地图", () => {
    const state = load(
      [{ id: "t", tiles: HALL9 }],
      [
        { type: "player", id: "A", map: "t", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "t",
          position: { x: 2, y: 2 },
          target: "t",
        },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "t", position: { x: 3, y: 2 }, direction: "west" },
          to: { mapId: "t", position: { x: 6, y: 2 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(mapIdOf(next, "p")).toBe("t");
    expect(positionOf(next, "p")).toEqual({ x: 7, y: 2 });
    expect(mapIdOf(next, "A")).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
  });

  it("已自指的 parabox 从内部地图经传送门离开：自指解除", () => {
    const state = load(
      [
        { id: "m", tiles: HALL9 },
        { id: "t", tiles: HALL9 },
      ],
      [
        { type: "player", id: "A", map: "t", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "t",
          position: { x: 2, y: 2 },
          target: "t",
        },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "t", position: { x: 3, y: 2 }, direction: "west" },
          to: { mapId: "m", position: { x: 6, y: 2 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(mapIdOf(next, "p")).toBe("m");
    expect(positionOf(next, "p")).toEqual({ x: 7, y: 2 });
    expect(mapIdOf(next, "A")).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
  });
});

describe("传送门落点上的容器", () => {
  it("落点是 blocked 的 parabox：同一轮接进入", () => {
    const state = load(
      [
        { id: "m", tiles: HALL9 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        {
          type: "parabox",
          id: "q",
          map: "m",
          position: { x: 7, y: 3 },
          target: "t",
        },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          to: { mapId: "m", position: { x: 6, y: 3 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(mapIdOf(next, "B")).toBe("t");
    expect(positionOf(next, "B")).toEqual({ x: 0, y: 2 });
    expect(mapIdOf(next, "q")).toBe("m");
    expect(positionOf(next, "q")).toEqual({ x: 7, y: 3 });
  });

  it("落点是 active 克隆：同一轮接进入，落点仍是它的 target", () => {
    const state = load(
      [
        { id: "m", tiles: HALL9 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 1, y: 1 },
          target: "t",
        },
        { type: "clone", id: "c", of: "p", map: "m", position: { x: 7, y: 3 } },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          to: { mapId: "m", position: { x: 6, y: 3 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(mapIdOf(next, "B")).toBe("t");
    expect(positionOf(next, "B")).toEqual({ x: 0, y: 2 });
    expect(mapIdOf(next, "c")).toBe("m");
    expect(positionOf(next, "c")).toEqual({ x: 7, y: 3 });
  });
});

describe("传送门连接容器内部", () => {
  it("从 T1 直接进 T2：不经过任何箱口", () => {
    const state = load(
      [
        { id: "m1", tiles: HALL9 },
        { id: "m2", tiles: HALL9 },
        { id: "t1", tiles: HALL9 },
        { id: "t2", tiles: HALL9 },
      ],
      [
        {
          type: "parabox",
          id: "p1",
          map: "m1",
          position: { x: 2, y: 2 },
          target: "t1",
        },
        {
          type: "parabox",
          id: "p2",
          map: "m2",
          position: { x: 2, y: 2 },
          target: "t2",
        },
        { type: "player", id: "B", map: "t1", position: { x: 1, y: 3 } },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "t1", position: { x: 2, y: 3 }, direction: "west" },
          to: { mapId: "t2", position: { x: 6, y: 3 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(mapIdOf(next, "B")).toBe("t2");
    expect(positionOf(next, "B")).toEqual({ x: 7, y: 3 });
    expect(mapIdOf(next, "p1")).toBe("m1");
    expect(mapIdOf(next, "p2")).toBe("m2");
  });

  it("两扇传送门的出口落到同一格：两边都是 passive，都不动", () => {
    const state = load(
      [{ id: "m", tiles: HALL9 }],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        {
          type: "portalUnit",
          id: "u1",
          from: { mapId: "m", position: { x: 2, y: 1 }, direction: "west" },
          to: { mapId: "m", position: { x: 5, y: 2 }, direction: "east" },
        },
        {
          type: "portalUnit",
          id: "u2",
          from: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          to: { mapId: "m", position: { x: 5, y: 2 }, direction: "east" },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(mapIdOf(next, "A")).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 1, y: 1 });
    expect(mapIdOf(next, "B")).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 1, y: 3 });
  });
});

describe("传送门与切割", () => {
  it("target 地图被切后，通往它的传送门落点失效", () => {
    const state = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 2, y: 2 },
          signals: ["s"],
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 2 },
          target: "t",
        },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 3 } },
        {
          type: "portalUnit",
          id: "u",
          from: { mapId: "m", position: { x: 3, y: 3 }, direction: "east" },
          to: { mapId: "t", position: { x: 1, y: 2 }, direction: "east" },
        },
      ],
    );

    const cut = cutClosedDoors(state);
    expect(cut.isMapCut("t")).toBe(true);

    const next = step(cut, Direction.West);

    expect(mapIdOf(next, "B")).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 4, y: 3 });
  });
});
