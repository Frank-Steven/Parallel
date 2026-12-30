import { describe, expect, it } from "vitest";
import { evaluateChecks, THRESHOLDS } from "./checks";
import type { CheckTracker, HealthCheckInput } from "./types";

function baseInput(now: number): HealthCheckInput {
  return {
    now,
    foreground: true,
    worldPaused: false,
    lifeboatOpen: false,
    loopBeat: 10,
    loopErrorStreak: 0,
    blackout: 0,
    viewFinite: true,
    manager: { transitioning: false, lockedMs: 0, sceneName: "menu", targetName: null, heldKeyCount: 0 },
    lastKeyEventAt: now,
    flow: { desync: false, modalAttached: false, domModalCount: 0 },
    guide: { orphanOverlayCount: 0 },
    tiling: { actual: false, expected: null },
    level: null,
  };
}

function runStep(input: HealthCheckInput, tracker: CheckTracker | null) {
  return evaluateChecks(input, tracker);
}

describe("health/checks 纯函数自检规则", () => {
  it("后台、主动暂停或救生面板打开时冻结计时器且零误报", () => {
    let t: CheckTracker | null = null;
    let input = baseInput(0);
    ({ next: t } = runStep(input, t));
    // 模拟 60 秒后台心跳停滞
    input = { ...baseInput(60_000), foreground: false };
    const r1 = runStep(input, t);
    expect(r1.issues).toEqual([]);
    // 切回前台第一拍仍从切回时刻重新计时，不因后台 60s 未跳帧误报
    input = { ...baseInput(60_100), foreground: true };
    const r2 = runStep(input, r1.next);
    expect(r2.issues).toEqual([]);
  });

  it("主循环心跳超过 4s 未推进报警，恢复跳帧后重置", () => {
    let t: CheckTracker | null = null;
    ({ next: t } = runStep(baseInput(0), t));
    const stalled = runStep(baseInput(THRESHOLDS.mainLoopStallMs + 50), t);
    expect(stalled.issues.some((i) => i.rule === "main-loop-stall")).toBe(true);
    const recovered = baseInput(THRESHOLDS.mainLoopStallMs + 100);
    recovered.loopBeat = 11;
    const r2 = runStep(recovered, stalled.next);
    expect(r2.issues.some((i) => i.rule === "main-loop-stall")).toBe(false);
  });

  it("转场连续锁定超过阈值才判卡死（lockedMs 未超阈值时不误判）", () => {
    let t: CheckTracker | null = null;
    const first = baseInput(0);
    first.manager = { transitioning: true, lockedMs: 100, sceneName: "levels", targetName: "level:/1-1.json", heldKeyCount: 0 };
    ({ next: t } = runStep(first, t));

    const later = baseInput(20_000);
    later.manager = { transitioning: true, lockedMs: 20_000, sceneName: "levels", targetName: "level:/1-1.json", heldKeyCount: 0 };
    expect(runStep(later, t).issues.some((i) => i.rule === "transition-stuck")).toBe(true);

    // 新转场刚起步 lockedMs 很小 → 不判卡死
    const chained = baseInput(30_000);
    chained.manager = { transitioning: true, lockedMs: 2_000, sceneName: "menu", targetName: "saves", heldKeyCount: 0 };
    expect(runStep(chained, t).issues.some((i) => i.rule === "transition-stuck")).toBe(false);
  });

  it("黑场残留排除终末之诗与转场期；相机 NaN、孤儿引导、流程失配直接识别", () => {
    const b = baseInput(0);
    b.blackout = 1;
    b.level = { levelUrl: "/10-3.json", queueLength: 0, playing: false, poemActive: true, clearShown: false };
    expect(runStep(b, null).issues.some((i) => i.rule === "blackout-stuck")).toBe(false);

    const c = baseInput(0);
    c.blackout = 1;
    const rC = runStep(c, null);
    const late = baseInput(2_000);
    late.blackout = 1;
    expect(runStep(late, rC.next).issues.some((i) => i.rule === "blackout-stuck")).toBe(true);

    const mixed = baseInput(10);
    mixed.viewFinite = false;
    mixed.guide.orphanOverlayCount = 2;
    mixed.flow.desync = true;
    const rules = runStep(mixed, null).issues.map((i) => i.rule);
    expect(rules).toEqual(expect.arrayContaining(["camera-non-finite", "guide-orphan", "collectible-flow-desync"]));
  });

  it("漏 keyup 卡键、平铺失配（非转场）与队列卡死的阈值检查", () => {
    let t: CheckTracker | null = null;
    const s0 = baseInput(0);
    s0.manager.heldKeyCount = 2;
    s0.lastKeyEventAt = 0;
    s0.tiling = { actual: true, expected: false };
    s0.level = { levelUrl: "/1-1.json", queueLength: 2, playing: false, poemActive: false, clearShown: false };
    ({ next: t } = runStep(s0, t));

    const s1 = baseInput(6_000);
    s1.manager.heldKeyCount = 2;
    s1.lastKeyEventAt = 0;
    s1.tiling = { actual: true, expected: false };
    s1.level = { levelUrl: "/1-1.json", queueLength: 2, playing: false, poemActive: false, clearShown: false };
    const rules = runStep(s1, t).issues.map((i) => i.rule);
    expect(rules).toEqual(expect.arrayContaining(["tiling-mismatch", "move-queue-stall"]));
    expect(rules).not.toContain("stale-held-keys"); // 6s < 15s

    const s2 = baseInput(16_000);
    s2.manager.heldKeyCount = 1;
    s2.lastKeyEventAt = 0;
    expect(runStep(s2, s1 === null ? t : runStep(s1, t).next).issues.some((i) => i.rule === "stale-held-keys")).toBe(true);
  });
});
