import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import { GameState } from "./state";
import { stateHash } from "./turn";

/**
 * 关卡可解性回归测试：对 levels/ 下的每一关做 BFS，保证存在通关路径。
 * 修改关卡或核心规则后必须保持全绿；复杂关卡（多角色+箱子+钥匙）
 * 搜索耗时较长（5-4 约 20s），超时时间已放宽。
 */

const DIRECTIONS = [Direction.North, Direction.South, Direction.East, Direction.West];
const NAMES: Record<Direction, string> = {
  [Direction.North]: "N",
  [Direction.South]: "S",
  [Direction.East]: "E",
  [Direction.West]: "W",
};

function solve(file: string, maxDepth = 40): string | null {
  const level = parseLevel(JSON.parse(readFileSync(`levels/${file}`, "utf8")));
  const initial = GameState.fromLevel(level);
  if (initial.isSolved()) return "";
  const queue: { state: GameState; path: string }[] = [{ state: initial, path: "" }];
  const visited = new Set([stateHash(initial)]);
  while (queue.length > 0) {
    const { state, path } = queue.shift()!;
    if (path.length >= maxDepth) continue;
    for (const direction of DIRECTIONS) {
      const result = state.applyMovement(direction);
      const { states } = result;
      if (states.length === 0) continue;
      const next = states[states.length - 1];
      const nextPath = path + NAMES[direction];
      if (next.isSolved(result)) return nextPath;
      const hash = stateHash(next);
      if (visited.has(hash)) continue;
      visited.add(hash);
      queue.push({ state: next, path: nextPath });
    }
  }
  return null;
}

const LEVELS = [
  "1-1.json",
  "1-2.json",
  "1-3.json",
  "2-1.json",
  "2-2.json",
  "2-3.json",
  "2-4.json",
  "3-1.json",
  "3-2.json",
  "3-3.json",
  "3-4.json",
  "3-5.json",
  "3-6.json",
  "3-7.json",
  "3-8.json",
  "4-1.json",
  "4-2.json",
  "4-3.json",
  "4-4.json",
  "4-5.json",
  "4-6.json",
  "4-7.json",
  "4-8.json",
  "5-1.json",
  "5-2.json",
  "5-3.json",
  "5-4.json",
  "5-5.json",
  "5-6.json",
];

describe("关卡可解性（BFS）", () => {
  for (const file of LEVELS) {
    it(
      `${file} 可解`,
      () => {
        const path = solve(file);
        expect(path, `${file} 未找到通关路径`).not.toBeNull();
        console.log(`${file}: ${path} (${path!.length} 步)`);
      },
      60000,
    );
  }
});
