/**
 * 引导点击叠层（纯展示组件，不绑定具体业务或存档）：
 * - 全屏淡遮罩，镂空区域支持矩形 / 圆形 / 无（SVG mask 精确挖孔，跨 WebView 一致）；
 * - 镂空（holeClick）与非镂空遮罩（maskClick）分开配置点击策略：
 *   · block: true 屏蔽点击（吞掉 pointerdown/mousedown/mouseup/click 整条链，不到下方元素）
 *   · block: false 穿透点击（事件原样直达下方元素）
 *   · onClick 点击事件回调（可用于精准推进步骤，如「必须点镂空区域才进入下一步」）
 *   · dismiss 点击后是否关闭本层叠层（默认 true；onClick 若已自行替换叠层则不会重复关）
 * - 键盘由 GuideManager 统一路由后调用 handleKey；passThroughKeys 中的按键不拦截（透传给底层，
 *   默认同时关闭叠层，可用 dismissOnPassThrough=false 保持叠层等动作生效回调）；
 *   advanceKeys 中的按键被吞掉并代点 advanceTarget 或调用 onAdvance / 推进。
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GuideHoleSpec =
  | { kind: "rect"; rect: Box; padding?: number }
  | { kind: "circle"; cx: number; cy: number; r: number }
  | { kind: "none" };

export interface GuideZoneClick {
  /** true = 屏蔽点击（拦截不穿透）；false = 穿透点击（事件直达下方元素） */
  block: boolean;
  /** 点击事件回调（在 dismiss 之前执行） */
  onClick?: () => void;
  /** 点击后是否关闭本层叠层（默认 true） */
  dismiss?: boolean;
}

export interface NormalizedHole {
  kind: "rect" | "circle" | "none";
  /** 包围盒（屏幕 px；circle 的包围正方形） */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 圆心与半径（仅 circle 有意义） */
  cx: number;
  cy: number;
  r: number;
}

export type GuideCardPlacement = "auto" | "center" | "top" | "bottom" | "left" | "right";
export type GuideDismissReason =
  | "target"
  | "mask"
  | "key"
  | "advance"
  | "pass"
  | "programmatic";
/** 提示卡正文/脚标内容：支持纯文本或混排内联节点（如 `kbd()` 按键小框） */
export type GuideContent = string | readonly (string | Node)[];

function renderGuideContent(el: HTMLElement, content: GuideContent | undefined): boolean {
  el.textContent = "";
  if (!content) return false;
  if (typeof content === "string") {
    el.textContent = content;
    return content.length > 0;
  }
  if (content.length === 0) return false;
  el.append(...content);
  return true;
}

export function normalizeHole(spec: GuideHoleSpec, vpW: number, vpH: number): NormalizedHole {
  if (spec.kind === "none") {
    return { kind: "none", x: 0, y: 0, width: 0, height: 0, cx: vpW / 2, cy: vpH / 2, r: 0 };
  }
  if (spec.kind === "circle") {
    const r = Math.max(1, spec.r);
    return { kind: "circle", x: spec.cx - r, y: spec.cy - r, width: r * 2, height: r * 2, cx: spec.cx, cy: spec.cy, r };
  }
  const pad = spec.padding ?? 0;
  const x = Math.max(0, spec.rect.x - pad);
  const y = Math.max(0, spec.rect.y - pad);
  const right = Math.min(vpW, spec.rect.x + spec.rect.width + pad);
  const bottom = Math.min(vpH, spec.rect.y + spec.rect.height + pad);
  const width = Math.max(1, right - x);
  const height = Math.max(1, bottom - y);
  return { kind: "rect", x, y, width, height, cx: x + width / 2, cy: y + height / 2, r: Math.max(width, height) / 2 };
}

/** 点是否落在镂空内（rect 用包围矩形、circle 用半径判定；none 恒 false）。 */
export function isPointInHole(hole: NormalizedHole, x: number, y: number): boolean {
  if (hole.kind === "none") return false;
  if (hole.kind === "circle") {
    return Math.hypot(x - hole.cx, y - hole.cy) <= hole.r;
  }
  return x >= hole.x && x <= hole.x + hole.width && y >= hole.y && y <= hole.y + hole.height;
}

/**
 * 计算文字提示卡左上角（屏幕 px）：优先避开镂空且不重叠、不越界；
 * 四周都放不下时选与镂空重叠面积最小者并夹回视口内；none 恒居中。
 */
