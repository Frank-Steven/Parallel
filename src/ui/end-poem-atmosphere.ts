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

/** 氛围层渲染分辨率缩放（柔和光晕与微尘半分辨率渲染即可，像素填充量降为 1/16） */
const ATMOSPHERE_SCALE = 0.5;

function rgbOf(hex: number): [number, number, number] {
  return [(hex >> 16) & 0xff, (hex >> 8) & 0xff, hex & 0xff];
}

function rgba(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha)).toFixed(4)})`;
}

/** 一次性预烘焙径向柔光离屏精灵，避免每帧创建 createRadialGradient。 */
function bakeRadialSprite(size: number, rgb: [number, number, number]): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  if (!ctx) return c;
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  g.addColorStop(0, rgba(rgb, 1));
  g.addColorStop(0.45, rgba(rgb, 0.36));
  g.addColorStop(1, rgba(rgb, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return c;
}

/**
 * 终末之诗第 6 幕“宇宙与呼吸”诗意氛围层（高性能预烘焙 Canvas 2D）：
 * - 半分辨率渲染 + 普通 alpha 合成（无全屏 mix-blend-mode 回读开销）
 * - 构造期预烘焙光晕与星尘精灵，每帧仅 drawImage，零 createRadialGradient
 * - 包含双色呼吸晕光、缓慢上浮微尘以及「拥抱自己」段的同频柔光弧线
 */
export class EndPoemAtmosphere {
  readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly colorA: [number, number, number];
  private readonly colorB: [number, number, number];
  private readonly glowA: HTMLCanvasElement;
  private readonly glowB: HTMLCanvasElement;
  private readonly moteSprites: readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement];
  private readonly motes: DustMote[] = [];
  private masterAlpha = 0;
  private starsAlpha = 0;
  private threadAlpha = 0;
  private elapsed = 0;
  private width = 0;
  private height = 0;
  private active = false;

  constructor(colorA: number, colorB: number) {
    this.canvas.className = "end-poem-atmosphere";
    this.ctx = this.canvas.getContext("2d");
    this.colorA = rgbOf(colorA);
    this.colorB = rgbOf(colorB);
    this.glowA = bakeRadialSprite(128, this.colorA);
    this.glowB = bakeRadialSprite(128, this.colorB);
    this.moteSprites = [
      bakeRadialSprite(24, [234, 240, 255]),
      bakeRadialSprite(24, this.colorA),
      bakeRadialSprite(24, this.colorB),
    ];

    let seed = 20261225;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    for (let i = 0; i < 28; i++) {
      const tonePick = i % 5;
      this.motes.push({
        x: rand(),
        y: rand(),
        r: 1.0 + rand() * 1.8,
        vy: 0.008 + rand() * 0.015,
        driftAmp: 0.006 + rand() * 0.011,
        phase: rand() * Math.PI * 2,
        twinkleFreq: 0.55 + rand() * 0.8,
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

    if (this.masterAlpha < 0.004 && targetMaster === 0) {
      if (this.active && this.width > 0 && this.height > 0) {
        ctx.clearRect(0, 0, this.width, this.height);
        this.active = false;
      }
      return;
    }
    this.active = true;

    this.ensureSize();
    this.elapsed += dt;
    ctx.clearRect(0, 0, this.width, this.height);

    // 1. 双色深空呼吸晕光（~7.5 秒正弦吐纳，drawImage 零渐变构建开销）
    const breath = 0.5 + 0.5 * Math.sin(this.elapsed * ((Math.PI * 2) / 7.5));
    const glowAlpha = (0.045 + 0.045 * breath) * this.masterAlpha;
    const leftX = area.x + area.w * 0.24;
    const rightX = area.x + area.w * 0.76;
    const midY = area.y + area.h * 0.5;
    const radius = Math.max(area.w, area.h) * (0.4 + 0.035 * breath);

    ctx.globalAlpha = glowAlpha;
    ctx.drawImage(this.glowA, leftX - radius, midY - area.h * 0.05 - radius, radius * 2, radius * 2);
    ctx.drawImage(this.glowB, rightX - radius, midY + area.h * 0.05 - radius, radius * 2, radius * 2);

    // 2. 缓慢上浮的细微星尘（预烘焙精灵 drawImage）
    if (this.starsAlpha > 0.01) {
      const dustBase = this.masterAlpha * this.starsAlpha;
      for (const m of this.motes) {
        m.y -= m.vy * dt;
        if (m.y < -0.04) m.y += 1.08;
        const px = area.x + (m.x + Math.sin(this.elapsed * 0.35 + m.phase) * m.driftAmp) * area.w;
        const py = area.y + m.y * area.h;
        const shimmer = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(this.elapsed * m.twinkleFreq + m.phase));
        const size = m.r * 6.4;
        ctx.globalAlpha = (0.14 + 0.32 * shimmer) * dustBase;
        ctx.drawImage(this.moteSprites[m.tone], px - size / 2, py - size / 2, size, size);
      }
    }

    // 3. 「拥抱自己」段落：连接两位角色的柔光同频弧线与游动微光
    if (this.threadAlpha > 0.01 && charA && charB) {
      const a = this.masterAlpha * this.threadAlpha;
      const cx = (charA.x + charB.x) / 2;
      const sag = Math.sin(this.elapsed * 0.65) * 14 - 22;
      const cy = (charA.y + charB.y) / 2 + sag;

      ctx.globalAlpha = 1;
      const grad = ctx.createLinearGradient(charA.x, charA.y, charB.x, charB.y);
      grad.addColorStop(0, rgba(this.colorA, 0));
      grad.addColorStop(0.18, rgba(this.colorA, 0.22 * a));
      grad.addColorStop(0.5, rgba([240, 245, 255], 0.28 * a));
      grad.addColorStop(0.82, rgba(this.colorB, 0.22 * a));
      grad.addColorStop(1, rgba(this.colorB, 0));

      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(charA.x, charA.y);
      ctx.quadraticCurveTo(cx, cy, charB.x, charB.y);
      ctx.stroke();

      for (let i = 0; i < 3; i++) {
        const t = (this.elapsed * 0.14 + i / 3) % 1;
        const inv = 1 - t;
        const bx = inv * inv * charA.x + 2 * inv * t * cx + t * t * charB.x;
        const by = inv * inv * charA.y + 2 * inv * t * cy + t * t * charB.y;
        const edgeFade = Math.sin(t * Math.PI);
        const sprite = t < 0.5 ? this.moteSprites[1] : this.moteSprites[2];
        ctx.globalAlpha = 0.5 * edgeFade * a;
        ctx.drawImage(sprite, bx - 7, by - 7, 14, 14);
      }
    }

    ctx.globalAlpha = 1;
  }

  dispose(): void {
    this.canvas.remove();
  }

  private ensureSize(): void {
    const parent = this.canvas.parentElement;
    const w = parent ? parent.clientWidth : window.innerWidth;
    const h = parent ? parent.clientHeight : window.innerHeight;
    if (w <= 0 || h <= 0) return;
    const pw = Math.max(1, Math.round(w * ATMOSPHERE_SCALE));
    const ph = Math.max(1, Math.round(h * ATMOSPHERE_SCALE));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.ctx?.setTransform(ATMOSPHERE_SCALE, 0, 0, ATMOSPHERE_SCALE, 0, 0);
    }
    this.width = w;
    this.height = h;
  }
}
