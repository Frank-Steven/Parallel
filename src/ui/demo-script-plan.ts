import type { Direction } from "../core/direction";
import { parseLevel } from "../core/level";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import { hasRealCycle } from "../core/turn";
import { TRANSFER_DURATION } from "../renderer/world";
import { transferBoxFor } from "./level-views";

/** 与 CollectibleDemo 共用的演示节奏常量（单一来源，避免预模拟与实际播放漂移） */
export const DEMO_FRAME_INTERVAL_MS = 260;
export const DEMO_STEP_GAP_MS = 850;
export const DEMO_HOLD_MS = 2200;
export const DEMO_START_DELAY_MS = 180;
export const DEMO_THUMB_OPEN_MS = 1800;
export const DEMO_THUMB_CLOSE_MS = 650;
export const DEMO_WANDER_MS = 11000;
const DIVE_MS = 400;
const ORACLE_DIVE_MS = 650;

/** 演示脚本单步动作：规则移动、自主随机游走、缩略图放大/切换、缩回缩略图。 */
export type DemoScriptAction =
  | { readonly type: "move"; readonly direction: Direction }
  | { readonly type: "wander"; readonly durationMs?: number }
  | { readonly type: "thumbOpen"; readonly mapId?: string }
  | { readonly type: "thumbClose" };

export function demoActionsFor(spec: {
  moves: readonly Direction[];
  actions?: readonly DemoScriptAction[];
}): readonly DemoScriptAction[] {
  return spec.actions ?? spec.moves.map((direction) => ({ type: "move", direction }));
}

export interface DemoPlanOptions {
  stepGapMs?: number;
  holdMs?: number;
  frameIntervalMs?: number;
  /** start() 调用到首个动作开始的延迟（默认 DEMO_START_DELAY_MS） */
  startDelayMs?: number;
  /** 模拟 rAF 节拍（毫秒），默认 1000/60 */
  rafStepMs?: number;
}

export interface DemoStepWindow {
  index: number;
  /** 动作在剧本时间轴（start() 起算）上的起始毫秒 */
  startMs: number;
  /** 最后一个中间状态帧呈现完的毫秒 */
  lastFrameMs: number;
  /** 下一动作最早可开始的毫秒（含 stepGap 与 transfer/dive busyUntil） */
  readyAtMs: number;
  /** 循环段帧数（0 表示非循环或单帧） */
  loopFrames: number;
}

export interface DemoScriptPlan {
  /** 从 start() 到 loop=false 触发 onComplete 的总时长（演示时间轴毫秒） */
  durationMs: number;
  /** 最后一个动作最后一帧呈现完的时刻（停留/重置计时锚点） */
  lastActionDoneMs: number;
  steps: readonly DemoStepWindow[];
  /** 是否有至少一步产生状态帧或位移 */
  hasMovement: boolean;
}

interface FrameBusy {
  transfer: boolean;
  diveMs: number;
}

function frameBusy(before: GameState, after: GameState): FrameBusy {
  let transfer = false;
  let diveMs = 0;
  for (const entity of after.entities.values()) {
    const prev = before.entities.get(entity.id);
    if (!prev) continue;
    if (prev.mapId !== entity.mapId) {
      transfer = true;
      if (entity.type === "player") {
        const box = transferBoxFor(after, prev.mapId, entity.mapId, prev.position);
        const sourceCount = [...before.entities.values()].filter(
          (e) => e.type === "player" && e.mapId === prev.mapId,
        ).length;
        const oracle = entity.mapId.startsWith("oracle:")
          ? entity.mapId.split(":")[2]
          : undefined;
        const kind =
          oracle === "epsilon" ? "magnify" : oracle === "infinity" ? "shrink" : "normal";
        if (box && (sourceCount === 1 || kind !== "normal")) {
          diveMs = Math.max(diveMs, kind === "normal" ? DIVE_MS : ORACLE_DIVE_MS);
        }
      }
      continue;
    }
    const jump = Math.max(
      Math.abs(entity.position.x - prev.position.x),
      Math.abs(entity.position.y - prev.position.y),
    );
    if (jump >= 2) transfer = true;
  }
  return { transfer, diveMs };
}

/**
 * 按 CollectibleDemo.tick 同一状态机在虚拟 60Hz rAF 网格上纯预模拟剧本，
 * 精确算出每个动作起止、busyUntil（传送/钻箱）与最终完成时刻，不触碰 DOM/渲染。
 * 所有时间均为演示时间轴毫秒（speed=1 时间；speed 加速时由调用方按时间轴时钟推进）。
 */
export function planDemoScript(
  level: LevelData,
  moves: readonly Direction[],
  options: DemoPlanOptions = {},
): DemoScriptPlan {
  return planDemoActions(level, moves.map((direction) => ({ type: "move", direction })), options);
}