export function layoutGuideCard(
  hole: NormalizedHole,
  cardW: number,
  cardH: number,
  vpW: number,
  vpH: number,
  placement: GuideCardPlacement = "auto",
  avoidRects: readonly Box[] = [],
): { left: number; top: number } {
  const margin = 20;
  const gap = 24;
  if ((hole.kind === "none" || placement === "center") && avoidRects.length === 0) {
    return {
      left: Math.round(Math.max(margin, (vpW - cardW) / 2)),
      top: Math.round(Math.max(margin, (vpH - cardH) / 2)),
    };
  }
  const box: Box | null = hole.kind === "none" ? null : { x: hole.x, y: hole.y, width: hole.width, height: hole.height };
  const candidates: { kind: Exclude<GuideCardPlacement, "auto" | "center">; left: number; top: number }[] = box
    ? [
        { kind: "bottom", left: hole.cx - cardW / 2, top: hole.y + hole.height + gap },
        { kind: "top", left: hole.cx - cardW / 2, top: hole.y - gap - cardH },
        { kind: "right", left: hole.x + hole.width + gap, top: hole.cy - cardH / 2 },
        { kind: "left", left: hole.x - gap - cardW, top: hole.cy - cardH / 2 },
      ]
    : [
        { kind: "center" as never, left: (vpW - cardW) / 2, top: (vpH - cardH) / 2 },
        { kind: "top", left: (vpW - cardW) / 2, top: margin + 8 },
        { kind: "bottom", left: (vpW - cardW) / 2, top: vpH - margin - cardH - 8 },
        { kind: "left", left: margin + 8, top: (vpH - cardH) / 2 },
        { kind: "right", left: vpW - margin - cardW - 8, top: (vpH - cardH) / 2 },
      ];
  if (placement !== "auto" && box) {
    candidates.sort((a, b) => (a.kind === placement ? -1 : b.kind === placement ? 1 : 0));
  }
  const clampX = (v: number) => Math.min(Math.max(margin, v), Math.max(margin, vpW - cardW - margin));
  const clampY = (v: number) => Math.min(Math.max(margin, v), Math.max(margin, vpH - cardH - margin));
  const overlapArea = (left: number, top: number, b: Box): number => {
    const w = Math.min(left + cardW, b.x + b.width) - Math.max(left, b.x);
    const h = Math.min(top + cardH, b.height + b.y) - Math.max(top, b.y);
    return Math.max(0, w) * Math.max(0, h);
  };
  const overlapScore = (left: number, top: number): number =>
    (box ? overlapArea(left, top, box) : 0) + avoidRects.reduce((sum, r) => sum + overlapArea(left, top, r), 0);
  const fitsViewport = (left: number, top: number) =>
    left >= margin && top >= margin && left + cardW <= vpW - margin && top + cardH <= vpH - margin;

  for (const c of candidates) {
    const left = clampX(c.left);
    const top = clampY(c.top);
    if (fitsViewport(left, top) && overlapScore(left, top) === 0) {
      return { left: Math.round(left), top: Math.round(top) };
    }
  }
  let best = { left: clampX(candidates[0].left), top: clampY(candidates[0].top), score: Infinity };
  for (const c of candidates) {
    const left = clampX(c.left);
    const top = clampY(c.top);
    const area = overlapScore(left, top);
    if (area < best.score) best = { left, top, score: area };
  }
  return { left: Math.round(best.left), top: Math.round(best.top) };
}

