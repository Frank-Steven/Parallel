import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import type { Vec2 } from "./direction";
import { parseLevel } from "./level";
import { oracleSpawn } from "./parabox";
import { isParaboxLike, sealedEdges } from "./queries";
import { GameState } from "./state";

const OPEN5 = [".....", ".....", ".....", ".....", "....."];
const WALL5 = ["WWWWW", "WWWWW", "W...W", "WWWWW", "WWWWW"];
const HALL7 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"];
const HALL7_WALL = ["WWWWWWW", "W.....W", "W....WW", "W.....W", "WWWWWWW"];

function load(maps: unknown[], objects: unknown[]): GameState {
  return GameState.fromLevel(parseLevel({ maps, objects, conditions: [] }));
}

function step(state: GameState, direction: Direction): GameState {
  return state.applyMovement(direction).states.at(-1) ?? state;
}

const positionOf = (state: GameState, id: string) =>
  state.entities.get(id)?.position;

describe("parabox 动量链", () => {
  it("两侧推同一 parabox：两边都进入", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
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
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 4, y: 2 },
          orientation: { rotation: 2 },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(next.entities.get("B")?.mapId).toBe("t");
    expect(positionOf(next, "B")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 3, y: 2 });
  });

  it("垂直两边推同一 parabox：各进各的入口", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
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
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 3, y: 3 },
          orientation: { rotation: 3 },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(next.entities.get("B")?.mapId).toBe("t");
    expect(positionOf(next, "B")).toEqual({ x: 2, y: 4 });
    expect(positionOf(next, "p")).toEqual({ x: 3, y: 2 });
  });

  it("容器能移动时链不断：A、p、O 一起前进", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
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
        { type: "box", id: "O", map: "m", position: { x: 4, y: 2 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 3, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "O")).toEqual({ x: 5, y: 2 });
    expect(next.entities.get("A")?.mapId).toBe("m");
  });
});

describe("转移顺序", () => {
  const LINE9 = [
    "WWWWWWWWW",
    "W.......W",
    "W.....W.W",
    "W.......W",
    "WWWWWWWWW",
  ];

  it("A p1 p2 #：p1 进 p2，A 补 p1 原格", () => {
    const state = load(
      [
        { id: "m", tiles: LINE9 },
        { id: "t1", tiles: OPEN5 },
        { id: "t2", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        {
          type: "parabox",
          id: "p1",
          map: "m",
          position: { x: 4, y: 2 },
          target: "t1",
        },
        {
          type: "parabox",
          id: "p2",
          map: "m",
          position: { x: 5, y: 2 },
          target: "t2",
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 4, y: 2 });
    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(next.entities.get("p1")?.mapId).toBe("t2");
    expect(positionOf(next, "p1")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p2")).toEqual({ x: 5, y: 2 });
  });

  it("p2 入口是墙时：p1 留下，A 进 p1", () => {
    const state = load(
      [
        { id: "m", tiles: LINE9 },
        { id: "t1", tiles: OPEN5 },
        { id: "t2", tiles: WALL5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        {
          type: "parabox",
          id: "p1",
          map: "m",
          position: { x: 4, y: 2 },
          target: "t1",
        },
        {
          type: "parabox",
          id: "p2",
          map: "m",
          position: { x: 5, y: 2 },
          target: "t2",
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("t1");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p1")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "p2")).toEqual({ x: 5, y: 2 });
  });

  const LINE9_WIDE = [
    "WWWWWWWWW",
    "W.......W",
    "W......WW",
    "W.......W",
    "WWWWWWWWW",
  ];

  it("三容器一线：p2 进 p3，p1 与 A 依次补位", () => {
    const state = load(
      [
        { id: "m", tiles: LINE9_WIDE },
        { id: "t1", tiles: OPEN5 },
        { id: "t2", tiles: OPEN5 },
        { id: "t3", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        {
          type: "parabox",
          id: "p1",
          map: "m",
          position: { x: 4, y: 2 },
          target: "t1",
        },
        {
          type: "parabox",
          id: "p2",
          map: "m",
          position: { x: 5, y: 2 },
          target: "t2",
        },
        {
          type: "parabox",
          id: "p3",
          map: "m",
          position: { x: 6, y: 2 },
          target: "t3",
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("p2")?.mapId).toBe("t3");
    expect(positionOf(next, "p2")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p1")).toEqual({ x: 5, y: 2 });
    expect(positionOf(next, "A")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "p3")).toEqual({ x: 6, y: 2 });
  });

  it("三容器一线末端入口是墙：p2 留下，p1 进 p2，A 补位", () => {
    const state = load(
      [
        { id: "m", tiles: LINE9_WIDE },
        { id: "t1", tiles: OPEN5 },
        { id: "t2", tiles: OPEN5 },
        { id: "t3", tiles: WALL5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        {
          type: "parabox",
          id: "p1",
          map: "m",
          position: { x: 4, y: 2 },
          target: "t1",
        },
        {
          type: "parabox",
          id: "p2",
          map: "m",
          position: { x: 5, y: 2 },
          target: "t2",
        },
        {
          type: "parabox",
          id: "p3",
          map: "m",
          position: { x: 6, y: 2 },
          target: "t3",
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("p1")?.mapId).toBe("t2");
    expect(positionOf(next, "p1")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p2")).toEqual({ x: 5, y: 2 });
    expect(positionOf(next, "A")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "p3")).toEqual({ x: 6, y: 2 });
  });

  it("箱子推进静止容器：多级推手依次补位", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7_WALL },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "B1", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "B2", map: "m", position: { x: 3, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 4, y: 2 },
          target: "t",
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(next.entities.get("B2")?.mapId).toBe("t");
    expect(positionOf(next, "B2")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "B1")).toEqual({ x: 3, y: 2 });
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 4, y: 2 });
  });
});

describe("多玩家进入仲裁", () => {
  const TWO_ROWS = ["WWWWW", "W..WW", "W..WW", "W...W", "WWWWW"];

  it("同一入口的两名玩家：operated+via 平局，全体不动", () => {
    const state = load(
      [
        { id: "m", tiles: TWO_ROWS },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 1 },
          target: "t",
        },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 2 } },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 2, y: 2 },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(next, "B")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 2, y: 1 });
    expect(positionOf(next, "c")).toEqual({ x: 2, y: 2 });
  });

  it("克隆镜像后入口分开：两名玩家各进各的", () => {
    const state = load(
      [
        { id: "m", tiles: TWO_ROWS },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 1 },
          target: "t",
        },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 2 } },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 2, y: 2 },
          orientation: { mirrored: true },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(next.entities.get("B")?.mapId).toBe("t");
    expect(positionOf(next, "B")).toEqual({ x: 4, y: 2 });
    expect(next.entities.get("B")?.orientation).toEqual({
      rotation: 0,
      mirrored: true,
    });
  });

  it("operated+via 与 pushed+via 平局", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWW", "W..WW", "W...W", "WWWWW", "WWWWW"] },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 1 },
          target: "t",
        },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 2 } },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 3, y: 2 },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(next, "B")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "b")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 2, y: 1 });
    expect(positionOf(next, "c")).toEqual({ x: 3, y: 2 });
  });

  it("转移落点输给同格的非 via 移动", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWW", "W...W", "W..WW", "WWWWW", "WWWWW"] },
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
          type: "player",
          id: "C",
          map: "t",
          position: { x: 1, y: 2 },
          orientation: { rotation: 2 },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("C")?.mapId).toBe("t");
    expect(positionOf(next, "C")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "A")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 2, y: 2 });
  });
});

