import type { Vec2 } from "../core/direction";
import { sameCell } from "../core/direction";
import { findPath } from "./way-finder";

export interface WanderActorState {
  id: string;
  pos: Vec2;
  path: Vec2[];
  nextStepAt: number;
  nextPickAt: number;
  stepMs: number;
}

export interface WanderSim {
  until: number;
  actors: Map<string, WanderActorState>;
  rng: () => number;
}

export const WANDER_FIRST_IDLE_MS = 1000;
export const WANDER_PAUSE_MIN_MS = 600;
export const WANDER_PAUSE_SPAN_MS = 1000;
/** 各角色脚步间隔（毫秒，speed=1）：刻意拉开不同步频，避免像统一按键那样齐步走 */
export const WANDER_STEP_INTERVALS = [260, 345, 300, 380];

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createWanderSim(
  players: readonly { id: string; position: Vec2 }[],
  now: number,
  durationMs: number,
  speed = 1,
  seed = 20261226,
): WanderSim {
  const actors = new Map<string, WanderActorState>();
  players.forEach((p, i) => {
    const stepMs = WANDER_STEP_INTERVALS[i % WANDER_STEP_INTERVALS.length];
    actors.set(p.id, {
      id: p.id,
      pos: { ...p.position },
      path: [],
      nextStepAt: now,
      nextPickAt: now + (WANDER_FIRST_IDLE_MS + i * 420) / speed,
      stepMs,
    });
  });
  return { until: now + durationMs / speed, actors, rng: mulberry32(seed) };
}

/**
 * 推进一次自主随机游走：每角色各自随机挑空地进行 BFS 寻路、按各自步频逐格走，
 * 走完一段后随机停歇再挑下一处；互不重叠、不踩墙/不可走格，眼睛方向由 moveEntity 顺带更新。
 * 返回本 tick 实际迈出一格的实体新格位置（图内格坐标）。
 */
export function stepWanderSim(
  sim: WanderSim,
  tiles: readonly string[],
  now: number,
  speed = 1,
): { id: string; pos: Vec2 }[] {
  const walkable = (x: number, y: number): boolean =>
    y >= 0 && y < tiles.length && x >= 0 && x < (tiles[y]?.length ?? 0) && tiles[y][x] !== "W";
  const list = [...sim.actors.values()];
  const positions = new Map(list.map((a) => [a.id, a.pos] as const));
  const moves: { id: string; pos: Vec2 }[] = [];
  const maxX = Math.max(0, ...(tiles.map((row) => row.length - 1)));
  const maxY = Math.max(0, tiles.length - 1);

  for (const actor of list) {
    const reserved = (x: number, y: number, selfId: string): boolean => {
      for (const other of list) {
        if (other.id === selfId) continue;
        const p = positions.get(other.id) ?? other.pos;
        if (sameCell(p, { x, y })) return true;
        if (other.path.length > 0 && sameCell(other.path[0], { x, y })) return true;
      }
      return false;
    };

    if (actor.path.length === 0 && now >= actor.nextPickAt) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const cell = {
          x: 1 + Math.floor(sim.rng() * Math.max(1, maxX - 1)),
          y: 1 + Math.floor(sim.rng() * Math.max(1, maxY - 1)),
        };
        if (!walkable(cell.x, cell.y) || sameCell(cell, actor.pos)) continue;
        if (reserved(cell.x, cell.y, actor.id)) continue;
        const path = findPath(
          (x, y) => !walkable(x, y) || reserved(x, y, actor.id),
          actor.pos,
          cell,
        );
        if (path.length > 0) {
          actor.path = path;
          actor.nextStepAt = now;
        }
        break;
      }
      if (actor.path.length === 0) {
        actor.nextPickAt = now + (WANDER_PAUSE_MIN_MS + sim.rng() * WANDER_PAUSE_SPAN_MS) / speed;
      }
    }

    let steps = 0;
    while (actor.path.length > 0 && now >= actor.nextStepAt && steps++ < 4) {
      const next = actor.path[0];
      if (reserved(next.x, next.y, actor.id)) {
        actor.path = [];
        actor.nextPickAt = now + (WANDER_PAUSE_MIN_MS + sim.rng() * WANDER_PAUSE_SPAN_MS) / speed;
        break;
      }
      actor.path.shift();
      actor.pos = { ...next };
      positions.set(actor.id, actor.pos);
      moves.push({ id: actor.id, pos: { ...actor.pos } });
      actor.nextStepAt = now + actor.stepMs / speed;
      if (actor.path.length === 0) {
        actor.nextPickAt =
          actor.nextStepAt + (WANDER_PAUSE_MIN_MS + sim.rng() * WANDER_PAUSE_SPAN_MS) / speed;
      }
    }
  }
  return moves;
}