export interface GuideOverlayOptions {
  shape: GuideHoleSpec;
  text: GuideContent;
  /** 卡片底部一行小字提示 */
  footnote?: GuideContent;
  placement?: GuideCardPlacement;
  /** 镂空区域点击策略（默认：穿透点击并关闭叠层） */
  holeClick?: GuideZoneClick;
  /** 非镂空区域（遮罩与提示卡）点击策略（默认：屏蔽点击并关闭叠层） */
  maskClick?: GuideZoneClick;
  /** 这些按键透传给底层游戏（不拦截） */
  passThroughKeys?: readonly string[];
  /** passThroughKeys 按下时是否立即以 pass 原因收起叠层（默认 true；教学类真实生效才确认时设 false） */
  dismissOnPassThrough?: boolean;
  /** 这些按键被拦截并调用 onAdvance（不关闭叠层，由回调决定下一步） */
  advanceKeys?: readonly string[];
  onAdvance?: () => void;
  /** 按下 advanceKeys 时由引导劫持代点的目标元素：先按 target 原因收起/接续本层，再触发目标 click（代玩家点目标按钮） */
  advanceTarget?: () => HTMLElement | null;
  /** 刻意跳过键：吞掉按键并关闭叠层（如 back 绑定键；不会误触底层返回/继续） */
  skipKeys?: readonly string[];
  /** 默认 false（不轻易跳过）：未指定的其余按键吞掉但不关闭叠层 */
  dismissOnAnyKey?: boolean;
  /** dispose 或 updateOptions 被替换时必定触发一次（用于释放 pin 等资源） */
  /** block 镂空动作提前到 pointerdown 触发（用于下方是禁用 button、不派发 click 的场景），并吞掉本次手势后续 click 防穿透 */
  blockOnPointerDown?: boolean;
  onDispose?: () => void;
  /** 交互关闭前的接续拦截：返回 true 表示调用方已在同一实例上 updateOptions 接续下一项（不淡出、不重新淡入） */
  onTryDismiss?: (reason: GuideDismissReason) => boolean;
  /** 动态形状提供器（如跟随角色/区域刷新） */
  getShape?: () => GuideHoleSpec;
  onDismiss?: (reason: GuideDismissReason) => void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** 引导遮罩淡出时长（与 CSS .guide-fadeout 过渡时长匹配） */
const GUIDE_FADE_OUT_MS = 190;
const DEFAULT_HOLE_CLICK: GuideZoneClick = { block: false, dismiss: true };
const DEFAULT_MASK_CLICK: GuideZoneClick = { block: true, dismiss: true };
let guideSeq = 1;

export class GuideOverlay {
  private readonly root: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly mask: SVGElement;
  private readonly maskRect: SVGRectElement;
  private readonly fillRect: SVGRectElement;
  private readonly cutRect: SVGRectElement;
  private readonly cutCircle: SVGCircleElement;
  private readonly card: HTMLDivElement;
  private readonly cardText: HTMLDivElement;
  private readonly cardFoot: HTMLDivElement;
  private readonly ring: HTMLDivElement;
  private holeCfg: GuideZoneClick;
  private maskCfg: GuideZoneClick;
  private shape: GuideHoleSpec;
  private hole: NormalizedHole;
  private lastPointerPos: { x: number; y: number; mouse: boolean } | null = null;
  private lastHoleKind = "";
  private disposed = false;
  private fadingOut = false;
  private fadeOutTimer: number | null = null;
  private openRafId: number | null = null;
  private listenersAttached = false;
  private tailShieldCleanup: (() => void) | null = null;
  private tailShieldTimer: number | null = null;
  private rafId: number | null = null;
  private opts: GuideOverlayOptions;
  private vpadEl: HTMLElement | null = null;
  private vpadPrevZIndex = "";
  private lastVpKey = "";
  private lastHoleKey = "";
  private lastPosKey = "";

  constructor(opts: GuideOverlayOptions) {
    this.opts = opts;
    this.holeCfg = opts.holeClick ?? DEFAULT_HOLE_CLICK;
    this.maskCfg = opts.maskClick ?? DEFAULT_MASK_CLICK;
    this.shape = opts.shape;
    this.hole = normalizeHole(this.shape, window.innerWidth, window.innerHeight);

    const root = document.createElement("div");
    root.className = "guide-overlay";
    root.dataset.testid = "guide-overlay";
    this.root = root;

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "guide-svg");
    svg.setAttribute("preserveAspectRatio", "none");
    const defs = document.createElementNS(SVG_NS, "defs");
    const mask = document.createElementNS(SVG_NS, "mask");
    const maskId = `guide-hole-mask-${guideSeq++}`;
    mask.setAttribute("id", maskId);
    mask.setAttribute("maskUnits", "userSpaceOnUse");
    mask.setAttribute("maskContentUnits", "userSpaceOnUse");
    mask.setAttribute("mask-type", "luminance");
    const maskRect = document.createElementNS(SVG_NS, "rect");
    maskRect.setAttribute("fill", "white");
    this.maskRect = maskRect;
    const cutRect = document.createElementNS(SVG_NS, "rect");
    cutRect.setAttribute("fill", "black");
    cutRect.setAttribute("width", "0");
    cutRect.setAttribute("height", "0");
    const cutCircle = document.createElementNS(SVG_NS, "circle");
    cutCircle.setAttribute("fill", "black");
    cutCircle.setAttribute("r", "0");
    this.cutRect = cutRect;
    this.cutCircle = cutCircle;
    mask.append(maskRect, cutRect, cutCircle);
    defs.appendChild(mask);
    svg.appendChild(defs);
    const fillRect = document.createElementNS(SVG_NS, "rect");
    fillRect.setAttribute("class", "guide-mask-fill");
    fillRect.setAttribute("mask", `url(#${maskId})`);
    this.fillRect = fillRect;
    svg.appendChild(fillRect);
    this.svg = svg;
    this.mask = mask;