describe("同轮进出与离开链", () => {
  const SWAP_TILES = ["WWWWWWW", "W.....W", "W..W..W", "W.....W", "WWWWWWW"];

  function swapState(order: "A-first" | "B-first"): GameState {
    const A = { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } };
    const p = {
      type: "parabox",
      id: "p",
      map: "m",
      position: { x: 2, y: 2 },
      target: "t",
    };
    const B = {
      type: "player",
      id: "B",
      map: "t",
      position: { x: 0, y: 2 },
      orientation: { rotation: 2 },
    };
    return load(
      [
        { id: "m", tiles: SWAP_TILES },
        { id: "t", tiles: OPEN5 },
      ],
      order === "A-first" ? [A, p, B] : [B, p, A],
    );
  }

  it("同一轮一进一出：双方互相挡住，都不动", () => {
    const next = step(swapState("A-first"), Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 1, y: 2 });
    expect(next.entities.get("B")?.mapId).toBe("t");
    expect(positionOf(next, "B")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 2, y: 2 });
  });

  it("同轮进/出结果与对象声明顺序无关", () => {
    for (const order of ["A-first", "B-first"] as const) {
      const next = step(swapState(order), Direction.East);
      expect(next.entities.get("A")?.mapId).toBe("m");
      expect(positionOf(next, "A")).toEqual({ x: 1, y: 2 });
      expect(next.entities.get("B")?.mapId).toBe("t");
      expect(positionOf(next, "B")).toEqual({ x: 0, y: 2 });
    }
  });

  it("纯离开环回到起点：父箱均在边界越界连出，进入 infinity (1,2)", () => {
    const state = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 0, y: 2 },
          target: "t",
        },
        {
          type: "parabox",
          id: "q",
          map: "t",
          position: { x: 0, y: 2 },
          target: "m",
        },
        { type: "player", id: "A", map: "t", position: { x: 0, y: 1 } },
      ],
    );

    const next = step(state, Direction.West);

    expect(next.entities.get("A")?.mapId).toBe(
      next.rules.oracleOf("t", "infinity"),
    );
    expect(positionOf(next, "A")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "q")).toEqual({ x: 0, y: 2 });
  });

  it("两级嵌套离开：父箱均在边界越界时连续穿到最外层，父箱离边界一格时停在空边界格", () => {
    // 父箱均紧贴边界：u -> t 越界 -> s 越界 -> m:(1,2)
    const nestedOob = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "s", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
        { id: "u", tiles: OPEN5 },
      ],
      [
        {
          type: "parabox",
          id: "r",
          map: "m",
          position: { x: 2, y: 2 },
          target: "s",
        },
        {
          type: "parabox",
          id: "q",
          map: "s",
          position: { x: 0, y: 2 },
          target: "t",
        },
        {
          type: "parabox",
          id: "p",
          map: "t",
          position: { x: 0, y: 2 },
          target: "u",
        },
        { type: "player", id: "A", map: "u", position: { x: 0, y: 2 } },
      ],
    );

    const out = step(nestedOob, Direction.West);
    expect(out.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(out, "A")).toEqual({ x: 1, y: 2 });

    // 父箱离边界一格（p 在 t:(1,2)）：t:(0,2) 是真实空地，离开 u 应停在 t:(0,2)，不跳过空地直穿到外层
    const stopAtBoundary = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "s", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
        { id: "u", tiles: OPEN5 },
      ],
      [
        {
          type: "parabox",
          id: "r",
          map: "m",
          position: { x: 2, y: 2 },
          target: "s",
        },
        {
          type: "parabox",
          id: "q",
          map: "s",
          position: { x: 1, y: 2 },
          target: "t",
        },
        {
          type: "parabox",
          id: "p",
          map: "t",
          position: { x: 1, y: 2 },
          target: "u",
        },
        { type: "player", id: "A", map: "u", position: { x: 0, y: 2 } },
      ],
    );

    const landed = step(stopAtBoundary, Direction.West);
    expect(landed.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(landed, "A")).toEqual({ x: 0, y: 2 });
  });

  it("离开落点被本轮移动的实体腾出：可以落", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: OPEN5 },
        { id: "s", tiles: OPEN5 },
      ],
      [
        {
          type: "parabox",
          id: "q",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
        },
        {
          type: "conveyor",
          id: "cv",
          map: "m",
          position: { x: 2, y: 2 },
          entrance: "south",
          exit: "north",
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 2 },
          target: "s",
        },
        {
          type: "player",
          id: "A",
          map: "t",
          position: { x: 0, y: 2 },
          orientation: { rotation: 2 },
        },
      ],
    );

    const result = state.applyMovement(Direction.East);
    const first = result.states[0] ?? state;

    expect(first.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(first, "A")).toEqual({ x: 2, y: 2 });
    expect(positionOf(first, "p")).toEqual({ x: 2, y: 1 });
    expect(positionOf(first, "q")).toEqual({ x: 3, y: 2 });
  });
});

describe("克隆退化与切割", () => {
  it("父箱被切后克隆退化：可推、target 保留", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 5, y: 2 },
          signals: ["s"],
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 5, y: 2 },
          target: "t",
        },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 3, y: 3 },
        },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 3 } },
        { type: "box", id: "b", map: "t", position: { x: 1, y: 1 } },
      ],
    );

    const next = step(state, Direction.East);
    const clone = next.entities.get("c")!;

    expect(next.isMapCut("t")).toBe(true);
    expect(next.entities.get("p")).toBeUndefined();
    expect(next.entities.get("b")).toBeUndefined();
    expect(positionOf(next, "B")).toEqual({ x: 3, y: 3 });
    expect(positionOf(next, "c")).toEqual({ x: 4, y: 3 });
    expect(clone.type).toBe("clone");
    if (clone.type === "clone") expect(clone.target).toBe("t");
    expect(isParaboxLike(next, clone)).toBe(false);
  });

  it("切割端到端：目标空间里的玩家随父箱一起消失", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 3, y: 2 },
          signals: ["s"],
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
        },
        { type: "box", id: "b", map: "t", position: { x: 1, y: 1 } },
        { type: "player", id: "A", map: "t", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 2 } },
      ],
    );

    const result = state.applyMovement(Direction.East);
    const next = result.states.at(-1) ?? state;

    expect(result.states).toHaveLength(2);
    expect(next.isMapCut("t")).toBe(true);
    expect(next.entities.get("A")).toBeUndefined();
    expect(next.entities.get("p")).toBeUndefined();
    expect(next.entities.get("b")).toBeUndefined();
    expect(positionOf(next, "B")).toEqual({ x: 2, y: 2 });
  });

  it("切割递归：父箱、子 parabox 与子空间一起消失", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
        { id: "t", tiles: OPEN5 },
        { id: "u", tiles: OPEN5 },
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
        {
          type: "parabox",
          id: "q",
          map: "t",
          position: { x: 1, y: 1 },
          target: "u",
        },
        { type: "box", id: "b", map: "t", position: { x: 2, y: 1 } },
        { type: "box", id: "c", map: "u", position: { x: 1, y: 1 } },
      ],
    );

    const result = state.applyMovement(Direction.North);
    const next = result.states.at(-1) ?? state;

    expect(next.isMapCut("t")).toBe(true);
    expect(next.isMapCut("u")).toBe(true);
    expect(next.entities.get("p")).toBeUndefined();
    expect(next.entities.get("q")).toBeUndefined();
    expect(next.entities.get("b")).toBeUndefined();
    expect(next.entities.get("c")).toBeUndefined();
  });

  it("被切地图上的压力板不再开门", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
        {
          type: "door",
          id: "d2",
          map: "m",
          position: { x: 4, y: 2 },
          signals: ["s"],
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 4, y: 2 },
          target: "t",
        },
        { type: "plate", id: "pl", map: "t", position: { x: 2, y: 1 } },
        { type: "box", id: "b", map: "t", position: { x: 2, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 3, y: 1 },
          signals: ["pl"],
        },
        { type: "player", id: "A", map: "m", position: { x: 1, y: 3 } },
      ],
    );

    expect(state.openDoors().has("d")).toBe(true);

    const next = step(state, Direction.East);

    expect(next.isMapCut("t")).toBe(true);
    expect(next.entities.get("pl")).toBeUndefined();
    expect(next.entities.get("b")).toBeUndefined();
    expect(next.openDoors().has("d")).toBe(false);
  });
});

describe("Oracle spawn", () => {
  it("infinity 相邻、epsilon 反侧边中心", () => {
    expect(oracleSpawn("infinity", Direction.North)).toEqual({ x: 2, y: 1 });
    expect(oracleSpawn("infinity", Direction.South)).toEqual({ x: 2, y: 3 });
    expect(oracleSpawn("infinity", Direction.West)).toEqual({ x: 1, y: 2 });
    expect(oracleSpawn("infinity", Direction.East)).toEqual({ x: 3, y: 2 });
    expect(oracleSpawn("epsilon", Direction.North)).toEqual({ x: 2, y: 4 });
    expect(oracleSpawn("epsilon", Direction.South)).toEqual({ x: 2, y: 0 });
    expect(oracleSpawn("epsilon", Direction.West)).toEqual({ x: 4, y: 2 });
    expect(oracleSpawn("epsilon", Direction.East)).toEqual({ x: 0, y: 2 });
  });

  interface EpsilonCase {
    name: string;
    direction: Direction;
    player: Vec2;
    parent: Vec2;
    clone: Vec2;
    targetTiles: string[];
    spawn: Vec2;
  }

  const EPSILON_CASES: EpsilonCase[] = [
    {
      name: "东",
      direction: Direction.West,
      player: { x: 1, y: 2 },
      parent: { x: 0, y: 2 },
      clone: { x: 4, y: 2 },
      targetTiles: [".....", ".....", "...W.", ".....", "....."],
      spawn: { x: 4, y: 2 },
    },
    {
      name: "西",
      direction: Direction.East,
      player: { x: 3, y: 2 },
      parent: { x: 4, y: 2 },
      clone: { x: 0, y: 2 },
      targetTiles: [".....", ".....", ".W...", ".....", "....."],
      spawn: { x: 0, y: 2 },
    },
    {
      name: "北",
      direction: Direction.South,
      player: { x: 2, y: 3 },
      parent: { x: 2, y: 4 },
      clone: { x: 2, y: 0 },
      targetTiles: [".....", "..W..", ".....", ".....", "....."],
      spawn: { x: 2, y: 0 },
    },
    {
      name: "南",
      direction: Direction.North,
      player: { x: 2, y: 1 },
      parent: { x: 2, y: 0 },
      clone: { x: 2, y: 4 },
      targetTiles: [".....", ".....", ".....", "..W..", "....."],
      spawn: { x: 2, y: 4 },
    },
  ];

  for (const test of EPSILON_CASES) {
    it(`epsilon：从${test.name}进入`, () => {
      const state = load(
        [
          { id: "m", tiles: [".....", ".....", ".....", ".....", "....."] },
          { id: "t", tiles: test.targetTiles },
        ],
        [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: test.parent,
            target: "t",
          },
          {
            type: "clone",
            id: "c",
            of: "p",
            map: "t",
            position: test.clone,
          },
          {
            type: "player",
            id: "A",
            map: "m",
            position: test.player,
          },
        ],
      );

      const next = step(state, test.direction);

      expect(next.entities.get("A")?.mapId).toBe(
        next.rules.oracleOf("t", "epsilon"),
      );
      expect(positionOf(next, "A")).toEqual(test.spawn);
    });
  }

  interface InfinityCase {
    name: string;
    direction: Direction;
    parent: Vec2;
    player: Vec2;
    spawn: Vec2;
  }

  const INFINITY_CASES: InfinityCase[] = [
    {
      name: "东",
      direction: Direction.East,
      parent: { x: 4, y: 2 },
      player: { x: 4, y: 3 },
      spawn: { x: 3, y: 2 },
    },
    {
      name: "西",
      direction: Direction.West,
      parent: { x: 0, y: 2 },
      player: { x: 0, y: 3 },
      spawn: { x: 1, y: 2 },
    },
    {
      name: "北",
      direction: Direction.North,
      parent: { x: 2, y: 0 },
      player: { x: 3, y: 0 },
      spawn: { x: 2, y: 1 },
    },
    {
      name: "南",
      direction: Direction.South,
      parent: { x: 2, y: 4 },
      player: { x: 3, y: 4 },
      spawn: { x: 2, y: 3 },
    },
  ];

  for (const test of INFINITY_CASES) {
    it(`infinity：从${test.name}离开`, () => {
      const state = load(
        [{ id: "m", tiles: OPEN5 }],
        [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: test.parent,
            target: "m",
          },
          {
            type: "player",
            id: "A",
            map: "m",
            position: test.player,
          },
        ],
      );

      const next = step(state, test.direction);

      expect(next.entities.get("A")?.mapId).toBe(
        next.rules.oracleOf("m", "infinity"),
      );
      expect(positionOf(next, "A")).toEqual(test.spawn);
    });
  }
});

