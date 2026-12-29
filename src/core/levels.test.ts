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
const EX_LEVELS_DIR = join(LEVELS_DIR, "ex");

interface Manifest {
  chapters: { id: string; title: string; levels: string[]; challenges?: string[] }[];
}

function loadManifest(dir = LEVELS_DIR): Manifest {
  return JSON.parse(readFileSync(join(dir, "index.json"), "utf-8")) as Manifest;
}

function loadLevelFile(file: string, dir = LEVELS_DIR): LevelData {
  return parseLevel(JSON.parse(readFileSync(join(dir, file), "utf-8")));
}

/** 把规范方向串（NSEW）转成方向数组 */
function parseMoves(moves: string): Direction[] {
  const table: Record<string, Direction> = {
    N: Direction.North,
    S: Direction.South,
    E: Direction.East,
    W: Direction.West,
  };
  return [...moves].map((ch) => {
    const dir = table[ch];
    if (!dir) throw new Error(`未知方向字符：${ch}`);
    return dir;
  });
}

/** 读取 filename:MOVES 格式的 witness 表 */
function loadWitnesses(filePath: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = readFileSync(filePath, "utf-8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) throw new Error(`非法 witness 行：${line}`);
    map.set(line.slice(0, colon), line.slice(colon + 1));
  }
  return map;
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
  "2-4.json": [South, South, West, West, North, West, West, South, East, East, East, East, East, North, South, East, South, South, East, South, East, South],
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

describe("拓展关卡清单", () => {
  const manifest = loadManifest(EX_LEVELS_DIR);
  const files = manifest.chapters.flatMap((chapter) => [
    ...chapter.levels,
    ...(chapter.challenges ?? []),
  ]);
  const witnesses = loadWitnesses(join(EX_LEVELS_DIR, "witnesses.txt"));

  it("拓展清单与 witness 表一一对应且文件不重复", () => {
    expect(manifest.chapters.length).toBeGreaterThan(0);
    expect(files.length).toBeGreaterThan(0);
    expect(new Set(files).size).toBe(files.length);
    expect(witnesses.size).toBe(files.length);
    for (const file of files) {
      expect(witnesses.get(file), `缺少 witness：${file}`).toBeTruthy();
    }
  });

  for (const file of files) {
    it(`ex/${file} 初始未通关且按最短 witness 恰好在末步通关`, () => {
      const level = loadLevelFile(file, EX_LEVELS_DIR);
      const moves = parseMoves(witnesses.get(file)!);
      let state = GameState.fromLevel(level);
      expect(state.entities.size).toBeGreaterThan(0);
      expect(state.isSolved(), `ex/${file} 初始状态不应已通关`).toBe(false);

      let turn: MovementResult | undefined;
      for (let i = 0; i < moves.length; i++) {
        turn = state.applyMovement(moves[i]);
        state = turn.states.at(-1) ?? state;
        if (i < moves.length - 1) {
          expect(state.isSolved(turn), `ex/${file} 在第 ${i + 1}/${moves.length} 步提前通关`).toBe(false);
        }
      }
      expect(state.isSolved(turn), `ex/${file} 末步未通关`).toBe(true);
    });
  }
});