    const ring = document.createElement("div");
    ring.className = "guide-ring";
    this.ring = ring;

    const card = document.createElement("div");
    card.className = "guide-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "新手引导");
    const cardText = document.createElement("div");
    cardText.className = "guide-card-text";
    renderGuideContent(cardText, opts.text);
    const cardFoot = document.createElement("div");
    cardFoot.className = "guide-card-foot";
    if (!renderGuideContent(cardFoot, opts.footnote)) cardFoot.style.display = "none";
    card.append(cardText, cardFoot);
    this.card = card;
    this.cardText = cardText;
    this.cardFoot = cardFoot;

    root.append(svg, ring, card);
    document.body.appendChild(root);
    this.raiseVirtualPad();

    this.attachListeners();
    this.refresh();
    // 遮罩与提示卡整体从 opacity 0 淡入
    void this.root.offsetWidth;
    this.openRafId = window.requestAnimationFrame(() => {
      this.openRafId = null;
      if (!this.disposed && !this.fadingOut) this.root.classList.add("guide-visible");
    });
    // 逐帧跟随：雷霆大按钮/取景过渡、界面尺寸变化或目标排版移动时，引导框与镂空持续对齐
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  /** 原地替换引导配置（链式连播）：释放上一项资源、换镂空/文案/交互策略，保持遮罩常亮不淡出不重淡入。 */
  updateOptions(opts: GuideOverlayOptions): void {
    if (this.disposed || this.fadingOut) return;
    this.opts.onDispose?.();
    this.opts = opts;
    this.holeCfg = opts.holeClick ?? DEFAULT_HOLE_CLICK;
    this.maskCfg = opts.maskClick ?? DEFAULT_MASK_CLICK;
    this.shape = opts.shape;
    renderGuideContent(this.cardText, opts.text);
    this.cardFoot.style.display = renderGuideContent(this.cardFoot, opts.footnote) ? "" : "none";
    this.refresh();
  }

  /** 叠层根 DOM（健康对账识别孤儿节点用）。 */
  get rootElement(): HTMLElement {
    return this.root;
  }

  /** 是否已进入淡出/销毁（淡出期间事件监听已摘除，不再拦截底层交互）。 */
  isFading(): boolean {
    return this.fadingOut || this.disposed;
  }

  setText(text: GuideContent, footnote?: GuideContent): void {
    if (this.disposed) return;
    renderGuideContent(this.cardText, text);
    if (footnote !== undefined) {
      this.cardFoot.style.display = renderGuideContent(this.cardFoot, footnote) ? "" : "none";
    }
    this.refresh();
  }

  private zoneAt(x: number, y: number): "hole" | "mask" {
    if (this.hole.kind !== "none" && isPointInHole(this.hole, x, y)) {
      // 提示卡若与镂空有重叠，卡片区域按遮罩策略处理
      const cr = this.card.getBoundingClientRect();
      if (x >= cr.left && x <= cr.right && y >= cr.top && y <= cr.bottom) return "mask";
      return "hole";
    }
    return "mask";
  }

  private tick = (): void => {
    this.rafId = null;
    if (this.disposed || this.fadingOut) return;
    this.refresh();
    this.rafId = window.requestAnimationFrame(this.tick);
  };

