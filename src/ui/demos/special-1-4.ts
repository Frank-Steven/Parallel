import { Direction } from "../../core/direction";
import type { ChapterDemoSpec } from "../collectible-data";

const { North: N, South: S, East: E, West: W } = Direction;

const OPEN5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];
const OPEN7x5 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"];
const SPLIT7x5 = ["WWWWWWW", "W..W..W", "W.....W", "W..W..W", "WWWWWWW"];

/** 第 1–4 章特殊事件专属微缩剧本（18 套，按关卡文件名索引）。 */
export const SPECIAL_DEMOS_1_4: Readonly<Record<string, ChapterDemoSpec>> = {
  // ── 第 1 章 ──────────────────────────────────────────────────────────
  "1-1.json": {
    caption: "初次同行 · 两道身影隔格相望，同步朝东试探",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, W, E],
  },

  "1-4.json": {
    caption: "借箱卡位 · 推箱抵墙对齐步距，穿过目标圆环",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        { type: "flag", id: "fa", map: "m", position: { x: 4, y: 1 } },
        { type: "flag", id: "fb", map: "m", position: { x: 4, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, E],
  },

  // ── 第 2 章 ──────────────────────────────────────────────────────────
  "2-1.json": {
    caption: "镜像相向 · 同按一方向，两人相向贴近",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 2 }, orientation: { mirrored: true } },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 3, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, W, E],
  },

  "2-4.json": {
    caption: "借墙错拍 · 一人抵墙等待，另一人先过窄口",
    data: {
      maps: [{ id: "m", tiles: SPLIT7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 4, y: 1 } },
        { type: "flag", id: "fb", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, S, E, E, N],
  },

  "2-c1.json": {
    caption: "窄巷让行 · 入口停拍，错身穿过一格夹道",
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.WWW.W", "W.....W", "W.WWW.W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 5, y: 2 }, orientation: { mirrored: true } },
        { type: "flag", id: "fa", map: "m", position: { x: 3, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 1, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, E, E, S, E, E],
  },

  "2-c2.json": {
    caption: "抵墙错时 · 镜像抵墙制造时差，中途停步挡风",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 3 }, orientation: { mirrored: true } },
        { type: "flag", id: "fa", map: "m", position: { x: 3, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 3, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [W, E, E, S, S],
  },

  "2-c3.json": {
    caption: "垂直接力 · 90° 旋转同伴绕背接手，推箱过垂巷",
    data: {
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "WWW..WW",
            "W...WWW",
            "WWW.WWW",
            "WWW.WWW",
            "WWW.WWW",
            "WWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 1 }, orientation: { rotation: 1 } },
        { type: "flag", id: "fb", map: "m", position: { x: 3, y: 5 } },
      ],
      conditions: [{ type: "match", player: "b", flag: "fb" }],
    },
    moves: [E, W, S, E, E, E],
  },

  "2-c4.json": {
    caption: "旋镜错拍 · 先旋后镜，借墙角错开十字路口双箱",
    data: {
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "WW..WWW",
            "WWW.WWW",
            "W.....W",
            "WWW.WWW",
            "WWW.WWW",
            "WWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 3 } },
        { type: "box", id: "ba", map: "m", position: { x: 2, y: 3 } },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 3, y: 1 },
          orientation: { rotation: 1, mirrored: true },
        },
        { type: "box", id: "bb", map: "m", position: { x: 3, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 3 } },
        { type: "flag", id: "fb", map: "m", position: { x: 3, y: 4 } },
      ],
      conditions: [
        { type: "match", player: "ba", flag: "fa" },
        { type: "match", player: "bb", flag: "fb" },
      ],
    },
    moves: [N, E, E, E, S, E, E],
  },

  // ── 第 3 章 ──────────────────────────────────────────────────────────
  "3-1.json": {
    caption: "隔墙按板 · 一人踩住踏板，另一人穿过敞开的门",
    data: {
      maps: [{ id: "m", tiles: SPLIT7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["pl"] },
        { type: "lamp", id: "l", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "flag", id: "fb", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [{ type: "match", player: "B", flag: "fb" }],
    },
    moves: [E, E, E, E],
  },

  "3-4.json": {
    caption: "擦肩合门 · 脚刚迈出格线，门叶在身后应声合拢",
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W..W..W", "W.....W", "W.W...W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["pl"] },
        { type: "flag", id: "fb", map: "m", position: { x: 4, y: 3 } },
      ],
      conditions: [{ type: "match", player: "B", flag: "fb" }],
    },
    moves: [E, E, S, E],
  },

  "3-c1.json": {
    caption: "隔墙双控 · 左右开关依次拨亮，与门凑齐信号开启",
    data: {
      maps: [{ id: "m", tiles: SPLIT7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 5, y: 2 } },
        { type: "switch", id: "sw1", map: "m", position: { x: 1, y: 1 } },
        { type: "switch", id: "sw2", map: "m", position: { x: 5, y: 3 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 3, y: 2 },
          signals: ["sw1", "sw2"],
          signalMode: "all",
        },
      ],
      conditions: [],
    },
    moves: [N, S, S, N, E, E],
  },

  "3-c2.json": {
    caption: "轮流照亮 · 推箱离板灭旧灯，压新板点亮角灯",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl1", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl2", map: "m", position: { x: 5, y: 2 } },
        { type: "lamp", id: "l1", map: "m", position: { x: 2, y: 1 }, signals: ["pl1"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 5, y: 3 }, signals: ["pl2"] },
      ],
      conditions: [{ type: "lamps", on: ["l2"], off: ["l1"] }],
    },
    moves: [E, E, E],
  },

  "3-c3.json": {
    caption: "与或对照 · 钥匙锁存亮或灯，再压踏板开与门",
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W...W.W", "W.....W", "W...W.W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "key", id: "k", map: "m", position: { x: 2, y: 1 } },
        { type: "keyhole", id: "kh", map: "m", position: { x: 3, y: 1 }, key: "k" },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 3 } },
        {
          type: "lamp",
          id: "l",
          map: "m",
          position: { x: 5, y: 1 },
          signals: ["kh", "pl"],
          signalMode: "any",
        },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 4, y: 2 },
          signals: ["kh", "pl"],
          signalMode: "all",
        },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [{ type: "match", player: "A", flag: "fa" }],
    },
    moves: [E, S, E, E, E],
  },

  "3-c4.json": {
    caption: "逐一熄灯 · 关开关、移开箱子，全屋归于微蓝寂暗",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "switch", id: "sw1", map: "m", position: { x: 2, y: 1 }, active: true },
        { type: "plate", id: "pl1", map: "m", position: { x: 3, y: 2 } },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
        { type: "lamp", id: "l1", map: "m", position: { x: 1, y: 1 }, signals: ["sw1"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 5, y: 3 }, signals: ["pl1"] },
      ],
      conditions: [{ type: "lamps", off: ["l1", "l2"] }],
    },
    moves: [N, E, E],
  },

  // ── 第 4 章 ──────────────────────────────────────────────────────────
  "4-1.json": {
    caption: "扶门放行 · 踩板撑门让箱与同伴通过，随后松脚合门",
    data: {
      maps: [{ id: "m", tiles: SPLIT7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["pl"] },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [{ type: "match", player: "b", flag: "fb" }],
    },
    moves: [E, E, S],
  },

  "4-3.json": {
    caption: "试探关门 · 推箱入缝再关开关，门合切开箱体",
    data: {
      maps: [{ id: "m", tiles: SPLIT7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "switch", id: "sw", map: "m", position: { x: 1, y: 1 }, active: true },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["sw"] },
      ],
      conditions: [{ type: "entity-cut", player: "b" }],
    },
    moves: [E, W, N],
  },

  "4-c1.json": {
    caption: "切箱通途 · 关门切掉挡路旧箱，再开门直抵尽头",
    data: {
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.WWWWW", "W.....W", "W.WWWWW", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "switch", id: "sw", map: "m", position: { x: 1, y: 1 }, active: true },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["sw"] },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [
        { type: "entity-cut", player: "b" },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [N, N, E, E, E, E],
  },

  "4-c2.json": {
    caption: "归返原点 · 关门除箱再开门，绕行一圈回到起点",
    data: {
      maps: [{ id: "m", tiles: OPEN5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 1 } },
        { type: "switch", id: "sw", map: "m", position: { x: 2, y: 2 }, active: true },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["sw"] },
        { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
      ],
      conditions: [
        { type: "entity-cut", player: "b" },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [S, W, S, E, N, E],
  },
};
