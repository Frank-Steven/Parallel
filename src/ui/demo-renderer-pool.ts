import { WorldRenderer } from "../renderer/world";

export interface DemoPoolAcquireOptions {
  pixelRatioProvider?: () => number;
  recorderMaxTexel?: number;
  maxFps?: number;
}

/**
 * 可复用 WorldRenderer 池：跨卡片切换、终末之诗内嵌场景进出视口、弹窗重开时
 * 复用同一个 WebGLRenderer/WebGL2 上下文与已编译着色器缓存。
 * release 时彻底清理场景内容、挂起渲染循环并从 DOM 摘下 canvas，保留上下文待命。
 */
export class DemoRendererPool {
  private readonly idle: WorldRenderer[] = [];
  private readonly inUse = new Set<WorldRenderer>();
  private readonly pooled = new Set<WorldRenderer>();
  private disposed = false;

  constructor(
    private readonly capacity = 5,
    private readonly maxIdle = 2,
  ) {}

  get stats(): { idle: number; inUse: number; total: number } {
    return { idle: this.idle.length, inUse: this.inUse.size, total: this.pooled.size };
  }

  acquire(host: HTMLElement, opts: DemoPoolAcquireOptions = {}): WorldRenderer {
    if (this.disposed) throw new Error("DemoRendererPool 已销毁");
    const pixelRatioProvider = opts.pixelRatioProvider ?? defaultDemoPixelRatioProvider;
    let world = this.idle.pop();
    if (world) {
      world.reattach(host, pixelRatioProvider);
      world.setPaused(false);
      this.inUse.add(world);
      return world;
    }
    if (this.pooled.size >= this.capacity) {
      // 并发超池容量时临时新建不入池实例，release 时直接销毁防上下文膨胀
      const temp = new WorldRenderer(host, {
        recorderMaxTexel: opts.recorderMaxTexel ?? 256,
        pixelRatioProvider,
        maxFps: opts.maxFps,
      });
      this.inUse.add(temp);
      return temp;
    }
    world = new WorldRenderer(host, {
      recorderMaxTexel: opts.recorderMaxTexel ?? 256,
      pixelRatioProvider,
      maxFps: opts.maxFps,
    });
    this.pooled.add(world);
    this.inUse.add(world);
    return world;
  }

  release(world: WorldRenderer): void {
    this.inUse.delete(world);
    if (!this.pooled.has(world) || this.disposed || this.idle.includes(world)) {
      if (world !== undefined) {
        this.pooled.delete(world);
        world.dispose();
      }
      return;
    }
    world.resetForReuse();
    world.setPaused(true);
    world.canvas.remove();
    this.idle.push(world);
    // 空闲保活上限：弹窗 1 + 终末之诗常态最多 1~2 幕并发即可覆盖全部热路径，
    // 超出的上下文立即销毁，避免池在峰值后长期锁住多个空闲 GPU 上下文
    while (this.idle.length > this.maxIdle) {
      const evict = this.idle.shift()!;
      this.pooled.delete(evict);
      evict.dispose();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const w of [...this.pooled]) w.dispose();
    this.pooled.clear();
    this.idle.length = 0;
    this.inUse.clear();
  }
}

export function defaultDemoPixelRatioProvider(host?: HTMLElement | null): number {
  const panel = (host ?? document.body)?.closest?.(".collectible-panel") as HTMLElement | null;
  const fitScale = panel
    ? parseFloat(getComputedStyle(panel).getPropertyValue("--fit-scale")) || 1
    : 1;
  const dpr = window.devicePixelRatio || 1;
  return Math.min(2.5, Math.max(1.5, dpr * fitScale * 1.15));
}

/** 全局共享池（容量 5：弹窗 1 + 终末之诗最多 2~3 个内嵌场景 + 余量），全局常驻不主动销毁。 */
export const demoRendererPool = new DemoRendererPool(5);