describe("混合链", () => {
  it("exit 前缀 + enter 环：按重复键判 epsilon", () => {
    // t 东侧入口 (4,2) 封死，确保 p 无法被推进 P，A 才会在 c/p 之间形成纯进入环落入 epsilon
    const state = load(
      [
        { id: "m", tiles: [".....", ".....", ".W...", ".....", "....."] },
        { id: "t", tiles: [".....", ".....", "....W", ".....", "....."] },
      ],
      [
        { type: "player", id: "A", map: "t", position: { x: 0, y: 2 } },
        {
          type: "parabox",
          id: "P",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 4, y: 2 },
          target: "m",
        },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 2, y: 2 },
        },
      ],
    );

    const next = step(state, Direction.West);

    expect(next.entities.get("A")?.mapId).toBe(
      next.rules.oracleOf("m", "epsilon"),
    );
    expect(positionOf(next, "A")).toEqual({ x: 4, y: 2 });
  });
});

describe("Oracle spawn 占格", () => {
  it("infinity spawn 有箱子：沿运动方向推走", () => {
    const state = load(
      [{ id: "m", tiles: OPEN5 }],
      [
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 0, y: 2 },
          target: "m",
        },
        { type: "player", id: "A", map: "m", position: { x: 0, y: 3 } },
        {
          type: "box",
          id: "B",
          map: "oracle:m:infinity",
          position: { x: 1, y: 2 },
        },
      ],
    );
    const oracleId = state.rules.oracleOf("m", "infinity")!;

    const next = step(state, Direction.West);
    expect(next.entities.get("A")?.mapId).toBe(oracleId);
    expect(positionOf(next, "A")).toEqual({ x: 1, y: 2 });
    expect(next.entities.get("B")?.mapId).toBe(oracleId);
    expect(positionOf(next, "B")).toEqual({ x: 0, y: 2 });
  });

  it("epsilon 反侧边 spawn 有箱子：向内侧推走", () => {
    const state = load(
      [
        { id: "m", tiles: [".....", ".....", ".....", ".....", "....."] },
        { id: "t", tiles: [".....", ".....", "...W.", ".....", "....."] },
      ],
      [
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 0, y: 2 },
          target: "t",
        },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "t",
          position: { x: 4, y: 2 },
        },
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "box",
          id: "B",
          map: "oracle:t:epsilon",
          position: { x: 4, y: 2 },
        },
      ],
    );
    const oracleId = state.rules.oracleOf("t", "epsilon")!;

    const first = step(state, Direction.West);
    expect(first.entities.get("A")?.mapId).toBe(oracleId);
    expect(positionOf(first, "A")).toEqual({ x: 4, y: 2 });
    expect(positionOf(first, "B")).toEqual({ x: 3, y: 2 });
  });
});

describe("1×1 target", () => {
  it("单入口落在 (0,0)", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWW", "W...W", "W..WW", "WWWWW", "WWWWW"] },
        { id: "t1", tiles: ["."] },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 2 },
          target: "t1",
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("t1");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 0 });
  });

  it("两侧同格进入平局，都不动", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t1", tiles: ["."] },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t1",
        },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 4, y: 2 },
          orientation: { rotation: 2 },
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "B")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "p")).toEqual({ x: 3, y: 2 });
  });
});

describe("关联状态", () => {
  it("本轮从压力板移走箱子：门本轮仍开，下一轮才关", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "plate", id: "pl", map: "t", position: { x: 2, y: 2 } },
        {
          type: "conveyor",
          id: "cv",
          map: "t",
          position: { x: 2, y: 2 },
          entrance: "west",
          exit: "east",
        },
        { type: "box", id: "b", map: "t", position: { x: 2, y: 2 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 3, y: 2 },
          signals: ["pl"],
        },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
      ],
    );

    expect(state.openDoors().has("d")).toBe(true);

    const result = state.applyMovement(Direction.East);
    const first = result.states[0] ?? state;
    expect(positionOf(first, "A")).toEqual({ x: 3, y: 2 });

    const last = result.states.at(-1) ?? state;
    expect(last.entities.get("A")).toBeUndefined();
  });
});

describe("pending 失败后仍作为容器", () => {
  it("B 进 P 失败留在原格，C 可以进入 B", () => {
    const state = load(
      [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W.....W",
            "W...W.W",
            "W.....W",
            "WWWWWWW",
          ],
        },
        { id: "t", tiles: OPEN5 },
        { id: "u", tiles: [".....", ".....", ".W...", ".....", "....."] },
        { id: "s", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "B",
          map: "m",
          position: { x: 2, y: 2 },
          target: "s",
        },
        {
          type: "parabox",
          id: "P",
          map: "m",
          position: { x: 3, y: 2 },
          target: "u",
        },
        {
          type: "parabox",
          id: "q",
          map: "m",
          position: { x: 2, y: 1 },
          target: "t",
        },
        {
          type: "player",
          id: "C",
          map: "t",
          position: { x: 2, y: 4 },
          orientation: { rotation: 1 },
        },
        { type: "box", id: "D", map: "u", position: { x: 0, y: 2 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("C")?.mapId).toBe("s");
    expect(positionOf(next, "C")).toEqual({ x: 2, y: 0 });
    expect(next.entities.get("B")?.mapId).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 2, y: 2 });
  });
});

describe("cut 帧循环", () => {
  const R5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];

  it("cut 帧重复时只保留一帧，loopFrom 指向它", () => {
    const state = load(
      [
        { id: "m", tiles: R5 },
        { id: "t", tiles: R5 },
      ],
      [
        { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 3, y: 2 },
          signals: ["s"],
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
        },
        { type: "box", id: "b", map: "t", position: { x: 1, y: 1 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
      ],
    );

    const result = state.applyMovement(Direction.East);

    expect(result.states).toHaveLength(1);
    expect(result.loopFrom).toBe(0);
    expect(result.states[0].isMapCut("t")).toBe(true);
    expect(result.states[0].entities.get("A")).toBeDefined();
    expect(positionOf(result.states[0], "A")).toEqual({ x: 2, y: 2 });
  });

  it("cut 帧加开关振荡时 loopFrom 指向 cut 帧", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        {
          type: "switch",
          id: "s_cut",
          map: "m",
          position: { x: 1, y: 3 },
        },
        {
          type: "door",
          id: "d_cut",
          map: "m",
          position: { x: 5, y: 2 },
          signals: ["s_cut"],
        },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 5, y: 2 },
          target: "t",
        },
        {
          type: "conveyor",
          id: "cv",
          map: "m",
          position: { x: 1, y: 1 },
          entrance: "west",
          exit: "east",
        },
        { type: "box", id: "b", map: "m", position: { x: 1, y: 1 } },
        { type: "switch", id: "s", map: "m", position: { x: 2, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 4, y: 1 },
          signals: ["s"],
        },
      ],
    );

    const result = state.applyMovement(Direction.North);

    expect(result.states).toHaveLength(2);
    expect(result.loopFrom).toBe(0);
    expect(result.states[0].isMapCut("t")).toBe(true);
    expect(result.states[0].switchActive("s")).toBe(false);
    expect(result.states[1].switchActive("s")).toBe(true);
  });
});

