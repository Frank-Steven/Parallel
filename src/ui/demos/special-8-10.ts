import { Direction } from "../../core/direction";
import type { ChapterDemoSpec } from "../collectible-data";

const OPEN5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];
const OPEN7 = [
  "WWWWWWW",
  "W.....W",
  "W.....W",
  "W.....W",
  "W.....W",
  "W.....W",
  "WWWWWWW",
];

const { North: N, South: S, East: E, West: W } = Direction;

/**
 * 第 8–10 章特殊事件微缩剧本（14 套）：
 * 对应 SPECIAL_EVENTS 中 8-1 / 8-3 / 8-c1 / 8-c2 /
 * 9-1 / 9-3 / 9-c1 / 9-c2 / 9-c3 /
 * 10-1 / 10-2 / 10-3 / 10-c1 / 10-c2。
 */
export const SPECIAL_DEMOS_8_10: Readonly<Record<string, ChapterDemoSpec>> = {
  // ── 第 8 章 · 神谕（4 套）───────────────────────────────────────────────
  "8-1.json": {
    caption: "空白的一页 · 陷入自指向内递归，落入 5×5 ε 神谕空间",
    data: {
      maps: [{ id: "m", tiles: ["WWWWW", "....W", ".W..W", "....W", "WWWWW"] }],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 0, y: 2 }, target: "m" },
        { type: "clone", id: "pc", of: "p", map: "m", position: { x: 3, y: 3 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
      ],
      conditions: [
        { type: "enter-oracle", player: "A", source: "m", kind: "epsilon" },
      ],
    },
    moves: [E, N],
  },

  "8-3.json": {
    caption: "首尾相接 · 一向内坠入 ε、一跨出边跌入 ∞，极小与极大各立孤柱",
    data: {
      maps: [{ id: "m", tiles: ["WWWWW", "....W", ".W..W", "....W", "WWWWW"] }],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 0, y: 2 }, target: "m" },
        { type: "clone", id: "pc", of: "p", map: "m", position: { x: 3, y: 3 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 1 } },
      ],
      conditions: [
        { type: "enter-oracle", player: "A", source: "m", kind: "epsilon" },
        { type: "enter-oracle", player: "B", source: "m", kind: "infinity" },
      ],
    },
    moves: [E, W, W, W],
  },

  "8-c1.json": {
    caption: "柱后的阴影 · 落入 ε 神谕空页后，绕过正中石柱停在柱后格位",
    data: {
      maps: [{ id: "m", tiles: ["WWWWW", "....W", ".W..W", "....W", "WWWWW"] }],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 0, y: 2 }, target: "m" },
        { type: "clone", id: "pc", of: "p", map: "m", position: { x: 3, y: 3 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
        { type: "flag", id: "fa", map: "oracle:m:epsilon", position: { x: 3, y: 2 } },
      ],
      conditions: [
        { type: "enter-oracle", player: "A", source: "m", kind: "epsilon" },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [E, E, N, E, E, S],
  },

  "8-c2.json": {
    caption: "折界之间 · 同一临界布局，向左缩进 ε、向右跨出跌入 ∞",
    data: {
      maps: [{ id: "m", tiles: ["WWWWW", "W....", "W..W.", "W....", "WWWWW"] }],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 4, y: 2 }, target: "m" },
        { type: "clone", id: "pc", of: "p", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 3 } },
      ],
      conditions: [
        { type: "enter-oracle", player: "A", source: "m", kind: "epsilon" },
        { type: "enter-oracle", player: "B", source: "m", kind: "infinity" },
      ],
    },
    moves: [W, E, E],
  },

  // ── 第 9 章 · 循环（5 套）───────────────────────────────────────────────
  "9-1.json": {
    caption: "上了发条 · 推入八格闭合传送带，箱子自行首尾相接持续循环",
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 5, y: 2 } },
        { type: "box", id: "b", map: "m", position: { x: 4, y: 2 } },
        { type: "conveyor", id: "c1", map: "m", position: { x: 1, y: 1 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "c2", map: "m", position: { x: 2, y: 1 }, entrance: "west", exit: "east" },
        { type: "conveyor", id: "c3", map: "m", position: { x: 3, y: 1 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "c4", map: "m", position: { x: 3, y: 2 }, entrance: "north", exit: "south" },
        { type: "conveyor", id: "c5", map: "m", position: { x: 3, y: 3 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "c6", map: "m", position: { x: 2, y: 3 }, entrance: "east", exit: "west" },
        { type: "conveyor", id: "c7", map: "m", position: { x: 1, y: 3 }, entrance: "east", exit: "north" },
        { type: "conveyor", id: "c8", map: "m", position: { x: 1, y: 2 }, entrance: "south", exit: "north" },
      ],
      conditions: [{ type: "loop" }],
    },
    moves: [W],
  },

  "9-3.json": {
    caption: "对镜的环 · 父箱借克隆体落回自身窗内，伴随四格传送带真循环",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        {
          id: "t",
          tiles: ["WWWWWWW", "W.....W", "......W", "W.....W", "WWWWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "clone", id: "c1", of: "p", map: "m", position: { x: 3, y: 2 } },
        { type: "clone", id: "c2", of: "p", map: "t", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "t", position: { x: 1, y: 3 } },
        { type: "box", id: "b", map: "t", position: { x: 3, y: 3 } },
        { type: "conveyor", id: "k1", map: "t", position: { x: 4, y: 2 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "k2", map: "t", position: { x: 5, y: 2 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "k3", map: "t", position: { x: 5, y: 3 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "k4", map: "t", position: { x: 4, y: 3 }, entrance: "east", exit: "north" },
      ],
      conditions: [
        { type: "self-contain", player: "p" },
        { type: "loop" },
      ],
    },
    moves: [E, E],
  },

  "9-c1.json": {
    caption: "目送一圈 · 站在轨道之外看箱子绕墙循环，目标未齐则陷入死循环",
    data: {
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W...W.W",
            "W.....W",
            "W.....W",
            "WWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 3 } },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 3 } },
        { type: "flag", id: "fa", map: "m", position: { x: 1, y: 5 } },
        { type: "conveyor", id: "c1", map: "m", position: { x: 3, y: 2 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "c2", map: "m", position: { x: 4, y: 2 }, entrance: "west", exit: "east" },
        { type: "conveyor", id: "c3", map: "m", position: { x: 5, y: 2 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "c4", map: "m", position: { x: 5, y: 3 }, entrance: "north", exit: "south" },
        { type: "conveyor", id: "c5", map: "m", position: { x: 5, y: 4 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "c6", map: "m", position: { x: 4, y: 4 }, entrance: "east", exit: "west" },
        { type: "conveyor", id: "c7", map: "m", position: { x: 3, y: 4 }, entrance: "east", exit: "north" },
        { type: "conveyor", id: "c8", map: "m", position: { x: 3, y: 3 }, entrance: "south", exit: "north" },
      ],
      conditions: [
        { type: "loop" },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [E],
  },

  "9-c2.json": {
    caption: "留下的余温 · 切掉旧开关小图，或模式灯借尚存盒内开关长亮并入环",
    data: {
      maps: [
        { id: "m", tiles: OPEN7 },
        { id: "old", tiles: OPEN5 },
        { id: "keep", tiles: OPEN5 },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 3 } },
        { type: "box", id: "holder", map: "m", position: { x: 2, y: 3 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 3 } },
        { type: "door", id: "d", map: "m", position: { x: 1, y: 1 }, signals: ["pl"] },
        { type: "parabox", id: "p_old", map: "m", position: { x: 1, y: 1 }, target: "old" },
        { type: "parabox", id: "p_keep", map: "m", position: { x: 5, y: 1 }, target: "keep" },
        { type: "switch", id: "sw_old", map: "old", position: { x: 2, y: 2 }, active: true },
        { type: "switch", id: "sw_keep", map: "keep", position: { x: 2, y: 2 }, active: true },
        {
          type: "lamp",
          id: "l",
          map: "m",
          position: { x: 5, y: 5 },
          signals: ["sw_old", "sw_keep"],
          signalMode: "any",
        },
        { type: "conveyor", id: "k1", map: "m", position: { x: 3, y: 3 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "k2", map: "m", position: { x: 4, y: 3 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "k3", map: "m", position: { x: 4, y: 4 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "k4", map: "m", position: { x: 3, y: 4 }, entrance: "east", exit: "north" },
      ],
      conditions: [
        { type: "map-cut", map: "old" },
        { type: "lamps", on: ["l"], off: [] },
        { type: "loop" },
      ],
    },
    moves: [N, E, S, E],
  },

  "9-c3.json": {
    caption: "接力的一拍 · 前箱压板点灯、后箱顺势顶上传送带进入真循环",
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "b1", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "b2", map: "m", position: { x: 3, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 3, y: 2 } },
        { type: "lamp", id: "l", map: "m", position: { x: 2, y: 5 }, signals: ["pl"] },
        { type: "conveyor", id: "k1", map: "m", position: { x: 4, y: 2 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "k2", map: "m", position: { x: 5, y: 2 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "k3", map: "m", position: { x: 5, y: 3 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "k4", map: "m", position: { x: 4, y: 3 }, entrance: "east", exit: "north" },
      ],
      conditions: [
        { type: "lamps", on: ["l"], off: [] },
        { type: "loop" },
      ],
    },
    moves: [E],
  },

  // ── 第 10 章 · 终局（5 套）──────────────────────────────────────────────
  "10-1.json": {
    caption: "重新上弦 · 旋转克隆体偏转入盒方向，将箱子送上传送带轨道",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: ["WWWWW", "W...W", "W....", "W...W", "WWWWW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
        {
          type: "clone",
          id: "c",
          of: "p",
          map: "m",
          position: { x: 2, y: 3 },
          orientation: { rotation: 1 },
        },
        { type: "conveyor", id: "k1", map: "t", position: { x: 3, y: 2 }, entrance: "south", exit: "west" },
        { type: "conveyor", id: "k2", map: "t", position: { x: 2, y: 2 }, entrance: "east", exit: "south" },
        { type: "conveyor", id: "k3", map: "t", position: { x: 2, y: 3 }, entrance: "north", exit: "east" },
        { type: "conveyor", id: "k4", map: "t", position: { x: 3, y: 3 }, entrance: "west", exit: "north" },
      ],
      conditions: [
        { type: "self-contain", player: "p" },
        { type: "loop" },
      ],
    },
    moves: [S, S],
  },

  "10-2.json": {
    caption: "借来一刃 · 关门切掉挡路余箱，再拨开关重新开门踏上终点",
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "switch", id: "sw", map: "m", position: { x: 3, y: 3 }, active: false },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 4, y: 2 },
          signals: ["pl", "sw"],
          signalMode: "any",
        },
        { type: "box", id: "junk", map: "m", position: { x: 4, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [
        { type: "entity-cut", player: "junk" },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [S, E, N, E, E, E],
  },

  "10-3.json": {
    caption: "阁楼之上 · 穿光缝上阁楼、切旧屋、自含叠窗与入环合为一拍",
    data: {
      maps: [
        { id: "m", tiles: OPEN7 },
        { id: "attic", tiles: ["WWWWW", "W...W", "....W", "W...W", "WWWWW"] },
        { id: "old", tiles: OPEN5 },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 3, y: 5 } },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 1, y: 0 }, direction: "south" },
          b: { mapId: "attic", position: { x: 2, y: 0 }, direction: "south" },
        },
        { type: "flag", id: "fa", map: "attic", position: { x: 3, y: 1 } },
        { type: "plate", id: "pl", map: "m", position: { x: 3, y: 5 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "parabox", id: "p_old", map: "m", position: { x: 5, y: 1 }, target: "old" },
        { type: "parabox", id: "p", map: "m", position: { x: 4, y: 4 }, target: "attic" },
        { type: "clone", id: "c", of: "p", map: "m", position: { x: 5, y: 4 } },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 4 } },
        { type: "conveyor", id: "k1", map: "m", position: { x: 2, y: 2 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "k2", map: "m", position: { x: 3, y: 2 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "k3", map: "m", position: { x: 3, y: 3 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "k4", map: "m", position: { x: 2, y: 3 }, entrance: "east", exit: "north" },
      ],
      conditions: [
        { type: "map-cut", map: "old" },
        { type: "self-contain", player: "p" },
        { type: "loop" },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [W, N, E, N],
  },

  "10-c1.json": {
    caption: "与影重合 · 借克隆体把父箱推入自身目标地图，灯影随之柔和亮起",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: ["WWWWW", "W...W", "....W", "W...W", "WWWWW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "clone", id: "c", of: "p", map: "m", position: { x: 3, y: 2 } },
        { type: "plate", id: "pl", map: "t", position: { x: 1, y: 2 } },
        { type: "lamp", id: "l", map: "m", position: { x: 2, y: 1 }, signals: ["pl"] },
      ],
      conditions: [
        { type: "self-contain", player: "p" },
        { type: "lamps", on: ["l"], off: [] },
      ],
    },
    moves: [E, E],
  },

  "10-c2.json": {
    caption: "入夜熄灯 · 熄灭旧灯、点亮目标灯并踏上尾旗，混合亮暗同时满足",
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
        { type: "switch", id: "sw_off", map: "m", position: { x: 2, y: 1 }, active: true },
        { type: "lamp", id: "l_off", map: "m", position: { x: 5, y: 1 }, signals: ["sw_off"] },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 3 } },
        { type: "plate", id: "pl_on", map: "m", position: { x: 4, y: 3 } },
        { type: "lamp", id: "l_on", map: "m", position: { x: 5, y: 3 }, signals: ["pl_on"] },
        { type: "flag", id: "fa", map: "m", position: { x: 3, y: 4 } },
      ],
      conditions: [
        { type: "lamps", on: ["l_on"], off: ["l_off"] },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [N, N, S, E, S],
  },
};