  /** 刷新镂空/遮罩/高亮圈/提示卡位置：先读后写、按差量落 DOM（供逐帧调用，位置未变时零写入）。 */
  refresh(): void {
    if (this.disposed || this.fadingOut) return;
    if (this.opts.getShape) this.shape = this.opts.getShape();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const hole = normalizeHole(this.shape, vw, vh);
    this.hole = hole;

    const cw = this.card.offsetWidth;
    const ch = this.card.offsetHeight;
    const pos = layoutGuideCard(hole, cw, ch, vw, vh, this.opts.placement ?? "auto", this.virtualPadZones());

    const vpKey = `${vw}|${vh}`;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const hx = r2(hole.x);
    const hy = r2(hole.y);
    const hw = r2(hole.width);
    const hh = r2(hole.height);
    const holeKey = `${vpKey}|${hole.kind}|${hx}|${hy}|${hw}|${hh}`;
    const posKey = `${pos.left}|${pos.top}`;

    if (vpKey !== this.lastVpKey) {
      this.lastVpKey = vpKey;
      this.svg.setAttribute("viewBox", `0 0 ${vw} ${vh}`);
      this.svg.setAttribute("width", String(vw));
      this.svg.setAttribute("height", String(vh));
      this.mask.setAttribute("x", "0");
      this.mask.setAttribute("y", "0");
      this.mask.setAttribute("width", String(vw));
      this.mask.setAttribute("height", String(vh));
      this.maskRect.setAttribute("x", "0");
      this.maskRect.setAttribute("y", "0");
      this.maskRect.setAttribute("width", String(vw));
      this.maskRect.setAttribute("height", String(vh));
      for (const r of [this.fillRect]) {
        r.setAttribute("x", "0");
        r.setAttribute("y", "0");
        r.setAttribute("width", String(vw));
        r.setAttribute("height", String(vh));
      }
    }

    if (holeKey !== this.lastHoleKey) {
      this.lastHoleKey = holeKey;
      // 不在 mask 内切换 display（GPU 合成器可能缓存旧遮罩纹理不重绘），统一用几何尺寸置零表示关闭镂空
      if (hole.kind === "rect") {
        this.cutRect.setAttribute("x", String(hx));
        this.cutRect.setAttribute("y", String(hy));
        this.cutRect.setAttribute("width", String(hw));
        this.cutRect.setAttribute("height", String(hh));
        this.cutCircle.setAttribute("r", "0");
      } else if (hole.kind === "circle") {
        this.cutCircle.setAttribute("cx", String(r2(hole.cx)));
        this.cutCircle.setAttribute("cy", String(r2(hole.cy)));
        this.cutCircle.setAttribute("r", String(r2(hole.r)));
        this.cutRect.setAttribute("width", "0");
        this.cutRect.setAttribute("height", "0");
      } else {
        this.cutRect.setAttribute("width", "0");
        this.cutRect.setAttribute("height", "0");
        this.cutCircle.setAttribute("r", "0");
      }

      if (hole.kind !== this.lastHoleKind) {
        this.lastHoleKind = hole.kind;
        // 重挂 mask 引用强制浏览器失效并重建遮罩缓存（保证切换无镂空时旧镂空一定消失）
        const ref = `url(#${this.mask.id})`;
        this.fillRect.removeAttribute("mask");
        this.fillRect.setAttribute("mask", ref);
      }

      if (hole.kind === "none") {
        this.ring.style.display = "none";
      } else {
        this.ring.style.display = "block";
        this.ring.style.left = `${hx}px`;
        this.ring.style.top = `${hy}px`;
        this.ring.style.width = `${hw}px`;
        this.ring.style.height = `${hh}px`;
        this.ring.style.borderRadius = hole.kind === "circle" ? "50%" : "0";
      }
    }

    if (posKey !== this.lastPosKey) {
      this.lastPosKey = posKey;
      this.card.style.left = `${pos.left}px`;
      this.card.style.top = `${pos.top}px`;
    }
    this.syncPointerEvents();
  }

  /**
   * 鼠标位于屏蔽（不穿透）区域时让根层接管 pointer-events：从命中测试层面挡住底层按钮的 CSS :hover 与
   * mouseenter 悬停高亮；进入穿透镂空或触摸操作时切回 none 让事件直达底层元素。
   */
  private syncPointerEvents(): void {
    if (this.disposed || this.fadingOut) return;
    const p = this.lastPointerPos;
    let next = "none";
    if (p && p.mouse) {
      if (this.opts.getShape) {
        this.shape = this.opts.getShape();
        this.hole = normalizeHole(this.shape, window.innerWidth, window.innerHeight);
      }
      const zone = this.zoneAt(p.x, p.y);
      const cfg = zone === "hole" ? this.holeCfg : this.maskCfg;
      next = cfg.block ? "auto" : "none";
    }
    if (this.root.style.pointerEvents !== next) this.root.style.pointerEvents = next;
  }

