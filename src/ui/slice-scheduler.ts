/**
 * 预算分片调度器：把预测/预构建的重 CPU 工作切成小步，在 rAF 空闲预算内执行，
 * 避免为「预测下一页/下一张卡」制造新的单帧尖刺卡顿。
 * 纯调度逻辑可经 pump(nowMs) 手动驱动（单测用注入时钟精确验证预算与优先级）。
 */
export interface SliceHandle {
  cancel: () => void;
}

interface SliceItem {
  id: number;
  group: string | undefined;
  priority: number;
  seq: number;
  work: () => boolean;
  cancelled: boolean;
}

export class SliceScheduler {
  private items: SliceItem[] = [];
  private nextId = 1;
  private seqCounter = 0;
  private rafId: number | null = null;

  constructor(
    private readonly budgetMs = 3.5,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get size(): number {
    return this.items.filter((it) => !it.cancelled).length;
  }

  /** 提交分片任务：work 每次执行一小步，返回 true 表示全部完成。返回可取消句柄。 */
  schedule(
    work: () => boolean,
    opts: { priority?: number; group?: string } = {},
  ): SliceHandle {
    const item: SliceItem = {
      id: this.nextId++,
      group: opts.group,
      priority: opts.priority ?? 0,
      seq: this.seqCounter++,
      work,
      cancelled: false,
    };
    this.items.push(item);
    this.sortItems();
    this.ensurePump();
    let done = false;
    return {
      cancel: () => {
        if (done) return;
        done = true;
        item.cancelled = true;
        this.compact();
      },
    };
  }

  cancelGroup(group: string): void {
    let touched = false;
    for (const it of this.items) {
      if (it.group === group && !it.cancelled) {
        it.cancelled = true;
        touched = true;
      }
    }
    if (touched) this.compact();
  }

  /** 单帧预算泵：至少执行 1 步（防单步超时永远不推进），累计耗时达 budgetMs 即让出本帧。 */
  pump(): void {
    const start = this.now();
    this.compact();
    let ran = 0;
    while (this.items.length > 0) {
      const elapsed = this.now() - start;
      if (ran > 0 && elapsed >= this.budgetMs) break;
      const item = this.items[0];
      if (item.cancelled) {
        this.items.shift();
        continue;
      }
      // 只取走首项执行，未完成则重新插回（保持其它任务每拍轮转，避免单一任务饿死后序任务）
      this.items.shift();
      const finished = item.work();
      if (!item.cancelled && !finished) {
        // 重新按优先级插回（同级排未执行同级之后实现公平轮转，但始终排在低优先级之前）
        const pos = this.items.findIndex((other) => other.priority < item.priority);
        if (pos < 0) this.items.push(item);
        else this.items.splice(pos, 0, item);
      }
      ran++;
    }
  }

  private sortItems(): void {
    this.items.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  }

  private compact(): void {
    if (this.items.some((it) => it.cancelled)) {
      this.items = this.items.filter((it) => !it.cancelled);
    }
  }

  private ensurePump(): void {
    if (typeof window === "undefined" || this.rafId !== null) return;
    const tick = () => {
      this.rafId = null;
      this.pump();
      if (this.items.length > 0) this.ensurePump();
    };
    this.rafId = window.requestAnimationFrame(tick);
  }
}

/** 全局共享的界面预构建分片调度器（默认每帧 ~3.5ms 预算）。 */
export const sliceScheduler = new SliceScheduler(3.5);
