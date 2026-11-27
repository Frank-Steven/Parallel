import { describe, expect, it } from "vitest";
import { parseLevel } from "./level";

const MAP = {
  id: "m",
  tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"],
};

function parse(objects: unknown[]) {
  return parseLevel({ maps: [MAP], objects, conditions: [] });
}

const switchAt = (x = 3, y = 3) => ({
  type: "switch",
  id: "s",
  position: { x, y },
});

const door = (id = "d", x = 2, y = 2) => ({
  type: "door",
  id,
  position: { x, y },
  signals: ["s"],
});

describe("门格内容校验", () => {
  it("拒绝传送带、压力板、开关、灯和另一扇门", () => {
    expect(() =>
      parse([
        switchAt(),
        door(),
        {
          type: "conveyor",
          id: "c",
          position: { x: 2, y: 2 },
          entrance: "north",
          exit: "south",
        },
      ]),
    ).toThrow();

    expect(() =>
      parse([
        switchAt(),
        door(),
        { type: "plate", id: "p", position: { x: 2, y: 2 } },
      ]),
    ).toThrow();

    expect(() =>
      parse([{ type: "switch", id: "s", position: { x: 2, y: 2 } }, door()]),
    ).toThrow();

    expect(() =>
      parse([
        switchAt(),
        door(),
        {
          type: "lamp",
          id: "l",
          position: { x: 2, y: 2 },
          signals: ["s"],
        },
      ]),
    ).toThrow();

    expect(() =>
      parse([switchAt(), door("d1"), door("d2")]),
    ).toThrow();
  });

  it("允许空地、钥匙孔和 flag", () => {
    expect(() => parse([switchAt(), door()])).not.toThrow();

    expect(() =>
      parse([
        switchAt(),
        door(),
        { type: "flag", id: "f", position: { x: 2, y: 2 } },
      ]),
    ).not.toThrow();

    expect(() =>
      parse([
        switchAt(),
        door(),
        { type: "key", id: "k", position: { x: 1, y: 1 } },
        {
          type: "keyhole",
          id: "h",
          position: { x: 2, y: 2 },
          key: "k",
        },
      ]),
    ).not.toThrow();
  });

  it("允许门格内的可移动物体", () => {
    const movable = [
      { type: "player", id: "A", position: { x: 2, y: 2 } },
      { type: "box", id: "b", position: { x: 2, y: 2 } },
      { type: "key", id: "k", position: { x: 2, y: 2 } },
      {
        type: "parabox",
        id: "p",
        position: { x: 2, y: 2 },
        target: "m",
      },
    ];
    for (const object of movable) {
      expect(() => parse([switchAt(), door(), object])).not.toThrow();
    }

    expect(() =>
      parse([
        switchAt(),
        door(),
        {
          type: "parabox",
          id: "p",
          position: { x: 1, y: 1 },
          target: "m",
        },
        {
          type: "clone",
          id: "pc",
          of: "p",
          position: { x: 2, y: 2 },
        },
      ]),
    ).not.toThrow();
  });

  it("门格内有 flag 也不能再放静态机关", () => {
    expect(() =>
      parse([
        switchAt(),
        door(),
        { type: "flag", id: "f", position: { x: 2, y: 2 } },
        {
          type: "conveyor",
          id: "c",
          position: { x: 2, y: 2 },
          entrance: "north",
          exit: "south",
        },
      ]),
    ).toThrow();
  });
});

describe("占格对象叠格校验", () => {
  it("拒绝两个可移动实体同格", () => {
    expect(() =>
      parse([
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "box", id: "b", position: { x: 1, y: 1 } },
      ]),
    ).toThrow();
    expect(() =>
      parse([
        { type: "box", id: "b1", position: { x: 1, y: 1 } },
        { type: "box", id: "b2", position: { x: 1, y: 1 } },
      ]),
    ).toThrow();
    expect(() =>
      parse([
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "key", id: "k", position: { x: 1, y: 1 } },
      ]),
    ).toThrow();
  });

  it("拒绝占格装置与另一个占格对象同格", () => {
    expect(() =>
      parse([
        switchAt(1, 1),
        { type: "box", id: "b", position: { x: 1, y: 1 } },
      ]),
    ).toThrow();
    expect(() =>
      parse([
        { type: "switch", id: "s1", position: { x: 1, y: 1 } },
        { type: "switch", id: "s2", position: { x: 1, y: 1 } },
      ]),
    ).toThrow();
  });

  it("允许非占格装置与一个占格对象同格", () => {
    expect(() =>
      parse([
        { type: "box", id: "b", position: { x: 1, y: 1 } },
        { type: "plate", id: "p", position: { x: 1, y: 1 } },
        { type: "flag", id: "f", position: { x: 1, y: 1 } },
      ]),
    ).not.toThrow();
    expect(() =>
      parse([
        { type: "box", id: "b", position: { x: 1, y: 1 } },
        {
          type: "conveyor",
          id: "c",
          position: { x: 1, y: 1 },
          entrance: "north",
          exit: "south",
        },
      ]),
    ).not.toThrow();
    expect(() =>
      parse([
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "key", id: "k", position: { x: 1, y: 1 } },
        { type: "keyhole", id: "h", position: { x: 1, y: 1 }, key: "k" },
      ]),
    ).not.toThrow();
  });

  it("cut 的对象不参与叠格校验", () => {
    expect(() =>
      parse([
        { type: "box", id: "b", position: { x: 1, y: 1 }, cut: true },
        { type: "player", id: "A", position: { x: 1, y: 1 } },
      ]),
    ).not.toThrow();
  });

  it("不同地图的同一坐标互不影响", () => {
    expect(() =>
      parseLevel({
        maps: [MAP, { ...MAP, id: "n" }],
        objects: [
          { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
          { type: "box", id: "b", map: "n", position: { x: 1, y: 1 } },
        ],
        conditions: [],
      }),
    ).not.toThrow();
  });
});

