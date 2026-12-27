import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Direction, IDENTITY_ORIENTATION } from "./direction";
import type { Orientation } from "./direction";
import { GameState } from "./state";
import { GameRules } from "./rules";
import { addMomentum, moveTypePriority, type MoveType } from "./momentum";
import { isStaticEntity, isSwitch } from "./entity";
import type { Entity } from "./entity";
import { blocksCell } from "./queries";
import type {
  MapData,
  OrientationSpec,
  SignalMode,
  WinCondition,
} from "./level";
import { parseLevel } from "./level";
import { stateHash } from "./turn";

interface BaseSpec {
  id: string;
  x: number;
  y: number;
  orientation?: Orientation;
}

/** 一个实体的简写描述，`type` 缺省为 player。 */
type Spec =
  | (BaseSpec & {
      type?: "player" | "box" | "flag" | "plate" | "switch" | "key";
    })
  | (BaseSpec & { type: "keyhole"; key: string })
  | ((
      | {
          type: "door";
          open?: boolean;
          signals?: string[];
          signalMode?: SignalMode;
        }
      | { type: "lamp"; signals?: string[]; signalMode?: SignalMode }
    ) &
      BaseSpec)
  | (BaseSpec & { type: "conveyor"; entrance: Direction; exit: Direction });

/** 手写地图字面量：宽高由 tiles 推导，与 parseLevel 的做法一致。 */
function mapOf(id: string, tiles: string[]): MapData {
  return { id, tiles, width: tiles[0].length, height: tiles.length };
}

/** 单地图关卡：`tiles` 的字符即格子，实体坐标即格子坐标。 */
function make(
  tiles: string[],
  objects: Spec[],
  conditions: WinCondition[] = [],
): GameState {
  const staticEntities = new Map<string, Entity>();
  const dynamicEntities = new Map<string, Entity>();
  const order: string[] = [];
  const latchStates = new Map<string, boolean>();

  for (const object of objects) {
    const entity = buildEntity(object);
    order.push(entity.id);
    if (isStaticEntity(entity)) {
      staticEntities.set(entity.id, entity);
      if (isSwitch(entity)) latchStates.set(entity.id, false);
    } else {
      dynamicEntities.set(entity.id, entity);
    }
  }

  const rules = new GameRules({
    maps: new Map([["1", mapOf("1", tiles)]]),
    conditions,
    pairs: new Map(),
    staticEntities,
    order,
  });
  return GameState.fromParts(rules, dynamicEntities, latchStates);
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
      return {
        ...base,
        type: "door",
        signals: spec.signals ?? [],
        signalMode: spec.signalMode ?? "any",
      };
    case "lamp":
      return {
        ...base,
        type: "lamp",
        signals: spec.signals ?? [],
        signalMode: spec.signalMode ?? "any",
      };
    case "conveyor":
      return {
        ...base,
        type: "conveyor",
        entrance: spec.entrance,
        exit: spec.exit,
      };
    case "keyhole":
      return { ...base, type: "keyhole", key: spec.key };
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

  it("# 也当作墙", () => {
    const state = step(
      GameState.fromLevel(
        parseLevel({
          maps: [{ id: "1", tiles: ["WWWWW", "W..#W", "WWWWW"] }],
          objects: [{ type: "player", id: "A", position: { x: 2, y: 1 } }],
          conditions: [],
        }),
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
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
    // 绑定了信号、但信号源没被踩住 → 门是关的
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "d", x: 2, y: 1, type: "door", signals: ["p"] },
          { id: "p", x: 3, y: 1, type: "plate" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
  });

  it("没有绑定信号的门视为常开", () => {
    const state = step(
      make(
        ["WWWW", "W..W", "WWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "d", x: 2, y: 1, type: "door" },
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

describe("冲突格", () => {
  it("两个物体的末位置重合时记下该格", () => {
    const state = make(
      ["WWWWW", "W...W", "W...W", "WWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "B", x: 2, y: 2, orientation: { rotation: 3, mirrored: false } },
      ],
    );

    const { states, conflicts } = state.applyMovement(Direction.East);

    expect(conflicts).toHaveLength(states.length);
    expect(conflicts).toEqual([[{ mapId: "1", position: { x: 2, y: 1 } }]]);
  });

  it("推箱抵墙时按仲裁顺序记下所有被撞的格子", () => {
    const state = make(
      ["WWWWWW", "W...WW", "WWWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "c1", x: 2, y: 1, type: "box" },
        { id: "c2", x: 3, y: 1, type: "box" },
      ],
    );

    const { conflicts } = state.applyMovement(Direction.East);

    expect(conflicts).toEqual([
      [
        { mapId: "1", position: { x: 3, y: 1 } },
        { mapId: "1", position: { x: 2, y: 1 } },
      ],
    ]);
  });

  it("没有竞争时逐帧返回空列表", () => {
    const state = make(["WWWW", "W..W", "WWWW"], [{ id: "A", x: 1, y: 1 }]);

    const { states, conflicts } = state.applyMovement(Direction.East);

    expect(conflicts).toHaveLength(states.length);
    expect(conflicts).toEqual([[]]);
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
      moveTypePriority("insert"),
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
      [match("A", "f")],
    );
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
      [match("A", "f1"), match("B", "f2")],
    );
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
      [match("c", "f")],
    );
    expect(step(state, Direction.East).isSolved()).toBe(true);
  });

  it("条件在回合之间不会丢", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "f", x: 3, y: 1, type: "flag" },
      ],
      [match("A", "f")],
    );
    const after = step(step(state, Direction.East), Direction.East);
    expect(after.rules.conditions).toEqual(state.rules.conditions);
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
        },
      ],
      conditions: [{ type: "match", player: "A", flag: "f" }],
      portalPairs: [],
    });

    expect([...state.entities.keys()]).toEqual(["A", "c", "f", "d"]);
    expect(state.entities.get("d")).toEqual({
      id: "d",
      type: "door",
      position: { x: 1, y: 2 },
      mapId: "1",
      orientation: IDENTITY_ORIENTATION,
      signals: ["A"],
      signalMode: "any",
    });
    expect(state.rules.maps.get("1")?.height).toBe(4);
    expect(state.isSolved()).toBe(false);
  });

  it("未建模的对象被跳过", () => {
    const state = GameState.fromLevel({
      maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        {
          type: "portal",
          id: "p1",
          a: { position: { x: 2, y: 1 }, direction: "west" },
          b: { position: { x: 3, y: 1 }, direction: "east" },
        },
      ],
      conditions: [],
      portalPairs: [],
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
      portalPairs: [],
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
      portalPairs: [],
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
    expect(state.rules.maps.get("1")).toMatchObject({ width: 5, height: 3 });
    const after = step(state, Direction.East);
    expect(positionOf(after, "c")).toEqual({ x: 3, y: 1 });
  });

  it("载入真实的 1-1 关卡", () => {
    const level = parseLevel(
      JSON.parse(
        readFileSync(
          join(import.meta.dirname, "../../levels/1-1.json"),
          "utf-8",
        ),
      ),
    );
    const state = GameState.fromLevel(level);
    expect(level.portalPairs).toEqual([]);
    expect([...state.entities.keys()]).toEqual(["A", "B", "a", "b"]);

    const after = step(state, Direction.South);
    expect(positionOf(after, "A")).toEqual({ x: 1, y: 3 });
    expect(positionOf(after, "B")).toEqual({ x: 5, y: 3 });
    expect(after.isSolved()).toBe(false);
  });
});

