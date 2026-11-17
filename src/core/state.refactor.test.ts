import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Direction, IDENTITY_ORIENTATION } from "./direction";
import type { Orientation } from "./direction";
import { GameState } from "./state.refactor";
import { addMomentum, moveTypePriority, type MoveType } from "./momentum";
import type { Entity } from "./entity";
import type { MapData, WinCondition } from "./level";
import { parseLevel } from "./level";

interface BaseSpec {
  id: string;
  x: number;
  y: number;
  orientation?: Orientation;
}

/** 一个实体的简写描述，`type` 缺省为 player。 */
type Spec =
  | (BaseSpec & { type?: "player" | "box" | "flag" })
  | (BaseSpec & { type: "door"; open?: boolean })
  | (BaseSpec & { type: "conveyor"; entrance: Direction; exit: Direction });

/** 手写地图字面量：宽高由 tiles 推导，与 parseLevel 的做法一致。 */
function mapOf(id: string, tiles: string[]): MapData {
  return { id, tiles, width: tiles[0].length, height: tiles.length };
}

/** 单地图关卡：`tiles` 的字符即格子，实体坐标即格子坐标。 */
function make(tiles: string[], objects: Spec[]): GameState {
  const state = new GameState();
  state.maps.set("1", mapOf("1", tiles));
  for (const object of objects) {
    state.entities.set(object.id, buildEntity(object));
  }
  return state;
}

function buildEntity(spec: Spec): Entity {
  const base = {
    id: spec.id,
    position: { x: spec.x, y: spec.y },
    mapId: "1",
    orientation: spec.orientation ?? IDENTITY_ORIENTATION,
  };
  switch (spec.type) {
    case "door":
      return { ...base, type: "door", open: spec.open ?? false };
    case "conveyor":
      return {
        ...base,
        type: "conveyor",
        entrance: spec.entrance,
        exit: spec.exit,
      };
    default:
      return { ...base, type: spec.type ?? "player" };
  }
}

/** 走一步并取最后一帧。`states` 不含起始帧，没有动量时为空。 */
function step(state: GameState, direction: Direction): GameState {
  const { states } = state.applyMovement(direction);
  return states.at(-1) ?? state;
}

const positionOf = (state: GameState, id: string) =>
  state.entities.get(id)?.position;

describe("动量传递", () => {
  it("角色推动箱子", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "c", x: 2, y: 1, type: "box" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 3, y: 1 });
  });

  it("空地上整条链一起前进", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "c1", x: 2, y: 1, type: "box" },
          { id: "c2", x: 3, y: 1, type: "box" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
    expect(positionOf(state, "c1")).toEqual({ x: 3, y: 1 });
    expect(positionOf(state, "c2")).toEqual({ x: 4, y: 1 });
  });
});