describe("地图与对象字段校验", () => {
  it("拒绝重复地图 id", () => {
    expect(() =>
      parseLevel({
        maps: [MAP, { ...MAP }],
        objects: [],
        conditions: [],
      }),
    ).toThrow(/地图 id 重复/);
  });

  it("拒绝静态装置在墙上或越界", () => {
    expect(() => parse([switchAt(0, 0)])).toThrow(/不能放在墙上/);
    expect(() =>
      parse([{ type: "plate", id: "p", position: { x: 99, y: 99 } }]),
    ).toThrow(/超出地图/);
    expect(() =>
      parseLevel({
        maps: [{ id: "m", tiles: ["#####", "#...#", "#####"] }],
        objects: [{ type: "flag", id: "f", position: { x: 0, y: 0 } }],
        conditions: [],
      }),
    ).toThrow(/不能放在墙上/);
  });

  it("拒绝非整数坐标", () => {
    expect(() =>
      parse([{ type: "player", id: "A", position: { x: 1.5, y: 1 } }]),
    ).toThrow(/整数/);
    expect(() =>
      parse([
        {
          type: "portal",
          id: "p",
          a: { position: { x: 1.5, y: 1 }, direction: "west" },
          b: { position: { x: 3, y: 1 }, direction: "east" },
        },
      ]),
    ).toThrow(/整数/);
  });

  it("拒绝 0–3 之外的朝向 rotation", () => {
    for (const rotation of [4, -1, 1.5]) {
      expect(() =>
        parse([
          {
            type: "player",
            id: "A",
            position: { x: 1, y: 1 },
            orientation: { rotation },
          },
        ]),
      ).toThrow(/0–3/);
    }
    expect(() =>
      parse([
        {
          type: "player",
          id: "A",
          position: { x: 1, y: 1 },
          orientation: { rotation: 3 },
        },
      ]),
    ).not.toThrow();
  });
});

describe("传送门几何校验", () => {
  const portal = (a: unknown, b: unknown) => ({
    type: "portal",
    id: "p",
    a,
    b,
  });

  it("拒绝表面不在墙上的传送门", () => {
    expect(() =>
      parseLevel({
        maps: [{ id: "m", tiles: [".....", ".....", "....."] }],
        objects: [
          portal(
            { position: { x: 1, y: 1 }, direction: "west" },
            { position: { x: 3, y: 1 }, direction: "east" },
          ),
        ],
        conditions: [],
      }),
    ).toThrow(/必须附着在墙上/);
  });

  it("拒绝工作格越界或落在墙上的传送门", () => {
    expect(() =>
      parseLevel({
        maps: [{ id: "m", tiles: ["W.W", "...", "..."] }],
        objects: [
          portal(
            { position: { x: 0, y: 0 }, direction: "west" },
            { position: { x: 2, y: 0 }, direction: "east" },
          ),
        ],
        conditions: [],
      }),
    ).toThrow(/工作格超出地图/);

    expect(() =>
      parseLevel({
        maps: [{ id: "m", tiles: ["W....", "..WW.", "....."] }],
        objects: [
          portal(
            { position: { x: 2, y: 1 }, direction: "east" },
            { position: { x: 0, y: 0 }, direction: "south" },
          ),
        ],
        conditions: [],
      }),
    ).toThrow(/工作格不能是墙/);
  });

  it("接受墙面上的传送门，包括跨图和 # 墙", () => {
    expect(() =>
      parseLevel({
        maps: [
          { id: "m", tiles: ["WWWWW", "W...W", "WWWWW"] },
          { id: "n", tiles: ["#####", "#...#", "#####"] },
        ],
        objects: [
          portal(
            { mapId: "m", position: { x: 0, y: 1 }, direction: "east" },
            { mapId: "n", position: { x: 4, y: 1 }, direction: "west" },
          ),
        ],
        conditions: [],
      }),
    ).not.toThrow();
  });
});

describe("状态快照字段校验", () => {
  it("接受 active、cut、cutMaps 与 looped", () => {
    expect(() =>
      parseLevel({
        maps: [MAP],
        objects: [
          { type: "switch", id: "s", position: { x: 3, y: 3 }, active: true },
          { type: "box", id: "b", position: { x: 1, y: 1 }, cut: true },
        ],
        conditions: [],
        cutMaps: ["oracle:m:epsilon"],
        looped: true,
      }),
    ).not.toThrow();
  });

  it("拒绝静态实体 cut、未知 cutMaps 和非法 looped", () => {
    expect(() =>
      parseLevel({
        maps: [MAP],
        objects: [{ type: "flag", id: "f", position: { x: 1, y: 1 }, cut: true }],
        conditions: [],
      }),
    ).toThrow();
    expect(() =>
      parseLevel({
        maps: [MAP],
        objects: [],
        conditions: [],
        cutMaps: ["nope"],
      }),
    ).toThrow();
    expect(() =>
      parseLevel({
        maps: [MAP],
        objects: [],
        conditions: [],
        looped: "yes",
      }),
    ).toThrow();
  });
});
