import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  assignBoxColors,
  assignParaboxSeriesColors,
  BOX_COLOR,
  MAP_TINTS,
  PLAYER_COLORS,
  paraboxSeriesColor,
} from "./theme";

/**
 * 箱子配色契约：被 match / entity-cut / enter-oracle 引用的 box-like 实体
 * （普通箱 / parabox / clone）各占一个身份色，与玩家色及其它唯一箱色互不
 * 撞色；未被引用的 box-like 实体一律保持 BOX_COLOR 中性色。
 */

const LEVELS_DIR = join(import.meta.dirname, "../../levels");
const BOX_LIKE_TYPES = new Set(["box", "parabox", "clone"]);
/** 需要给被引用实体分配身份色的条件类型 */
const IDENTITY_CONDITIONS = new Set(["match", "entity-cut", "enter-oracle"]);

interface LevelFile {
  objects: { type: string; id: string; cut?: boolean }[];
  conditions: { type: string; player?: string }[];
}

/** 条件引用的实体 id（LevelPage.onSwapIn 的引用集合；其中可能含角色而非箱子）。 */
function referencedIds(level: LevelFile): Set<string> {
  const referenced = new Set<string>();
  for (const condition of level.conditions) {
    if (IDENTITY_CONDITIONS.has(condition.type) && condition.player !== undefined) {
      referenced.add(condition.player);
    }
  }
  return referenced;
}

/** 玩家占用的身份色（与 assignBoxColors 内部 used 的初值一致）。 */
function playerColors(playerCount: number): Set<number> {
  const used = new Set<number>();
  for (let i = 0; i < playerCount; i++) used.add(PLAYER_COLORS[i % PLAYER_COLORS.length]);
  return used;
}

/**
 * 断言配色契约：box-like 全部有颜色；被引用的各占一个互不相同、且不与
 * 玩家色或中性色相同的身份色；未被引用的全部为 BOX_COLOR。
 */
function expectColorContract(
  label: string,
  playerCount: number,
  boxIds: readonly string[],
  referenced: ReadonlySet<string>,
): void {
  const colors = assignBoxColors(playerCount, boxIds, referenced);
  const players = playerColors(playerCount);
  const identities = new Set<number>();
  for (const id of boxIds) {
    const color = colors.get(id)!;
    expect(color, `${label} 缺少 ${id} 的颜色`).toBeDefined();
    if (!referenced.has(id)) {
      expect(color, `${label} 无引用 ${id} 应为中性色`).toBe(BOX_COLOR);
      continue;
    }
    expect(color, `${label} 引用 ${id} 不应为中性色`).not.toBe(BOX_COLOR);
    expect(players.has(color), `${label} 引用 ${id} 撞玩家色`).toBe(false);
    expect(identities.has(color), `${label} 引用 ${id} 撞其它唯一箱色`).toBe(false);
    identities.add(color);
  }
}

