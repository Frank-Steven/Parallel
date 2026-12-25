import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import type { LevelData } from "./level";
import { GameState } from "./state";
import { stateHash } from "./turn";

/**
 * 生成 C++ 求解器的 golden trace：对每关做限定深度 BFS，记录每个节点的
 * 本源状态哈希与四个方向的后继（帧数 + 后继哈希）。默认跳过，改动规则后
 * 用下面的命令重新生成（深度 7）：
 *
 *   SOLVER_TRACE=1 SOLVER_TRACE_DEPTH=7 yarn test src/core/solver-trace.test.ts
 */

const ENABLED = Boolean(process.env.SOLVER_TRACE);
const DEPTH = Number(process.env.SOLVER_TRACE_DEPTH ?? 5);
const NODE_CAP = Number(process.env.SOLVER_TRACE_NODES ?? 200000);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TRACE_DIR = join(ROOT, "solver/tests/traces");
const SYNTHETIC_DIR = join(ROOT, "solver/tests/levels");

const DIRECTIONS = [
  Direction.North,
  Direction.South,
  Direction.East,
  Direction.West,
];

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK64 = (1n << 64n) - 1n;

/** FNV-1a 64，与 C++ 测试端使用同一算法 */
function digest(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of Buffer.from(text, "utf8")) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK64;
  }
  return hash.toString(16).padStart(16, "0");
}

interface TraceNode {
  i: string;
  s: [number, string | null][];
}

function buildTrace(
  level: LevelData,
  depth: number,
  cap: number,
): { root: string; nodes: TraceNode[]; truncated: boolean } {
  const initial = GameState.fromLevel(level);
  const nodes: TraceNode[] = [];
  const queue: { state: GameState; depth: number }[] = [
    { state: initial, depth: 0 },
  ];
  const visited = new Set([stateHash(initial)]);
  let head = 0;
  let truncated = false;

  while (head < queue.length) {
    if (nodes.length >= cap) {
      truncated = true;
      break;
    }
    const { state, depth: currentDepth } = queue[head++];
    const successors: [number, string | null][] = [];
    const generated: GameState[] = [];

    for (const direction of DIRECTIONS) {
      const result = state.applyMovement(direction);
      if (result.states.length === 0) {
        successors.push([0, null]);
        continue;
      }
      const next = result.states[result.states.length - 1];
      successors.push([result.states.length, digest(stateHash(next))]);
      generated.push(next);
    }

    nodes.push({ i: digest(stateHash(state)), s: successors });
    if (currentDepth >= depth) continue;

    for (const next of generated) {
      const hash = stateHash(next);
      if (visited.has(hash)) continue;
      visited.add(hash);
      queue.push({ state: next, depth: currentDepth + 1 });
    }
  }

  return { root: digest(stateHash(initial)), nodes, truncated };
}

interface Case {
  name: string;
  file: string;
}

function cases(): Case[] {
  const index = JSON.parse(
    readFileSync(join(ROOT, "levels/index.json"), "utf8"),
  ) as { chapters: { levels: string[]; challenges?: string[] }[] };
  const result: Case[] = [];
  for (const chapter of index.chapters) {
    for (const file of [...chapter.levels, ...(chapter.challenges ?? [])]) {
      result.push({ name: file, file: join(ROOT, "levels", file) });
    }
  }
  if (existsSync(SYNTHETIC_DIR)) {
    const files = readdirSync(SYNTHETIC_DIR)
      .filter((file) => file.endsWith(".json"))
      .sort();
    for (const file of files) {
      result.push({ name: file, file: join(SYNTHETIC_DIR, file) });
    }
  }
  return result;
}

describe.skipIf(!ENABLED)("solver golden trace", () => {
  const all = cases();

  for (const testCase of all) {
    it(
      `${testCase.name}`,
      () => {
        const level = parseLevel(
          JSON.parse(readFileSync(testCase.file, "utf8")),
        );
        const trace = buildTrace(level, DEPTH, NODE_CAP);
        const payload: Record<string, unknown> = {
          level: testCase.name,
          depth: DEPTH,
          root: trace.root,
          nodes: trace.nodes,
        };
        if (trace.truncated) payload.truncated = true;

        mkdirSync(TRACE_DIR, { recursive: true });
        writeFileSync(
          join(TRACE_DIR, testCase.name),
          JSON.stringify(payload),
        );
        console.log(`${testCase.name}: ${trace.nodes.length} nodes`);
      },
      600000,
    );
  }
});
