import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import type { LevelData } from "./level";
import { GameState } from "./state";
import type { MovementResult } from "./state";

/**
 * 关卡清单（levels/index.json）与清单内关卡的验收：全部能解析、
 * 初始状态未通关；有参考解法的关卡按脚本逐步走一遍必须通关
 * （既验证关卡设计可解，也防止核心规则改动破坏既有关卡）。
 */

const LEVELS_DIR = join(import.meta.dirname, "../../levels");

interface Manifest {
  chapters: { id: string; title: string; levels: string[] }[];
}

function loadManifest(): Manifest {
  return JSON.parse(readFileSync(join(LEVELS_DIR, "index.json"), "utf-8")) as Manifest;
}

function loadLevelFile(file: string): LevelData {
  return parseLevel(JSON.parse(readFileSync(join(LEVELS_DIR, file), "utf-8")));
}

function run(
  level: LevelData,
  directions: Direction[],
): { state: GameState; turn: MovementResult | undefined } {
  let state = GameState.fromLevel(level);
  let turn: MovementResult | undefined;
  for (const direction of directions) {
    turn = state.applyMovement(direction);
    state = turn.states.at(-1) ?? state;
  }
  return { state, turn };
}

const { North, South, East, West } = Direction;

/** 各关卡的参考解法（按键序列）。 */
const SOLUTIONS: Record<string, Direction[]> = {
  // 迷你迷宫：南下绕到最下行一路向东
  "1-1.json": [East, South, South, East, East, East],
  // A 借南行绕道东侧上行到位（B 被西墙挡住不动），B 再一路向西
  "1-2.json": [South, East, East, East, East, East, East, North, West, West, West, West, West, West],
  // 镜像 B：同按「东」，A 东推箱、B 西行推箱，双双到位
  "1-3.json": [East, East, East],
  // 推箱上传送带送到右侧，再绕到上方往下推到目标；B 随后乘带东行一步到位
  "2-1.json": [East, East, North, East, East, East, East, South, South, East, North, North, North],
  // 一步：箱子侧向进入传送带东移到目标，B 由纵向传送带南送到目标
  "2-2.json": [South],
  // 先把箱子顶到 S 形传送带入口西侧，再向东推上带：绕四个转角送抵目标；B 沿东侧北上
  "2-3.json": [West, West, West, North, North, North, North, West, West, North, East, East, North],
  // 双双南下到位后一把向东：A 推箱上带绕弯北送东抵目标，B 踏上纵向带北送到目标
  "2-4.json": [South, South, South, South, East],
};

describe("关卡清单", () => {
  const manifest = loadManifest();
  const files = manifest.chapters.flatMap((chapter) => chapter.levels);

  it("至少一章，每章至少一关，文件名不重复", () => {
    expect(manifest.chapters.length).toBeGreaterThan(0);
    for (const chapter of manifest.chapters) {
      expect(chapter.levels.length).toBeGreaterThan(0);
    }
    expect(new Set(files).size).toBe(files.length);
  });

  it("清单内的关卡全部能解析、能载入，且初始状态未通关", () => {
    for (const file of files) {
      const state = GameState.fromLevel(loadLevelFile(file));
      expect(state.entities.size).toBeGreaterThan(0);
      expect(state.isSolved(), `${file} 初始状态不应已通关`).toBe(false);
    }
  });

  for (const [file, solution] of Object.entries(SOLUTIONS)) {
    it(`${file} 按参考解法可通关`, () => {
      const { state, turn } = run(loadLevelFile(file), solution);
      expect(state.isSolved(turn)).toBe(true);
    });
  }
});
