import { RARE_TIPS, TRANSITION_TIPS, type TipItem } from "./tips-data";

export interface TipDeckOptions {
  /** 稀有签独立抽取概率（默认 0.06） */
  rareChance?: number;
  random?: () => number;
}

/**
 * 洗牌袋抽取：整袋 Fisher–Yates 洗完后顺序出签，一袋内零重复；
 * 跨袋衔接时若新袋首项与上一张相同则与之交换，避免跨轮重复。
 * 稀有签独立按概率触发且不与上一张连续重复。
 */
export class TipDeck {
  private bag: TipItem[] = [];
  private lastText: string | null = null;
  private lastRare = false;
  private readonly rareChance: number;
  private readonly random: () => number;

  constructor(options: TipDeckOptions = {}) {
    this.rareChance = options.rareChance ?? 0.06;
    this.random = options.random ?? Math.random;
  }

  next(): TipItem {
    const pickRare =
      RARE_TIPS.length > 0 &&
      !this.lastRare &&
      this.rareChance > 0 &&
      this.random() < this.rareChance;
    if (pickRare) {
      const rarePool = RARE_TIPS.filter((item) => item.text !== this.lastText);
      const pool = rarePool.length > 0 ? rarePool : RARE_TIPS;
      const item = pool[Math.floor(this.random() * pool.length) % pool.length];
      this.lastText = item.text;
      this.lastRare = true;
      return item;
    }
    this.lastRare = false;
    if (this.bag.length === 0) {
      this.refill();
    }
    const item = this.bag.shift()!;
    this.lastText = item.text;
    return item;
  }

  private refill(): void {
    this.bag = [...TRANSITION_TIPS];
    for (let i = this.bag.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
    }
    if (this.bag.length > 1 && this.bag[0].text === this.lastText) {
      [this.bag[0], this.bag[1]] = [this.bag[1], this.bag[0]];
    }
  }
}

const FADE_IN_MS = 160;
/** 最短展示时长（从黑场盖满起算）：不阻塞场景揭示，仅避免刚淡入就淡出的一闪而过 */
const MIN_VISIBLE_MS = 1100;

/**
 * 转场黑场提示控制器：黑场盖满后淡入，揭示开始（黑场开始淡出）前淡出。
 * 纯展示、pointer-events: none，早于 onArrive 与引导弹出完全退场。
 */
export class TransitionTips {
  private readonly el: HTMLDivElement;
  private readonly textEl: HTMLDivElement;
  private readonly deck: TipDeck;
  private activeToken: number | null = null;
  private shownAt = 0;
  private inTimer: number | null = null;
  private outTimer: number | null = null;

  constructor(deck = new TipDeck(), parent: HTMLElement = document.body) {
    this.deck = deck;
    this.el = document.createElement("div");
    this.el.className = "transition-tips";
    this.el.setAttribute("aria-live", "off");
    this.textEl = document.createElement("div");
    this.textEl.className = "transition-tips-text";
    this.el.appendChild(this.textEl);
    parent.appendChild(this.el);
  }

  /** 黑场已盖满：开始展示（token 用于与转场代际绑定，旧计时器不会关掉新 Tips） */
  begin(token: number): void {
    this.clearTimers();
    this.activeToken = token;
    this.textEl.textContent = this.deck.next().text;
    this.el.classList.remove("show");
    this.shownAt = performance.now();
    this.inTimer = window.setTimeout(() => {
      this.inTimer = null;
      if (this.activeToken !== token) return;
      this.el.classList.add("show");
    }, FADE_IN_MS);
  }

  /** 揭示开始：等最短展示时长满足后淡出 */
  end(token: number): void {
    if (this.activeToken !== token) return;
    const wait = Math.max(0, MIN_VISIBLE_MS - (performance.now() - this.shownAt));
    this.outTimer = window.setTimeout(() => {
      this.outTimer = null;
      if (this.activeToken !== token) return;
      this.activeToken = null;
      this.el.classList.remove("show");
    }, wait);
  }

  /** 立即隐藏（直落启动或转场异常兜底） */
  forceHide(): void {
    this.clearTimers();
    this.activeToken = null;
    this.el.classList.remove("show");
  }

  dispose(): void {
    this.forceHide();
    this.el.remove();
  }

  private clearTimers(): void {
    if (this.inTimer !== null) {
      clearTimeout(this.inTimer);
      this.inTimer = null;
    }
    if (this.outTimer !== null) {
      clearTimeout(this.outTimer);
      this.outTimer = null;
    }
  }
}
