import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import { GameState } from "./state";
import type { LevelData, MapData } from "./level";

/** 手写地图字面量时宽高也得给，这里按 tiles 推导，与 parseLevel 的做法一致。 */
const mapOf = (id: string, tiles: string[]): MapData => ({
  id,
  tiles,
  width: tiles[0].length,
  height: tiles.length,
});

const intro1: LevelData = parseLevel(
  JSON.parse(readFileSync(join(import.meta.dirname, "../../levels/intro/1.json"), "utf-8")),
);

describe("intro/1", () => {
  it("两名角色同步移动", () => {
    const state = GameState.fromLevel(intro1).step(Direction.South);
    expect(state.entity("A")?.position).toEqual({ x: 1, y: 2 });
    expect(state.entity("B")?.position).toEqual({ x: 3, y: 2 });
  });

  it("墙挡住角色", () => {
    const state = GameState.fromLevel(intro1).step(Direction.West);
    expect(state.entity("A")?.position).toEqual({ x: 1, y: 1 });
    expect(state.entity("B")?.position).toEqual({ x: 3, y: 1 });
  });

  it("墙只挡住被挡的角色，其他角色照常移动", () => {
    const level: LevelData = {
      maps: [mapOf("1", ["WWWW", "W..W", "W.WW", "WWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "player", id: "B", position: { x: 1, y: 2 } },
      ],
      conditions: [],
    };
    const state = GameState.fromLevel(level).step(Direction.East);
    expect(state.entity("A")?.position).toEqual({ x: 2, y: 1 });
    expect(state.entity("B")?.position).toEqual({ x: 1, y: 2 });
  });

  it("到达各自目标点后通关", () => {
    let state = GameState.fromLevel(intro1);
    expect(state.isSolved()).toBe(false);
    for (let i = 0; i < 3; i++) state = state.step(Direction.South);
    expect(state.entity("A")?.position).toEqual({ x: 1, y: 4 });
    expect(state.isSolved()).toBe(true);
  });
});

describe("箱子", () => {
  const level: LevelData = {
    maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
    objects: [
      { type: "player", id: "A", position: { x: 1, y: 1 } },
      { type: "box", id: "c", position: { x: 2, y: 1 } },
    ],
    conditions: [],
  };

  it("角色推动箱子", () => {
    const state = GameState.fromLevel(level).step(Direction.East);
    expect(state.entity("A")?.position).toEqual({ x: 2, y: 1 });
    expect(state.entity("c")?.position).toEqual({ x: 3, y: 1 });
  });

  it("箱子抵墙时整链不动", () => {
    const state = GameState.fromLevel(level).step(Direction.East).step(Direction.East);
    expect(state.entity("A")?.position).toEqual({ x: 2, y: 1 });
    expect(state.entity("c")?.position).toEqual({ x: 3, y: 1 });
  });
});

describe("角色朝向", () => {
  const orientedLevel = (orientation: LevelData["objects"][number]["orientation"]): LevelData => ({
    maps: [mapOf("1", ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"])],
    objects: [{ type: "player", id: "A", position: { x: 2, y: 2 }, orientation }],
    conditions: [],
  });

  it("旋转 90° 的角色把「上」走成「右」", () => {
    const state = GameState.fromLevel(orientedLevel({ rotation: 1 })).step(Direction.North);
    expect(state.entity("A")?.position).toEqual({ x: 3, y: 2 });
  });

  it("镜像角色左右互换", () => {
    const state = GameState.fromLevel(orientedLevel({ mirrored: true })).step(Direction.East);
    expect(state.entity("A")?.position).toEqual({ x: 1, y: 2 });
  });

  it("先旋转后镜像：旋转 90° 的镜像角色把「上」走成「左」", () => {
    const state = GameState.fromLevel(orientedLevel({ rotation: 1, mirrored: true })).step(
      Direction.North,
    );
    expect(state.entity("A")?.position).toEqual({ x: 1, y: 2 });
  });

  it("朝向不同的角色对同一输入各走各的方向", () => {
    const level: LevelData = {
      maps: [mapOf("1", ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 2 } },
        { type: "player", id: "B", position: { x: 3, y: 2 }, orientation: { rotation: 2 } },
      ],
      conditions: [],
    };
    const state = GameState.fromLevel(level).step(Direction.North);
    expect(state.entity("A")?.position).toEqual({ x: 1, y: 1 });
    expect(state.entity("B")?.position).toEqual({ x: 3, y: 3 });
  });

  it("朝向不影响推箱子", () => {
    const level: LevelData = {
      maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 }, orientation: { rotation: 1 } },
        { type: "box", id: "c", position: { x: 2, y: 1 } },
      ],
      conditions: [],
    };
    // A 的「上」实际是「右」，向右推动箱子
    const state = GameState.fromLevel(level).step(Direction.North);
    expect(state.entity("A")?.position).toEqual({ x: 2, y: 1 });
    expect(state.entity("c")?.position).toEqual({ x: 3, y: 1 });
  });
});

describe("阻塞传播", () => {
  it("链条末端被挡时整链不动", () => {
    const level: LevelData = {
      maps: [mapOf("1", ["WWWWW", "W...W", "WWWWW"])],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "player", id: "B", position: { x: 3, y: 1 } },
        { type: "box", id: "c", position: { x: 2, y: 1 } },
      ],
      conditions: [],
    };
    // B 向东撞墙不动 → 箱子的末位置 (3,1) 被不动的 B 占据 → 阻塞沿链条
    // 反向传播，A 和箱子都不移动。
    const state = GameState.fromLevel(level).step(Direction.East);
    expect(state.entity("A")?.position).toEqual({ x: 1, y: 1 });
    expect(state.entity("B")?.position).toEqual({ x: 3, y: 1 });
    expect(state.entity("c")?.position).toEqual({ x: 2, y: 1 });
  });
});