describe("转移补位边界", () => {
  it("落点上的容器本轮成功转移：进入者落在空出的原格", () => {
    const state = load(
      [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W.....W",
            "W...W.W",
            "W.....W",
            "WWWWWWW",
          ],
        },
        { id: "t", tiles: OPEN5 },
        { id: "u", tiles: OPEN5 },
        { id: "s", tiles: OPEN5 },
      ],
      [
        {
          type: "conveyor",
          id: "cv",
          map: "m",
          position: { x: 2, y: 2 },
          entrance: "west",
          exit: "east",
        },
        {
          type: "parabox",
          id: "B",
          map: "m",
          position: { x: 2, y: 2 },
          target: "s",
        },
        {
          type: "parabox",
          id: "P",
          map: "m",
          position: { x: 3, y: 2 },
          target: "u",
        },
        {
          type: "parabox",
          id: "q",
          map: "m",
          position: { x: 2, y: 1 },
          target: "t",
        },
        {
          type: "player",
          id: "C",
          map: "t",
          position: { x: 2, y: 4 },
          orientation: { rotation: 1 },
        },
      ],
    );

    const result = state.applyMovement(Direction.East);
    const first = result.states[0] ?? state;

    expect(first.entities.get("C")?.mapId).toBe("m");
    expect(positionOf(first, "C")).toEqual({ x: 2, y: 2 });
    expect(first.entities.get("B")?.mapId).toBe("u");
    expect(positionOf(first, "B")).toEqual({ x: 0, y: 2 });
    expect(positionOf(first, "P")).toEqual({ x: 3, y: 2 });
    expect(positionOf(first, "q")).toEqual({ x: 2, y: 1 });
  });

  it("两个被挡的 attempted 移动抢同一格：颜色仲裁决定赢家", () => {
    const state = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        {
          type: "parabox",
          id: "q",
          map: "m",
          position: { x: 1, y: 2 },
          target: "t",
        },
        {
          type: "player",
          id: "X",
          map: "t",
          position: { x: 0, y: 2 },
          orientation: { rotation: 2 },
        },
        {
          type: "player",
          id: "A",
          map: "t",
          position: { x: 0, y: 1 },
          orientation: { rotation: 1 },
        },
        {
          type: "conveyor",
          id: "cv",
          map: "t",
          position: { x: 1, y: 2 },
          entrance: "east",
          exit: "west",
        },
        { type: "box", id: "B", map: "t", position: { x: 1, y: 2 } },
      ],
    );

    const result = state.applyMovement(Direction.East);
    const first = result.states[0] ?? state;

    expect(positionOf(first, "A")).toEqual({ x: 0, y: 2 });
    expect(positionOf(first, "B")).toEqual({ x: 1, y: 2 });
    expect(first.entities.get("X")?.mapId).toBe("m");
    expect(positionOf(first, "X")).toEqual({ x: 0, y: 2 });
    expect(positionOf(first, "q")).toEqual({ x: 1, y: 2 });
  });
});

describe("自指父箱的推与进", () => {
  const SELF_PUSH_ROOM = ["WWWWWWW", "W...WWW", "W.....W", "W.....W", "WWWWWWW"];
  const SELF_PUSH_ROOM_OPEN = [
    "WWWWWWW",
    "W...WWW",
    "......W",
    "W.....W",
    "WWWWWWW",
  ];

  it("被推进另一个容器：p1 进 p2，推手补位", () => {
    const state = load(
      [
        { id: "m", tiles: SELF_PUSH_ROOM },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "parabox",
          id: "p1",
          map: "m",
          position: { x: 2, y: 1 },
          target: "m",
        },
        {
          type: "parabox",
          id: "p2",
          map: "m",
          position: { x: 3, y: 1 },
          target: "t",
        },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("p1")?.mapId).toBe("t");
    expect(positionOf(next, "p1")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p2")).toEqual({ x: 3, y: 1 });
    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 1 });
  });

  it("后方箱子推不动：推手改为进入自指父箱", () => {
    const state = load(
      [{ id: "m", tiles: SELF_PUSH_ROOM_OPEN }],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "parabox",
          id: "p1",
          map: "m",
          position: { x: 2, y: 1 },
          target: "m",
        },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 1 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p1")).toEqual({ x: 2, y: 1 });
    expect(positionOf(next, "b")).toEqual({ x: 3, y: 1 });
  });

  it("进入落点是墙：推手也不动", () => {
    const state = load(
      [{ id: "m", tiles: SELF_PUSH_ROOM }],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "parabox",
          id: "p1",
          map: "m",
          position: { x: 2, y: 1 },
          target: "m",
        },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 1 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(next, "p1")).toEqual({ x: 2, y: 1 });
    expect(positionOf(next, "b")).toEqual({ x: 3, y: 1 });
  });
});

describe("入口落点上的可推实体", () => {
  const ROOM = [
    "WWWWWWW",
    "W.....W",
    "W..W..W",
    "W..1..W",
    "W..A..W",
    "W.....W",
    "WWWWWWW",
  ];

  const make = (target: string[]) =>
    load(
      [
        { id: "m", tiles: ROOM },
        { id: "t", tiles: target },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 4 } },
        {
          type: "parabox",
          id: "1",
          map: "m",
          position: { x: 3, y: 3 },
          target: "t",
        },
        {
          type: "clone",
          id: "c",
          of: "1",
          map: "t",
          position: { x: 2, y: 4 },
        },
      ],
    );

  it("推得动时先推开 clone，不进入 epsilon", () => {
    const next = step(make(OPEN5), Direction.North);

    expect(next.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 4 });
    expect(positionOf(next, "c")).toEqual({ x: 2, y: 3 });
    expect(next.entities.get("A")?.mapId).not.toBe(
      next.rules.oracleOf("t", "epsilon"),
    );
  });

  it("推不动时进入 clone，落到 epsilon", () => {
    const blocked = [".....", ".....", ".....", "..W..", "....."];
    const next = step(make(blocked), Direction.North);

    expect(next.entities.get("A")?.mapId).toBe(
      next.rules.oracleOf("t", "epsilon"),
    );
  });
});

describe("转移落点的推箱链", () => {
  const loadChain = (tiles: string[], objects: unknown[]) =>
    load(
      [{ id: "m", tiles }],
      [
        ...objects,
      ],
    );

  it("clone 后面有箱子：一起推走，不进入 epsilon", () => {
    const state = loadChain(
      ["WWWWWWW", "W.....W", "W.W....", "W.....W", "WWWWWWW"],
      [
        { type: "player", id: "A", map: "m", position: { x: 4, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 3, y: 2 },
          target: "m",
        },
        { type: "box", id: "O", map: "m", position: { x: 5, y: 2 } },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 6, y: 2 },
        },
      ],
    );

    const next = step(state, Direction.West);

    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 6, y: 2 });
    expect(positionOf(next, "c")).toEqual({ x: 5, y: 2 });
    expect(positionOf(next, "O")).toEqual({ x: 4, y: 2 });
    expect(next.entities.get("A")?.mapId).not.toBe(
      next.rules.oracleOf("m", "epsilon"),
    );
  });

  it("箱子后面是墙：链失败，进入 clone 落到 epsilon", () => {
    const state = loadChain(
      ["WWWWWWW", "W.....W", "WW..W..", "W.....W", "WWWWWWW"],
      [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 2 },
          target: "m",
        },
        { type: "box", id: "O", map: "m", position: { x: 5, y: 2 } },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 6, y: 2 },
        },
      ],
    );

    const next = step(state, Direction.West);

    expect(next.entities.get("A")?.mapId).toBe(
      next.rules.oracleOf("m", "epsilon"),
    );
  });
});

describe("自指父箱的边界出口", () => {
  const stateAt = (parent: Vec2) =>
    load(
      [{ id: "a", tiles: [".....", ".....", ".....", ".....", "....."] }],
      [
        { type: "player", id: "A", map: "a", position: { x: 4, y: 1 } },
        {
          type: "parabox",
          id: "pa",
          map: "a",
          position: parent,
          target: "a",
        },
      ],
    );

  it("父箱不在边界：落回地图内部，不进入 infinity", () => {
    const next = step(stateAt({ x: 3, y: 2 }), Direction.East);

    expect(next.entities.get("A")?.mapId).toBe("a");
    expect(positionOf(next, "A")).toEqual({ x: 4, y: 2 });
  });

  it("父箱在边界：进入 infinity", () => {
    const next = step(stateAt({ x: 4, y: 2 }), Direction.East);

    expect(next.entities.get("A")?.mapId).toBe(
      next.rules.oracleOf("a", "infinity"),
    );
  });
});

describe("转移落点上的父箱", () => {
  const level = (tiles: string[]) =>
    load(
      [{ id: "m", tiles }],
      [
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 0 },
          target: "m",
        },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 2, y: 3 },
        },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 2 } },
      ],
    );

  it("父箱可推时被推走，不进入 epsilon", () => {
    const next = step(
      level([".....", ".....", ".....", ".....", "..W.."]),
      Direction.South,
    );

    expect(next.entities.get("B")?.mapId).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 2, y: 0 });
    expect(positionOf(next, "p")).toEqual({ x: 2, y: 1 });
    expect(next.entities.get("B")?.mapId).not.toBe(
      next.rules.oracleOf("m", "epsilon"),
    );
  });

  it("父箱下方是墙时进入 epsilon", () => {
    const next = step(
      level([".....", "..W..", ".....", ".....", "..W.."]),
      Direction.South,
    );

    expect(next.entities.get("B")?.mapId).toBe(
      next.rules.oracleOf("m", "epsilon"),
    );
  });
});