describe("阻塞", () => {
  const tiles = ["WWWWW", "W..WW", "WWWWW"];
  const objects: Spec[] = [
    { id: "A", x: 1, y: 1 },
    { id: "c", x: 2, y: 1, type: "box" },
  ];

  it("箱子抵墙时整链不动", () => {
    const state = step(make(tiles, objects), Direction.East);
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 2, y: 1 });
  });

  it("阻塞结果与实体顺序无关", () => {
    const state = step(make(tiles, [...objects].reverse()), Direction.East);
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 2, y: 1 });
  });

  it("角色自己撞墙不动", () => {
    const state = step(
      make(["WWWW", "W.WW", "WWWW"], [{ id: "A", x: 1, y: 1 }]),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
  });

  it("同向的两名角色只挡住被挡的那个", () => {
    const state = step(
      make(
        ["WWWW", "W..W", "WWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "B", x: 2, y: 1 },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "B")).toEqual({ x: 2, y: 1 });
  });

  it("flag 视为空气，角色可以直接走上去", () => {
    const state = step(
      make(
        ["WWWW", "W..W", "WWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "f", x: 2, y: 1, type: "flag" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
    expect(positionOf(state, "f")).toEqual({ x: 2, y: 1 });
  });

  it("关着的门挡住角色", () => {
    const state = step(
      make(
        ["WWWW", "W..W", "WWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "d", x: 2, y: 1, type: "door", open: false },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
  });

  it("开着的门等同空气", () => {
    const state = step(
      make(
        ["WWWW", "W..W", "WWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "d", x: 2, y: 1, type: "door", open: true },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
  });

  it("撞墙也会留下一帧，供前端判断挤压", () => {
    const start = make(["WWWW", "W.WW", "WWWW"], [{ id: "A", x: 1, y: 1 }]);
    const { states } = start.applyMovement(Direction.East);
    expect(states).toHaveLength(1);
    expect(positionOf(states[0], "A")).toEqual({ x: 1, y: 1 });
  });
});

describe("抵消", () => {
  it("两名角色迎面互推，都不动", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          {
            id: "B",
            x: 2,
            y: 1,
            orientation: { rotation: 2, mirrored: false },
          },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "B")).toEqual({ x: 2, y: 1 });
  });

  it("箱子被两侧角色夹住，三方都不动", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "c", x: 2, y: 1, type: "box" },
          {
            id: "B",
            x: 3,
            y: 1,
            orientation: { rotation: 2, mirrored: false },
          },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 2, y: 1 });
    expect(positionOf(state, "B")).toEqual({ x: 3, y: 1 });
  });
});

describe("颜色", () => {
  it("优先级：blocked > operated = pushed > passive > in/out", () => {
    expect(moveTypePriority("blocked")).toBeGreaterThan(
      moveTypePriority("operated"),
    );
    expect(moveTypePriority("operated")).toBe(moveTypePriority("pushed"));
    expect(moveTypePriority("pushed")).toBeGreaterThan(
      moveTypePriority("passive"),
    );
    expect(moveTypePriority("passive")).toBeGreaterThan(
      moveTypePriority("in/out"),
    );
  });

  it("同一方向只保留优先级最高的颜色", () => {
    const momentum = { given: undefined, on: new Map<Direction, MoveType>() };

    expect(addMomentum(momentum, Direction.East, "passive")).toBe(true);
    expect(addMomentum(momentum, Direction.East, "pushed")).toBe(true);
    expect(momentum.on.get(Direction.East)).toBe("pushed");

    expect(addMomentum(momentum, Direction.East, "passive")).toBe(false);
    expect(momentum.on.get(Direction.East)).toBe("pushed");
  });
});

describe("通关条件", () => {
  const match = (subject: string, flag: string): WinCondition => ({
    type: "match",
    player: subject,
    flag,
  });

  it("角色站上目标点才通关", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "f", x: 3, y: 1, type: "flag" },
      ],
    );
    state.conditions = [match("A", "f")];
    expect(state.isSolved()).toBe(false);

    const after = step(step(state, Direction.East), Direction.East);
    expect(positionOf(after, "A")).toEqual({ x: 3, y: 1 });
    expect(after.isSolved()).toBe(true);
  });

  it("多个条件全部满足才通关", () => {
    const state = make(
      ["WWWWW", "W...W", "W...W", "WWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "f1", x: 2, y: 1, type: "flag" },
        { id: "B", x: 1, y: 2 },
        { id: "f2", x: 2, y: 2, type: "flag" },
      ],
    );
    state.conditions = [match("A", "f1"), match("B", "f2")];
    expect(state.isSolved()).toBe(false);
    expect(step(state, Direction.East).isSolved()).toBe(true);
  });

  it("箱子也能作为条件的目标", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "c", x: 2, y: 1, type: "box" },
        { id: "f", x: 3, y: 1, type: "flag" },
      ],
    );
    state.conditions = [match("c", "f")];
    expect(step(state, Direction.East).isSolved()).toBe(true);
  });

  it("条件在回合之间不会丢", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "f", x: 3, y: 1, type: "flag" },
      ],
    );
    state.conditions = [match("A", "f")];
    const after = step(step(state, Direction.East), Direction.East);
    expect(after.conditions).toEqual(state.conditions);
    expect(after.isSolved()).toBe(true);
  });
});