  /** 引导显示期间把虚拟按键层抬到引导之上（不被遮罩压暗），销毁时恢复原层级 */
  private raiseVirtualPad(): void {
    if (this.vpadEl) return;
    const el = document.querySelector<HTMLElement>(".vpad");
    if (!el) return;
    this.vpadEl = el;
    this.vpadPrevZIndex = el.style.zIndex;
    el.style.zIndex = "100001";
  }

  private virtualPadZones(): Box[] {
    const root = this.vpadEl ?? document.querySelector<HTMLElement>(".vpad");
    if (!root || getComputedStyle(root).display === "none") return [];
    const zones: Box[] = [];
    for (const z of root.querySelectorAll<HTMLElement>(".vpad-zone")) {
      const r = z.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) continue;
      zones.push({ x: r.left, y: r.top, width: r.width, height: r.height });
    }
    return zones;
  }

  private onResize = (): void => {
    this.refresh();
  };

  private onMouseEvent = (event: MouseEvent): void => {
    if (this.disposed || this.fadingOut) return;
    if (event.type === "pointermove") {
      const pe = event as PointerEvent;
      this.lastPointerPos = { x: event.clientX, y: event.clientY, mouse: pe.pointerType !== "touch" };
    }
    // 虚拟按键区域：引导完全不拦截、不当作遮罩关闭（配合 .vpad 层级抬升，按键原生收到事件）
    if (event.target instanceof Element && event.target.closest(".vpad")) return;
    const pe = event as PointerEvent;
    if (pe.pointerType !== undefined && event.type === "pointerdown" && pe.button !== 0) return;
    if (this.opts.getShape) {
      this.shape = this.opts.getShape();
      this.hole = normalizeHole(this.shape, window.innerWidth, window.innerHeight);
    }
    const zone = this.zoneAt(event.clientX, event.clientY);
    const cfg = zone === "hole" ? this.holeCfg : this.maskCfg;

    if (cfg.block) {
      // 屏蔽：整条鼠标事件链都不放行到下方元素；动作统一在 click 触发（防抬起时误触）
      event.preventDefault();
      event.stopImmediatePropagation();
      const actionType = this.opts.blockOnPointerDown ? "pointerdown" : "click";
      if (event.type === actionType) {
        if (actionType === "pointerdown") this.attachTailShield();
        if (!cfg.onClick && cfg.dismiss === false) this.pulseHint();
        cfg.onClick?.();
        if (!this.disposed && cfg.dismiss !== false) {
          this.dismiss(zone === "hole" ? "target" : "mask");
        }
      }
      return;
    }

    // 穿透：只在 pointerdown 处理一次回调/关闭，其余 mousedown/mouseup/click 原样放行给下方
    if (event.type !== "pointerdown") return;
    cfg.onClick?.();
    if (!this.disposed && cfg.dismiss !== false) {
      this.dismiss(zone === "hole" ? "target" : "mask");
    }
  };

  /** 用户点了不该点/暂时不可代点的位置时轻脉冲提示正确位置（不关闭引导）。 */
  private pulseHint(): void {
    if (this.hole.kind !== "none") {
      this.ring.animate(
        [{ transform: "scale(1)" }, { transform: "scale(1.05)" }, { transform: "scale(1)" }],
        { duration: 240 },
      );
    } else {
      this.card.animate([{ opacity: "0.7" }, { opacity: "1" }], { duration: 220 });
    }
  }

