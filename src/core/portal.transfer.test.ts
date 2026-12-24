import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import { sealedEdges } from "./queries";
import { cutClosedDoors } from "./signals";
import { GameState } from "./state";

const OPEN5 = [".....", ".....", ".....", ".....", "....."];
const HALL9 = ["WWWWWWWWW", "W.......W", "W.......W", "W.......W", "WWWWWWWWW"];

/** 把指定格改成墙，用于给传送门表面提供墙面 */
function withWalls(tiles: string[], cells: [number, number][]): string[] {
  return tiles.map((row, y) =>
    cells.reduce(
      (current, [x, wallY]) =>
        wallY === y
          ? current.slice(0, x) + "W" + current.slice(x + 1)
          : current,
      row,
    ),
  );
}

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
        { id: "m", tiles: withWalls(HALL9, [[2, 3]]) },
        { id: "t", tiles: withWalls(OPEN5, [[0, 2]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          b: { mapId: "t", position: { x: 0, y: 2 }, direction: "east" },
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
        { id: "m", tiles: withWalls(HALL9, [[6, 3]]) },
        { id: "t", tiles: withWalls(OPEN5, [[2, 3]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "t", position: { x: 2, y: 3 }, direction: "west" },
          b: { mapId: "m", position: { x: 6, y: 3 }, direction: "east" },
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
        { id: "m", tiles: withWalls(HALL9, [[2, 3], [5, 2]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          // 落点 (4,2) 正是 p 本轮被推到的新格
          b: { mapId: "m", position: { x: 5, y: 2 }, direction: "west" },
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
        { id: "m", tiles: withWalls(HALL9, [[3, 2]]) },
        { id: "t", tiles: withWalls(OPEN5, [[0, 2]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 3, y: 2 }, direction: "west" },
          b: { mapId: "t", position: { x: 0, y: 2 }, direction: "east" },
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
      [{ id: "t", tiles: withWalls(HALL9, [[3, 2], [6, 2]]) }],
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
          type: "portal",
          id: "u",
          a: { mapId: "t", position: { x: 3, y: 2 }, direction: "west" },
          b: { mapId: "t", position: { x: 6, y: 2 }, direction: "east" },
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
        { id: "m", tiles: withWalls(HALL9, [[6, 2]]) },
        { id: "t", tiles: withWalls(HALL9, [[3, 2]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "t", position: { x: 3, y: 2 }, direction: "west" },
          b: { mapId: "m", position: { x: 6, y: 2 }, direction: "east" },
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
        { id: "m", tiles: withWalls(HALL9, [[2, 3], [6, 3]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          b: { mapId: "m", position: { x: 6, y: 3 }, direction: "east" },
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
        { id: "m", tiles: withWalls(HALL9, [[2, 3], [6, 3]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          b: { mapId: "m", position: { x: 6, y: 3 }, direction: "east" },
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
        { id: "t1", tiles: withWalls(HALL9, [[2, 3]]) },
        { id: "t2", tiles: withWalls(HALL9, [[6, 3]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "t1", position: { x: 2, y: 3 }, direction: "west" },
          b: { mapId: "t2", position: { x: 6, y: 3 }, direction: "east" },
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
      [{ id: "m", tiles: withWalls(HALL9, [[2, 1], [5, 2], [2, 3], [7, 2]]) }],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        {
          type: "portal",
          id: "u1",
          a: { mapId: "m", position: { x: 2, y: 1 }, direction: "west" },
          b: { mapId: "m", position: { x: 5, y: 2 }, direction: "east" },
        },
        {
          type: "portal",
          id: "u2",
          a: { mapId: "m", position: { x: 2, y: 3 }, direction: "west" },
          b: { mapId: "m", position: { x: 7, y: 2 }, direction: "west" },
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
        { id: "m", tiles: withWalls(OPEN5, [[3, 3]]) },
        { id: "t", tiles: withWalls(OPEN5, [[1, 2]]) },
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
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 3, y: 3 }, direction: "east" },
          b: { mapId: "t", position: { x: 1, y: 2 }, direction: "east" },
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

describe("离开容器直接命中传送门（统一 stepEdge）", () => {
  it("父箱外侧贴着传送门表面：从内部边界离开直接经传送门钻出，且不报警戒线", () => {
    const state = load(
      [
        { id: "m", tiles: withWalls(HALL9, [[8, 2]]) },
        { id: "t", tiles: ["WWWWW", "W...W", "W.W.W", "W...W", "WWWWW"] },
        { id: "s", tiles: ["WWW", "W..", "WWW"] },
      ],
      [
        { type: "player", id: "B", map: "s", position: { x: 2, y: 1 } },
        { type: "parabox", id: "Q", map: "t", position: { x: 3, y: 2 }, target: "s" },
        {
          type: "portal",
          id: "pp",
          a: { mapId: "m", position: { x: 8, y: 2 }, direction: "west" },
          b: { mapId: "t", position: { x: 4, y: 2 }, direction: "west" },
        },
      ],
    );

    expect(sealedEdges(state, "s")).toEqual([]);

    const next = step(state, Direction.East);
    expect(mapIdOf(next, "B")).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 7, y: 2 });
  });

  it("跨传送门顶开关：开关正确切换", () => {
    const state = load(
      [{ id: "m", tiles: withWalls(HALL9, [[3, 2], [7, 2]]) }],
      [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "switch", id: "sw", map: "m", position: { x: 6, y: 2 } },
        {
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 3, y: 2 }, direction: "west" },
          b: { mapId: "m", position: { x: 7, y: 2 }, direction: "west" },
        },
      ],
    );

    expect(state.switchActive("sw")).toBe(false);
    const next = step(state, Direction.East);
    expect(next.switchActive("sw")).toBe(true);
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
  });

  it("离开容器落点推箱穿过传送门：箱子经传送门弹出", () => {
    const state = load(
      [
        { id: "m", tiles: withWalls(HALL9, [[5, 2], [7, 1]]) },
        { id: "s", tiles: ["WWW", "W..", "WWW"] },
      ],
      [
        { type: "player", id: "B", map: "s", position: { x: 2, y: 1 } },
        { type: "parabox", id: "Q", map: "m", position: { x: 3, y: 2 }, target: "s" },
        { type: "box", id: "X", map: "m", position: { x: 4, y: 2 } },
        {
          type: "portal",
          id: "u",
          a: { mapId: "m", position: { x: 5, y: 2 }, direction: "west" },
          b: { mapId: "m", position: { x: 7, y: 1 }, direction: "west" },
        },
      ],
    );

    const next = step(state, Direction.East);
    expect(mapIdOf(next, "B")).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "X")).toEqual({ x: 6, y: 1 });
  });

  it("边界格走进被阻挡的传送门时不会误用出口法线触发离开父箱", () => {
    const state = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: [".W...", ".....", "....."] },
        { id: "u", tiles: ["WWWWW", "W...W", "WWWWW"] },
      ],
      [
        { type: "parabox", id: "P", map: "m", position: { x: 2, y: 2 }, target: "t" },
        // A 在 t 西北角 (0,0)，向东走进 (1,0) 的传送门，出口在 u 朝北且被箱子+墙堵住；
        // 绝不能因出口方向是 North 且 (0,0) 在 t 北边界而误从 P 北侧离开！
        { type: "player", id: "A", map: "t", position: { x: 0, y: 0 } },
        { type: "box", id: "X", map: "u", position: { x: 2, y: 1 } },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "t", position: { x: 1, y: 0 }, direction: "west" },
          b: { mapId: "u", position: { x: 2, y: 2 }, direction: "north" },
        },
      ],
    );

    const next = step(state, Direction.East);
    expect(mapIdOf(next, "A")).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 0 });
  });
});