describe("fromLevel", () => {
  it("载入地图、实体与通关条件", () => {
    const state = GameState.fromLevel({
      maps: [mapOf("1", ["WWWWW", "W...W", "W...W", "WWWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "box", id: "c", position: { x: 2, y: 1 } },
        { type: "flag", id: "f", position: { x: 3, y: 1 } },
        {
          type: "door",
          id: "d",
          position: { x: 1, y: 2 },
          signals: ["A"],
          open: true,
        },
      ],
      conditions: [{ type: "match", player: "A", flag: "f" }],
    });

    expect([...state.entities.keys()]).toEqual(["A", "c", "f", "d"]);
    expect(state.entities.get("d")).toEqual({
      id: "d",
      type: "door",
      position: { x: 1, y: 2 },
      mapId: "1",
      orientation: IDENTITY_ORIENTATION,
      open: true,
    });
    expect(state.maps.get("1")?.height).toBe(4);
    expect(state.isSolved()).toBe(false);
  });

  it("未建模的对象被跳过", () => {
    const state = GameState.fromLevel({
      maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "portal", id: "p1", position: { x: 2, y: 1 }, pair: "p2" },
        { type: "portal", id: "p2", position: { x: 3, y: 1 }, pair: "p1" },
      ],
      conditions: [],
    });
    expect([...state.entities.keys()]).toEqual(["A"]);
  });

  it("未写 map 的对象落在第一张地图", () => {
    const state = GameState.fromLevel({
      maps: [
        mapOf("1", ["WWW", "W.W", "WWW"]),
        mapOf("2", ["WWWW", "W..W", "WWWW"]),
      ],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "player", id: "B", position: { x: 1, y: 1 }, map: "2" },
      ],
      conditions: [],
    });
    expect(state.entities.get("A")?.mapId).toBe("1");
    expect(state.entities.get("B")?.mapId).toBe("2");
  });

  it("orientation 归一化：rotation 取模、缺省为恒等", () => {
    const state = GameState.fromLevel({
      maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
      objects: [
        {
          type: "player",
          id: "A",
          position: { x: 1, y: 1 },
          orientation: { rotation: 5, mirrored: true },
        },
        { type: "player", id: "B", position: { x: 3, y: 1 } },
      ],
      conditions: [],
    });
    expect(state.entities.get("A")?.orientation).toEqual({
      rotation: 1,
      mirrored: true,
    });
    expect(state.entities.get("B")?.orientation).toEqual(IDENTITY_ORIENTATION);
  });

  it("关卡 JSON 经 parseLevel 后可直接载入", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "1", tiles: ["WWWWW", "W...W", "WWWWW"] }],
        objects: [
          { type: "player", id: "A", position: { x: 1, y: 1 } },
          { type: "box", id: "c", position: { x: 2, y: 1 } },
        ],
        conditions: [],
      }),
    );
    expect(state.maps.get("1")).toMatchObject({ width: 5, height: 3 });
    const after = step(state, Direction.East);
    expect(positionOf(after, "c")).toEqual({ x: 3, y: 1 });
  });

  it("载入真实的 intro/1 关卡", () => {
    const level = parseLevel(
      JSON.parse(
        readFileSync(join(import.meta.dirname, "../../levels/intro/1.json"), "utf-8"),
      ),
    );
    const state = GameState.fromLevel(level);
    expect([...state.entities.keys()]).toEqual(["A", "B", "a", "b"]);

    const after = step(state, Direction.South);
    expect(positionOf(after, "A")).toEqual({ x: 1, y: 2 });
    expect(positionOf(after, "B")).toEqual({ x: 3, y: 2 });
    expect(after.isSolved()).toBe(false);
  });
});

describe("传送带", () => {
  const conveyor = (x: number, y: number): Spec => ({
    id: "cv",
    x,
    y,
    type: "conveyor",
    entrance: Direction.West,
    exit: Direction.East,
  });

  it("从关卡载入时把方向名转成 Direction", () => {
    const state = GameState.fromLevel({
      maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
      objects: [
        {
          type: "conveyor",
          id: "cv",
          position: { x: 2, y: 1 },
          entrance: "west",
          exit: "north",
        },
      ],
      conditions: [],
    });
    expect(state.entities.get("cv")).toMatchObject({
      type: "conveyor",
      entrance: Direction.West,
      exit: Direction.North,
    });
  });

  it("角色可以走进传送带所在的格", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [{ id: "A", x: 1, y: 1 }, conveyor(2, 1)],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
  });

  it("传送带上的物体不再接受新动量", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          conveyor(2, 1),
          { id: "c", x: 2, y: 1, type: "box" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 2, y: 1 });
  });
});