describe("parabox 动量传递的三个落点", () => {
  const level = (mTiles: string[], tTiles: string[]) =>
    load(
      [
        { id: "m", tiles: mTiles },
        { id: "t", tiles: tTiles },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "1",
          map: "m",
          position: { x: 2, y: 2 },
          target: "t",
        },
        { type: "box", id: "O", map: "t", position: { x: 0, y: 2 } },
      ],
    );

  it("父箱可推：推父箱，不进入 t", () => {
    const next = step(
      level(
        ["WWWWW", "WWWWW", "WA1.W", "WWWWW", "WWWWW"],
        ["WWWWW", "WWWWW", ".....", "WWWWW", "WWWWW"],
      ),
      Direction.East,
    );

    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "1")).toEqual({ x: 3, y: 2 });
    expect(positionOf(next, "O")).toEqual({ x: 0, y: 2 });
  });

  it("父箱被墙挡住：进入父箱，推开 t 里的箱子", () => {
    const next = step(
      level(
        ["WWWWW", "WWWWW", "WA1WW", "WWWWW", "WWWWW"],
        ["WWWWW", "WWWWW", ".....", "WWWWW", "WWWWW"],
      ),
      Direction.East,
    );

    expect(next.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "1")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "O")).toEqual({ x: 1, y: 2 });
  });

  it("父箱和 t 里的箱子都被挡住：全部不动", () => {
    const next = step(
      level(
        ["WWWWW", "WWWWW", "WA1WW", "WWWWW", "WWWWW"],
        ["WWWWW", "WWWWW", ".W...", "WWWWW", "WWWWW"],
      ),
      Direction.East,
    );

    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "1")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "O")).toEqual({ x: 0, y: 2 });
  });
});

