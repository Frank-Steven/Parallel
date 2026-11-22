import type { WorldRenderer } from "../renderer/world";

/**
 * 开发诊断·帧探针（?probe 开启）：逐帧把画布缩略采样进环形缓冲，
 * 检测「单帧异常」——某帧与前后帧的差异远超邻帧间差异（平滑动画的
 * 帧间差是连续的，跳变帧表现为差异尖峰）。触发后把最近若干帧的缩略图
 * 与当帧渲染状态画进 DOM 覆盖层，直接目视定位异常帧。
 * 也会在每次转场收尾（黑场从盖满回到全亮）时自动回放整段转场。
 * 人工复核：F9 随时调出/收起覆盖层。
 * 仅开发用：不开启时零开销（监听器都不注册）。
 */

interface ProbeFrame {
  url: string;
  diff: number;
  speckle: number;
  state: Record<string, unknown>;
}

const RING = 180;
const SAMPLE_W = 200;
/** 差异尖峰判定：超过近期均值倍数与绝对下限才标记（转场平滑变化不触发） */
const SPIKE_RATIO = 3.5;
const SPIKE_FLOOR = 12;
const AUTO_COOLDOWN_MS = 4000;

/** 导航与键盘事件留痕：无输入的自发场景切换可由调用栈定位发起者 */
const navLog: string[] = [];
const keyLog: string[] = [];

export class FrameProbe {
  private readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D;
  private readonly ring: ProbeFrame[] = [];
  private prev: Uint8ClampedArray | null = null;
  private diffEma = 0;
  private prevSpeckle: number | null = null;
  private prevPrevSpeckle: number | null = null;
  private overlay: HTMLElement | null = null;
  private lastAuto = 0;
  private frameNo = 0;
  private wasBlack = false;

  constructor(private readonly world: WorldRenderer) {
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
    world.addFrameListener(() => this.onFrame());
    window.addEventListener("keydown", (event) => {
      if (event.key === "F9") {
        event.preventDefault();
        this.toggle();
      }
    });
    (window as unknown as { __navHook?: (from: string | null, to: string) => void }).__navHook =
      (from, to) => {
        const stack = (new Error().stack ?? "").split("\n").slice(1, 6).join("\n");
        navLog.push(`t=${(performance.now() / 1000).toFixed(1)}s ${from ?? "?"} → ${to}\n${stack}`);
        if (navLog.length > 12) navLog.shift();
      };
    window.addEventListener(
      "keydown",
      (event) => {
        keyLog.push(
          `t=${(performance.now() / 1000).toFixed(1)}s key=${event.key} ` +
            `target=${(event.target as HTMLElement | null)?.tagName ?? "?"}`,
        );
        if (keyLog.length > 12) keyLog.shift();
      },
      true,
    );
  }

