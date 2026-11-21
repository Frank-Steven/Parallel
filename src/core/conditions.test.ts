import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import type { WinCondition } from "./level";
import { GameState } from "./state";

const OPEN5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];

function parse(
  objects: unknown[],
  conditions: unknown[],
  maps: unknown[] = [{ id: "m", tiles: OPEN5 }],
) {
  return parseLevel({ maps, objects, conditions });
}

function state(
  objects: unknown[],
  conditions: unknown[],
  maps?: unknown[],
): GameState {
  return GameState.fromLevel(parse(objects, conditions, maps));
}

const CONVEYOR_LOOP = [
  { type: "conveyor", id: "a", position: { x: 1, y: 1 }, entrance: "west", exit: "east" },
  { type: "conveyor", id: "b", position: { x: 2, y: 1 }, entrance: "north", exit: "south" },
  { type: "conveyor", id: "c", position: { x: 2, y: 2 }, entrance: "east", exit: "west" },
  { type: "conveyor", id: "d", position: { x: 1, y: 2 }, entrance: "south", exit: "north" },
  { type: "box", id: "x", position: { x: 1, y: 1 } },
];

describe("通关条件解析与校验", () => {
  it("接受六种新条件", () => {
    const level = parse(
      [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "flag", id: "f", position: { x: 2, y: 1 } },
        {
          type: "lamp",
          id: "l",
          position: { x: 3, y: 1 },
          signals: ["s"],
        },
        { type: "switch", id: "s", position: { x: 1, y: 2 } },
        { type: "box", id: "b", position: { x: 2, y: 2 } },
        {
          type: "parabox",
          id: "p",
          position: { x: 3, y: 2 },
          target: "m",
        },
      ],
      [
        { type: "enter-oracle", player: "A", source: "m", kind: "epsilon" },
        { type: "lamps", on: ["l"] },
        { type: "map-cut", map: "m" },
        { type: "entity-cut", player: "b" },
        { type: "self-contain", player: "p" },
        { type: "loop" },
      ],
    );
    expect(level.conditions).toHaveLength(6);
  });

  it("enter-oracle 拒绝非法 source 与 kind", () => {
    const object = { type: "player", id: "A", position: { x: 1, y: 1 } };
    expect(() =>
      parse([object], [{ type: "enter-oracle", player: "A", source: "m", kind: "both" }]),
    ).toThrow();
    expect(() =>
      parse(
        [object],
        [{ type: "enter-oracle", player: "A", source: "oracle:m:epsilon", kind: "epsilon" }],
      ),
    ).toThrow();
    expect(() =>
      parse([object], [{ type: "enter-oracle", player: "A", source: "nope", kind: "epsilon" }]),
    ).toThrow();
  });

  it("lamps 拒绝空列表、非灯、重复引用", () => {
    const objects = [
      { type: "lamp", id: "l1", position: { x: 1, y: 1 } },
      { type: "lamp", id: "l2", position: { x: 2, y: 1 } },
      { type: "switch", id: "s", position: { x: 3, y: 1 } },
    ];
    expect(() => parse(objects, [{ type: "lamps" }])).toThrow();
    expect(() => parse(objects, [{ type: "lamps", on: ["s"] }])).toThrow();
    expect(() => parse(objects, [{ type: "lamps", on: ["nope"] }])).toThrow();
    expect(() =>
      parse(objects, [{ type: "lamps", on: ["l1"], off: ["l1"] }]),
    ).toThrow();
    expect(() =>
      parse(objects, [{ type: "lamps", on: ["l1", "l1"] }]),
    ).toThrow();
  });

  it("map-cut / entity-cut / self-contain 引用校验", () => {
    const objects = [
      { type: "player", id: "A", position: { x: 1, y: 1 } },
      { type: "clone", id: "pc", of: "p", position: { x: 2, y: 2 } },
      { type: "parabox", id: "p", position: { x: 3, y: 2 }, target: "m" },
    ];
    expect(() => parse(objects, [{ type: "map-cut", map: "nope" }])).toThrow();
    expect(() =>
      parse(objects, [{ type: "entity-cut", player: "nope" }]),
    ).toThrow();
    expect(() =>
      parse(objects, [{ type: "self-contain", player: "A" }]),
    ).toThrow();
    expect(() =>
      parse(objects, [{ type: "self-contain", player: "pc" }]),
    ).toThrow();
    // oracle 地图可以作为 map-cut 的目标
    expect(() =>
      parse(objects, [{ type: "map-cut", map: "oracle:m:epsilon" }]),
    ).not.toThrow();
  });

  it("拒绝未知条件类型", () => {
    expect(() =>
      parse([{ type: "player", id: "A", position: { x: 1, y: 1 } }], [
        { type: "bogus" },
      ]),
    ).toThrow();
  });
});

