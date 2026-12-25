import { Direction } from "../../core/direction";
import type { ChapterDemoSpec } from "../collectible-data";

const OPEN5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];
const OPEN7 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "W.....W", "W.....W", "WWWWWWW"];
const WIDE7X5 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"];
const { North: N, South: S, East: E, West: W } = Direction;

/** 第 5–7 章全部 19 张特殊事件收藏卡的专属微缩演示剧本。 */
export const SPECIAL_DEMOS_5_7: Readonly<Record<string, ChapterDemoSpec>> = {
  // ── 第 5 章 · 传送门（4 套）────────────────────────────────────────────
  "5-1.json": {
    caption: "光缝穿壁 · 从东墙光缝踏入，西墙根下现身",
    data: {
      maps: [{ id: "m", tiles: WIDE7X5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 4, y: 2 } },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 6, y: 2 }, direction: "west" },
          b: { mapId: "m", position: { x: 0, y: 2 }, direction: "east" },
        },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 2 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [E, E, E],
  },

  "5-4.json": {
    caption: "暗袋避风 · 三面环墙的暗袋，借光缝进出歇脚",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W.....W", "WWWWWWW", "WW...WW", "WWWWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 4, y: 1 } },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 6, y: 1 }, direction: "west" },
          b: { mapId: "m", position: { x: 1, y: 3 }, direction: "east" },
        },
      ],
      conditions: [],
    },
    moves: [E, E, E, W, W],
  },

  "5-c1.json": {
    caption: "九十度折向 · 穿门拐弯，角色自身朝向保持不变",
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 3, y: 0 }, direction: "south" },
          b: { mapId: "m", position: { x: 6, y: 3 }, direction: "west" },
        },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 1 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [N, N, N, N],
  },

  "5-c2.json": {
    caption: "绕刃穿光 · 借门旁光缝绕过即将闭合的门格",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W..W..W", "W.....W", "W..W..W", "WWWWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 1, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["pl"] },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 3, y: 1 }, direction: "west" },
          b: { mapId: "m", position: { x: 3, y: 1 }, direction: "east" },
        },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [N, E, E, S, E],
  },

  // ── 第 6 章 · 悖论空间（7 套）──────────────────────────────────────────
  "6-1.json": {
    caption: "推抵入盒 · 先推动悖论盒抵墙，再步入盒内空间",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: ["WW.WW", "W...W", ".....", "W...W", "WW.WW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        { type: "parabox", id: "p", map: "m", position: { x: 4, y: 2 }, target: "t" },
        { type: "flag", id: "fa", map: "t", position: { x: 2, y: 2 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [E, E, E, E],
  },

  "6-4.json": {
    caption: "窗里照面 · 盒内外角色同步行动，隔窗实时相望",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: OPEN5 },
      ],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "t", position: { x: 1, y: 2 } },
      ],
      conditions: [],
    },
    moves: [E, E, W, N],
  },

  "6-c1.json": {
    caption: "出顶踩板 · 从盒顶窄口钻出踩外踏板，跨图开盒内门",
    data: {
      maps: [
        { id: "m", tiles: ["WWWWW", "WW.WW", "WW.WW", "WWWWW", "WWWWW"] },
        { id: "t", tiles: ["WW.WW", "W...W", "WWWWW", "W...W", "WWWWW"] },
      ],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "A", map: "t", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "t", position: { x: 1, y: 3 } },
        { type: "door", id: "d", map: "t", position: { x: 2, y: 3 }, signals: ["pl"] },
        { type: "flag", id: "fb", map: "t", position: { x: 3, y: 3 } },
      ],
      conditions: [{ type: "match", player: "B", flag: "fb" }],
    },
    moves: [N, N, E, E],
  },

  "6-c2.json": {
    caption: "豁口迈出 · 移开父箱解除封边，从内图边界走出大房",
    data: {
      maps: [
        { id: "m", tiles: ["WWWWWWW", "W.....W", "W.W...W", "W.....W", "WWWWWWW"] },
        { id: "t", tiles: ["WWWWW", "W...W", "....W", "....W", "WWWWW"] },
      ],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 3, y: 2 }, target: "t" },
        { type: "player", id: "B", map: "m", position: { x: 3, y: 1 } },
        { type: "player", id: "A", map: "t", position: { x: 1, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 3 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [S, W, W],
  },

  "6-c3.json": {
    caption: "中心落点 · 从不同侧进入悖论盒，均落内图相对边中心",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: ["WW.WW", "W...W", ".....", "W...W", "WW.WW"] },
      ],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 3, y: 3 }, target: "t" },
        { type: "player", id: "A", map: "m", position: { x: 1, y: 3 } },
        { type: "player", id: "B", map: "m", position: { x: 3, y: 1 } },
        { type: "flag", id: "fa", map: "t", position: { x: 0, y: 2 } },
        { type: "flag", id: "fb", map: "t", position: { x: 2, y: 0 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, S, S],
  },

  "6-c4.json": {
    caption: "多图平铺 · 多张地图并排展开，同步观测各房信号联动",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "t1", tiles: OPEN5 },
        { id: "t2", tiles: OPEN5 },
      ],
      objects: [
        { type: "parabox", id: "p1", map: "m", position: { x: 1, y: 2 }, target: "t1" },
        { type: "parabox", id: "p2", map: "m", position: { x: 3, y: 2 }, target: "t2" },
        { type: "player", id: "A", map: "t1", position: { x: 1, y: 2 } },
        { type: "plate", id: "pl", map: "t1", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "t2", position: { x: 1, y: 1 } },
        { type: "lamp", id: "l", map: "t2", position: { x: 2, y: 3 }, signals: ["pl"] },
      ],
      conditions: [{ type: "lamps", on: ["l"], off: [] }],
    },
    moves: [E, E, W],
  },

  "6-c5.json": {
    caption: "克隆共享 · 父箱与克隆体同指一室，角色接连步入",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "t", tiles: ["WW.WW", "W...W", ".....", "W...W", "WW.WW"] },
      ],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 3, y: 1 }, target: "t" },
        { type: "clone", id: "c", of: "p", map: "m", position: { x: 3, y: 3 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
      ],
      conditions: [],
    },
    moves: [E, E, E],
  },

  // ── 第 7 章 · 连锁坍缩（8 套）──────────────────────────────────────────
  "7-1.json": {
    caption: "出房切图 · 角色先退出小图，再关门切掉父箱收起空房",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: ["WWWWW", "W...W", "....W", "W...W", "WWWWW"] },
      ],
      objects: [
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "holder", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 2 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 2 }, target: "t" },
        { type: "player", id: "A", map: "t", position: { x: 1, y: 2 } },
        { type: "box", id: "inner", map: "t", position: { x: 3, y: 2 } },
      ],
      conditions: [{ type: "map-cut", map: "t" }],
    },
    moves: [W, W, W, W, S],
  },

  "7-3.json": {
    caption: "自指嵌套 · 悖论盒指向自身地图，角色照常进出自指窗",
    data: {
      maps: [
        { id: "m", tiles: ["WW.WW", "W...W", "....W", "W...W", "WW.WW"] },
      ],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 3, y: 2 }, target: "m" },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
      ],
      conditions: [],
    },
    moves: [E, E, W, W],
  },

  "7-c1.json": {
    caption: "一板双门 · 松开踏板，同步切掉普通箱与悖论盒",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: OPEN5 },
      ],
      objects: [
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d1", map: "m", position: { x: 4, y: 1 }, signals: ["pl"] },
        { type: "box", id: "bx", map: "m", position: { x: 4, y: 1 } },
        { type: "door", id: "d2", map: "m", position: { x: 4, y: 3 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 4, y: 3 }, target: "t" },
        { type: "box", id: "inner", map: "t", position: { x: 2, y: 2 } },
      ],
      conditions: [
        { type: "entity-cut", player: "bx" },
        { type: "map-cut", map: "t" },
      ],
    },
    moves: [W, S],
  },

  "7-c2.json": {
    caption: "克隆退化 · 切掉父箱后克隆体退化为普通箱，推上踏板",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: OPEN5 },
      ],
      objects: [
        { type: "plate", id: "pl1", map: "m", position: { x: 1, y: 2 } },
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 1 }, signals: ["pl1"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 1 }, target: "t" },
        { type: "clone", id: "c", of: "p", map: "m", position: { x: 3, y: 2 } },
        { type: "plate", id: "pl2", map: "m", position: { x: 4, y: 2 } },
        { type: "lamp", id: "l", map: "m", position: { x: 5, y: 3 }, signals: ["pl2"] },
      ],
      conditions: [
        { type: "map-cut", map: "t" },
        { type: "lamps", on: ["l"], off: [] },
      ],
    },
    moves: [E, E, S],
  },

  "7-c3.json": {
    caption: "搬运出口 · 推动父箱挪移出口，盒内角色随后走出落旗",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: ["WWWWW", "WW.WW", "WW.WW", "WW.WW", "WW.WW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
        { type: "player", id: "B", map: "t", position: { x: 2, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 4, y: 3 } },
      ],
      conditions: [{ type: "match", player: "B", flag: "fb" }],
    },
    moves: [E, E, S, S, S],
  },

  "7-c4.json": {
    caption: "切图熄灯 · 切掉含踏板的小图，主屋双灯瞬间全灭",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: OPEN5 },
      ],
      objects: [
        { type: "plate", id: "pl_in", map: "t", position: { x: 2, y: 2 } },
        { type: "box", id: "b_in", map: "t", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl_out", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 4, y: 2 }, signals: ["pl_out"] },
        { type: "parabox", id: "p", map: "m", position: { x: 4, y: 2 }, target: "t" },
        { type: "lamp", id: "l1", map: "m", position: { x: 5, y: 1 }, signals: ["pl_in"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 5, y: 3 }, signals: ["pl_in"] },
      ],
      conditions: [{ type: "lamps", on: [], off: ["l1", "l2"] }],
    },
    moves: [W, S],
  },

  "7-c5.json": {
    caption: "退屋双切 · 退回主屋关门切图切箱，稳落目标点",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: ["WWWWW", "W...W", "....W", "W...W", "WWWWW"] },
      ],
      objects: [
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "box", id: "holder", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d1", map: "m", position: { x: 5, y: 2 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 2 }, target: "t" },
        { type: "door", id: "d2", map: "m", position: { x: 5, y: 3 }, signals: ["pl"] },
        { type: "box", id: "extra", map: "m", position: { x: 5, y: 3 } },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 3 } },
        { type: "player", id: "A", map: "t", position: { x: 0, y: 2 } },
        { type: "box", id: "inner", map: "t", position: { x: 3, y: 2 } },
      ],
      conditions: [
        { type: "map-cut", map: "t" },
        { type: "entity-cut", player: "extra" },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [W, W, W, S],
  },

  "7-c6.json": {
    caption: "先后两切 · 先拨盒内开关切外箱，再退屋切掉小图",
    data: {
      maps: [
        { id: "m", tiles: WIDE7X5 },
        { id: "t", tiles: ["WWWWW", "W...W", "....W", "W...W", "WWWWW"] },
      ],
      objects: [
        { type: "switch", id: "sw", map: "t", position: { x: 2, y: 2 }, active: true },
        { type: "player", id: "A", map: "t", position: { x: 1, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 1 } },
        { type: "box", id: "holder", map: "m", position: { x: 2, y: 1 } },
        { type: "door", id: "d_p", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 1 }, target: "t" },
        { type: "door", id: "d_bx", map: "m", position: { x: 5, y: 3 }, signals: ["sw"] },
        { type: "box", id: "bx", map: "m", position: { x: 5, y: 3 } },
      ],
      conditions: [
        { type: "entity-cut", player: "bx" },
        { type: "map-cut", map: "t" },
      ],
    },
    moves: [E, W, W, W, W, S],
  },
};