describe("箱子身份配色", () => {
  it("唯一箱子与玩家、彼此不撞色", () => {
    const boxes = ["b0", "b1", "b2", "b3", "b4"];
    expectColorContract("5 唯一箱", 2, boxes, new Set(boxes));
    const colors = assignBoxColors(2, boxes, new Set(boxes));
    // 原色位保持：2 名玩家之后的色位依次取用
    expect(colors.get("b0")).toBe(PLAYER_COLORS[2]);
    expect(colors.get("b1")).toBe(PLAYER_COLORS[3]);
  });

  it("无引用箱子使用中性色", () => {
    const colors = assignBoxColors(2, ["s1_X", "spare"], new Set(["s1_X"]));
    expect(colors.get("s1_X")).not.toBe(BOX_COLOR);
    expect(colors.get("spare")).toBe(BOX_COLOR);
    expectColorContract("引用+备用箱", 2, ["s1_X", "spare"], new Set(["s1_X"]));
  });

  it("唯一箱子优先保持原色位", () => {
    // 2 玩家 + 5 箱子，唯一箱子是前两个：原色位不变
    const boxes = ["s1_X", "s1_Y", "b0", "b1", "b2"];
    const colors = assignBoxColors(2, boxes, new Set(["s1_X", "s1_Y"]));
    expect(colors.get("s1_X")).toBe(PLAYER_COLORS[2]);
    expect(colors.get("s1_Y")).toBe(PLAYER_COLORS[3]);
    expect(colors.get("b2")).toBe(BOX_COLOR);
    expectColorContract("唯一箱子优先原色位", 2, boxes, new Set(["s1_X", "s1_Y"]));
  });

  it("条件引用的 parabox/clone 占身份色，无引用的 O1 仍为中性色（7-5）", () => {
    const boxes = ["p", "c", "O1"];
    expectColorContract("7-5", 2, boxes, new Set(["p", "c"]));
    const colors = assignBoxColors(2, boxes, new Set(["p", "c"]));
    expect(colors.get("p")).toBe(PLAYER_COLORS[2]);
    expect(colors.get("c")).toBe(PLAYER_COLORS[3]);
    expect(colors.get("O1")).toBe(BOX_COLOR);
  });

  it("引用集合里的角色不影响箱子色位", () => {
    // LevelPage 会把 match 里的角色 A/B 一并放进引用集合，箱子配色应忽略它们
    expectColorContract("引用集合含角色", 2, ["p", "c", "O1"], new Set(["A", "B", "p", "c"]));
  });

  it("无引用箱与唯一箱交错时只给唯一箱上色", () => {
    const boxes = ["spare0", "u0", "spare1", "u1", "spare2"];
    expectColorContract("交错", 2, boxes, new Set(["u0", "u1"]));
  });

  it("色位绕回时退回未占用色，仍不撞色", () => {
    const boxes = Array.from({ length: 9 }, (_, i) => `b${i}`);
    expectColorContract("绕回", 2, boxes, new Set(boxes));
  });

  it("身份色用尽调色板后仍与玩家及彼此互斥", () => {
    const boxes = Array.from({ length: 20 }, (_, i) => `b${i}`);
    expectColorContract("调色板用尽", 2, boxes, new Set(boxes));
  });

  it("玩家数超过调色板时身份色仍不撞任何玩家色", () => {
    const boxes = ["p", "c", "q"];
    expectColorContract("12 玩家", 12, boxes, new Set(boxes));
  });

  it("全部关卡：引用箱互斥，未引用箱保持中性色", () => {
    const manifest = JSON.parse(
      readFileSync(join(LEVELS_DIR, "index.json"), "utf8"),
    ) as { chapters: { levels: string[] }[] };
    const files = manifest.chapters.flatMap((chapter) => chapter.levels);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const level = JSON.parse(readFileSync(join(LEVELS_DIR, file), "utf8")) as LevelFile;
      // 与开局状态一致：被 cut 的对象不进实体表，不参与配色
      const objects = level.objects.filter((object) => object.cut !== true);
      const playerCount = objects.filter((object) => object.type === "player").length;
      const boxIds = objects
        .filter((object) => BOX_LIKE_TYPES.has(object.type))
        .map((object) => object.id);
      expectColorContract(file, playerCount, boxIds, referencedIds(level));
    }
  });
});

function hueOf(color: number): number {
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(color).getHSL(hsl);
  return hsl.h * 360;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

describe("parabox/clone 同系列配色", () => {
  it("系列色色相严格贴合目标地图染色，槽位之间色值互不相同", () => {
    for (const tint of MAP_TINTS) {
      const colors = [0, 1, 2, 3].map((v) => paraboxSeriesColor(tint, v));
      expect(new Set(colors).size).toBe(4);
      for (const c of colors) {
        expect(hueDistance(hueOf(c), hueOf(tint))).toBeLessThan(2);
      }
    }
  });

  it("不同地图染色的系列之间色相区分度足够高", () => {
    const primaryTints = MAP_TINTS.slice(0, 3);
    for (let i = 0; i < primaryTints.length; i++) {
      for (let j = i + 1; j < primaryTints.length; j++) {
        expect(hueDistance(hueOf(primaryTints[i]), hueOf(primaryTints[j]))).toBeGreaterThan(50);
      }
    }
  });

  it("父箱固定占系列首色，同 target 的 clone 按顺序取同族后续槽位，不随声明交错改变", () => {
    const tintOf = (mapId: string) => (mapId === "t" ? MAP_TINTS[1] : MAP_TINTS[0]);
    const colors = assignParaboxSeriesColors(
      [
        { id: "c1", target: "t", clone: true },
        { id: "p", target: "t", clone: false },
        { id: "c2", target: "t", clone: true },
        { id: "p2", target: "u", clone: false },
      ],
      tintOf,
    );
    expect(colors.get("p")).toBe(paraboxSeriesColor(MAP_TINTS[1], 0));
    expect(colors.get("c1")).toBe(paraboxSeriesColor(MAP_TINTS[1], 1));
    expect(colors.get("c2")).toBe(paraboxSeriesColor(MAP_TINTS[1], 2));
    expect(colors.get("p2")).toBe(paraboxSeriesColor(MAP_TINTS[0], 0));
    // 同族 hue 一致、色值互异，且不与玩家默认前两色相同
    const playerSet = new Set([PLAYER_COLORS[0], PLAYER_COLORS[1]]);
    for (const id of ["p", "c1", "c2"]) {
      expect(hueDistance(hueOf(colors.get(id)!), hueOf(MAP_TINTS[1]))).toBeLessThan(2);
      expect(playerSet.has(colors.get(id)!)).toBe(false);
    }
  });
});