describe("通关条件判定", () => {
  it("enter-oracle 区分 epsilon / infinity", () => {
    const objects = [
      {
        type: "player",
        id: "A",
        map: "oracle:m:epsilon",
        position: { x: 1, y: 1 },
      },
    ];
    const epsilon = state(objects, [
      { type: "enter-oracle", player: "A", source: "m", kind: "epsilon" },
    ]);
    const infinity = state(objects, [
      { type: "enter-oracle", player: "A", source: "m", kind: "infinity" },
    ]);
    expect(epsilon.isSolved()).toBe(true);
    expect(infinity.isSolved()).toBe(false);
  });

  it("lamps 的 on / off 与未列出的灯", () => {
    const objects = [
      {
        type: "lamp",
        id: "always",
        position: { x: 1, y: 1 },
        signals: ["plate"],
      },
      { type: "plate", id: "plate", position: { x: 2, y: 1 } },
      { type: "box", id: "b", position: { x: 2, y: 1 } },
      {
        type: "lamp",
        id: "switched",
        position: { x: 3, y: 1 },
        signals: ["s"],
      },
      { type: "switch", id: "s", position: { x: 4, y: 1 } },
    ];
    expect(
      state(objects, [{ type: "lamps", on: ["always"], off: ["switched"] }]).isSolved(),
    ).toBe(true);
    expect(state(objects, [{ type: "lamps", on: ["switched"] }]).isSolved()).toBe(
      false,
    );
    expect(state(objects, [{ type: "lamps", off: ["always"] }]).isSolved()).toBe(
      false,
    );
  });

  it("map-cut / entity-cut 在切割后成立", () => {
    const maps = [
      { id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
      { id: "t", tiles: ["WWWWW", "W...W", "WWWWW"] },
    ];
    const objects = [
      { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
      { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["s"] },
      { type: "parabox", id: "p", map: "m", position: { x: 3, y: 2 }, target: "t" },
      { type: "box", id: "b", map: "t", position: { x: 1, y: 1 } },
      { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
    ];
    const base = state(objects, [
      { type: "map-cut", map: "t" },
      { type: "entity-cut", player: "b" },
    ], maps);
    expect(base.isSolved()).toBe(false);

    const result = base.applyMovement(Direction.East);
    const cut = result.states[0];
    expect(cut.isMapCut("t")).toBe(true);
    expect(cut.isSolved()).toBe(true);
  });

  it("self-contain 只认位于自己 target map 的真 parabox", () => {
    const selfBox = state(
      [{ type: "parabox", id: "p", position: { x: 2, y: 1 }, target: "m" }],
      [{ type: "self-contain", player: "p" }],
    );
    expect(selfBox.isSolved()).toBe(true);

    const otherBox = state(
      [
        { type: "parabox", id: "p", position: { x: 2, y: 1 }, target: "t" },
      ],
      [{ type: "self-contain", player: "p" }],
      [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
      ],
    );
    expect(otherBox.isSolved()).toBe(false);
  });

  it("loop 需要本回合结果，单帧自环不算", () => {
    const ring = state(CONVEYOR_LOOP, [{ type: "loop" }]);
    expect(ring.isSolved()).toBe(false);

    const result = ring.applyMovement(Direction.North);
    const next = result.states.at(-1)!;
    expect(next.isSolved()).toBe(false);
    expect(next.isSolved(result)).toBe(true);

    const jam = state(
      [
        {
          type: "conveyor",
          id: "c",
          position: { x: 2, y: 1 },
          entrance: "west",
          exit: "north",
        },
        { type: "box", id: "b", position: { x: 2, y: 1 } },
      ],
      [{ type: "loop" }],
    );
    const jamResult = jam.applyMovement(Direction.East);
    const jamNext = jamResult.states.at(-1)!;
    expect(jamResult.loopFrom).toBe(jamResult.states.length - 1);
    expect(jamNext.isSolved(jamResult)).toBe(false);
  });

  it("条件之间仍是全部满足", () => {
    const objects = [
      ...CONVEYOR_LOOP,
      { type: "flag", id: "f", position: { x: 1, y: 1 } },
    ];
    const ring = state(objects, [
      { type: "loop" },
      { type: "match", player: "x", flag: "f" },
    ]);
    expect(ring.isSolved()).toBe(false);

    const result = ring.applyMovement(Direction.North);
    const next = result.states.at(-1)!;
    expect(next.isSolved(result)).toBe(true);
  });
});


describe("通关条件边界", () => {
  it("缺少字段的加载期失败", () => {
    const object = { type: "player", id: "A", position: { x: 1, y: 1 } };
    expect(() =>
      parse([object], [{ type: "enter-oracle", player: "A", source: "m" }]),
    ).toThrow();
    expect(() =>
      parse([object], [{ type: "enter-oracle", player: "A", kind: "epsilon" }]),
    ).toThrow();
    expect(() =>
      parse([object], [{ type: "enter-oracle", source: "m", kind: "epsilon" }]),
    ).toThrow();
    expect(() => parse([object], [{ type: "map-cut", map: "" }])).toThrow();
    expect(() => parse([object], [{ type: "self-contain" }])).toThrow();
    expect(() => parse([object], [{ type: "entity-cut" }])).toThrow();
  });

  it("enter-oracle 的 infinity 与被切的实体", () => {
    const onInfinity = state(
      [
        {
          type: "player",
          id: "A",
          map: "oracle:m:infinity",
          position: { x: 1, y: 1 },
        },
      ],
      [{ type: "enter-oracle", player: "A", source: "m", kind: "infinity" }],
    );
    expect(onInfinity.isSolved()).toBe(true);

    const cutState = state(
      [
        {
          type: "player",
          id: "A",
          map: "oracle:m:epsilon",
          position: { x: 1, y: 1 },
        },
        { type: "switch", id: "s", position: { x: 3, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "oracle:m:epsilon",
          position: { x: 1, y: 1 },
          signals: ["s"],
        },
      ],
      [{ type: "enter-oracle", player: "A", source: "m", kind: "epsilon" }],
    );
    expect(cutState.isSolved()).toBe(true);
    const result = cutState.applyMovement(Direction.East);
    const cut = result.states.at(-1) ?? cutState;
    expect(cut.isSolved()).toBe(false);
  });

  it("lamps 支持只写 off，且被切的灯不满足任何状态", () => {
    const maps = [
      { id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
      { id: "t", tiles: ["WWWWW", "W...W", "WWWWW"] },
    ];
    const objects = [
      { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
      {
        type: "lamp",
        id: "l",
        map: "t",
        position: { x: 1, y: 1 },
        signals: ["s"],
      },
      { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["s"] },
      { type: "parabox", id: "p", map: "m", position: { x: 3, y: 2 }, target: "t" },
      { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
    ];
    const off: WinCondition = { type: "lamps", on: [], off: ["l"] };
    const on: WinCondition = { type: "lamps", on: ["l"], off: [] };
    const base = state(objects, [off], maps);
    expect(base.isConditionMet(off)).toBe(true);
    expect(base.isConditionMet(on)).toBe(false);

    const result = base.applyMovement(Direction.East);
    const cut = result.states.at(-1) ?? base;
    expect(cut.isConditionMet(off)).toBe(false);
    expect(cut.isConditionMet(on)).toBe(false);
  });

  it("lamps 多灯与未列出的灯", () => {
    const objects = [
      { type: "lamp", id: "l1", position: { x: 1, y: 1 }, signals: ["plate"] },
      { type: "plate", id: "plate", position: { x: 2, y: 1 } },
      { type: "box", id: "b", position: { x: 2, y: 1 } },
      { type: "lamp", id: "l2", position: { x: 3, y: 1 }, signals: ["s"] },
      { type: "switch", id: "s", position: { x: 4, y: 1 } },
      { type: "lamp", id: "free", position: { x: 1, y: 2 }, signals: ["plate"] },
    ];
    const condition: WinCondition = {
      type: "lamps",
      on: ["l1"],
      off: ["l2"],
    };
    expect(state(objects, [condition]).isConditionMet(condition)).toBe(true);
  });

  it("loop 识别 loopFrom > 0 与无移动回合", () => {
    const maps = [
      {
        id: "m",
        tiles: ["WWWWWWWWW", "W.......W", "W.......W", "W.......W", "WWWWWWWWW"],
      },
    ];
    const objects = [
      { type: "conveyor", id: "c0", position: { x: 1, y: 1 }, entrance: "west", exit: "east" },
      { type: "conveyor", id: "c1", position: { x: 2, y: 1 }, entrance: "west", exit: "east" },
      { type: "conveyor", id: "a", position: { x: 3, y: 1 }, entrance: "west", exit: "east" },
      { type: "conveyor", id: "b", position: { x: 4, y: 1 }, entrance: "west", exit: "south" },
      { type: "conveyor", id: "c", position: { x: 4, y: 2 }, entrance: "north", exit: "west" },
      { type: "conveyor", id: "d", position: { x: 3, y: 2 }, entrance: "east", exit: "north" },
      { type: "box", id: "x", position: { x: 1, y: 1 } },
    ];
    const ring = state(objects, [{ type: "loop" }], maps);
    const result = ring.applyMovement(Direction.North);
    expect(result.loopFrom).toBe(1);
    expect(result.states.length - result.loopFrom!).toBe(4);
    const next = result.states.at(-1)!;
    expect(next.isSolved(result)).toBe(true);

    const still = state(
      [{ type: "box", id: "b", position: { x: 1, y: 1 } }],
      [{ type: "loop" }],
    );
    const noMove = still.applyMovement(Direction.East);
    expect(noMove.states).toHaveLength(0);
    expect(noMove.loopFrom).toBeUndefined();
    expect(still.isSolved(noMove)).toBe(false);
  });

  it("cut 帧的固定点不算真循环", () => {
    const maps = [
      { id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
      { id: "t", tiles: ["WWWWW", "W...W", "WWWWW"] },
    ];
    const objects = [
      { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
      { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["s"] },
      { type: "parabox", id: "p", map: "m", position: { x: 3, y: 2 }, target: "t" },
      { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
    ];
    const base = state(objects, [{ type: "loop" }], maps);
    const result = base.applyMovement(Direction.East);
    expect(result.states).toHaveLength(1);
    expect(result.loopFrom).toBe(0);
    expect(result.states[0].isSolved(result)).toBe(false);
  });

  it("AND 的失败路径", () => {
    const objects = [
      { type: "box", id: "x", position: { x: 1, y: 1 } },
      { type: "flag", id: "f", position: { x: 1, y: 1 } },
      { type: "lamp", id: "l", position: { x: 2, y: 1 }, signals: ["s"] },
      { type: "switch", id: "s", position: { x: 3, y: 1 } },
    ];
    const match: WinCondition = { type: "match", player: "x", flag: "f" };
    const lampOn: WinCondition = { type: "lamps", on: ["l"], off: [] };
    const lampOff: WinCondition = { type: "lamps", on: [], off: ["l"] };
    const base = state(objects, [match, lampOn]);
    expect(base.isConditionMet(match)).toBe(true);
    expect(base.isConditionMet(lampOn)).toBe(false);
    expect(base.isSolved()).toBe(false);

    const ok = state(objects, [match, lampOff]);
    expect(ok.isSolved()).toBe(true);
  });
});
