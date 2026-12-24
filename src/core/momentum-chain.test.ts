import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import type { LevelObject, MapData, PortalPairData } from "./level";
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

function loadMaps(maps: unknown[], objects: unknown[]): GameState {
  return GameState.fromLevel(parseLevel({ maps, objects, conditions: [] }));
}

/**
 * 直接构造状态，绕过 parseLevel 的传送门墙面校验。
 * 仅用于锁动量链内部行为的合成场景，正常关卡数据不能这样写。
 */
function loadSyntheticMaps(
  maps: { id: string; tiles: string[] }[],
  objects: LevelObject[],
): GameState {
  const levelMaps: MapData[] = maps.map((map) => ({
    ...map,
    width: map.tiles[0].length,
    height: map.tiles.length,
  }));
  const entities: LevelObject[] = [];
  const portalPairs: PortalPairData[] = [];
  for (const object of objects) {
    if (object.type === "portal") {
      portalPairs.push({
        id: object.id,
        a: { ...object.a, mapId: object.a.mapId ?? levelMaps[0].id },
        b: { ...object.b, mapId: object.b.mapId ?? levelMaps[0].id },
      });
    } else {
      entities.push(object);
    }
  }
  return GameState.fromLevel({
    maps: levelMaps,
    objects: entities,
    conditions: [],
    portalPairs,
  });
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
        {
          type: "portal",
          id: "p1",
          a: { mapId: "m", position: { x: 2, y: 2 }, direction: "west" },
          b: { mapId: "m", position: { x: 6, y: 2 }, direction: "east" },
        },
        { type: "box", id: "d", map: "m", position: { x: 7, y: 2 } },
      ],
    );

    const next = step(state, Direction.East);

    expect(positionOf(next, "A")).toEqual({ x: 7, y: 2 });
    expect(positionOf(next, "d")).toEqual({ x: 8, y: 2 });
  });
});

describe("源第一跳", () => {
  const MAP7 = [
    ".......",
    ".......",
    ".......",
    ".......",
    ".......",
    ".......",
    ".......",
  ];
  const MAPS = [
    { id: "a", tiles: MAP7 },
    { id: "b", tiles: MAP7 },
  ];
  const objects = [
    { type: "player", id: "A", map: "a", position: { x: 2, y: 3 } },
    {
      type: "player",
      id: "Q",
      map: "a",
      position: { x: 2, y: 1 },
      orientation: { rotation: 1 },
    },
    { type: "box", id: "D", map: "a", position: { x: 2, y: 2 } },
    {
      type: "conveyor",
      id: "cv",
      map: "a",
      position: { x: 3, y: 3 },
      entrance: "east",
      exit: "west",
    },
    { type: "box", id: "C", map: "a", position: { x: 3, y: 3 } },
    {
      type: "portal",
      id: "u",
      a: { mapId: "a", position: { x: 3, y: 3 }, direction: "west" },
      b: { mapId: "b", position: { x: 5, y: 3 }, direction: "west" },
    },
    { type: "box", id: "B", map: "b", position: { x: 4, y: 3 } },
    { type: "box", id: "B2", map: "b", position: { x: 3, y: 3 } },
    { type: "box", id: "B3", map: "b", position: { x: 2, y: 3 } },
  ];

  const orders = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
    [1, 2, 3, 4, 5, 0, 6, 7, 8],
  ];

  for (const order of orders) {
    it(`源动量被抵消时，跨 map 传送门第一跳不泄漏（顺序 ${order.join("")}）`, () => {
      // 传送门表面与传送带/箱子同格，正常 parseLevel 会拒绝这种数据；
      // 这里直接构造状态，保留动量链的回归覆盖。
      const next = step(
        loadSyntheticMaps(
          MAPS,
          order.map((index) => objects[index]) as LevelObject[],
        ),
        Direction.East,
      );

      expect(next.entities.get("B")?.mapId).toBe("b");
      expect(positionOf(next, "B")).toEqual({ x: 4, y: 3 });
      expect(positionOf(next, "B2")).toEqual({ x: 3, y: 3 });
      expect(positionOf(next, "B3")).toEqual({ x: 2, y: 3 });
      expect(positionOf(next, "A")).toEqual({ x: 2, y: 4 });
    });
  }
});

describe("源第一跳（补充）", () => {
  const OPEN7X5 = [".......", ".......", ".......", ".......", "......."];

  it("双传送带反向夹住箱子：下游箱子不动", () => {
    const state = load(OPEN7X5, [
      {
        type: "conveyor",
        id: "cvE",
        map: "m",
        position: { x: 3, y: 2 },
        entrance: "west",
        exit: "east",
      },
      {
        type: "conveyor",
        id: "cvW",
        map: "m",
        position: { x: 3, y: 2 },
        entrance: "east",
        exit: "west",
      },
      { type: "box", id: "M", map: "m", position: { x: 3, y: 2 } },
      { type: "box", id: "X", map: "m", position: { x: 4, y: 2 } },
    ]);

    const next = step(state, Direction.North);

    expect(positionOf(next, "M")).toEqual({ x: 3, y: 2 });
    expect(positionOf(next, "X")).toEqual({ x: 4, y: 2 });
  });

  it("传送带垂直方向被主动量删去：垂直链不泄漏", () => {
    const state = load(OPEN7X5, [
      { type: "player", id: "M", map: "m", position: { x: 3, y: 2 } },
      {
        type: "conveyor",
        id: "cvN",
        map: "m",
        position: { x: 3, y: 2 },
        entrance: "south",
        exit: "north",
      },
      {
        type: "conveyor",
        id: "cvE",
        map: "m",
        position: { x: 3, y: 2 },
        entrance: "west",
        exit: "east",
      },
      { type: "box", id: "X", map: "m", position: { x: 3, y: 1 } },
      { type: "box", id: "Y", map: "m", position: { x: 4, y: 2 } },
    ]);

    const next = step(state, Direction.East);

    expect(positionOf(next, "X")).toEqual({ x: 3, y: 1 });
    expect(positionOf(next, "M")).toEqual({ x: 4, y: 2 });
    expect(positionOf(next, "Y")).toEqual({ x: 5, y: 2 });
  });
});

