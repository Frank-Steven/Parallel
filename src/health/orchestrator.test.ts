import { beforeEach, describe, expect, it, vi } from "vitest";
import { HealthOrchestrator } from "./orchestrator";
import { HEALTH_LOG_KEY, loadHealthLog } from "./blackbox";
import type { HealthOrchestratorContext } from "./orchestrator";
import type { KeyValueStore } from "./resume";
import { HEALTH_SESSION_KEY } from "./resume";

const lsMap = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => lsMap.get(k) ?? null,
  setItem: (k: string, v: string) => void lsMap.set(k, String(v)),
  removeItem: (k: string) => void lsMap.delete(k),
});

function makeSessionStore(): KeyValueStore {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

function makeCtx(levelMode = false) {
  const store = makeSessionStore();
  const spies = {
    kickLoop: vi.fn(),
    reconcileGuide: vi.fn(() => 1),
    rebuildLevel: vi.fn(async () => true),
    reloadPage: vi.fn(),
    openLifeboat: vi.fn(),
    recoverToMenu: vi.fn(() => true),
    toast: vi.fn(),
    clearHeldKeys: vi.fn(),
  };
  const ctx: HealthOrchestratorContext = {
    collectInput: () => ({
      now: 0,
      foreground: true,
      worldPaused: false,
      lifeboatOpen: false,
      loopBeat: 1,
      loopErrorStreak: 0,
      blackout: 0,
      viewFinite: true,
      manager: { transitioning: false, lockedMs: 0, sceneName: levelMode ? "level:/1-1.json" : "menu", targetName: null, heldKeyCount: 0 },
      lastKeyEventAt: -1,
      flow: { desync: false, modalAttached: false, domModalCount: 0 },
      guide: { orphanOverlayCount: 0 },
      tiling: { actual: false, expected: null },
      level: levelMode
        ? { levelUrl: "/1-1.json", queueLength: 0, playing: false, poemActive: false, clearShown: false }
        : null,
    }),
    levelStateJson: () => (levelMode ? JSON.stringify({ fake: "board" }) : undefined),
    sceneSummary: () => ({ sceneName: levelMode ? "level:/1-1.json" : "menu", levelUrl: levelMode ? "/1-1.json" : null }),
    l1: {
      kickLoop: spies.kickLoop,
      forceSettleTransition: vi.fn(() => true),
      reconcileGuide: spies.reconcileGuide,
      reconcileFlow: vi.fn(() => true),
      recoverCamera: vi.fn(() => true),
      clearHeldKeys: spies.clearHeldKeys,
      clearBlackout: vi.fn(),
      clearMoveQueue: vi.fn(),
      collapseTiling: vi.fn(),
    },
    l2: { rebuildCurrentLevel: spies.rebuildLevel },
    recoverToMenu: spies.recoverToMenu,
    reloadPage: spies.reloadPage,
    toast: spies.toast,
    openLifeboat: spies.openLifeboat,
    sessionStore: store,
  };
  return { ctx, spies, store };
}

function orphanInput(ctx: HealthOrchestratorContext) {
  const orig = ctx.collectInput;
  ctx.collectInput = () => ({ ...orig(), guide: { orphanOverlayCount: 1 } });
}

describe("health/orchestrator 自愈阶梯与熔断", () => {
  beforeEach(() => lsMap.clear());

  it("L1 孤儿引导原地静默清理，不触发重载或救生面板，并写入留证日志", () => {
    const { ctx, spies } = makeCtx(false);
    orphanInput(ctx);
    const o = new HealthOrchestrator(ctx);
    o.tick(1_000);
    expect(spies.reconcileGuide).toHaveBeenCalledTimes(1);
    expect(spies.reloadPage).not.toHaveBeenCalled();
    expect(spies.openLifeboat).not.toHaveBeenCalled();
    const logs = loadHealthLog();
    expect(logs.length).toBe(1);
    expect(logs[0].level).toBe("L1");

    // 冷却期内同规则不再重复清理
    o.tick(1_500);
    expect(spies.reconcileGuide).toHaveBeenCalledTimes(1);
    expect(lsMap.get(HEALTH_LOG_KEY)).toBeTruthy();
  });

  it("主循环心跳连续卡死：L1 kick 重复无效后升级 L2 原地重建本关（不立即 reload）", async () => {
    const { ctx, spies } = makeCtx(true);
    const inputFn = ctx.collectInput;
    ctx.collectInput = () => ({ ...inputFn(), loopBeat: 5 }); // 恒为 5 永不变化
    const o = new HealthOrchestrator(ctx);
    // 第一次停滞 4.2s → kickLoop 1 次
    o.tick(0);
    o.tick(4_200);
    expect(spies.kickLoop).toHaveBeenCalledTimes(1);
    expect(spies.rebuildLevel).not.toHaveBeenCalled();
    // 第二次停滞在 60s 内再次发生 → 触发第二次 L1 并升级 L2
    // 手动越过 8s L1 冷却与 4s 心跳阈值
    o.tick(12_500);
    await Promise.resolve();
    expect(spies.rebuildLevel).toHaveBeenCalledTimes(1);
    expect(spies.reloadPage).not.toHaveBeenCalled();
  });

  it("L3 触发时写入 level resume 意图与重载账本；达到重载上限后改开救生面板不再 reload", () => {
    const { ctx, spies, store } = makeCtx(true);
    const o = new HealthOrchestrator(ctx);
    type L3Fn = (rule: "loop-exception-rate", detail: string, input: ReturnType<HealthOrchestratorContext["collectInput"]>, now: number) => void;
    const runL3 = (o as unknown as { runL3: L3Fn }).runL3.bind(o);
    const menuInput = ctx.collectInput(); // input.level 非空 → L3 应写回该关卡的 resume 意图

    // 第一次 L3
    runL3("loop-exception-rate", "boom1", menuInput, 1_000);
    expect(spies.reloadPage).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(store.getItem(HEALTH_SESSION_KEY)!) as { resume?: { kind: string; url?: string }; reloadTimes: number[] };
    expect(saved.resume).toMatchObject({ kind: "level", url: "/1-1.json" });
    expect(saved.reloadTimes.length).toBe(1);

    // 新实例模拟重载后（冷却表清零但 sessionStorage 账本保留）：第二次仍允许
    const o2 = new HealthOrchestrator(ctx);
    const runL32 = (o2 as unknown as { runL3: L3Fn }).runL3.bind(o2);
    runL32("loop-exception-rate", "boom2", menuInput, 30_000);
    expect(spies.reloadPage).toHaveBeenCalledTimes(2);

    // 第三次超过 5 分钟 2 次上限 → 打开救生面板，不再 reload
    const o3 = new HealthOrchestrator(ctx);
    const runL33 = (o3 as unknown as { runL3: L3Fn }).runL3.bind(o3);
    runL33("loop-exception-rate", "boom3", menuInput, 40_000);
    expect(spies.reloadPage).toHaveBeenCalledTimes(2);
    expect(spies.openLifeboat).toHaveBeenCalledTimes(1);
  });
});