describe("转移原子性、自指朝向与边界收口", () => {
  it("幽灵推箱回归：两个转移在箱子格平局落败时，附属推箱链同步回滚", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t1", tiles: ["WWW", "W..", "WWW"] },
        { id: "t2", tiles: ["WWW", "..W", "WWW"] },
      ],
      [
        { type: "parabox", id: "Q1", map: "m", position: { x: 2, y: 2 }, target: "t1" },
        { type: "parabox", id: "Q2", map: "m", position: { x: 4, y: 2 }, target: "t2" },
        { type: "player", id: "A1", map: "t1", position: { x: 2, y: 1 } },
        {
          type: "player",
          id: "A2",
          map: "t2",
          position: { x: 0, y: 1 },
          orientation: { rotation: 2 },
        },
        // B 位于 (3,2)，两方同时离开 Q1/Q2 落到 (3,2) 平局；B 绝不能被幽灵推走
        { type: "box", id: "B", map: "m", position: { x: 3, y: 2 } },
      ],
    );

    const next = step(state, Direction.East);
    expect(next.entities.get("A1")?.mapId).toBe("t1");
    expect(next.entities.get("A2")?.mapId).toBe("t2");
    expect(positionOf(next, "B")).toEqual({ x: 3, y: 2 });
  });

  it("旋转自指父箱离边界 1 格：离开一次只应用一次 exitOrientation", () => {
    const state = load(
      [{ id: "m", tiles: OPEN5 }],
      [
        // 自指父箱旋转 90° 顺时针，位于 (3, 2)（离东边界 x=4 差 1 格）
        {
          type: "parabox",
          id: "P",
          map: "m",
          position: { x: 3, y: 2 },
          target: "m",
          orientation: { rotation: 1 },
        },
        // 玩家在南边界 (2, 4) 向南离开：exitSide(rot=1, South) = East -> 落点 (4, 2)（正是东边界格！）
        { type: "player", id: "A", map: "m", position: { x: 2, y: 4 } },
      ],
    );

    const next = step(state, Direction.South);
    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(next, "A")).toEqual({ x: 4, y: 2 });
    // 只应用一次 inverse(rot=1) = rot=3，而不是两次（rot=2）
    expect(next.entities.get("A")?.orientation).toEqual({
      rotation: 3,
      mirrored: false,
    });
  });

  it("转移落点推箱遇到传送带出口侧：被阻挡，整体不动", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: ["WWW", "W..", "WWW"] },
      ],
      [
        { type: "parabox", id: "Q", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "player", id: "A", map: "t", position: { x: 2, y: 1 } },
        { type: "box", id: "B", map: "m", position: { x: 3, y: 2 } },
        {
          type: "conveyor",
          id: "cv",
          map: "m",
          position: { x: 4, y: 2 },
          entrance: "east",
          exit: "west",
        },
      ],
    );

    const next = step(state, Direction.East);
    expect(next.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 1 });
    expect(positionOf(next, "B")).toEqual({ x: 3, y: 2 });
  });

  it("进出容器落点顶到开关：开关正确切换", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: ["WWW", "W..", "WWW"] },
      ],
      [
        { type: "parabox", id: "Q", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "player", id: "A", map: "t", position: { x: 2, y: 1 } },
        { type: "switch", id: "sw", map: "m", position: { x: 3, y: 2 } },
      ],
    );

    expect(state.switchActive("sw")).toBe(false);
    const next = step(state, Direction.East);
    expect(next.switchActive("sw")).toBe(true);
    expect(next.entities.get("A")?.mapId).toBe("t");
  });

  it("进入旋转与镜像容器落点有箱子：按变换后的内部方向推动箱子", () => {
    // 顺时针 90°：向东进入落北边中心 (2,0)，内部方向为南 -> 把 (2,0) 箱子推到 (2,1)
    const rotated = load(
      [
        { id: "m", tiles: ["WWWWW", "WWWWW", "W..WW", "WWWWW", "WWWWW"] },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "P",
          map: "m",
          position: { x: 2, y: 2 },
          target: "t",
          orientation: { rotation: 1 },
        },
        { type: "box", id: "B", map: "t", position: { x: 2, y: 0 } },
      ],
    );
    const afterRot = step(rotated, Direction.East);
    expect(afterRot.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(afterRot, "A")).toEqual({ x: 2, y: 0 });
    expect(positionOf(afterRot, "B")).toEqual({ x: 2, y: 1 });

    // 水平镜像：向东进入落东边中心 (4,2)，内部方向为西 -> 把 (4,2) 箱子推到 (3,2)
    const mirrored = load(
      [
        { id: "m", tiles: ["WWWWW", "WWWWW", "W..WW", "WWWWW", "WWWWW"] },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "parabox",
          id: "P",
          map: "m",
          position: { x: 2, y: 2 },
          target: "t",
          orientation: { mirrored: true },
        },
        { type: "box", id: "B", map: "t", position: { x: 4, y: 2 } },
      ],
    );
    const afterMirror = step(mirrored, Direction.East);
    expect(afterMirror.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(afterMirror, "A")).toEqual({ x: 4, y: 2 });
    expect(positionOf(afterMirror, "B")).toEqual({ x: 3, y: 2 });
  });

  it("连锁进入旋转容器时非玩家 parabox 的 orientation 保持不变", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWW", "WWWWW", "W...W", "WWWWW", "WWWWW"] },
        { id: "t1", tiles: ["WWWWW", "WWWWW", ".W...", "WWWWW", "WWWWW"] },
        { id: "t2", tiles: OPEN5 },
        { id: "t3", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "parabox", id: "P2", map: "m", position: { x: 2, y: 2 }, target: "t3" },
        { type: "parabox", id: "P1", map: "m", position: { x: 3, y: 2 }, target: "t1" },
        {
          type: "parabox",
          id: "Q",
          map: "t1",
          position: { x: 0, y: 2 },
          target: "t2",
          orientation: { rotation: 1 },
        },
      ],
    );

    const next = step(state, Direction.East);
    expect(next.entities.get("P2")?.mapId).toBe("t2");
    expect(positionOf(next, "P2")).toEqual({ x: 2, y: 0 });
    expect(next.entities.get("P2")?.orientation).toEqual({
      rotation: 0,
      mirrored: false,
    });
  });

  it("retryBlockedMoves 击败带推箱链的转移时级联回滚附属箱子（无幽灵推箱）", () => {
    // 在 t 中：B(0,2) 收到 A(0,1,South,operated) 与 D(0,3,North,passive 传送带) 对向抵消，首轮 blocked；
    // C 进入 P 落 t:(0,2) 把 B 推向东到 (1,2)；
    // 随后 retryBlockedMoves 中无 via 的 A(operated) 击败有 via 的 C，C 回滚，B 必须级联回滚到 (0,2)
    const retryState = load(
      [
        { id: "m", tiles: ["WWWWW", "WWWWW", "W..WW", "WWWWW", "WWWWW"] },
        { id: "t", tiles: ["WWWWW", ".W..W", "....W", ".W..W", "WWWWW"] },
      ],
      [
        { type: "player", id: "C", map: "m", position: { x: 1, y: 2 } },
        { type: "parabox", id: "P", map: "m", position: { x: 2, y: 2 }, target: "t" },
        {
          type: "player",
          id: "A",
          map: "t",
          position: { x: 0, y: 1 },
          orientation: { rotation: 1 },
        },
        {
          type: "conveyor",
          id: "cvD",
          map: "t",
          position: { x: 0, y: 3 },
          entrance: "south",
          exit: "north",
        },
        { type: "box", id: "D", map: "t", position: { x: 0, y: 3 } },
        { type: "box", id: "B", map: "t", position: { x: 0, y: 2 } },
      ],
    );

    const next = step(retryState, Direction.East);
    expect(next.entities.get("C")?.mapId).toBe("m");
    expect(positionOf(next, "C")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "B")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 1 });
  });

  it("applyTransfers 顺序无关：两转移争抢同一含箱落点，交换声明顺序结果一致", () => {
    const make = (t1First: boolean) => {
      const c1 = { type: "box", id: "C1", map: "t1", position: { x: 2, y: 1 } };
      const c2 = {
        type: "player",
        id: "C2",
        map: "t2",
        position: { x: 1, y: 2 },
        orientation: { rotation: 1 },
      };
      return load(
        [
          {
            id: "m",
            tiles: [
              "WWWWWWW",
              "W.....W",
              "W.....W",
              "W..W..W",
              "WWWWWWW",
            ],
          },
          { id: "t1", tiles: ["WWW", "W..", "WWW"] },
          { id: "t2", tiles: ["WWW", "W.W", "W.W"] },
        ],
        [
          { type: "parabox", id: "Q1", map: "m", position: { x: 2, y: 2 }, target: "t1" },
          { type: "parabox", id: "Q2", map: "m", position: { x: 3, y: 1 }, target: "t2" },
          // C1 在 t1 传送带上（passive）向东离开 Q1 落 (3,2)，推 B 向东到空地 (4,2)
          {
            type: "conveyor",
            id: "cv1",
            map: "t1",
            position: { x: 2, y: 1 },
            entrance: "west",
            exit: "east",
          },
          // C2（operated）向南离开 Q2 落 (3,2)，试图推 B 向南撞墙 (3,3) 应失败
          ...(t1First ? [c1, c2] : [c2, c1]),
          { type: "box", id: "B", map: "m", position: { x: 3, y: 2 } },
        ],
      );
    };

    for (const t1First of [true, false]) {
      const next = step(make(t1First), Direction.East);
      expect(next.entities.get("C1")?.mapId).toBe("m");
      expect(positionOf(next, "C1")).toEqual({ x: 3, y: 2 });
      expect(positionOf(next, "B")).toEqual({ x: 4, y: 2 });
      expect(next.entities.get("C2")?.mapId).toBe("t2");
    }
  });

  it("planMoves 撞传送带出口的静止实体不隐身：主动量抵消垂直推动，不重叠且遵守同一动量规则", () => {
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: ["WWW", "W.W", "W.W"] },
      ],
      [
        // B 是玩家位于 (3,2)，主动量向东撞传送带出口 (4,2,exit=west) 停在原地；
        // 按统一动量规则「主动量在场时舍去垂直方向」，B 抵抗 C 从 Q(3,1) 向南的垂直推动，双方均不重叠
        { type: "player", id: "B", map: "m", position: { x: 3, y: 2 } },
        {
          type: "conveyor",
          id: "cv",
          map: "m",
          position: { x: 4, y: 2 },
          entrance: "east",
          exit: "west",
        },
        { type: "parabox", id: "Q", map: "m", position: { x: 3, y: 1 }, target: "t" },
        {
          type: "player",
          id: "C",
          map: "t",
          position: { x: 1, y: 2 },
          orientation: { rotation: 1 },
        },
      ],
    );

    const next = step(state, Direction.East);
    expect(next.entities.get("C")?.mapId).toBe("t");
    expect(positionOf(next, "C")).toEqual({ x: 1, y: 2 });
    expect(positionOf(next, "B")).toEqual({ x: 3, y: 2 });
  });

  it("首次进入容器落点撞传送带出口侧被拒；转移推箱链不能把传送带上卡死的箱子侧推下来", () => {
    // 1) 首次进入容器落点是传送带出口侧
    const blockedEnter = load(
      [
        { id: "m", tiles: ["WWWWW", "WWWWW", "W..WW", "WWWWW", "WWWWW"] },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "parabox", id: "P", map: "m", position: { x: 2, y: 2 }, target: "t" },
        {
          type: "conveyor",
          id: "cv",
          map: "t",
          position: { x: 0, y: 2 },
          entrance: "east",
          exit: "west",
        },
      ],
    );
    const afterEnter = step(blockedEnter, Direction.East);
    expect(afterEnter.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(afterEnter, "A")).toEqual({ x: 1, y: 2 });

    // 2) 传送带上卡死撞墙的箱子不可被转移落点侧推
    const onConveyor = load(
      [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W..W..W",
            "W.....W",
            "W.....W",
            "WWWWWWW",
          ],
        },
        { id: "t", tiles: ["WWW", "W..", "WWW"] },
      ],
      [
        { type: "parabox", id: "Q", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "player", id: "A", map: "t", position: { x: 2, y: 1 } },
        {
          type: "conveyor",
          id: "cv",
          map: "m",
          position: { x: 3, y: 2 },
          entrance: "south",
          exit: "north",
        },
        { type: "box", id: "B", map: "m", position: { x: 3, y: 2 } },
      ],
    );
    const afterPush = step(onConveyor, Direction.East);
    expect(afterPush.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(afterPush, "B")).toEqual({ x: 3, y: 2 });
  });

  it("双转移竞争同一传送带：主入口胜侧面挤入；转移推箱链撞开关会切换开关", () => {
    // 1) 主入口(passive) vs 侧面(insert)
    const compete = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t1", tiles: ["WWW", "W..", "WWW"] },
        { id: "t2", tiles: ["WWW", "W.W", "W.W"] },
      ],
      [
        { type: "parabox", id: "Q1", map: "m", position: { x: 2, y: 2 }, target: "t1" },
        { type: "parabox", id: "Q2", map: "m", position: { x: 3, y: 1 }, target: "t2" },
        {
          type: "conveyor",
          id: "cv",
          map: "m",
          position: { x: 3, y: 2 },
          entrance: "west",
          exit: "east",
        },
        { type: "player", id: "A1", map: "t1", position: { x: 2, y: 1 } },
        {
          type: "player",
          id: "A2",
          map: "t2",
          position: { x: 1, y: 2 },
          orientation: { rotation: 1 },
        },
      ],
    );
    const firstFrame = compete.applyMovement(Direction.East).states[0]!;
    expect(firstFrame.entities.get("A1")?.mapId).toBe("m");
    expect(positionOf(firstFrame, "A1")).toEqual({ x: 3, y: 2 });
    expect(firstFrame.entities.get("A2")?.mapId).toBe("t2");

    // 2) 转移落点推箱顶到开关：箱子不动，开关切换
    const pushSwitch = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t", tiles: ["WWW", "W..", "WWW"] },
      ],
      [
        { type: "parabox", id: "Q", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "player", id: "A", map: "t", position: { x: 2, y: 1 } },
        { type: "box", id: "B", map: "m", position: { x: 3, y: 2 } },
        { type: "switch", id: "sw", map: "m", position: { x: 4, y: 2 } },
      ],
    );
    expect(pushSwitch.switchActive("sw")).toBe(false);
    const afterSwitch = step(pushSwitch, Direction.East);
    expect(afterSwitch.switchActive("sw")).toBe(true);
    expect(afterSwitch.entities.get("A")?.mapId).toBe("t");
    expect(positionOf(afterSwitch, "B")).toEqual({ x: 3, y: 2 });
  });

  it("互含容器多层越界：父箱不能自穿，普通实体回环进入起始图 infinity", () => {
    // 1) 父箱 q 位于 t:(0,2) 且 p 位于 m:(0,2)：A 推 q 向西出 t 时 p 外侧直接越界出 m，q 不能经自己离开 m
    const selfBlock = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "parabox", id: "p", map: "m", position: { x: 0, y: 2 }, target: "t" },
        { type: "parabox", id: "q", map: "t", position: { x: 0, y: 2 }, target: "m" },
        {
          type: "player",
          id: "A",
          map: "t",
          position: { x: 1, y: 2 },
          orientation: { rotation: 2 },
        },
      ],
    );
    const afterBlock = step(selfBlock, Direction.East);
    expect(afterBlock.entities.get("q")?.mapId).toBe("t");
    expect(positionOf(afterBlock, "q")).toEqual({ x: 0, y: 2 });
    expect(afterBlock.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(afterBlock, "A")).toEqual({ x: 4, y: 2 });

    // 2) 互含越界环：p 在 m:(0,2)，q 在 t:(0,2)，A 在 t:(0,1) 向西离开 t -> 应直接进 oracle:t:infinity
    const oobLoop = load(
      [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
      ],
      [
        { type: "parabox", id: "p", map: "m", position: { x: 0, y: 2 }, target: "t" },
        { type: "parabox", id: "q", map: "t", position: { x: 0, y: 2 }, target: "m" },
        { type: "player", id: "A", map: "t", position: { x: 0, y: 1 } },
      ],
    );
    const afterOob = step(oobLoop, Direction.West);
    expect(afterOob.entities.get("A")?.mapId).toBe(
      afterOob.rules.oracleOf("t", "infinity"),
    );
    expect(positionOf(afterOob, "A")).toEqual({ x: 1, y: 2 });
  });
});