export function planDemoActions(
  level: LevelData,
  actions: readonly DemoScriptAction[],
  options: DemoPlanOptions = {},
): DemoScriptPlan {
  const frameInterval = options.frameIntervalMs ?? DEMO_FRAME_INTERVAL_MS;
  const stepGap = options.stepGapMs ?? DEMO_STEP_GAP_MS;
  const holdDuration = options.holdMs ?? DEMO_HOLD_MS;
  const rafStep = options.rafStepMs ?? 1000 / 60;

  let state = GameState.fromLevel(level);
  let now = options.startDelayMs ?? DEMO_START_DELAY_MS;
  let nextStepAt = now;
  let nextFrameAt = 0;
  let busyUntil = 0;
  let lastActionDoneAt: number | null = null;
  let scriptIndex = 0;
  let scriptLocked = false;
  let queue: GameState[] = [];
  let hasMovement = false;
  const steps: DemoStepWindow[] = [];
  let pendingStep: { index: number; startMs: number; loopFrames: number } | null = null;

  const advanceTo = (target: number) => {
    while (now <= target + 1e-6) {
      if (queue.length > 0 && now >= nextFrameAt) {
        const next = queue.shift()!;
        const before = state;
        const busy = frameBusy(before, next);
        state = next;
        if (busy.transfer) busyUntil = Math.max(busyUntil, now + TRANSFER_DURATION * 1000);
        if (busy.diveMs > 0) busyUntil = Math.max(busyUntil, now + busy.diveMs);
        nextFrameAt += frameInterval;
        if (nextFrameAt < now - frameInterval * 2) nextFrameAt = now + frameInterval;
        if (queue.length === 0 && pendingStep) {
          lastActionDoneAt = now;
          nextStepAt = now + stepGap;
          const readyAt = Math.max(nextStepAt, busyUntil);
          steps.push({
            index: pendingStep.index,
            startMs: pendingStep.startMs,
            lastFrameMs: now,
            readyAtMs: readyAt,
            loopFrames: pendingStep.loopFrames,
          });
          pendingStep = null;
        }
      } else {
        if (
          queue.length === 0 &&
          !scriptLocked &&
          scriptIndex < actions.length &&
          now >= nextStepAt &&
          now >= busyUntil
        ) {
          const startAt = now;
          const action = actions[scriptIndex];
          scriptIndex++;
          if (action.type !== "move") {
            const durMs =
              action.type === "thumbOpen"
                ? DEMO_THUMB_OPEN_MS
                : action.type === "thumbClose"
                  ? DEMO_THUMB_CLOSE_MS
                  : (action.durationMs ?? DEMO_WANDER_MS);
            lastActionDoneAt = startAt + durMs;
            nextStepAt = lastActionDoneAt + stepGap;
            if (action.type === "wander") scriptLocked = true;
            steps.push({
              index: scriptIndex - 1,
              startMs: startAt,
              lastFrameMs: lastActionDoneAt,
              readyAtMs: Math.max(nextStepAt, busyUntil),
              loopFrames: 0,
            });
          } else {
            const result = state.applyMovement(action.direction);
            if (hasRealCycle(result)) scriptLocked = true;
            if (result.states.length === 0) {
              lastActionDoneAt = startAt;
              nextStepAt = startAt + stepGap;
              steps.push({
                index: scriptIndex - 1,
                startMs: startAt,
                lastFrameMs: startAt,
                readyAtMs: Math.max(nextStepAt, busyUntil),
                loopFrames: 0,
              });
            } else {
              for (const s of result.states) {
                for (const e of s.entities.values()) {
                  const prev = state.entities.get(e.id);
                  if (!prev || prev.mapId !== e.mapId || prev.position.x !== e.position.x || prev.position.y !== e.position.y) {
                    hasMovement = true;
                  }
                }
              }
              queue = result.states.slice();
              nextFrameAt = startAt;
              pendingStep = {
                index: scriptIndex - 1,
                startMs: startAt,
                loopFrames:
                  result.loopFrom !== undefined && result.loopFrom < result.states.length - 1
                    ? result.states.length - result.loopFrom
                    : 0,
              };
            }
          }
        }
      }
      now += rafStep;
      if (queue.length === 0 && (scriptIndex >= actions.length || scriptLocked) && !pendingStep) break;
    }
  };

  // 逐段推进到完成：动作未完成时跑到下一个下一动作可触发时刻，最后停留到 holdDuration 结束
  let guard = 0;
  while (
    ((scriptIndex < actions.length && !scriptLocked) || queue.length > 0 || pendingStep) &&
    guard++ < actions.length * 50 + 200
  ) {
    const target =
      queue.length > 0
        ? nextFrameAt + frameInterval
        : Math.max(nextStepAt, busyUntil) + rafStep * 2;
    advanceTo(target);
  }
  const lastDone = lastActionDoneAt ?? (options.startDelayMs ?? DEMO_START_DELAY_MS);
  const completeAt = lastDone + holdDuration;

  return {
    durationMs: Math.max(0, completeAt),
    lastActionDoneMs: lastDone,
    steps,
    hasMovement,
  };
}

export function planDemoSpec(
  level: LevelData,
  spec: { moves: readonly Direction[]; actions?: readonly DemoScriptAction[] },
  options: DemoPlanOptions = {},
): DemoScriptPlan {
  return planDemoActions(level, demoActionsFor(spec), options);
}

export function planDemoFromData(
  data: unknown,
  moves: readonly Direction[],
  options: DemoPlanOptions = {},
): { level: LevelData; plan: DemoScriptPlan } {
  const level = parseLevel(data);
  return { level, plan: planDemoScript(level, moves, options) };
}