  /** 处理一次按键（统一由 GuideManager 路由调用，物理键与虚拟按键合成键同等对待）：
   *  返回 true = 引导已消费该键（调用方须 preventDefault/stopImmediatePropagation）；
   *  返回 false = 放行给底层游戏（如 passThroughKeys）。 */
  handleKey(event: KeyboardEvent): boolean {
    if (this.disposed || this.fadingOut) return false;
    if (event.metaKey || event.ctrlKey) return false;
    const key = event.key.toLowerCase();
    if (this.opts.advanceKeys?.includes(key)) {
      if (!event.repeat) {
        if (this.opts.advanceTarget) {
          const target = this.opts.advanceTarget() as HTMLButtonElement | null;
          // 目标不存在、已脱离文档或被禁用时绝不盲收引导记确认，只给脉冲提示
          if (!target || !target.isConnected || target.disabled) {
            this.pulseHint();
            return true;
          }
          this.dismiss("target");
          if (target.isConnected && !target.disabled) target.click();
        } else if (this.opts.onAdvance) this.opts.onAdvance();
        else this.dismiss("advance");
      }
      return true;
    }
    if (this.opts.skipKeys?.includes(key)) {
      if (!event.repeat) this.dismiss("key");
      return true;
    }
    if (this.opts.passThroughKeys?.includes(key)) {
      if (this.opts.dismissOnPassThrough !== false && !event.repeat) this.dismiss("pass");
      return false;
    }
    if (!event.repeat && this.opts.dismissOnAnyKey !== false) this.dismiss("key");
    return true;
  }

  /** 临时尾段事件护盾：pointerdown 吞掉后仍监听 window 捕获，把本次手势的 pointerup/mouseup/click 全部吞掉不穿透到下方按钮 */
  private attachTailShield(): void {
    this.detachTailShield();
    const shield = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "click") cleanup();
    };
    const cleanup = () => {
      if (this.tailShieldCleanup === cleanup) this.tailShieldCleanup = null;
      if (this.tailShieldTimer !== null) window.clearTimeout(this.tailShieldTimer);
      this.tailShieldTimer = null;
      for (const t of ["pointerup", "mouseup", "click"] as const) {
        window.removeEventListener(t, shield, true);
      }
    };
    this.tailShieldCleanup = cleanup;
    this.tailShieldTimer = window.setTimeout(cleanup, 280);
    for (const t of ["pointerup", "mouseup", "click"] as const) {
      window.addEventListener(t, shield, true);
    }
  }

  private detachTailShield(): void {
    this.tailShieldCleanup?.();
  }

  private attachListeners(): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    for (const type of ["pointerdown", "pointermove", "mousedown", "mouseup", "click"] as const) {
      window.addEventListener(type, this.onMouseEvent, true);
    }
    window.addEventListener("resize", this.onResize);
    window.addEventListener("orientationchange", this.onResize);
    window.visualViewport?.addEventListener("resize", this.onResize);
  }

  private detachListeners(): void {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    for (const type of ["pointerdown", "pointermove", "mousedown", "mouseup", "click"] as const) {
      window.removeEventListener(type, this.onMouseEvent, true);
    }
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("orientationchange", this.onResize);
    window.visualViewport?.removeEventListener("resize", this.onResize);
  }

  dismiss(reason: GuideDismissReason = "programmatic"): void {
    if (this.disposed || this.fadingOut) return;
    if (reason === "programmatic") {
      const cb = this.opts.onDismiss;
      this.dispose();
      cb?.(reason);
      return;
    }
    if (this.opts.onTryDismiss?.(reason)) return;
    // onTryDismiss 内的 onDone 可能已顺带把弹窗/本叠层 dispose（如 level-goal 联动关目标页）
    if (this.disposed) return;
    // 淡出期间先摘掉事件监听：不挡穿透点击的后续 mousedown/click，也不拦截后续按键
    this.fadingOut = true;
    this.root.style.pointerEvents = "none";
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.detachListeners();
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.root.classList.remove("guide-visible");
    this.root.classList.add("guide-fadeout");
    this.fadeOutTimer = window.setTimeout(() => {
      this.fadeOutTimer = null;
      if (this.disposed) return;
      const cb = this.opts.onDismiss;
      this.dispose();
      cb?.(reason);
    }, GUIDE_FADE_OUT_MS);
  }

  /** 立即移除（静默清场、场景切换用）：不等淡出动画、不触发 onDismiss。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.fadeOutTimer !== null) {
      window.clearTimeout(this.fadeOutTimer);
      this.fadeOutTimer = null;
    }
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.detachListeners();
    this.detachTailShield();
    this.opts.onDispose?.();
    if (this.vpadEl) {
      this.vpadEl.style.zIndex = this.vpadPrevZIndex;
      this.vpadEl = null;
    }
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.root.style.display = "none";
    this.root.remove();
  }
}