describe("规则与实体分层", () => {
  it("每一帧共享同一份 GameRules", () => {
    const state = make(["WWWWW", "W...W", "WWWWW"], [{ id: "A", x: 1, y: 1 }]);
    const after = step(state, Direction.East);
    expect(after.rules).toBe(state.rules);
  });

  it("静态实体在合并视图中可见，但不进入动态表", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        { id: "A", x: 1, y: 1 },
        { id: "f", x: 3, y: 1, type: "flag" },
        { id: "d", x: 2, y: 1, type: "door" },
      ],
    );
    expect(state.entities.has("f")).toBe(true);
    expect(state.entities.has("d")).toBe(true);
    expect(state.statefulEntities().has("f")).toBe(false);
    expect(state.statefulEntities().has("d")).toBe(false);
    expect(state.statefulEntities().has("A")).toBe(true);
    expect(state.entities.size).toBe(3);
  });
});

describe("开关", () => {
  it("从关卡载入时初始为未激活", () => {
    const state = GameState.fromLevel({
      maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
      objects: [{ type: "switch", id: "s", position: { x: 2, y: 1 } }],
      conditions: [],
      portalPairs: [],
    });
    expect(state.entities.has("s")).toBe(true);
    expect(state.statefulEntities().has("s")).toBe(false);
    expect(state.switchActive("s")).toBe(false);
  });

  it("一次挤压切换开关", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "s", x: 2, y: 1, type: "switch" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(state.switchActive("s")).toBe(true);
    expect(state.entities.has("s")).toBe(true);
    expect(state.statefulEntities().has("s")).toBe(false);
  });

  it("两次相反挤压不切换", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          {
            id: "B",
            x: 3,
            y: 1,
            orientation: { rotation: 2, mirrored: false },
          },
          { id: "s", x: 2, y: 1, type: "switch" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "B")).toEqual({ x: 3, y: 1 });
    expect(state.switchActive("s")).toBe(false);
  });

  it("三次挤压切换", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          {
            id: "B",
            x: 3,
            y: 1,
            orientation: { rotation: 2, mirrored: false },
          },
          {
            id: "C",
            x: 2,
            y: 2,
            orientation: { rotation: 3, mirrored: false },
          },
          { id: "s", x: 2, y: 1, type: "switch" },
        ],
      ),
      Direction.East,
    );
    expect(state.switchActive("s")).toBe(true);
  });

  it("开关挡路且不传递动量", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "c", x: 2, y: 1, type: "box" },
          { id: "s", x: 3, y: 1, type: "switch" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 2, y: 1 });
    expect(state.switchActive("s")).toBe(true);
  });

  it("开关作为信号源控制门", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "s", x: 2, y: 1, type: "switch" },
          { id: "d", x: 4, y: 1, type: "door", signals: ["s"] },
        ],
      ),
      Direction.East,
    );
    expect(state.openDoors().has("d")).toBe(true);

    const off = step(state, Direction.East);
    expect(off.switchActive("s")).toBe(false);
    expect(off.openDoors().has("d")).toBe(false);
  });
});

