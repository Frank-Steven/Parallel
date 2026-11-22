/**
 * three.js layer 池：地图按 layer 分派给各自的录制相机（只录本图内容），
 * layer 0 保留给直渲恒可见的缺省层，1..MAX_LAYER 循环分配。
 *
 * 修复的缺陷：原先用单调递增计数器分配，地图撤下后不归还——而 three.js
 * 的 Layers.set(n) 掩码是 1 << n，n ≥ 32 时按 32 位回绕（layer 32 =
 * layer 0），连玩数个多图关卡后新图内容会被录进错误的录制纹理
 * （docs/renderer-robustness.md 1.1）。池化后同时在线的 layer 数有设计
 * 上界（槽位数 + parabox 目标链，远小于 31），永不耗尽；耗尽也显式报错
 * 而不是静默回绕。
 */

/** three.js 可用的最大 layer（掩码 32 位，0 为缺省层） */
export const MAX_LAYER = 31;

export class LayerPool {
  private readonly used = new Map<string, number>();

  /** 分配（或取回已持有的）layer：取最小空闲号，旧图撤下后新图复用其
   *  layer；耗尽时报错并回落 layer 0（可见性错乱但无掩码回绕，日志可查）。 */
  acquire(key: string): number {
    const held = this.used.get(key);
    if (held !== undefined) return held;
    let layer = 0;
    for (let candidate = 1; candidate <= MAX_LAYER; candidate++) {
      if (!this.containsLayer(candidate)) {
        layer = candidate;
        break;
      }
    }
    if (layer === 0) {
      console.error(`LayerPool: layer 耗尽（>${MAX_LAYER}），${key} 回落 layer 0`);
    }
    this.used.set(key, layer);
    return layer;
  }

  /** 归还 layer（未持有为空操作）。 */
  release(key: string): void {
    this.used.delete(key);
  }

  /** 已持有的 layer（未持有为 undefined；调用方决定回落策略）。 */
  get(key: string): number | undefined {
    return this.used.get(key);
  }

  keys(): IterableIterator<string> {
    return this.used.keys();
  }

  private containsLayer(layer: number): boolean {
    for (const used of this.used.values()) if (used === layer) return true;
    return false;
  }
}
