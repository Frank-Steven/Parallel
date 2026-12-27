import { createCheckTracker } from "./types";
import type { CheckTracker, HealthCheckInput, HealthIssue } from "./types";

export const THRESHOLDS = {
  mainLoopStallMs: 4_000,
  transitionStuckMs: 18_000,
  blackoutStuckMs: 1_500,
  staleKeysMs: 15_000,
  tilingMismatchMs: 500,
  moveQueueStallMs: 5_000,
} as const;

/**
 * 纯函数自检规则：给定当前快照与上次的计时器状态，返回发现的问题与下一帧状态。
 * 后台（!foreground）、游戏主动暂停（worldPaused）或救生面板打开时冻结所有计时器且不报问题。
 */
export function evaluateChecks(
  input: HealthCheckInput,
  prev: CheckTracker | null,
): { issues: HealthIssue[]; next: CheckTracker } {
  const base = prev ?? createCheckTracker(input.now, input.loopBeat);
  if (!input.foreground || input.worldPaused || input.lifeboatOpen) {
    return {
      issues: [],
      next: createCheckTracker(input.now, input.loopBeat),
    };
  }

  const next: CheckTracker = { ...base };
  const issues: HealthIssue[] = [];

  // 1. 主循环心跳
  if (input.loopBeat !== base.lastBeat) {
    next.lastBeat = input.loopBeat;
    next.lastBeatChangeAt = input.now;
  } else {
    const since = base.lastBeatChangeAt ?? input.now;
    next.lastBeatChangeAt = since;
    if (input.now - since > THRESHOLDS.mainLoopStallMs) {
      issues.push({
        rule: "main-loop-stall",
        severity: "critical",
        detail: `主循环 ${Math.round((input.now - since) / 1000)}s 未推进帧（loopErrorStreak=${input.loopErrorStreak}）`,
      });
    }
  }

  // 2. 转场锁超时且目标场景签名无变化
  if (input.manager.transitioning) {
    const sig = `${input.manager.sceneName}→${input.manager.targetName}`;
    const since = base.transitionSig === sig ? (base.transitionSameSince ?? input.now) : input.now;
    next.transitionSig = sig;
    next.transitionSameSince = since;
    if (input.manager.lockedMs > THRESHOLDS.transitionStuckMs) {
      issues.push({
        rule: "transition-stuck",
        severity: "critical",
        detail: `转场锁定超过 ${Math.round(input.manager.lockedMs / 1000)}s 且无目标推进（${sig}）`,
      });
    }
  } else {
    next.transitionSig = "";
    next.transitionSameSince = null;
  }

  // 3. 黑场残留（非转场、非终末之诗）
  if (!input.manager.transitioning && !input.level?.poemActive && input.blackout > 0.99) {
    const since = base.blackoutHighSince ?? input.now;
    next.blackoutHighSince = since;
    if (input.now - since > THRESHOLDS.blackoutStuckMs) {
      issues.push({ rule: "blackout-stuck", severity: "warn", detail: "非转场期间黑场持续盖满超过阈值" });
    }
  } else {
    next.blackoutHighSince = null;
  }

  // 4. 弹窗/收藏品流程状态↔DOM 对账
  if (input.flow.desync) {
    issues.push({
      rule: "collectible-flow-desync",
      severity: "warn",
      detail: `阅读/盖印流程与 DOM 失配（modalAttached=${input.flow.modalAttached}, domCount=${input.flow.domModalCount}）`,
    });
  }

  // 5. 孤儿/重复引导叠层
  if (input.guide.orphanOverlayCount > 0) {
    issues.push({
      rule: "guide-orphan",
      severity: "warn",
      detail: `检测到 ${input.guide.orphanOverlayCount} 个不属于当前引导实例的残留引导叠层`,
    });
  }

  // 6. 平铺期望与实际不一致（排除转场中）
  if (!input.manager.transitioning && input.tiling.expected !== null && input.tiling.actual !== input.tiling.expected) {
    const since = base.tilingMismatchSince ?? input.now;
    next.tilingMismatchSince = since;
    if (input.now - since > THRESHOLDS.tilingMismatchMs) {
      issues.push({
        rule: "tiling-mismatch",
        severity: "warn",
        detail: `平铺状态失配 actual=${input.tiling.actual} expected=${input.tiling.expected}`,
      });
    }
  } else {
    next.tilingMismatchSince = null;
  }

  // 7. 相机数值 NaN / Infinity
  if (!input.viewFinite) {
    issues.push({ rule: "camera-non-finite", severity: "critical", detail: "主相机视野出现非有限数值（NaN/Infinity）" });
  }

  // 8. 漏 keyup 卡键
  if (
    input.manager.heldKeyCount > 0 &&
    input.lastKeyEventAt >= 0 &&
    input.now - input.lastKeyEventAt > THRESHOLDS.staleKeysMs
  ) {
    issues.push({
      rule: "stale-held-keys",
      severity: "warn",
      detail: `heldKeys=${input.manager.heldKeyCount} 持续 ${Math.round((input.now - input.lastKeyEventAt) / 1000)}s 无对应按键事件`,
    });
  }

  // 9. 关卡操作队列卡死（非 playing 且队列长时间不排空）
  if (input.level && !input.level.poemActive && input.level.queueLength > 0 && !input.level.playing) {
    const sig = `${input.level.levelUrl}:${input.level.queueLength}`;
    const since = base.queueStallSig === sig ? (base.queueStallSince ?? input.now) : input.now;
    next.queueStallSig = sig;
    next.queueStallSince = since;
    if (input.now - since > THRESHOLDS.moveQueueStallMs) {
      issues.push({
        rule: "move-queue-stall",
        severity: "warn",
        detail: `操作队列长度 ${input.level.queueLength} 超过 ${Math.round((input.now - since) / 1000)}s 未排空`,
      });
    }
  } else {
    next.queueStallSig = "";
    next.queueStallSince = null;
  }

  return { issues, next };
}