describe("钥匙与钥匙孔", () => {
  it("钥匙推上钥匙孔后锁存", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "k", x: 2, y: 1, type: "key" },
          { id: "h", x: 3, y: 1, type: "keyhole", key: "k" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
    expect(positionOf(state, "k")).toEqual({ x: 3, y: 1 });
    expect(state.isKeyLatched("k")).toBe(true);
    expect(state.keyholeActive("h")).toBe(true);
    expect(state.statefulEntities().has("k")).toBe(true);
  });

  it("锁存后钥匙没有碰撞箱", () => {
    const latched = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "k", x: 2, y: 1, type: "key" },
          { id: "h", x: 3, y: 1, type: "keyhole", key: "k" },
        ],
      ),
      Direction.East,
    );
    const state = step(latched, Direction.East);
    expect(positionOf(state, "A")).toEqual({ x: 3, y: 1 });
    expect(positionOf(state, "k")).toEqual({ x: 3, y: 1 });
    expect(state.isKeyLatched("k")).toBe(true);
    expect(state.keyholeActive("h")).toBe(true);
  });

  it("钥匙孔不阻挡通行", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "h", x: 2, y: 1, type: "keyhole", key: "k" },
          { id: "k", x: 3, y: 1, type: "key" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
  });

  it("未配对钥匙不激活钥匙孔", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        { id: "h", x: 2, y: 1, type: "keyhole", key: "other" },
        { id: "k", x: 2, y: 1, type: "key" },
      ],
    );
    expect(state.keyholeActive("h")).toBe(false);
    expect(state.isKeyLatched("k")).toBe(false);
    expect(blocksCell(state, state.entities.get("k")!)).toBe(true);
  });

  it("钥匙孔作为信号源控制门", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "k", x: 2, y: 1, type: "key" },
          { id: "h", x: 3, y: 1, type: "keyhole", key: "k" },
          { id: "d", x: 4, y: 1, type: "door", signals: ["h"] },
        ],
      ),
      Direction.East,
    );
    expect(state.keyholeActive("h")).toBe(true);
    expect(state.openDoors().has("d")).toBe(true);
  });

  it("初始重合时直接锁存", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        { id: "k", x: 2, y: 1, type: "key" },
        { id: "h", x: 2, y: 1, type: "keyhole", key: "k" },
      ],
    );
    expect(state.isKeyLatched("k")).toBe(true);
    expect(state.keyholeActive("h")).toBe(true);
    expect(blocksCell(state, state.entities.get("k")!)).toBe(false);
  });
});

