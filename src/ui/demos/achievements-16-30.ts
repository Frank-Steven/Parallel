import { Direction } from "../../core/direction";
import type { ChapterDemoSpec } from "../collectible-data";

const OPEN5 = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];
const OPEN7x5 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"];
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
 * 成就章 16–30 专属微缩演示（15 套）：
 * 覆盖机关奇观后半段（16–20）与技巧、毅力及终局里程碑（21–30）。
 */
export const ACHIEVEMENT_DEMOS_16_30: Readonly<Record<string, ChapterDemoSpec>> = {
  // 16. 门缝求生：角色踏入开着的门格，迈出瞬间同伴松开踏板，门在身后立刻合拢
  "door-escape": {
    caption: "门缝求生 · 刚迈出开着的门格，同伴松开踏板，门叶同拍合拢",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W.WW..W", "W...W.W", "W.....W", "WWWWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 1 } },
        { type: "plate", id: "pl", map: "m", position: { x: 1, y: 1 } },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["pl"] },
        { type: "lamp", id: "l", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "flag", id: "fa", map: "m", position: { x: 4, y: 3 } },
        { type: "flag", id: "fb", map: "m", position: { x: 2, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, S, E],
  },

  // 17. 空间晕车：角色连续 4+ 步每步都穿过传送门在四间小格间回环穿梭
  "portal-dizzy": {
    caption: "空间晕车 · 连贯五步穿门绕环，一步不停地在四道光缝间打转",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWW", "W.W.W", "WWWWW", "W.W.W", "WWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "portal",
          id: "p1",
          a: { mapId: "m", position: { x: 2, y: 1 }, direction: "west" },
          b: { mapId: "m", position: { x: 3, y: 0 }, direction: "south" },
        },
        {
          type: "portal",
          id: "p2",
          a: { mapId: "m", position: { x: 3, y: 2 }, direction: "north" },
          b: { mapId: "m", position: { x: 4, y: 3 }, direction: "west" },
        },
        {
          type: "portal",
          id: "p3",
          a: { mapId: "m", position: { x: 2, y: 3 }, direction: "east" },
          b: { mapId: "m", position: { x: 1, y: 4 }, direction: "north" },
        },
        {
          type: "portal",
          id: "p4",
          a: { mapId: "m", position: { x: 1, y: 2 }, direction: "south" },
          b: { mapId: "m", position: { x: 0, y: 1 }, direction: "east" },
        },
      ],
      conditions: [],
    },
    moves: [E, S, W, N, E],
  },

  // 18. 开关蹦迪：双角色左右反复挤压三枚开关，六盏彩灯交替闪烁蹦迪
  "switch-disco": {
    caption: "开关蹦迪 · 左右反复挤压开关，六盏灯光踩着拍子交替闪耀",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 2 } },
        { type: "switch", id: "s1", map: "m", position: { x: 1, y: 2 }, active: false },
        { type: "switch", id: "s2", map: "m", position: { x: 3, y: 2 }, active: true },
        { type: "switch", id: "s3", map: "m", position: { x: 5, y: 2 }, active: false },
        { type: "lamp", id: "l1", map: "m", position: { x: 1, y: 1 }, signals: ["s1"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 3, y: 1 }, signals: ["s2"] },
        { type: "lamp", id: "l3", map: "m", position: { x: 5, y: 1 }, signals: ["s3"] },
        { type: "lamp", id: "l4", map: "m", position: { x: 1, y: 3 }, signals: ["s1"] },
        { type: "lamp", id: "l5", map: "m", position: { x: 3, y: 3 }, signals: ["s2"] },
        { type: "lamp", id: "l6", map: "m", position: { x: 5, y: 3 }, signals: ["s3"] },
      ],
      conditions: [],
    },
    moves: [W, E, W, E, W, E],
  },

  // 19. 电子仓鼠：把箱子推上闭合传送带环进入无限循环，角色站环外干瞪眼
  "hamster-wheel": {
    caption: "电子仓鼠 · 箱子被推上闭合轨道不停打转，角色站环外干瞪眼",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W.....W", "W...W.W", "W.....W", "WWWWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 2 } },
        { type: "flag", id: "fa", map: "m", position: { x: 1, y: 3 } },
        { type: "conveyor", id: "c1", map: "m", position: { x: 3, y: 1 }, entrance: "south", exit: "east" },
        { type: "conveyor", id: "c2", map: "m", position: { x: 4, y: 1 }, entrance: "west", exit: "east" },
        { type: "conveyor", id: "c3", map: "m", position: { x: 5, y: 1 }, entrance: "west", exit: "south" },
        { type: "conveyor", id: "c4", map: "m", position: { x: 5, y: 2 }, entrance: "north", exit: "south" },
        { type: "conveyor", id: "c5", map: "m", position: { x: 5, y: 3 }, entrance: "north", exit: "west" },
        { type: "conveyor", id: "c6", map: "m", position: { x: 4, y: 3 }, entrance: "east", exit: "west" },
        { type: "conveyor", id: "c7", map: "m", position: { x: 3, y: 3 }, entrance: "east", exit: "north" },
        { type: "conveyor", id: "c8", map: "m", position: { x: 3, y: 2 }, entrance: "south", exit: "north" },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "loop" },
      ],
    },
    moves: [S, E],
  },

  // 20. 两极巡礼：A 向内坠入 ε 无穷小神谕，B 向外跨出 ∞ 无穷大神谕
  "both-oracles": {
    caption: "两极巡礼 · 一人向内坠入 ε 神谕，一人向外跨出 ∞ 神谕",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWW", "W...W", "W.W.W", "W.W.W", "W..WW"],
        },
      ],
      objects: [
        { type: "parabox", id: "p", map: "m", position: { x: 2, y: 4 }, target: "m" },
        { type: "clone", id: "pc", of: "p", map: "m", position: { x: 3, y: 1 } },
        { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 4 } },
      ],
      conditions: [
        { type: "enter-oracle", player: "A", source: "m", kind: "epsilon" },
        { type: "enter-oracle", player: "B", source: "m", kind: "infinity" },
      ],
    },
    moves: [S, N, N],
  },

  // 21. 无悔一步：行云流水 4 步推箱开路一次直达双旗
  "no-regret": {
    caption: "无悔一步 · 推箱压板开门，四步一气落定双旗",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W.WW..W", "W.....W", "W....WW", "WWWWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 3 } },
        { type: "box", id: "b", map: "m", position: { x: 2, y: 3 } },
        { type: "plate", id: "pl", map: "m", position: { x: 4, y: 3 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 4, y: 2 }, signals: ["pl"] },
        { type: "lamp", id: "l", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "flag", id: "fa", map: "m", position: { x: 3, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 4, y: 1 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
      ],
    },
    moves: [E, E, E, N],
  },

  // 22. 一气呵成：依次点亮 3 盏递增音阶灯并落位旗帜
  "three-streak": {
    caption: "一气呵成 · 步步轻拨开关，依次点亮三盏递增音阶灯并落旗",
    data: {
      maps: [{ id: "m", tiles: OPEN5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "switch", id: "s1", map: "m", position: { x: 1, y: 3 }, active: false },
        { type: "switch", id: "s2", map: "m", position: { x: 2, y: 3 }, active: false },
        { type: "switch", id: "s3", map: "m", position: { x: 3, y: 3 }, active: false },
        { type: "lamp", id: "l1", map: "m", position: { x: 1, y: 1 }, signals: ["s1"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 2, y: 1 }, signals: ["s2"] },
        { type: "lamp", id: "l3", map: "m", position: { x: 3, y: 1 }, signals: ["s3"] },
        { type: "flag", id: "fa", map: "m", position: { x: 3, y: 2 } },
      ],
      conditions: [
        { type: "lamps", on: ["l1", "l2", "l3"], off: [] },
        { type: "match", player: "A", flag: "fa" },
      ],
    },
    moves: [S, E, S, E, S],
  },

  // 23. 一步不差：悖论盒 + 镜像精准 4 步零废步通关
  "optimal-clear": {
    caption: "一步不差 · 悖论盒与镜像协同四步零废步，内外同时落旗",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W.....W", "W..W..W", "W.....W", "WWWWWWW"],
        },
        {
          id: "t",
          tiles: ["WWWWW", "W...W", "....W", "W...W", "WWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 4, y: 2 } },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 2 }, target: "t" },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 3 }, orientation: { mirrored: true } },
        { type: "box", id: "bx", map: "t", position: { x: 1, y: 2 } },
        { type: "plate", id: "pl", map: "t", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 2, y: 2 }, signals: ["pl"] },
        { type: "lamp", id: "l", map: "m", position: { x: 1, y: 1 }, signals: ["pl"] },
        { type: "flag", id: "fa", map: "t", position: { x: 2, y: 1 } },
        { type: "flag", id: "fb", map: "m", position: { x: 1, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
        { type: "lamps", on: ["l"], off: [] },
      ],
    },
    moves: [E, E, N, E],
  },

  // 24. 破晓阁楼：微缩阁楼一次穿过光缝、落位双旗点亮星灯
  "attic-flawless": {
    caption: "破晓阁楼 · 结伴穿过光缝登上阁楼，落位双旗点亮三盏星灯",
    data: {
      maps: [
        { id: "m", tiles: OPEN5 },
        { id: "attic", tiles: OPEN5 },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 2 } },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 2, y: 0 }, direction: "south" },
          b: { mapId: "attic", position: { x: 2, y: 4 }, direction: "north" },
        },
        { type: "plate", id: "pa", map: "attic", position: { x: 3, y: 1 } },
        { type: "plate", id: "pb", map: "attic", position: { x: 3, y: 2 } },
        { type: "flag", id: "fa", map: "attic", position: { x: 3, y: 1 } },
        { type: "flag", id: "fb", map: "attic", position: { x: 3, y: 2 } },
        { type: "lamp", id: "l1", map: "attic", position: { x: 1, y: 1 }, signals: ["pa"] },
        { type: "lamp", id: "l2", map: "attic", position: { x: 1, y: 2 }, signals: ["pb"] },
        {
          type: "lamp",
          id: "l3",
          map: "attic",
          position: { x: 1, y: 3 },
          signals: ["pa", "pb"],
          signalMode: "all",
        },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
        { type: "lamps", on: ["l1", "l2", "l3"], off: [] },
      ],
    },
    moves: [N, N, N, E],
  },

  // 25. 十章无瑕：双角色齐步推钥匙入锁、开门亮灯完美落旗
  "ten-chapters-flawless": {
    caption: "十章无瑕 · 推钥匙入锁开门亮灯，双角色齐步完美落旗",
    data: {
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W.....W",
            "W..W..W",
            "W.....W",
            "W..W..W",
            "W.....W",
            "WWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "key", id: "k", map: "m", position: { x: 2, y: 1 } },
        { type: "keyhole", id: "kh", map: "m", position: { x: 3, y: 1 }, key: "k" },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        { type: "door", id: "d1", map: "m", position: { x: 4, y: 3 }, signals: ["kh"] },
        { type: "door", id: "d2", map: "m", position: { x: 4, y: 5 }, signals: ["kh"] },
        { type: "lamp", id: "l1", map: "m", position: { x: 5, y: 1 }, signals: ["kh"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 5, y: 4 }, signals: ["kh"] },
        { type: "flag", id: "fa", map: "m", position: { x: 5, y: 3 } },
        { type: "flag", id: "fb", map: "m", position: { x: 5, y: 5 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
        { type: "lamps", on: ["l1", "l2"], off: [] },
      ],
    },
    moves: [E, S, S, E, E, E],
  },

  // 26. 千步之遥：角色在环形回廊里勤恳绕圈，点亮路标灯最终落旗
  "thousand-steps": {
    caption: "千步之遥 · 沿着环形回廊勤恳绕圈，踏亮路标终抵旗帜",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWW", "W...W", "W.W.W", "W...W", "WWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "plate", id: "p1", map: "m", position: { x: 3, y: 1 } },
        { type: "plate", id: "p2", map: "m", position: { x: 3, y: 3 } },
        { type: "plate", id: "p3", map: "m", position: { x: 1, y: 2 } },
        { type: "lamp", id: "l1", map: "m", position: { x: 2, y: 1 }, signals: ["p1"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 3, y: 2 }, signals: ["p2"] },
        { type: "lamp", id: "l3", map: "m", position: { x: 2, y: 3 }, signals: ["p3"] },
        { type: "flag", id: "fa", map: "m", position: { x: 1, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "lamps", on: ["l3"], off: [] },
      ],
    },
    moves: [E, E, S, S, W, W, N],
  },

  // 27. 终末之诗：两人从两侧并肩走向中央双旗，同时踩亮双灯
  "end-poem": {
    caption: "终末之诗 · 并肩落位中央双旗，双灯同拍齐亮",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 5, y: 1 }, orientation: { mirrored: true } },
        { type: "plate", id: "pa", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pb", map: "m", position: { x: 4, y: 2 } },
        { type: "lamp", id: "la", map: "m", position: { x: 2, y: 3 }, signals: ["pa"] },
        { type: "lamp", id: "lb", map: "m", position: { x: 4, y: 3 }, signals: ["pb"] },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 4, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
        { type: "lamps", on: ["la", "lb"], off: [] },
      ],
    },
    moves: [E, S],
  },

  // 28. 一字不落：两人隔着柔和灯带缓缓相向并肩停住
  "read-every-word": {
    caption: "一字不落 · 隔着柔和灯带缓缓相向，于中央相对停步",
    data: {
      maps: [{ id: "m", tiles: OPEN7 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 5, y: 5 }, orientation: { rotation: 2 } },
        { type: "switch", id: "sw", map: "m", position: { x: 1, y: 3 }, active: true },
        { type: "lamp", id: "l1", map: "m", position: { x: 2, y: 3 }, signals: ["sw"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 3, y: 3 }, signals: ["sw"] },
        { type: "lamp", id: "l3", map: "m", position: { x: 4, y: 3 }, signals: ["sw"] },
        { type: "flag", id: "fa", map: "m", position: { x: 3, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 3, y: 4 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
        { type: "lamps", on: ["l1", "l2", "l3"], off: [] },
      ],
    },
    moves: [E, S, E],
  },

  // 29. 全图制霸：四盏彩灯全亮、双旗落定圆满收官
  "all-levels-cleared": {
    caption: "全图制霸 · 轻拨双开关、共踏双踏板，四盏彩灯全亮落旗收官",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 5, y: 2 }, orientation: { mirrored: true } },
        { type: "switch", id: "s1", map: "m", position: { x: 1, y: 1 }, active: false },
        { type: "switch", id: "s2", map: "m", position: { x: 5, y: 1 }, active: false },
        { type: "plate", id: "pa", map: "m", position: { x: 2, y: 3 } },
        { type: "plate", id: "pb", map: "m", position: { x: 4, y: 3 } },
        { type: "lamp", id: "l1", map: "m", position: { x: 2, y: 1 }, signals: ["s1"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 4, y: 1 }, signals: ["s2"] },
        { type: "lamp", id: "l3", map: "m", position: { x: 1, y: 3 }, signals: ["pa"] },
        { type: "lamp", id: "l4", map: "m", position: { x: 5, y: 3 }, signals: ["pb"] },
        { type: "flag", id: "fa", map: "m", position: { x: 2, y: 3 } },
        { type: "flag", id: "fb", map: "m", position: { x: 4, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
        { type: "lamps", on: ["l1", "l2", "l3", "l4"], off: [] },
      ],
    },
    moves: [N, E, S],
  },

  // 30. 藏册圆满：钥匙入锁、门开、双灯齐亮、双角色站定圆满收尾
  "full-collection": {
    caption: "藏册圆满 · 钥匙入锁、中门大开、双灯齐亮，两人并立圆满收尾",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W..W..W", "W.....W", "W..W..W", "WWWWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 1 } },
        { type: "key", id: "k", map: "m", position: { x: 1, y: 2 } },
        { type: "keyhole", id: "kh", map: "m", position: { x: 1, y: 3 }, key: "k" },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 2 }, signals: ["kh"] },
        { type: "lamp", id: "l1", map: "m", position: { x: 5, y: 1 }, signals: ["kh"] },
        { type: "lamp", id: "l2", map: "m", position: { x: 5, y: 3 }, signals: ["kh"] },
        { type: "flag", id: "fa", map: "m", position: { x: 4, y: 2 } },
        { type: "flag", id: "fb", map: "m", position: { x: 5, y: 2 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "fa" },
        { type: "match", player: "B", flag: "fb" },
        { type: "lamps", on: ["l1", "l2"], off: [] },
      ],
    },
    moves: [S, E, E, E],
  },

  // 31. 无根之页：B 先进入 t 的 ε 神谕空间，随后 A 离开踏板切掉装有 t 的父箱，B 仍在神谕空间中安然存活
  "orphan-oracle": {
    caption: "无根之页 · 来源房间被关门切掉，神谕空页中的角色安然独存",
    data: {
      maps: [
        {
          id: "m",
          tiles: ["WWWWWWW", "W..W..W", "W..W..W", "W.....W", "WWWWWWW"],
        },
        {
          id: "t",
          tiles: ["WWWWW", "....W", ".W..W", "....W", "WWWWW"],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 2 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 2 }, target: "t" },
        { type: "clone", id: "q", of: "p", map: "t", position: { x: 0, y: 2 } },
        { type: "clone", id: "qc", of: "p", map: "t", position: { x: 3, y: 3 } },
        { type: "player", id: "B", map: "t", position: { x: 2, y: 3 } },
      ],
      conditions: [
        { type: "map-cut", map: "t" },
        { type: "enter-oracle", player: "B", source: "t", kind: "epsilon" },
      ],
    },
    moves: [E, S, S],
  },

  // 32. 以静制动：两条传送带争夺同一空位僵持，A 从侧面推箱抵消其横向动量，放另一条传送带上的 B 先行脱困
  "conveyor-brake": {
    caption: "以静制动 · 侧面抵消箱子的传送带动量，放另一条轨道先出僵局",
    data: {
      maps: [{ id: "m", tiles: OPEN7x5 }],
      objects: [
        { type: "conveyor", id: "cL", map: "m", position: { x: 1, y: 2 }, entrance: "north", exit: "east" },
        { type: "conveyor", id: "cT", map: "m", position: { x: 3, y: 1 }, entrance: "north", exit: "south" },
        { type: "box", id: "X", map: "m", position: { x: 1, y: 2 } },
        { type: "box", id: "M", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 3, y: 1 } },
        { type: "player", id: "A", map: "m", position: { x: 1, y: 3 } },
      ],
      conditions: [],
    },
    moves: [E, N],
  },
};
