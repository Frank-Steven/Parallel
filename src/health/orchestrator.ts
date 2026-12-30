import { evaluateChecks } from "./checks";
import {
  appendHealthLog,
  getBlackboxBuffers,
  loadHealthLog,
} from "./blackbox";
import { HEALTH_EVENT_NAME } from "./events";
import type { HealthEventDetail } from "./events";
import {
  canAutoEnterLevel,
  canAutoReload,
  loadHealthSession,
  recordAutoLevelAttempt,
  recordAutoReload,
  saveHealthSession,
  writeResumeIntent,
} from "./resume";
import type { KeyValueStore } from "./resume";
import {
  buildDiagnosticReport,
  serializeReportCapped,
} from "../recovery/report";
import type { CheckTracker, HealthCheckInput, HealthIssue, HealthRuleId } from "./types";

export interface HealthOrchestratorContext {
  collectInput: () => HealthCheckInput;
  levelStateJson: () => string | undefined;
  sceneSummary: () => Record<string, unknown>;
  l1: {
    kickLoop: () => void;
    forceSettleTransition: () => boolean;
    reconcileGuide: () => number;
    reconcileFlow: () => boolean;
    recoverCamera: () => boolean;
    clearHeldKeys: () => void;
    clearBlackout: () => void;
    clearMoveQueue: () => void;
    collapseTiling: () => void;
  };
  l2: { rebuildCurrentLevel: () => Promise<boolean> };
  recoverToMenu: () => boolean;
  reloadPage: () => void;
  toast: (text: string) => void;
  openLifeboat: (reason: string, getReportJson: () => string) => void;
  sessionStore: KeyValueStore;
}

const L1_COOLDOWN_MS: Partial<Record<HealthRuleId, number>> = {
  "guide-orphan": 5_000,
  "collectible-flow-desync": 5_000,
  "camera-non-finite": 3_000,
  "stale-held-keys": 5_000,
  "blackout-stuck": 8_000,
  "move-queue-stall": 10_000,
  "tiling-mismatch": 5_000,
  "main-loop-stall": 8_000,
  "transition-stuck": 15_000,
  "listener-circuit": 15_000,
  "loop-exception-rate": 15_000,
  "window-error-storm": 15_000,
};

export class HealthOrchestrator {
  private readonly ctx: HealthOrchestratorContext;
  private checkTracker: CheckTracker | null = null;
  private readonly cooldownUntil = new Map<HealthRuleId, number>();
  private readonly l1Times = new Map<HealthRuleId, number[]>();
  private readonly lastL2At = new Map<string, number>();
  private loopErrorTimes: number[] = [];
  private fatalErrorTimes: number[] = [];
  private healingInProgress = false;
  private lastSaveWarnAt = -Infinity;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;

  constructor(ctx: HealthOrchestratorContext) {
    this.ctx = ctx;
  }

  start(): void {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    window.addEventListener(HEALTH_EVENT_NAME, this.onHealthEvent);
    window.addEventListener("error", this.onWindowFatal);
    window.addEventListener("unhandledrejection", this.onWindowRejection);
    this.timer = setInterval(() => this.tick(), 500);
  }