describe("钥匙孔配对校验", () => {
  const parse = (objects: unknown[]) =>
    parseLevel({
      maps: [{ id: "1", tiles: ["WWWWW", "W...W", "WWWWW"] }],
      objects,
      conditions: [],
    });

  it("钥匙孔必须引用钥匙", () => {
    expect(() =>
      parse([
        { type: "keyhole", id: "h", position: { x: 2, y: 1 }, key: "missing" },
      ]),
    ).toThrow(/不是钥匙/);
  });

  it("钥匙孔不能引用非钥匙对象", () => {
    expect(() =>
      parse([
        { type: "box", id: "b", position: { x: 2, y: 1 } },
        { type: "keyhole", id: "h", position: { x: 3, y: 1 }, key: "b" },
      ]),
    ).toThrow(/不是钥匙/);
  });

  it("同一把钥匙不能被多个钥匙孔引用", () => {
    expect(() =>
      parse([
        { type: "key", id: "k", position: { x: 1, y: 1 } },
        { type: "keyhole", id: "h1", position: { x: 2, y: 1 }, key: "k" },
        { type: "keyhole", id: "h2", position: { x: 3, y: 1 }, key: "k" },
      ]),
    ).toThrow(/多个钥匙孔/);
  });

  it("合法配对可以通过", () => {
    const level = parse([
      { type: "key", id: "k", position: { x: 1, y: 1 } },
      { type: "keyhole", id: "h", position: { x: 2, y: 1 }, key: "k" },
    ]);
    expect(level.objects).toHaveLength(2);
  });
});

describe("传送带", () => {
  /** `entrance` 是入口所在的一侧，`exit` 是出口所在的一侧。 */
  const conveyor = (
    x: number,
    y: number,
    entrance: Direction,
    exit: Direction,
    id = "cv",
  ): Spec => ({ id, x, y, type: "conveyor", entrance, exit });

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
      portalPairs: [],
    });
    expect(state.entities.get("cv")).toMatchObject({
      type: "conveyor",
      entrance: Direction.West,
      exit: Direction.North,
    });
  });

  it("把传送带上的物体从出口方向送出去", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          conveyor(2, 1, Direction.West, Direction.East),
          { id: "c", x: 2, y: 1, type: "box" },
        ],
      ),
      Direction.North,
    );
    expect(positionOf(state, "c")).toEqual({ x: 3, y: 1 });
  });

  it("传送带上的动量沿接触链推走前面的箱子", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          conveyor(2, 1, Direction.West, Direction.East),
          { id: "c1", x: 2, y: 1, type: "box" },
          { id: "c2", x: 3, y: 1, type: "box" },
        ],
      ),
      Direction.North,
    );
    expect(positionOf(state, "c1")).toEqual({ x: 3, y: 1 });
    expect(positionOf(state, "c2")).toEqual({ x: 4, y: 1 });
  });

  it("传送带上的角色忽略输入，只能被动离开", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 2, y: 1 },
          conveyor(2, 1, Direction.West, Direction.East),
        ],
      ),
      Direction.North,
    );
    expect(positionOf(state, "A")).toEqual({ x: 3, y: 1 });
  });

  it("主入口方向进来的物体赢得落点冲突", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 }, // 向东，从主入口（西侧）进入
          {
            id: "B",
            x: 2,
            y: 2,
            orientation: { rotation: 3, mirrored: false },
          }, // 向北，侧向进入
          conveyor(2, 1, Direction.West, Direction.North),
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
    expect(positionOf(state, "B")).toEqual({ x: 2, y: 2 });
  });

  it("侧向进入没有竞争者时也能进传送带", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "W...W", "WWWWW"],
        [
          {
            id: "A",
            x: 2,
            y: 2,
            orientation: { rotation: 3, mirrored: false },
          },
          conveyor(2, 1, Direction.West, Direction.North),
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
  });

  it("传送带上的物体不再接受新动量", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          conveyor(2, 1, Direction.West, Direction.North), // 出口朝墙，箱子出不去
          { id: "c", x: 2, y: 1, type: "box" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 2, y: 1 });
  });

  it("装置持续产出的动量被挡住时 loopFrom 指向最后一帧", () => {
    const state = make(
      ["WWWWW", "W...W", "WWWWW"],
      [
        conveyor(2, 1, Direction.West, Direction.North),
        { id: "c", x: 2, y: 1, type: "box" },
      ],
    );
    const { states, loopFrom } = state.applyMovement(Direction.East);
    expect(loopFrom).toBe(states.length - 1);
    expect(states.length).toBe(1); // 被顶住的那一帧仍保留
  });

  it("没有装置反复产出时不算循环", () => {
    const state = make(["WWWWW", "W...W", "WWWWW"], [{ id: "A", x: 1, y: 1 }]);
    expect(state.applyMovement(Direction.West).loopFrom).toBeUndefined();
  });

  it("走若干帧才进入循环时，loopFrom 指向环的第一帧", () => {
    const state = make(
      ["WWWWWWWW", "W......W", "W......W", "WWWWWWWW"],
      [
        // 走廊：把箱子往东送两格
        conveyor(1, 1, Direction.West, Direction.East, "c0"),
        conveyor(2, 1, Direction.West, Direction.East, "c1"),
        // 2×2 的环：(3,1) → (4,1) → (4,2) → (3,2) → 回到 (3,1)
        conveyor(3, 1, Direction.West, Direction.East, "a"),
        conveyor(4, 1, Direction.West, Direction.South, "b"),
        conveyor(4, 2, Direction.North, Direction.West, "c"),
        conveyor(3, 2, Direction.East, Direction.North, "d"),
        { id: "x", x: 1, y: 1, type: "box" },
      ],
    );

    const { states, loopFrom } = state.applyMovement(Direction.North);

    // 第 1 帧还在走廊上,从第 2 帧起进入环
    expect(states.map((frame) => positionOf(frame, "x"))).toEqual([
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
      { x: 4, y: 2 },
      { x: 3, y: 2 },
    ]);
    expect(loopFrom).toBe(1);
    expect(states.length - loopFrom!).toBe(4); // 环长 4
  });

  it("绕过一圈回到起点时报告循环，环长为 4", () => {
    const state = make(
      ["WWWWW", "W...W", "W...W", "WWWWW"],
      [
        // (1,1) → (2,1) → (2,2) → (1,2) → 回到 (1,1)
        conveyor(1, 1, Direction.West, Direction.East, "a"),
        conveyor(2, 1, Direction.North, Direction.South, "b"),
        conveyor(2, 2, Direction.East, Direction.West, "c"),
        conveyor(1, 2, Direction.South, Direction.North, "d"),
        { id: "x", x: 1, y: 1, type: "box" },
      ],
    );

    const { states, loopFrom } = state.applyMovement(Direction.North);

    expect(states.map((frame) => positionOf(frame, "x"))).toEqual([
      { x: 2, y: 1 },
      { x: 2, y: 2 },
      { x: 1, y: 2 },
      { x: 1, y: 1 },
    ]);
    expect(loopFrom).toBe(0);
    expect(states.length).toBe(4);
  });

  it("不能从出口那一侧逆着进入传送带", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "WWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "c", x: 2, y: 1, type: "box" },
          conveyor(3, 1, Direction.East, Direction.West), // 出口在西侧，从西边进不去
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 2, y: 1 });
  });
});

