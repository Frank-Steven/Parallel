export type AtmosphereMode = "none" | "breath" | "stars" | "embrace";

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

interface DustMote {
  /** 归一化坐标 [0, 1] */
  x: number;
  y: number;
  /** 半径（px） */
  r: number;
  /** 缓慢上浮速度（画布高度比例/秒） */
  vy: number;
  /** 轻微横向漂移振幅与相位 */
  driftAmp: number;
  phase: number;
  /** 闪烁呼吸频率（rad/s） */
  twinkleFreq: number;
  /** 0 = 暖白, 1 = Albert 暖金, 2 = Kai 清青 */
  tone: 0 | 1 | 2;
}

function rgbOf(hex: number): [number, number, number] {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

function rgba(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha)).toFixed(4)})`;
}

/**
 * 终末之诗第 6 幕“宇宙与呼吸”诗意氛围层（Canvas 2D，mix-blend-mode: screen）：
 * - 极克制的双色呼吸晕光（暖金 / 清青，7.5s 正弦缓慢吐纳）
 * - 缓慢上浮、独立相位明暗的细微星尘（无突兀闪烁）
 * - 「拥抱自己」段落中连接 Albert 与 Kai 的柔光同频弧线与游动光点
 */
export class EndPoemAtmosphere {
  readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly colorA: [number, number, number];
  private readonly colorB: [number, number, number];
  private readonly motes: DustMote[] = [];
  private masterAlpha = 0;
  private starsAlpha = 0;
  private threadAlpha = 0;
  private elapsed = 0;
  private width = 0;
  private height = 0;

  constructor(colorA: number, colorB: number) {
    this.canvas.className = "end-poem-atmosphere";
    this.ctx = this.canvas.getContext("2d");
    this.colorA = rgbOf(colorA);
    this.colorB = rgbOf(colorB);

    // 确定性伪随机星尘分布，视觉均匀克制
    let seed = 20261225;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    for (let i = 0; i < 34; i++) {
      const tonePick = i % 5;
      this.motes.push({
        x: rand(),
        y: rand(),
        r: 0.9 + rand() * 1.9,
        vy: 0.008 + rand() * 0.016,
        driftAmp: 0.006 + rand() * 0.012,
        phase: rand() * Math.PI * 2,
        twinkleFreq: 0.55 + rand() * 0.85,
        tone: tonePick === 0 ? 1 : tonePick === 1 ? 2 : 0,
      });
    }
  }

  tick(
    dt: number,
    mode: AtmosphereMode,
    area: { x: number; y: number; w: number; h: number },
    charA: ScreenPoint | null,
    charB: ScreenPoint | null,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const targetMaster = mode === "none" ? 0 : 1;
    const targetStars = mode === "stars" || mode === "embrace" ? 1 : mode === "breath" ? 0.55 : 0;
    const targetThread = mode === "embrace" ? 1 : 0;

    const blend = 1 - Math.exp(-dt * 1.4);
    this.masterAlpha += (targetMaster - this.masterAlpha) * blend;
    this.starsAlpha += (targetStars - this.starsAlpha) * blend;
    this.threadAlpha += (targetThread - this.threadAlpha) * blend;

    if (this.masterAlpha < 0.003 && targetMaster === 0) {
      if (this.width > 0 && this.height > 0) {
        ctx.clearRect(0, 0, this.width, this.height);
      }
      return;
    }

    this.ensureSize();
    this.elapsed += dt;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    // 1. 双色深空呼吸晕光（~7.5 秒完整正弦吐纳，极低透明度）
    const breath = 0.5 + 0.5 * Math.sin(this.elapsed * ((Math.PI * 2) / 7.5));
    const glowAlpha = (0.042 + 0.046 * breath) * this.masterAlpha;
    const leftX = area.x + area.w * 0.24;
    const rightX = area.x + area.w * 0.76;
    const midY = area.y + area.h * 0.5;
    const radius = Math.max(area.w, area.h) * (0.42 + 0.04 * breath);

    this.drawRadialGlow(ctx, leftX, midY - area.h * 0.05, radius, this.colorA, glowAlpha);
    this.drawRadialGlow(ctx, rightX, midY + area.h * 0.05, radius, this.colorB, glowAlpha);

    // 2. 缓慢上浮的细微星尘（无突兀白闪）
    if (this.starsAlpha > 0.01) {
      const dustBase = this.masterAlpha * this.starsAlpha;
      for (const m of this.motes) {
        m.y -= m.vy * dt;
        if (m.y < -0.04) m.y += 1.08;
        const px = area.x + (m.x + Math.sin(this.elapsed * 0.35 + m.phase) * m.driftAmp) * area.w;
        const py = area.y + m.y * area.h;
        const shimmer = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(this.elapsed * m.twinkleFreq + m.phase));
        const alpha = (0.14 + 0.32 * shimmer) * dustBase;
        const rgb: [number, number, number] =
          m.tone === 1 ? this.colorA : m.tone === 2 ? this.colorB : [234, 240, 255];

        const halo = ctx.createRadialGradient(px, py, 0, px, py, m.r * 3.2);
        halo.addColorStop(0, rgba(rgb, alpha));
        halo.addColorStop(1, rgba(rgb, 0));
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(px, py, m.r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. 「拥抱自己」段落：连接两位角色的柔光同频弧线与游动微光
    if (this.threadAlpha > 0.01 && charA && charB) {
      const a = this.masterAlpha * this.threadAlpha;
      const cx = (charA.x + charB.x) / 2;
      const sag = Math.sin(this.elapsed * 0.65) * 14 - 22;
      const cy = (charA.y + charB.y) / 2 + sag;

      const grad = ctx.createLinearGradient(charA.x, charA.y, charB.x, charB.y);
      grad.addColorStop(0, rgba(this.colorA, 0));
      grad.addColorStop(0.18, rgba(this.colorA, 0.22 * a));
      grad.addColorStop(0.5, rgba([240, 245, 255], 0.28 * a));
      grad.addColorStop(0.82, rgba(this.colorB, 0.22 * a));
      grad.addColorStop(1, rgba(this.colorB, 0));

      ctx.save();
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(charA.x, charA.y);
      ctx.quadraticCurveTo(cx, cy, charB.x, charB.y);
      ctx.stroke();

      // 沿弧线缓缓游动的 3 颗微光点
      for (let i = 0; i < 3; i++) {
        const t = ((this.elapsed * 0.14 + i / 3) % 1);
        const inv = 1 - t;
        const bx = inv * inv * charA.x + 2 * inv * t * cx + t * t * charB.x;
        const by = inv * inv * charA.y + 2 * inv * t * cy + t * t * charB.y;
        const edgeFade = Math.sin(t * Math.PI);
        const beadAlpha = 0.5 * edgeFade * a;
        const beadRgb: [number, number, number] = t < 0.5 ? this.colorA : this.colorB;
        const g = ctx.createRadialGradient(bx, by, 0, bx, by, 7);
        g.addColorStop(0, rgba(beadRgb, beadAlpha));
        g.addColorStop(1, rgba(beadRgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx, by, 7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  dispose(): void {
    this.canvas.remove();
  }

  private drawRadialGlow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    rgb: [number, number, number],
    alpha: number,
  ): void {
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0, rgba(rgb, alpha));
    g.addColorStop(0.55, rgba(rgb, alpha * 0.35));
    g.addColorStop(1, rgba(rgb, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  private ensureSize(): void {
    const parent = this.canvas.parentElement;
    const w = parent ? parent.clientWidth : window.innerWidth;
    const h = parent ? parent.clientHeight : window.innerHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.width = w;
    this.height = h;
  }
}
