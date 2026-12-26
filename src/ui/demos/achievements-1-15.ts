import { Direction } from "../../core/direction";
import type { ChapterDemoSpec } from "../collectible-data";

const { North: N, South: S, East: E, West: W } = Direction;

const OPEN5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];
const OPEN7x5 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"];

/** 成就章 1–15 专属微缩演示剧本（按成就 id 索引）。 */
export const ACHIEVEMENT_DEMOS_1_15: Readonly<Record<string, ChapterDemoSpec>> = {
  // ── 一、菜单与系统彩蛋（1–4）──────────────────────────────────────────
  "stage-tease": {
    caption: "三心二意 · 两人刚朝目标迈步就被反复改道折返",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 1, y: 1 } },
        { type: "flag", id: "fb", map: "m", position: { x: 5, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, W, N, S, E, W],
  },

  "total-silence": {
    caption: "绝对寂静 · 把箱子一路推到最左端归零格，三灯逐格熄灭",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 5, y: 2 } },
        { type: "box", id: "b", map: "m", position: { x: 4, y: 2 } },
        { type: "plate", id: "pl1", map: "m", position: { x: 3, y: 2 } },
        { type: "plate", id: "pl2", map: "m", position: { x: 4, y: 2 } },
        { type: "plate", id: "pl3", map: "m", position: { x: 5, y: 2 } },
        {
          type: "lamp",
          id: "l1",
          map: "m",
          position: { x: 2, y: 1 },
          signals: ["pl1", "pl2", "pl3"],
          signalMode: "any",
        },
        {
          type: "lamp",
          id: "l2",
          map: "m",
          position: { x: 3, y: 1 },
          signals: ["pl2", "pl3"],
          signalMode: "any",
        },
        { type: "lamp", id: "l3", map: "m", position: { x: 4, y: 1 }, signals: ["pl3"] },
      ],
      conditions: [{ type: "lamps", off: ["l1", "l2", "l3"] }],
    },
    moves: [W, W, W],
  },

  "key-rebel": {
    caption: "键位叛徒 · 旋转镜像角色按同一指令走出与众不同的顺手轨迹",
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "W..W..W", "W.....W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 1 } },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 1, y: 1 },
          orientation: { rotation: 1, mirrored: true },
        },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 3 } },
        { type: "flag", id: "fb", map: "m", position: { x: 3, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, S, S],
  },

  "idle-watcher": {
    caption: "摸鱼观察员 · 闲置片刻后两人各自随机挑处空地，迈着不同步频各逛各的",
    data: {
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWWWW",
            "W.......W",
            "W...W...W",
            "W.......W",
            "W.W.....W",
            "W.......W",
            "WWWWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 6, y: 4 } },
      ],
      conditions: [],
    },
    moves: [],
    actions: [{ type: "wander", durationMs: 12000 }],
  },

  // ── 二、物理与失误整活（5–11）─────────────────────────────────────────
  "wall-stubborn": {
    caption: "头铁到底 · 对着墙面连挤四下，最后才不甘心地侧移绕开",
    data: {
      maps: [{ id: "m", tiles: ["WWWWW", "W...W", "W..WW", "W...W", "WWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 3, y: 3 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [E, E, E, E, S, E],
  },

  "head-on-clash": {
    caption: "狭路相逢 · 两角色相向冲入同一空格，触发落点冲突红叉",
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.WWW.W", "W.....W", "W.WWW.W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 5, y: 2 },
          orientation: { mirrored: true },
        },
      ],
      conditions: [],
    },
    moves: [E, E, E, W],
  },

  "back-and-forth": {
    caption: "左右横跳 · 单角色在相邻两格间来回踩点蹦迪",
    data: {
      maps: [{ id: "m", tiles: OPEN5 }],
      objects: [{ type: "player", id: "A", map: "m", position: { x: 2, y: 2 } }],
      conditions: [],
    },
    moves: [E, W, E, W, E, W],
  },

  "back-to-zero": {
    caption: "退回原点 · 走出去三步后又一格不差原路退回出生点",
    data: {
      maps: [{ id: "m", tiles: OPEN5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "flag", id: "fa", map: "m", position: { x: 1, y: 1 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [E, E, S, N, W, W],
  },

  "time-rewind": {
    caption: "时光倒流症 · 先走岔再折返改道，终于推箱压板点亮灯光",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 5, y: 2 } },
        { type: "lamp", id: "l", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
      ],
      conditions: [{ type: "lamps", on: ["l"], off: [] }],
    },
    moves: [E, E, W, S, E, E],
  },

  "last-second-undo": {
    caption: "临门反悔 · 踏上旗面达成瞬间立刻又反悔退回一步",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        { type: "flag", id: "fa", map: "m", position: { x: 4, y: 1 } },
        { type: "flag", id: "fb", map: "m", position: { x: 4, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, E, W],
  },

  "closer-look": {
    caption: "凑近瞧瞧 · 点开顶部缩略小卡放大端详盒内机关，切换另一张细看后缩回",
    thumbnails: true,
    data: {
      maps: [
        { id: "m", tiles: OPEN7x5 },
        { id: "t", tiles: ["WWWWW", "W...W", "WW.WW", "W...W", "WWWWW"] },
        { id: "n", tiles: OPEN7x5 },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "parabox", id: "p", map: "m", position: { x: 4, y: 1 }, target: "t" },
        { type: "parabox", id: "p2", map: "m", position: { x: 4, y: 3 }, target: "n" },
        { type: "box", id: "innerBox", map: "t", position: { x: 2, y: 1 } },
        { type: "plate", id: "tPlate", map: "t", position: { x: 3, y: 1 } },
        { type: "lamp", id: "tLamp", map: "t", position: { x: 2, y: 3 }, signals: ["tPlate"] },
        { type: "switch", id: "nSw", map: "n", position: { x: 2, y: 2 }, active: true },
        { type: "lamp", id: "nLamp", map: "n", position: { x: 3, y: 1 }, signals: ["nSw"] },
      ],
      conditions: [],
    },
    moves: [],
    actions: [
      { type: "thumbOpen", mapId: "t" },
      { type: "thumbOpen", mapId: "n" },
      { type: "thumbClose" },
    ],
  },

  // ── 三、机关与规则奇观（12–15）────────────────────────────────────────
  "self-cut": {
    caption: "痛下杀手 · 角色走进敞开的门格，同伴松开踏板一刃切掉",
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.WW..W", "W.....W", "W..W..W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "plate", id: "pl", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["pl"] },
      ],
      conditions: [{ type: "entity-cut", player: "B" }],
    },
    moves: [E, E, S],
  },

  "whole-room-cut": {
    caption: "连窝端了 · 同伴尚在悖论盒内图，外部关门直接连房带人收走",
    data: {
      maps: [
        { id: "m", tiles: OPEN7x5 },
        { id: "t", tiles: OPEN5 },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "holder", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 2 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 2 }, target: "t" },
        { type: "player", id: "B", map: "t", position: { x: 1, y: 2 } },
      ],
      conditions: [{ type: "map-cut", map: "t" }],
    },
    moves: [N, S, E, W],
  },

  "double-cut": {
    caption: "一门双响 · 一板同控双门，松开踏板同时切掉两只箱子",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "box", id: "holder", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d1", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "box", id: "v1", map: "m", position: { x: 5, y: 1 } },
        { type: "door", id: "d2", map: "m", position: { x: 5, y: 3 }, signals: ["pl"] },
        { type: "box", id: "v2", map: "m", position: { x: 5, y: 3 } },
      ],
      conditions: [
        { type: "entity-cut", player: "v1" },
        { type: "entity-cut", player: "v2" },
      ],
    },
    moves: [S, E, E],
  },

  "triple-cut": {
    caption: "一刃三落 · 关门切掉悖论盒，一刃连带移除盒内两只箱子",
    data: {
      maps: [
        { id: "m", tiles: OPEN7x5 },
        { id: "t", tiles: OPEN5 },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "box", id: "holder", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 2 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 2 }, target: "t" },
        { type: "box", id: "b1", map: "t", position: { x: 1, y: 2 } },
        { type: "box", id: "b2", map: "t", position: { x: 3, y: 2 } },
      ],
      conditions: [
        { type: "entity-cut", player: "p" },
        { type: "entity-cut", player: "b1" },
        { type: "entity-cut", player: "b2" },
      ],
    },
    moves: [S, E, E],
  },
};