describe("角色朝向", () => {
  const oriented = (orientation: OrientationSpec): GameState =>
    GameState.fromLevel({
      maps: [mapOf("1", ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 2, y: 2 }, orientation },
      ],
      conditions: [],
      portalPairs: [],
    });

  it("旋转 90° 的角色把「上」走成「右」", () => {
    const state = step(oriented({ rotation: 1 }), Direction.North);
    expect(positionOf(state, "A")).toEqual({ x: 3, y: 2 });
  });

  it("镜像角色左右互换", () => {
    const state = step(oriented({ mirrored: true }), Direction.East);
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 2 });
  });

  it("先旋转后镜像：旋转 90° 的镜像角色把「上」走成「左」", () => {
    const state = step(
      oriented({ rotation: 1, mirrored: true }),
      Direction.North,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 2 });
  });

  it("朝向不同的角色对同一输入各走各的方向", () => {
    const state = step(
      GameState.fromLevel({
        maps: [mapOf("1", ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"])],
        objects: [
          { type: "player", id: "A", position: { x: 1, y: 2 } },
          {
            type: "player",
            id: "B",
            position: { x: 3, y: 2 },
            orientation: { rotation: 2 },
          },
        ],
        conditions: [],
        portalPairs: [],
      }),
      Direction.North,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
    expect(positionOf(state, "B")).toEqual({ x: 3, y: 3 });
  });

  it("朝向不影响推箱子", () => {
    // A 的「上」实际是「右」，向右推动箱子
    const state = step(
      GameState.fromLevel({
        maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
        objects: [
          {
            type: "player",
            id: "A",
            position: { x: 1, y: 1 },
            orientation: { rotation: 1 },
          },
          { type: "box", id: "c", position: { x: 2, y: 1 } },
        ],
        conditions: [],
        portalPairs: [],
      }),
      Direction.North,
    );
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
    expect(positionOf(state, "c")).toEqual({ x: 3, y: 1 });
  });
});

describe("传送门声明", () => {
  /** 两堵「传送门墙」：(2,2) 与 (6,2)，四周都是空地。 */
  const levelWith = (objects: unknown[]) =>
    parseLevel({
      maps: [
        {
          id: "1",
          tiles: [
            "WWWWWWWWW",
            "W.......W",
            "W.W...W.W",
            "W.......W",
            "WWWWWWWWW",
          ],
        },
      ],
      objects,
      conditions: [],
    });

  it("归一化：mapId 缺省填第一张地图", () => {
    const level = levelWith([
      {
        type: "portal",
        id: "p1",
        a: { position: { x: 2, y: 2 }, direction: "west" },
        b: { position: { x: 6, y: 2 }, direction: "east" },
      },
    ]);

    expect(level.portalPairs).toEqual([
      {
        id: "p1",
        a: { mapId: "1", position: { x: 2, y: 2 }, direction: "west" },
        b: { mapId: "1", position: { x: 6, y: 2 }, direction: "east" },
      },
    ]);
  });

  it("端点可以指名另一张地图", () => {
    const level = parseLevel({
      maps: [
        { id: "1", tiles: ["WWW", "W.W", "WWW"] },
        { id: "2", tiles: ["WWWWW", "W...W", "WWWWW"] },
      ],
      objects: [
        {
          type: "portal",
          id: "p1",
          a: { position: { x: 0, y: 1 }, direction: "east" },
          b: { position: { x: 4, y: 1 }, direction: "west", mapId: "2" },
        },
      ],
      conditions: [],
    });

    expect(level.portalPairs[0].a.mapId).toBe("1");
    expect(level.portalPairs[0].b.mapId).toBe("2");
  });

  it("一个表面最多属于一对传送门", () => {
    expect(() =>
      levelWith([
        {
          type: "portal",
          id: "p1",
          a: { position: { x: 2, y: 2 }, direction: "west" },
          b: { position: { x: 6, y: 2 }, direction: "east" },
        },
        {
          type: "portal",
          id: "p2",
          a: { position: { x: 2, y: 2 }, direction: "west" },
          b: { position: { x: 6, y: 2 }, direction: "west" },
        },
      ]),
    ).toThrow(/同一表面/);
  });

  it("同一对的两端不能是同一表面", () => {
    expect(() =>
      levelWith([
        {
          type: "portal",
          id: "p1",
          a: { position: { x: 2, y: 2 }, direction: "west" },
          b: { position: { x: 2, y: 2 }, direction: "west" },
        },
      ]),
    ).toThrow(/同一表面/);
  });

  it("端点引用的地图必须存在", () => {
    expect(() =>
      levelWith([
        {
          type: "portal",
          id: "p1",
          a: { position: { x: 2, y: 2 }, direction: "west" },
          b: { position: { x: 6, y: 2 }, direction: "east", mapId: "9" },
        },
      ]),
    ).toThrow(/不存在的地图/);
  });
});

describe("传送门", () => {
  /**
   * (2,2) 与 (6,2) 是两堵墙，四周都是空地：
   *   WWWWWWWWW
   *   W.......W
   *   W.W...W.W
   *   W.......W
   *   WWWWWWWWW
   */
  const WALLS = [
    "WWWWWWWWW",
    "W.......W",
    "W.W...W.W",
    "W.......W",
    "WWWWWWWWW",
  ];

  /** 把指定格改成墙 */
  const withWalls = (cells: [number, number][], tiles = WALLS) =>
    tiles.map((row, y) =>
      cells.reduce(
        (current, [x, wallY]) =>
          wallY === y
            ? current.slice(0, x) + "W" + current.slice(x + 1)
            : current,
        row,
      ),
    );

  const stateOf = (objects: unknown[], tiles = WALLS) =>
    GameState.fromLevel(
      parseLevel({
        maps: [{ id: "1", tiles }],
        objects,
        conditions: [],
      }),
    );

  /** (2,2) 的西表面 ↔ (6,2) 的东表面 */
  const straight = {
    type: "portal",
    id: "p1",
    a: { position: { x: 2, y: 2 }, direction: "west" },
    b: { position: { x: 6, y: 2 }, direction: "east" },
  };

  it("朝传送门走会被送去配对出口的工作格", () => {
    const state = step(
      stateOf([{ type: "player", id: "A", position: { x: 1, y: 2 } }, straight]),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 7, y: 2 });
  });

  it("双向：从另一端的表面走进去，从这一端出来", () => {
    const state = step(
      stateOf([{ type: "player", id: "A", position: { x: 7, y: 2 } }, straight]),
      Direction.West,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 2 });
  });

  it("落点是出口面的工作格：法线拐弯则落点拐弯", () => {
    const state = step(
      stateOf([
        { type: "player", id: "A", position: { x: 1, y: 2 } },
        {
          type: "portal",
          id: "p1",
          a: { position: { x: 2, y: 2 }, direction: "west" },
          b: { position: { x: 6, y: 2 }, direction: "north" },
        },
      ]),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 6, y: 1 });
  });

  it("经过传送门的移动算被动，抢不过被推进同一格的箱子", () => {
    const state = step(
      stateOf(
        [
          { type: "player", id: "A", position: { x: 1, y: 3 } },
          { type: "player", id: "B", position: { x: 2, y: 1 } },
          { type: "box", id: "c", position: { x: 3, y: 1 } },
          {
            type: "portal",
            id: "p1",
            a: { position: { x: 2, y: 3 }, direction: "west" },
            // 落点 (4,1)，正是 B 把箱子推进去的那一格
            b: { position: { x: 4, y: 0 }, direction: "south" },
          },
        ],
        withWalls([[2, 3]]),
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 3 });
    expect(positionOf(state, "c")).toEqual({ x: 4, y: 1 });
  });

  it("落点是传送带时算被动，并接着被传送带送走", () => {
    const state = step(
      stateOf(
        [
          { type: "player", id: "A", position: { x: 1, y: 3 } },
          {
            type: "conveyor",
            id: "cv",
            position: { x: 5, y: 3 },
            entrance: "west",
            exit: "east",
          },
          {
            type: "portal",
            id: "p1",
            a: { position: { x: 2, y: 3 }, direction: "west" },
            b: { position: { x: 4, y: 3 }, direction: "east" },
          },
        ],
        withWalls([[2, 3], [4, 3]]),
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 6, y: 3 });
  });

  it("出来方向就是出口面的法线：从传送带出口那一侧进来会被挡住", () => {
    const state = step(
      stateOf(
        [
          { type: "player", id: "A", position: { x: 1, y: 3 } },
          {
            type: "conveyor",
            id: "cv",
            position: { x: 4, y: 3 },
            entrance: "west",
            exit: "east",
          },
          {
            type: "portal",
            id: "p1",
            a: { position: { x: 2, y: 3 }, direction: "west" },
            // 落点 (4,3)，出来时朝西 —— 正好是传送带的出口那一侧
            b: { position: { x: 5, y: 3 }, direction: "west" },
          },
        ],
        withWalls([[2, 3], [5, 3]]),
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 3 });
  });

  it("传送带上的物体也会被送进传送门", () => {
    const state = step(
      stateOf(
        [
          { type: "player", id: "A", position: { x: 1, y: 1 } },
          {
            type: "conveyor",
            id: "cv",
            position: { x: 3, y: 3 },
            entrance: "west",
            exit: "east",
          },
          { type: "box", id: "c", position: { x: 3, y: 3 } },
          {
            type: "portal",
            id: "p1",
            a: { position: { x: 4, y: 3 }, direction: "west" },
            b: { position: { x: 6, y: 3 }, direction: "east" },
          },
        ],
        withWalls([[4, 3], [6, 3]]),
      ),
      Direction.East,
    );
    expect(positionOf(state, "c")).toEqual({ x: 7, y: 3 });
    expect(positionOf(state, "A")).toEqual({ x: 2, y: 1 });
  });
});

