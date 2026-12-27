/**
 * 「摸鱼观察员」计时器：在「可游走菜单且无弹窗」且用户完全没有任何操作（键鼠、触摸、滚轮、手柄合成键）时
 * 连续计时；一旦出现操作、弹窗、转场或进入关卡，立即清零重新计时。达到阈值只触发一次。
 */

export const IDLE_WATCHER_TIMEOUT_MS = 20_000;

export interface IdleWatcherOptions {
  canCount: () => boolean;
  onTrigger: () => void;
  timeoutMs?: number;
  pollMs?: number;
  now?: () => number;
}

export class IdleWatcherTimer {
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly nowFn: () => number;
  private lastActiveAt: number;
  private triggered = false;
  private intervalId: number | null = null;

  constructor(private readonly opts: IdleWatcherOptions) {
    this.timeoutMs = opts.timeoutMs ?? IDLE_WATCHER_TIMEOUT_MS;
    this.pollMs = opts.pollMs ?? 200;
    this.nowFn = opts.now ?? (() => performance.now());
    this.lastActiveAt = this.nowFn();
  }

  get done(): boolean {
    return this.triggered;
  }

  /** 用户发生任意操作时调用（公开以便测试直接驱动）。 */
  notifyActivity(): void {
    this.lastActiveAt = this.nowFn();
  }

  /** 按当前时间与条件推进计时（供内部轮询与单测直接调用）。 */
  tick(): void {
    if (this.triggered) return;
    const now = this.nowFn();
    if (!this.opts.canCount()) {
      this.lastActiveAt = now;
      return;
    }
    if (now - this.lastActiveAt >= this.timeoutMs) {
      this.triggered = true;
      this.opts.onTrigger();
    }
  }

  private onUserActivity = (): void => {
    this.notifyActivity();
  };

  private onVisibility = (): void => {
    this.notifyActivity();
  };

  start(): void {
    if (this.intervalId !== null || this.triggered) return;
    if (typeof window !== "undefined") {
      const opts = { capture: true, passive: true } as const;
      for (const type of ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"] as const) {
        window.addEventListener(type, this.onUserActivity, opts);
      }
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", this.onVisibility);
      }
      this.intervalId = window.setInterval(() => this.tick(), this.pollMs);
    }
  }

  dispose(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (typeof window !== "undefined") {
      for (const type of ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"] as const) {
        window.removeEventListener(type, this.onUserActivity, true);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this.onVisibility);
      }
    }
  }
}