  private onFrame(): void {
    const source = this.world.debugCanvas();
    if (source.width === 0 || source.height === 0) return;
    const w = SAMPLE_W;
    const h = Math.max(1, Math.round((SAMPLE_W * source.height) / source.width));
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx.drawImage(source, 0, 0, w, h);
    const pixels = this.ctx.getImageData(0, 0, w, h).data;
    let diff = 0;
    let speckle = 0;
    for (let i = 0; i < pixels.length; i += 16) {
      const lum = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
      // 「星点」亮度带：比夜空亮、比角色/UI 暗的中等亮点计数（星空可视性探针）
      if (lum > 34 && lum < 150) speckle++;
      if (this.prev && this.prev.length === pixels.length) {
        const pl = (this.prev[i] + this.prev[i + 1] + this.prev[i + 2]) / 3;
        diff += Math.abs(lum - pl);
      }
    }
    const n = Math.ceil(pixels.length / 16);
    diff /= n;
    this.prev = pixels.slice();
    const state = this.world.debugFrameState();
    this.ring.push({ url: this.canvas.toDataURL("image/png"), diff, speckle, state });
    if (this.ring.length > RING) this.ring.shift();
    this.frameNo++;

    const blackout = Number(state.blackout ?? 0);
    // 转场收尾自动回放：黑场曾盖满、如今全亮——环形缓冲正好装下整段转场
    if (this.wasBlack && blackout < 0.02) {
      this.wasBlack = false;
      if (!this.overlay) this.show(null);
    } else if (blackout > 0.98) {
      this.wasBlack = true;
    }

    // 尖峰 = 本帧差异远超近期平滑水平（且近期确实有画面变化，排除静止后的首帧）
    const spike =
      diff > SPIKE_FLOOR && this.diffEma > 0.5 && diff > this.diffEma * SPIKE_RATIO;
    this.diffEma = this.diffEma === 0 ? diff : this.diffEma * 0.9 + diff * 0.1;
    // 星点计数「深 V」：上一帧相对前后两邻帧都是悬崖（黑场渐隐是单调下行，
    // 不会次帧反弹——瞬时消失又恢复才是异常；判定比异常帧晚一帧）
    const starDip =
      this.prevSpeckle !== null &&
      this.prevPrevSpeckle !== null &&
      this.prevSpeckle < this.prevPrevSpeckle * 0.3 &&
      this.prevSpeckle < speckle * 0.3 &&
      Math.min(this.prevPrevSpeckle, speckle) > 60;
    this.prevPrevSpeckle = this.prevSpeckle;
    this.prevSpeckle = speckle;
    if ((spike || starDip) && performance.now() - this.lastAuto > AUTO_COOLDOWN_MS) {
      this.lastAuto = performance.now();
      this.show(this.ring.length - 2);
    }
  }

  private toggle(): void {
    if (this.overlay) {
      this.overlay.remove();
      this.overlay = null;
    } else {
      this.show(null);
    }
  }

  private show(flagged: number | null): void {
    this.overlay?.remove();
    const overlay = document.createElement("div");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:99999;overflow:auto;background:rgba(0,0,0,.88);" +
      "color:#9fd;font:10px/1.4 monospace;padding:10px;pointer-events:auto;";
    const title = document.createElement("div");
    title.textContent = `帧探针 · 最近 ${this.ring.length} 帧（旧→新）· F9 关闭 · 帧号 ${this.frameNo}`;
    title.style.cssText = "margin-bottom:6px;color:#fff;font-size:12px;";
    overlay.appendChild(title);
    const logs = document.createElement("pre");
    logs.textContent =
      `== 导航 ==\n${navLog.length ? navLog.join("\n--\n") : "（空）"}\n` +
      `== 按键 ==\n${keyLog.length ? keyLog.join("\n") : "（空）"}`;
    logs.style.cssText = "margin:0 0 8px;color:#fd8;font-size:10px;white-space:pre-wrap;";
    overlay.appendChild(logs);
    const grid = document.createElement("div");
    grid.style.cssText = "display:flex;flex-wrap:wrap;gap:4px;";
    this.ring.forEach((frame, i) => {
      const cell = document.createElement("div");
      cell.style.cssText =
        "width:106px;" +
        (i === flagged ? "outline:2px solid #f44;" : "") +
        (i === this.ring.length - 1 ? "outline:2px solid #4f4;" : "");
      const img = document.createElement("img");
      img.src = frame.url;
      img.style.cssText = "width:106px;display:block;image-rendering:pixelated;";
      const cap = document.createElement("div");
      const ago = this.ring.length - 1 - i;
      cap.textContent =
        `-${ago} d=${frame.diff.toFixed(1)} s=${frame.speckle}\n` +
        Object.entries(frame.state)
          .map(([k, v]) => `${k}=${v}`)
          .join(" ");
      cap.style.cssText = "white-space:pre-wrap;word-break:break-all;";
      cell.append(img, cap);
      grid.appendChild(cell);
    });
    overlay.appendChild(grid);
    document.body.appendChild(overlay);
    this.overlay = overlay;
  }
}