describe("信号系统", () => {
  it("箱子压上压力板时门打开", () => {
    const state = step(
      make(
        ["WWWWWWWW", "W......W", "WWWWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "c", x: 2, y: 1, type: "box" },
          { id: "p", x: 3, y: 1, type: "plate" },
          { id: "d", x: 4, y: 1, type: "door", signals: ["p"] },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "c")).toEqual({ x: 3, y: 1 });
    expect(state.openDoors().has("d")).toBe(true);
  });

  it("离开压力板后门重新关上", () => {
    const opened = step(
      make(
        ["WWWWWWWW", "W......W", "WWWWWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "p", x: 2, y: 1, type: "plate" },
          { id: "d", x: 4, y: 1, type: "door", signals: ["p"] },
        ],
      ),
      Direction.East,
    );
    expect(opened.openDoors().has("d")).toBe(true);

    const closed = step(opened, Direction.East);
    expect(closed.openDoors().has("d")).toBe(false);
  });

  it("任何模式只要一个信号源激活，且模式要求全部激活", () => {
    const onPlate = (mode: "any" | "all") =>
      step(
        make(
          ["WWWWWWWWW", "W.......W", "WWWWWWWWW"],
          [
            { id: "A", x: 1, y: 1 },
            { id: "p1", x: 2, y: 1, type: "plate" },
            { id: "p2", x: 5, y: 1, type: "plate" },
            {
              id: "d",
              x: 7,
              y: 1,
              type: "door",
              signals: ["p1", "p2"],
              signalMode: mode,
            },
          ],
        ),
        Direction.East,
      );

    expect(onPlate("any").openDoors().has("d")).toBe(true);
    expect(onPlate("all").openDoors().has("d")).toBe(false);
  });

  it("门关上时切开里面的物体", () => {
    const state = step(
      make(
        ["WWWWWW", "W....W", "W....W", "WWWWWW"],
        [
          { id: "A", x: 3, y: 1 },
          { id: "p", x: 3, y: 1, type: "plate" },
          { id: "c", x: 2, y: 1, type: "box" },
          { id: "d", x: 2, y: 1, type: "door", signals: ["p"] },
        ],
      ),
      Direction.South,
    );
    expect(positionOf(state, "A")).toEqual({ x: 3, y: 2 });
    expect(state.openDoors().has("d")).toBe(false);
    expect(state.entities.has("c")).toBe(false);
    expect(state.entities.has("d")).toBe(true);
  });

  it("开局箱子就压在板上时，门一开始就是开的（开合是推导出来的）", () => {
    const state = make(
      ["WWWWWW", "W....W", "WWWWWW"],
      [
        { id: "c", x: 2, y: 1, type: "box" },
        { id: "p", x: 2, y: 1, type: "plate" },
        { id: "d", x: 3, y: 1, type: "door", signals: ["p"] },
      ],
    );
    expect(state.openDoors().has("d")).toBe(true);
  });

  it("门的开合每轮循环按当前状态重算", () => {
    // 箱子被传送带两步推上压力板、再推进门：门在第二轮循环依新的位置打开，
    // 箱子因此进得了门；第三轮它离开压力板，门关上，当场把它切开。
    const state = step(
      make(
        ["WWWWWWW", "W.....W", "WWWWWWW"],
        [
          {
            id: "cv1",
            x: 1,
            y: 1,
            type: "conveyor",
            entrance: Direction.West,
            exit: Direction.East,
          },
          { id: "c", x: 1, y: 1, type: "box" },
          { id: "p", x: 2, y: 1, type: "plate" },
          {
            id: "cv2",
            x: 2,
            y: 1,
            type: "conveyor",
            entrance: Direction.West,
            exit: Direction.East,
          },
          { id: "d", x: 3, y: 1, type: "door", signals: ["p"] },
        ],
      ),
      Direction.East,
    );
    expect(state.entities.has("c")).toBe(false);
    expect(state.openDoors().has("d")).toBe(false);
  });

  it("灯等同墙", () => {
    const state = step(
      make(
        ["WWWWW", "W...W", "WWWWW"],
        [
          { id: "A", x: 1, y: 1 },
          { id: "l", x: 2, y: 1, type: "lamp" },
        ],
      ),
      Direction.East,
    );
    expect(positionOf(state, "A")).toEqual({ x: 1, y: 1 });
  });
});

describe("stateHash", () => {
  it("忽略被切地图上的幽灵实体", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [
          {
            id: "m",
            tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"],
          },
          {
            id: "t",
            tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"],
          },
        ],
        objects: [
          { type: "box", id: "b", map: "t", position: { x: 1, y: 1 } },
        ],
        conditions: [],
      }),
    );

    const ghost: Entity = {
      type: "box",
      id: "ghost",
      mapId: "t",
      position: { x: 2, y: 2 },
      orientation: { rotation: 0, mirrored: false },
    };
    const entities = new Map(state.statefulEntities());
    entities.set("ghost", ghost);

    const withGhost = GameState.fromParts(
      state.rules,
      entities,
      new Map(),
      new Set(["t"]),
    );
    const withoutGhost = GameState.fromParts(
      state.rules,
      new Map(state.statefulEntities()),
      new Map(),
      new Set(["t"]),
    );

    expect(stateHash(withGhost)).toBe(stateHash(withoutGhost));
  });
});

describe("状态快照字段", () => {
  it("恢复开关锁存、切图、实体 cut 与 looped", () => {
    const level = parseLevel({
      maps: [{ id: "m", tiles: ["WWWWW", "W...W", "WWWWW"] }],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "switch", id: "s", position: { x: 2, y: 1 }, active: true },
        { type: "box", id: "b", position: { x: 3, y: 1 }, cut: true },
      ],
      conditions: [{ type: "loop" }],
      cutMaps: ["oracle:m:epsilon"],
      looped: true,
    });
    const state = GameState.fromLevel(level);
    expect(state.switchActive("s")).toBe(true);
    expect(state.entities.get("b")).toBeUndefined();
    expect(state.isMapCut("oracle:m:epsilon")).toBe(true);
    expect(state.isSolved()).toBe(true);
  });
});