describe("声明顺序无关与统一引擎不变量", () => {
  const OPEN9 = Array.from({ length: 9 }, () => ".........");
  const OPEN7 = Array.from({ length: 7 }, () => ".......");

  /** 生成数组的全部排列（用于验证结果与对象声明顺序严格无关） */
  function permutations<T>(items: readonly T[]): T[][] {
    if (items.length <= 1) return [[...items]];
    const out: T[][] = [];
    for (let i = 0; i < items.length; i++) {
      const rest = [...items.slice(0, i), ...items.slice(i + 1)];
      for (const tail of permutations(rest)) {
        out.push([items[i], ...tail]);
      }
    }
    return out;
  }

  it("10-1 局面：A 原地自落不腾空，B 经 q 连锁进 p 落 P:(4,8)（全部 24 种声明顺序一致）", () => {
    const maps = [
      { id: "P", tiles: OPEN9 },
      { id: "Q", tiles: OPEN7 },
    ];
    const baseObjects = [
      { type: "player", id: "A", map: "P", position: { x: 2, y: 0 } },
      { type: "parabox", id: "p", map: "P", position: { x: 2, y: 1 }, target: "P" },
      { type: "parabox", id: "q", map: "P", position: { x: 2, y: 2 }, target: "Q" },
      { type: "player", id: "B", map: "Q", position: { x: 2, y: 0 } },
    ];

    for (const ordered of permutations(baseObjects)) {
      const result = load(maps, ordered).applyMovement(Direction.North);
      const next = result.states.at(-1)!;
      expect(next.entities.get("A")?.mapId).toBe("P");
      expect(positionOf(next, "A")).toEqual({ x: 2, y: 0 });
      expect(next.entities.get("B")?.mapId).toBe("P");
      expect(positionOf(next, "B")).toEqual({ x: 4, y: 8 });
      expect(positionOf(next, "p")).toEqual({ x: 2, y: 1 });
      expect(positionOf(next, "q")).toEqual({ x: 2, y: 2 });
      expect(result.conflicts).toEqual([[]]);
    }
  });

  it("10-1 三对照：墙进 P:(4,8)、空气推 p 落 P:(2,1)、旋转自含箱原地自落不改朝向", () => {
    const wallP = ["..W......", ...OPEN9.slice(1)];
    const withWall = step(
      load(
        [
          { id: "P", tiles: wallP },
          { id: "Q", tiles: OPEN7 },
        ],
        [
          { type: "parabox", id: "p", map: "P", position: { x: 2, y: 1 }, target: "P" },
          { type: "parabox", id: "q", map: "P", position: { x: 2, y: 2 }, target: "Q" },
          { type: "player", id: "B", map: "Q", position: { x: 2, y: 0 } },
        ],
      ),
      Direction.North,
    );
    expect(withWall.entities.get("B")?.mapId).toBe("P");
    expect(positionOf(withWall, "B")).toEqual({ x: 4, y: 8 });

    const withAir = step(
      load(
        [
          { id: "P", tiles: OPEN9 },
          { id: "Q", tiles: OPEN7 },
        ],
        [
          { type: "parabox", id: "p", map: "P", position: { x: 2, y: 1 }, target: "P" },
          { type: "parabox", id: "q", map: "P", position: { x: 2, y: 2 }, target: "Q" },
          { type: "player", id: "B", map: "Q", position: { x: 2, y: 0 } },
        ],
      ),
      Direction.North,
    );
    expect(withAir.entities.get("B")?.mapId).toBe("P");
    expect(positionOf(withAir, "B")).toEqual({ x: 2, y: 1 });
    expect(positionOf(withAir, "p")).toEqual({ x: 2, y: 0 });

    // 旋转自含箱：A 在 (2,0) 试图通过旋转 180° 位于 (2,1) 的 p 向下穿出落回 (2,0) 仍是自落，应受阻且朝向不变
    const rotatedSelf = step(
      load(
        [{ id: "P", tiles: OPEN5 }],
        [
          {
            type: "parabox",
            id: "p",
            map: "P",
            position: { x: 2, y: 1 },
            target: "P",
            orientation: { mirrored: true },
          },
          { type: "player", id: "A", map: "P", position: { x: 2, y: 0 } },
        ],
      ),
      Direction.North,
    );
    expect(positionOf(rotatedSelf, "A")).toEqual({ x: 2, y: 0 });
    expect(rotatedSelf.entities.get("A")?.orientation).toEqual({
      rotation: 0,
      mirrored: false,
    });
  });

  it("推箱链末端腾空顺序无关：A 真正离开 P:(2,0) 到 m，B 出 q 推箱 r 进 P:(2,0)", () => {
    const maps = [
      { id: "m", tiles: OPEN5 },
      { id: "P", tiles: OPEN5 },
      { id: "Q", tiles: OPEN5 },
      { id: "R", tiles: OPEN5 },
    ];
    const baseObjects = [
      { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "P" },
      { type: "player", id: "A", map: "P", position: { x: 2, y: 0 } },
      { type: "parabox", id: "r", map: "P", position: { x: 2, y: 1 }, target: "R" },
      { type: "parabox", id: "q", map: "P", position: { x: 2, y: 2 }, target: "Q" },
      { type: "player", id: "B", map: "Q", position: { x: 2, y: 0 } },
    ];

    const baseline = step(load(maps, baseObjects), Direction.North);
    expect(baseline.entities.get("A")?.mapId).toBe("m");
    expect(positionOf(baseline, "A")).toEqual({ x: 2, y: 1 });
    expect(baseline.entities.get("r")?.mapId).toBe("P");
    expect(positionOf(baseline, "r")).toEqual({ x: 2, y: 0 });
    expect(baseline.entities.get("B")?.mapId).toBe("P");
    expect(positionOf(baseline, "B")).toEqual({ x: 2, y: 1 });

    // 逆序与多种打乱结果必须完全一致
    for (const ordered of [
      [...baseObjects].reverse(),
      [baseObjects[4], baseObjects[2], baseObjects[3], baseObjects[1], baseObjects[0]],
      [baseObjects[3], baseObjects[4], baseObjects[1], baseObjects[2], baseObjects[0]],
    ]) {
      const next = step(load(maps, ordered), Direction.North);
      expect(next.entities.get("A")?.mapId).toBe("m");
      expect(positionOf(next, "A")).toEqual({ x: 2, y: 1 });
      expect(next.entities.get("r")?.mapId).toBe("P");
      expect(positionOf(next, "r")).toEqual({ x: 2, y: 0 });
      expect(next.entities.get("B")?.mapId).toBe("P");
      expect(positionOf(next, "B")).toEqual({ x: 2, y: 1 });
    }
  });

  it("2-环容器互进互出：正反声明顺序完全一致", () => {
    // X 在 m:(1,2) 向东推 Y（parabox, target=t）且 Y 在 (2,2) 被墙挡住；
    // 实际上 Y 是从 s:(0,2) 向西离开父箱 q 落到 m:(1,2)（X 的格），同时 X 在 m:(1,2) 试图进入 Y（位于 m:(2,2)）？
    // 构造精确 2-环：X 在 m:(1,2) 想进 Y(target=t) 位于 m:(2,2)，Y 想离开 m（m 的父箱 p 位于 s:(2,2)）落到 X 所在格不可能同图；
    // 用传送门/嵌套：X 在 t:(0,2) 向西出 Y(m:(2,2)) 落 m:(1,2)；而 Y 位于 m:(2,2) 被墙挡，换成：
    // q(m:(2,2), target=t) 内有 X(t:(0,2)) 向西出 q 落 m:(1,2)，同时 m:(1,2) 是 parabox r(target=s) 被墙挡且被另一玩家推、r 想进 q 落 t:(0,2)！
    const maps = [
      { id: "m", tiles: ["WWWWW", "WWWWW", "W..WW", "WWWWW", "WWWWW"] },
      { id: "t", tiles: OPEN5 },
      { id: "s", tiles: OPEN5 },
    ];
    const X = {
      type: "player",
      id: "X",
      map: "t",
      position: { x: 0, y: 2 },
      orientation: { rotation: 2 },
    };
    const r = {
      type: "parabox",
      id: "r",
      map: "m",
      position: { x: 1, y: 2 },
      target: "s",
    };
    const cv = {
      type: "conveyor",
      id: "cv",
      map: "m",
      position: { x: 1, y: 2 },
      entrance: "west",
      exit: "east",
    };
    const q = {
      type: "parabox",
      id: "q",
      map: "m",
      position: { x: 2, y: 2 },
      target: "t",
    };

    const forward = step(load(maps, [X, r, cv, q]), Direction.East);
    const backward = step(load(maps, [q, cv, r, X]), Direction.East);

    expect(forward.entities.get("X")?.mapId).toBe(backward.entities.get("X")?.mapId);
    expect(positionOf(forward, "X")).toEqual(positionOf(backward, "X"));
    expect(forward.entities.get("r")?.mapId).toBe(backward.entities.get("r")?.mapId);
    expect(positionOf(forward, "r")).toEqual(positionOf(backward, "r"));
  });

  it("via: parabox 沿推箱链传播且不洗白：平地无 via 玩家稳赢跨容器被推箱子，并让出箱者退回进入该容器", () => {
    // P:(2,0) 为空；A 在 P:(1,0)（rot=1 向东）进 P:(2,0)（无 via）；
    // B 在 Q:(2,0) 向北出 q(P:(2,2)) 碰到 p(P:(2,1))：
    // p 若被 B 推入 P:(2,0) 应携带 via，输给无 via 的 A；于是 A 顺利占 P:(2,0)，p 保持 blocked，B 连锁进 p 落 P:(4,8)！
    const maps = [
      { id: "P", tiles: OPEN9 },
      { id: "Q", tiles: OPEN7 },
    ];
    const baseObjects = [
      {
        type: "player",
        id: "A",
        map: "P",
        position: { x: 1, y: 0 },
        orientation: { rotation: 1 },
      },
      { type: "parabox", id: "p", map: "P", position: { x: 2, y: 1 }, target: "P" },
      { type: "parabox", id: "q", map: "P", position: { x: 2, y: 2 }, target: "Q" },
      { type: "player", id: "B", map: "Q", position: { x: 2, y: 0 } },
    ];

    for (const ordered of permutations(baseObjects)) {
      const next = step(load(maps, ordered), Direction.North);
      expect(next.entities.get("A")?.mapId).toBe("P");
      expect(positionOf(next, "A")).toEqual({ x: 2, y: 0 });
      expect(positionOf(next, "p")).toEqual({ x: 2, y: 1 });
      expect(next.entities.get("B")?.mapId).toBe("P");
      expect(positionOf(next, "B")).toEqual({ x: 4, y: 8 });
    }
  });

  it("失败的跨容器推箱不会在箱子背后产生幽灵开关触发", () => {
    // C 进入 P 落 t:(0,2) 想推 B 到 t:(1,2) 顶开关 sw(t:(2,2))？
    // 简化为 B 在 t:(0,2) 紧贴开关 sw(t:(1,2))；同时 A 在 t:(0,1) 无 via 向下进入 t:(0,2) 与 C 竞争。
    // 这里 B 本身不动且 C 输给 A（进而 B 挡回 A），但若改为两方 C1/C2 同时从 Q1/Q2 落到箱子 B(3,2) 平局失败，
    // B 背后的开关 sw(4,2) 绝不能被幽灵触发！
    const state = load(
      [
        { id: "m", tiles: HALL7 },
        { id: "t1", tiles: ["WWW", "W..", "WWW"] },
        { id: "t2", tiles: ["WWW", "..W", "WWW"] },
      ],
      [
        { type: "parabox", id: "Q1", map: "m", position: { x: 2, y: 2 }, target: "t1" },
        { type: "parabox", id: "Q2", map: "m", position: { x: 4, y: 2 }, target: "t2" },
        { type: "player", id: "A1", map: "t1", position: { x: 2, y: 1 } },
        {
          type: "player",
          id: "A2",
          map: "t2",
          position: { x: 0, y: 1 },
          orientation: { rotation: 2 },
        },
        { type: "box", id: "B", map: "m", position: { x: 3, y: 2 } },
        { type: "switch", id: "sw", map: "m", position: { x: 3, y: 1 } },
      ],
    );

    const next = step(state, Direction.East);
    expect(next.entities.get("A1")?.mapId).toBe("t1");
    expect(next.entities.get("A2")?.mapId).toBe("t2");
    expect(positionOf(next, "B")).toEqual({ x: 3, y: 2 });
    expect(next.switchActive("sw")).toBe(false);
  });

  it("动态堵死容器链：p2 入口有顶墙箱子时，p1 进不去，A 改为进入 p1", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWWWW", "WWWWW.W", "W...WWW", "WWWWW.W", "WWWWWWW"] },
        { id: "t1", tiles: OPEN5 },
        { id: "t2", tiles: [".....", ".....", ".W...", ".....", "....."] },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "parabox", id: "p1", map: "m", position: { x: 2, y: 2 }, target: "t1" },
        { type: "parabox", id: "p2", map: "m", position: { x: 3, y: 2 }, target: "t2" },
        { type: "box", id: "blk", map: "t2", position: { x: 0, y: 2 } },
      ],
    );

    const next = step(state, Direction.East);
    expect(next.entities.get("A")?.mapId).toBe("t1");
    expect(positionOf(next, "A")).toEqual({ x: 0, y: 2 });
    expect(positionOf(next, "p1")).toEqual({ x: 2, y: 2 });
    expect(positionOf(next, "p2")).toEqual({ x: 3, y: 2 });
  });

  it("经中间箱子传递的前沿依赖：A p1 X p2 # 应先开下游 p2（X 进 p2、p1 与 A 推进）", () => {
    const maps = [
      { id: "m", tiles: ["WWWWWWWWW", "WWWWWWW.W", "W....WWWW", "WWWWWWW.W", "WWWWWWWWW"] },
      { id: "t1", tiles: OPEN5 },
      { id: "t2", tiles: OPEN5 },
    ];
    const baseObjects = [
      { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
      { type: "parabox", id: "p1", map: "m", position: { x: 2, y: 2 }, target: "t1" },
      { type: "box", id: "X", map: "m", position: { x: 3, y: 2 } },
      { type: "parabox", id: "p2", map: "m", position: { x: 4, y: 2 }, target: "t2" },
    ];

    for (const ordered of permutations(baseObjects)) {
      const next = step(load(maps, ordered), Direction.East);
      expect(next.entities.get("X")?.mapId).toBe("t2");
      expect(positionOf(next, "X")).toEqual({ x: 0, y: 2 });
      expect(next.entities.get("p1")?.mapId).toBe("m");
      expect(positionOf(next, "p1")).toEqual({ x: 3, y: 2 });
      expect(next.entities.get("A")?.mapId).toBe("m");
      expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
      expect(positionOf(next, "p2")).toEqual({ x: 4, y: 2 });
    }

    // 若 p2 内部也被箱子顶墙封死，则退回打开 p1，A 进 p1
    const blockedTail = load(
      [
        { id: "m", tiles: ["WWWWWWWWW", "WWWWWWW.W", "W....WWWW", "WWWWWWW.W", "WWWWWWWWW"] },
        { id: "t1", tiles: OPEN5 },
        { id: "t2", tiles: [".....", ".....", ".W...", ".....", "....."] },
      ],
      [
        ...baseObjects,
        { type: "box", id: "blk", map: "t2", position: { x: 0, y: 2 } },
      ],
    );
    const nextBlocked = step(blockedTail, Direction.East);
    expect(nextBlocked.entities.get("A")?.mapId).toBe("t1");
    expect(positionOf(nextBlocked, "A")).toEqual({ x: 0, y: 2 });
    expect(positionOf(nextBlocked, "p1")).toEqual({ x: 2, y: 2 });
    expect(positionOf(nextBlocked, "X")).toEqual({ x: 3, y: 2 });
  });

  it("sealedEdges 与统一引擎对齐：离开落点经箱子 X 推入下游可进容器 p2 时不封边", () => {
    const state = load(
      [
        { id: "m", tiles: ["WWWWWWWWW", "WWWWWWW.W", "W....WWWW", "WWWWWWW.W", "WWWWWWWWW"] },
        { id: "q", tiles: ["WWW", "W..", "WWW"] },
        { id: "t2", tiles: OPEN5 },
      ],
      [
        { type: "parabox", id: "Q", map: "m", position: { x: 2, y: 2 }, target: "q" },
        { type: "box", id: "X", map: "m", position: { x: 3, y: 2 } },
        { type: "parabox", id: "p2", map: "m", position: { x: 4, y: 2 }, target: "t2" },
        { type: "player", id: "B", map: "q", position: { x: 2, y: 1 } },
      ],
    );

    expect(sealedEdges(state, "q")).toEqual([]);
    const next = step(state, Direction.East);
    expect(next.entities.get("B")?.mapId).toBe("m");
    expect(positionOf(next, "B")).toEqual({ x: 3, y: 2 });
    expect(next.entities.get("X")?.mapId).toBe("t2");
    expect(positionOf(next, "X")).toEqual({ x: 0, y: 2 });
  });

  it("10-1 互含边界回归：p 在 Q:(2,1) 时 A 从 P:(2,0) 向上离开应落到空地 Q:(2,0)，不跳过 Q:(2,0) 穿回 P:(2,1)", () => {
    const state = load(
      [
        { id: "P", tiles: OPEN9 },
        { id: "Q", tiles: OPEN7 },
      ],
      [
        { type: "player", id: "A", map: "P", position: { x: 2, y: 0 } },
        { type: "parabox", id: "p", map: "Q", position: { x: 2, y: 1 }, target: "P" },
        { type: "parabox", id: "q", map: "P", position: { x: 2, y: 2 }, target: "Q" },
      ],
    );

    const next = step(state, Direction.North);
    expect(next.entities.get("A")?.mapId).toBe("Q");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 0 });

    // 再按一次上，才从 Q:(2,0) 经 q 离开回到 P:(2,1)
    const next2 = step(next, Direction.North);
    expect(next2.entities.get("A")?.mapId).toBe("P");
    expect(positionOf(next2, "A")).toEqual({ x: 2, y: 1 });
  });
});