describe("传送门环路", () => {
  it("链回到源：环路动量参与仲裁，双方各走一步并交换地图", () => {
    const state = loadMaps(
      [
        { id: "a", tiles: [".....", ".....", "...W.", "..W..", "....."] },
        { id: "b", tiles: [".....", ".....", ".W.W.", ".....", "....."] },
      ],
      [
        { type: "player", id: "A", map: "a", position: { x: 2, y: 2 } },
        { type: "box", id: "B", map: "b", position: { x: 2, y: 2 } },
        {
          type: "portal",
          id: "u1",
          a: { mapId: "a", position: { x: 3, y: 2 }, direction: "west" },
          b: { mapId: "b", position: { x: 3, y: 2 }, direction: "west" },
        },
        {
          type: "portal",
          id: "u2",
          a: { mapId: "b", position: { x: 1, y: 2 }, direction: "east" },
          // 出口落回 A 所在格（从北表面出来），环路闭合
          b: { mapId: "a", position: { x: 2, y: 3 }, direction: "north" },
        },
      ],
    );

    const next = step(state, Direction.East);

    // A 的输入 east 是主动量；环路返回的 north 与它垂直，按 given 规则被舍去。
    // 因此 A 保持 east 穿过 u1 落到 B 原来的格（map b），B 被推 west 穿过 u2
    // 落到 A 原来的格（map a）：两人各走一步，坐标不变、地图互换。
    expect(next.entities.get("A")?.mapId).toBe("b");
    expect(positionOf(next, "A")).toEqual({ x: 2, y: 2 });
    expect(next.entities.get("B")?.mapId).toBe("a");
    expect(positionOf(next, "B")).toEqual({ x: 2, y: 2 });
  });
});

describe("远距离迎面互推与奇偶无关性", () => {
  it("A -> B1 -> B2 <- C 中间隔两只箱子：无论总链数奇偶都稳定抵消且无死锁", () => {
    const baseObjects = [
      { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
      { type: "parabox", id: "B1", map: "m", position: { x: 2, y: 2 }, target: "t1" },
      { type: "parabox", id: "B2", map: "m", position: { x: 3, y: 2 }, target: "t2" },
      {
        type: "player",
        id: "C",
        map: "m",
        position: { x: 4, y: 2 },
        orientation: { rotation: 2 },
      },
    ];
    const maps = [
      { id: "m", tiles: [".......", ".......", ".......", ".......", "......."] },
      { id: "t1", tiles: ["...", "...", "..."] },
      { id: "t2", tiles: ["...", "...", "..."] },
    ];

    // 2 条链（偶数）
    const evenNext = step(loadMaps(maps, baseObjects), Direction.East);
    // 3 条链（奇数：在角落多放一个毫不相干的玩家）
    const oddNext = step(
      loadMaps(maps, [
        ...baseObjects,
        { type: "player", id: "D", map: "m", position: { x: 0, y: 0 } },
      ]),
      Direction.East,
    );

    // B1 与 B2 在相遇处互消保持静止，A 进入 B1、C 进入 B2，与总链数奇偶无关
    for (const next of [evenNext, oddNext]) {
      expect(next.entities.get("A")?.mapId).toBe("t1");
      expect(positionOf(next, "A")).toEqual({ x: 0, y: 1 });
      expect(next.entities.get("C")?.mapId).toBe("t2");
      expect(positionOf(next, "C")).toEqual({ x: 2, y: 1 });
      expect(positionOf(next, "B1")).toEqual({ x: 2, y: 2 });
      expect(positionOf(next, "B2")).toEqual({ x: 3, y: 2 });
    }
  });

  it("波前先消后复活：B 在 hop=1 被垂直挤压清空，hop=2 被对向波抵消复活后继续推动 F", () => {
    const state = loadMaps(
      [
        {
          id: "m",
          tiles: [
            ".......",
            ".......",
            ".......",
            ".......",
            ".......",
          ],
        },
      ],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "B", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "C", map: "m", position: { x: 3, y: 2 } },
        {
          type: "player",
          id: "D",
          map: "m",
          position: { x: 4, y: 2 },
          orientation: { rotation: 2 },
        },
        {
          type: "player",
          id: "E",
          map: "m",
          position: { x: 2, y: 1 },
          orientation: { rotation: 1 },
        },
        { type: "box", id: "F", map: "m", position: { x: 2, y: 3 } },
      ],
    );

    const next = step(state, Direction.East);
    // A(East) 与 C<-D(West) 在 B 处抵消，E(South) 复活并继续经 B 推动 F 向南移动
    expect(positionOf(next, "B")).toEqual({ x: 2, y: 3 });
    expect(positionOf(next, "F")).toEqual({ x: 2, y: 4 });
  });
});