  stop(): void {
    this.started = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener(HEALTH_EVENT_NAME, this.onHealthEvent);
      window.removeEventListener("error", this.onWindowFatal);
      window.removeEventListener("unhandledrejection", this.onWindowRejection);
    }
  }

  tick(now = performance.now()): void {
    try {
      const input = this.ctx.collectInput();
      const merged: HealthCheckInput = {
        ...input,
        now,
        lastKeyEventAt: getBlackboxBuffers().lastKeyAt,
      };
      const { issues, next } = evaluateChecks(merged, this.checkTracker);
      this.checkTracker = next;
      for (const issue of issues) this.handleIssue(issue, merged, now);
    } catch (error) {
      console.error("[health] 自检 tick 异常（已自隔离）", error);
    }
  }

  private onHealthEvent = (ev: Event): void => {
    try {
      const detail = (ev as CustomEvent<HealthEventDetail>).detail;
      if (!detail || typeof detail !== "object") return;
      const now = performance.now();
      if (detail.kind === "listener-circuit") {
        this.handleIssue(
          { rule: "listener-circuit", severity: "critical", detail: `帧回调熔断：${detail.message}` },
          this.safeInput(now),
          now,
        );
      } else if (detail.kind === "loop-error") {
        this.loopErrorTimes = this.loopErrorTimes.filter((t) => now - t < 3_000);
        this.loopErrorTimes.push(now);
        if (this.loopErrorTimes.length >= 3 || (detail.count ?? 0) >= 5) {
          this.loopErrorTimes = [];
          this.handleIssue(
            { rule: "loop-exception-rate", severity: "critical", detail: `主循环连续异常：${detail.message}` },
            this.safeInput(now),
            now,
          );
        }
      } else if (detail.kind === "save-write-error") {
        appendHealthLog({ ts: Date.now(), kind: "save-write-error", level: "info", message: detail.message });
        if (now - this.lastSaveWarnAt > 5 * 60_000) {
          this.lastSaveWarnAt = now;
          this.ctx.toast("本地存储空间不足或不可用，进度可能未能保存，请导出备份或清理空间");
        }
      } else if (detail.kind === "save-corrupt" || detail.kind === "save-restored-from-backup") {
        appendHealthLog({ ts: Date.now(), kind: detail.kind, level: "info", message: detail.message });
      }
    } catch { /* 事件处理自隔离 */ }
  };

  private onWindowFatal = (ev: ErrorEvent): void => {
    try {
      // 主循环内部已 try/catch 的异常不会再冒泡到 window.onerror；能到这里的多是未捕获同步错误
      this.fatalErrorTimes = this.fatalErrorTimes.filter((t) => performance.now() - t < 3_000);
      this.fatalErrorTimes.push(performance.now());
      if (this.fatalErrorTimes.length >= 3) {
        this.fatalErrorTimes = [];
        const now = performance.now();
        this.handleIssue(
          { rule: "window-error-storm", severity: "critical", detail: ev.message || "密集未捕获异常" },
          this.safeInput(now),
          now,
        );
      }
    } catch { /* ignore */ }
  };

  private onWindowRejection = (ev: PromiseRejectionEvent): void => {
    this.onWindowFatal({ message: String(ev.reason ?? "unhandledrejection") } as ErrorEvent);
  };

  private safeInput(now: number): HealthCheckInput {
    try {
      return { ...this.ctx.collectInput(), now };
    } catch {
      return {
        now,
        foreground: true,
        worldPaused: false,
        lifeboatOpen: true,
        loopBeat: 0,
        loopErrorStreak: 0,
        blackout: 0,
        viewFinite: true,
        manager: { transitioning: false, lockedMs: 0, sceneName: null, targetName: null, heldKeyCount: 0 },
        lastKeyEventAt: -1,
        flow: { desync: false, modalAttached: false, domModalCount: 0 },
        guide: { orphanOverlayCount: 0 },
        tiling: { actual: false, expected: null },
        level: null,
      };
    }
  }

  private isCooled(rule: HealthRuleId, now: number): boolean {
    return now >= (this.cooldownUntil.get(rule) ?? -Infinity);
  }

  private setCooldown(rule: HealthRuleId, now: number, ms: number): void {
    this.cooldownUntil.set(rule, now + ms);
  }

  private markL1(rule: HealthRuleId, now: number): void {
    const arr = (this.l1Times.get(rule) ?? []).filter((t) => now - t < 60_000);
    arr.push(now);
    this.l1Times.set(rule, arr);
  }

  private l1CountInMinute(rule: HealthRuleId): number {
    return this.l1Times.get(rule)?.length ?? 0;
  }

  private logEvent(kind: string, level: "L1" | "L2" | "L3" | "lifeboat" | "info", message: string, result?: string, captureBoard = true): void {
    const scene = this.ctx.sceneSummary();
    let board: string | undefined;
    if (captureBoard) {
      try {
        board = this.ctx.levelStateJson();
      } catch { board = undefined; }
      if (board && board.length > 120_000) board = board.slice(0, 120_000);
    }
    appendHealthLog({
      ts: Date.now(),
      kind,
      level,
      message: message.slice(0, 2_000),
      sceneName: typeof scene.sceneName === "string" ? scene.sceneName : null,
      levelUrl: typeof scene.levelUrl === "string" ? scene.levelUrl : null,
      levelStateJson: board,
      result,
    });
  }

  private handleIssue(issue: HealthIssue, input: HealthCheckInput, now: number): void {
    if (!this.isCooled(issue.rule, now) && issue.rule !== "guide-orphan" && issue.rule !== "collectible-flow-desync") return;

    switch (issue.rule) {
      case "guide-orphan": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 5_000);
        const n = this.ctx.l1.reconcileGuide();
        if (n > 0) this.logEvent(issue.rule, "L1", issue.detail, `removed=${n}`, false);
        return;
      }
      case "collectible-flow-desync": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 5_000);
        if (this.ctx.l1.reconcileFlow()) this.logEvent(issue.rule, "L1", issue.detail, "reconciled", false);
        return;
      }
      case "camera-non-finite": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 3_000);
        if (this.ctx.l1.recoverCamera()) {
          this.logEvent(issue.rule, "L1", issue.detail, "camera-recovered");
          this.escalateIfRepeated(issue.rule, input, now, 3);
        }
        return;
      }
      case "stale-held-keys": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 5_000);
        this.ctx.l1.clearHeldKeys();
        this.logEvent(issue.rule, "L1", issue.detail, "keys-cleared", false);
        return;
      }
      case "blackout-stuck": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 8_000);
        this.ctx.l1.clearBlackout();
        this.logEvent(issue.rule, "L1", issue.detail, "blackout-cleared");
        return;
      }
      case "move-queue-stall": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 10_000);
        this.ctx.l1.clearMoveQueue();
        this.logEvent(issue.rule, "L1", issue.detail, "queue-cleared", false);
        return;
      }
      case "tiling-mismatch": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 5_000);
        this.ctx.l1.collapseTiling();
        this.logEvent(issue.rule, "L1", issue.detail, "tiling-collapsed");
        return;
      }
      case "main-loop-stall": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 8_000);
        this.ctx.l1.kickLoop();
        this.markL1(issue.rule, now);
        this.logEvent(issue.rule, "L1", issue.detail, "loop-kick");
        if (this.l1CountInMinute(issue.rule) >= 2) this.escalateAfterL1(issue.rule, input, now);
        return;
      }
      case "transition-stuck": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 15_000);
        this.ctx.l1.forceSettleTransition();
        this.markL1(issue.rule, now);
        this.logEvent(issue.rule, "L1", issue.detail, "transition-force-settled");
        if (this.l1CountInMinute(issue.rule) >= 2) this.escalateAfterL1(issue.rule, input, now);
        return;
      }
      case "listener-circuit":
      case "loop-exception-rate":
      case "window-error-storm": {
        if (!this.isCooled(issue.rule, now)) return;
        this.setCooldown(issue.rule, now, L1_COOLDOWN_MS[issue.rule] ?? 15_000);
        if (input.level) this.runL2(issue.rule, issue.detail, input, now);
        else this.runL3(issue.rule, issue.detail, input, now);
        return;
      }
    }
  }

  private escalateIfRepeated(rule: HealthRuleId, input: HealthCheckInput, now: number, limit: number): void {
    this.markL1(rule, now);
    if (this.l1CountInMinute(rule) >= limit) this.escalateAfterL1(rule, input, now);
  }

  private escalateAfterL1(rule: HealthRuleId, input: HealthCheckInput, now: number): void {
    this.l1Times.set(rule, []);
    if (input.level) this.runL2(rule, `L1 反复无效后升级：${rule}`, input, now);
    else this.runL3(rule, `L1 反复无效后升级：${rule}`, input, now);
  }

  private runL2(rule: HealthRuleId, detail: string, input: HealthCheckInput, now: number): void {
    const url = input.level?.levelUrl;
    if (!url || this.healingInProgress) return;
    if (!canAutoEnterLevel(this.ctx.sessionStore, now, url)) {
      // 同关反复坏：回主菜单并冷却本规则 2 分钟，绝不继续重试进这关
      this.setCooldown(rule, now, 120_000);
      this.logEvent(rule, "L2", detail, "url-blacklisted-to-menu");
      this.ctx.recoverToMenu();
      this.ctx.toast("该关卡多次运行异常，已切回主菜单避免反复重载");
      return;
    }
    const prevL2 = this.lastL2At.get(url) ?? -Infinity;
    if (now - prevL2 < 60_000) {
      this.runL3(rule, `同关 60s 内重复 L2 无效：${detail}`, input, now);
      return;
    }
    this.lastL2At.set(url, now);
    recordAutoLevelAttempt(this.ctx.sessionStore, now, url);
    this.setCooldown(rule, now, 60_000);
    this.logEvent(rule, "L2", detail, "rebuilding");
    this.healingInProgress = true;
    void this.ctx.l2
      .rebuildCurrentLevel()
      .then((ok) => {
        if (ok) this.ctx.toast("本关运行异常，已自动重置本关（不影响通关与收藏进度）");
      })
      .catch((error) => console.error("[health] L2 重建异常", error))
      .finally(() => {
        this.healingInProgress = false;
      });
  }

  private runL3(rule: HealthRuleId, detail: string, input: HealthCheckInput, now: number): void {
    if (!canAutoReload(this.ctx.sessionStore, now)) {
      this.logEvent(rule, "lifeboat", detail, "reload-breaker-open", false);
      this.ctx.openLifeboat("auto-reload-breaker", () => this.buildReportJson(rule));
      return;
    }
    let resumeKind: "level" | "menu" = "menu";
    if (input.level?.levelUrl && canAutoEnterLevel(this.ctx.sessionStore, now, input.level.levelUrl)) {
      resumeKind = "level";
      recordAutoLevelAttempt(this.ctx.sessionStore, now, input.level.levelUrl);
      writeResumeIntent(this.ctx.sessionStore, { kind: "level", url: input.level.levelUrl, ts: now });
    } else {
      writeResumeIntent(this.ctx.sessionStore, { kind: "menu", ts: now });
    }
    recordAutoReload(this.ctx.sessionStore, now);
    this.logEvent(rule, "L3", detail, `reload-${resumeKind}`);
    this.ctx.reloadPage();
  }

  /** 手动打开救生面板（手势/菜单横幅/启动异常）时也先留证一份现场。 */
  triggerManualLifeboat(reason: string): void {
    this.logEvent("manual-lifeboat", "lifeboat", reason, "opened", true);
    this.ctx.openLifeboat(reason, () => this.buildReportJson(reason));
  }

  /** 构造完整诊断报告 JSON（供救生面板与设置页导出共用）。 */
  buildReportJson(trigger: string, options: { includeFullSaves?: boolean } = {}): string {
    const buffers = getBlackboxBuffers();
    const levelStateRaw = options && trigger ? this.safeLevelJson() : undefined;
    let parsedBoard: unknown = undefined;
    if (levelStateRaw) {
      try { parsedBoard = JSON.parse(levelStateRaw); } catch { parsedBoard = levelStateRaw.slice(0, 100_000); }
    }
    let fullSavesRaw: string | undefined;
    if (options.includeFullSaves && typeof localStorage !== "undefined") {
      try { fullSavesRaw = localStorage.getItem("parallel:saves") ?? undefined; } catch { /* ignore */ }
    }
    const report = buildDiagnosticReport({
      trigger,
      error: buffers.recentErrors.length > 0 ? { message: buffers.recentErrors.at(-1)!.text } : undefined,
      scene: this.ctx.sceneSummary(),
      levelStateJson: parsedBoard,
      recentErrors: buffers.recentErrors,
      recentInputs: buffers.recentInputs,
      recentSelfHeals: loadHealthLog().slice(-10),
      ...(fullSavesRaw ? { fullSavesRaw } : {}),
    });
    return serializeReportCapped(report, 120_000);
  }

  private safeLevelJson(): string | undefined {
    try {
      return this.ctx.levelStateJson();
    } catch {
      return undefined;
    }
  }

  /** 供设置页/启动横幅读取的统计摘要。 */
  static summaryStats(): { totalRecords: number; lastRecords: ReturnType<typeof loadHealthLog>; recentAutoHeals: number } {
    const records = loadHealthLog();
    const recentAutoHeals = records.filter(
      (r) => r.level === "L1" || r.level === "L2" || r.level === "L3",
    ).length;
    return { totalRecords: records.length, lastRecords: records.slice().reverse(), recentAutoHeals };
  }

  /** 标记启动完成（清除 booting 标记，避免下次启动误判上次启动崩溃）。 */
  static markBootOk(store: KeyValueStore): void {
    const data = loadHealthSession(store);
    data.booting = false;
    saveHealthSession(store, data);
  }
}
