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
  chapters: { id: string; title: string; levels: string[]; challenges?: string[] }[];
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
  "1-1.json": [North, West, West, South, West, South, East, East, East, East, East, North, East, North],
  "1-4.json": [West, South, West, North, South, South, West, North, East, North, North, South, East, East, West, West, North, East],
  "2-3.json": [East, South, East, South, East, East, North, North, North, South, South, North, East, East],
  "2-4.json": [South, South, West, West, North, North, West, West, South, East, South, East, East, East, East, East, South, South, South, East, South, East],
  "6-3.json": [West, West, South, East, East, North, South, South, South, South, West, West, North, West, North, West],
};

describe("关卡清单", () => {
  const manifest = loadManifest();
  const files = manifest.chapters.flatMap((chapter) => [
    ...chapter.levels,
    ...(chapter.challenges ?? []),
  ]);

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
