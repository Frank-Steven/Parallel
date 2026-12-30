import type { ChapterInfo } from "./levels";
import { keyName, loadSettings } from "./store";
import { kbd } from "./page";
import { gameboySuspended, setGameboySuspended } from "./gameboy";
import { chapterShortTitle, canStampCollectible, type CollectibleItem, type StampCheckContext } from "./collectible-data";
import { isChapterMainlineCleared } from "./progression";
import {
  ACQUIRE_AUTO_SCROLL_IDLE_MS,
  ACQUIRE_AUTO_SCROLL_PX_PER_SEC,
  canAdvanceAcquire,
  isTextScrolledToBottom,
} from "./acquire-rules";
import { CollectibleDemo } from "./collectible-demo";
import { collectibleDemo } from "./collectible-special-demos";
import { defaultDemoPixelRatioProvider, demoRendererPool } from "./demo-renderer-pool";
import type { WorldRenderer } from "../renderer/world";
import {
  consumeCardTerrain,
  peekCardPrebuild,
  scheduleCardPrebuild,
} from "./card-prebuild";
import { guide } from "./guide";
import { audio } from "../audio";

const PANEL_W = 1100;
const PANEL_H = 680;
const CLOSE_ANIM_MS = 230;
const AUTO_TICK_MS = 40;
/** 落印蓄力到砸下的间隔（与库 playStampDrop 及 stamp-drop-flat 动效一致） */
const STAMP_DROP_DELAY_MS = 460;

export type ReaderPagerMode = "read" | "stamp";

export interface CollectibleAcquireModalOptions {
  /** read = 必须收藏品初章阅读（有扫描中，动画一遍+文案到底才已读）；stamp = 库中已有收藏品盖印过卡 */
  mode?: ReaderPagerMode;
  items: readonly CollectibleItem[];
  chapters?: readonly ChapterInfo[];
  cleared?: Iterable<string>;
  achievements?: Iterable<string>;
  stampedIds?: Iterable<string>;
  onReadItems?: (ids: string[]) => void;
  /** 阅读页最后一页点击「收集」时把本组全部卡片一次性提交正式收集（入库+toast 由调用方在此处理）。 */
  onCollectItems?: (ids: string[]) => void;
  onStampItems?: (ids: string[]) => void;
  lastLabel?: string;
  onFinish?: () => void;
  onClosed: () => void;
}

/**
 * 「获得新收藏品」单组翻页弹窗：与库同一尖角无边框色块面板（复用 .collectible-modal/.collectible-panel），
 * 去掉左侧列表，整页展示一张卡的高清演示与文案；右上角「上一个」（首页不显示）与「下一个/收集」固定同尺寸。
 * 必须品需动画完整播一遍且文案滚到底（期间文案静置后自动滚动、可手动滚动）才记为已读并解锁下一步；
 * 非必须品「下一个/收集」立即可点。全程无关闭叉与返回跳过，保证走完入库流程。
 */
export class CollectibleAcquireModal {
  private readonly root: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;
  private readonly headerSubEl: HTMLSpanElement;
  private readonly hintEl: HTMLSpanElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly textTitleEl: HTMLDivElement;
  private readonly textBodyEl: HTMLDivElement;
  private readonly statusSealEl: HTMLDivElement;
  private readonly statusCaptionEl: HTMLDivElement;
  private readonly stageBoxEl: HTMLDivElement;
  private readonly mode: ReaderPagerMode;
  private readonly lastLabel: string;
  private readonly clearedSet: Set<string>;
  private readonly achievementsSet: Set<string>;

  private items: CollectibleItem[];
  private index = 0;
  private demo: CollectibleDemo | null = null;
  private demoWorld: WorldRenderer | null = null;
  private demoKey = "";
  private closed = false;
  private closing = false;
  private finishing = false;
  private closeTimer: number | null = null;
  private stampTimer: number | null = null;
  private stampDropVisualTimer: number | null = null;
  private openRafId: number | null = null;
  private tickTimer: number | null = null;
  private lastTickAt = 0;
  private lastIdleAt = 0;
  private animDone = false;
  private textAtBottom = false;
  /** 阅读页介绍引导期间锁定为未读/「扫描中」；带读末步结束后由 finishIntroReading 统一解锁记已读 */
  private introHoldActive = false;
  private readonly sessionReadDone = new Set<string>();
  private readonly stampedSet: Set<string>;
  private lastNextLabel = "";
  private lastNextDisabled: boolean | null = null;
  private readonly prevGameboySuspended: boolean;

  constructor(parent: HTMLElement, private readonly opts: CollectibleAcquireModalOptions) {
    this.prevGameboySuspended = gameboySuspended();
    setGameboySuspended(true);
    this.mode = opts.mode ?? "read";
    this.lastLabel = opts.lastLabel ?? (this.mode === "read" ? "收集" : "完成");
    this.clearedSet = new Set(opts.cleared ?? []);
    this.achievementsSet = new Set(opts.achievements ?? []);
    this.items = [...opts.items];
    this.stampedSet = new Set(opts.stampedIds ?? []);

    this.root = document.createElement("div");
    this.root.className = "collectible-modal acquisition-modal";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", this.mode === "stamp" ? "盖章" : "新收藏品阅读");
    this.root.addEventListener("pointerdown", (event) => event.stopPropagation());

    this.panelEl = document.createElement("div");
    this.panelEl.className = "collectible-panel";

    const header = document.createElement("div");
    header.className = "collectible-header";
    const leftTitle = document.createElement("div");
    leftTitle.className = "collectible-header-left";
    const title = document.createElement("span");
    title.className = "collectible-title";
    title.textContent = this.mode === "stamp" ? "盖章" : "新收藏品";
    this.headerSubEl = document.createElement("span");
    this.headerSubEl.className = "collectible-header-sub";
    leftTitle.append(title, this.headerSubEl);

    const rightHeader = document.createElement("div");
    rightHeader.className = "collectible-header-right acquisition-header-right";
    this.hintEl = document.createElement("span");
    this.hintEl.className = "collectible-hint";
    this.prevBtn = this.makeButton("上一个", "acquire-prev-btn");
    this.prevBtn.addEventListener("click", () => this.goPrev());
    this.nextBtn = this.makeButton("下一个", "acquire-next-btn");
    this.nextBtn.addEventListener("click", () => this.goNextOrCollect());
    const nav = document.createElement("div");
    nav.className = "acquire-nav";
    nav.append(this.prevBtn, this.nextBtn);
    rightHeader.append(this.hintEl, nav);
    header.append(leftTitle, rightHeader);

    const body = document.createElement("div");
    body.className = "collectible-body acquisition-body";
    const rightCol = document.createElement("div");
    rightCol.className = "collectible-right";

    this.stageBoxEl = document.createElement("div");
    this.stageBoxEl.className = "collectible-stage";

    const bottomRow = document.createElement("div");
    bottomRow.className = "collectible-bottom-row";
    const textBox = document.createElement("div");
    textBox.className = "collectible-text-box";
    this.textTitleEl = document.createElement("div");
    this.textTitleEl.className = "collectible-item-title";
    this.textBodyEl = document.createElement("div");
    this.textBodyEl.className = "collectible-item-body";
    textBox.append(this.textTitleEl, this.textBodyEl);

    const statusBox = document.createElement("div");
    statusBox.className = "collectible-stamp-box acquire-status-box";
    this.statusSealEl = document.createElement("div");
    this.statusSealEl.className = "collectible-stamp-seal";
    this.statusCaptionEl = document.createElement("div");
    this.statusCaptionEl.className = "collectible-stamp-caption acquire-status-caption";
    statusBox.append(this.statusSealEl, this.statusCaptionEl);

    bottomRow.append(textBox, statusBox);
    rightCol.append(this.stageBoxEl, bottomRow);
    body.appendChild(rightCol);

    this.panelEl.append(header, body);
    this.root.appendChild(this.panelEl);
    parent.appendChild(this.root);

    this.textBodyEl.addEventListener(
      "wheel",
      () => {
        this.lastIdleAt = this.now();
      },
      { passive: true },
    );
    for (const type of ["pointerdown", "touchmove"] as const) {
      this.textBodyEl.addEventListener(type, () => {
        this.lastIdleAt = this.now();
      }, { passive: true });
    }
    this.textBodyEl.addEventListener("scroll", () => {
      this.updateTextBottom();
      this.refreshNavAndStatus();
    });

    window.addEventListener("resize", this.onResize);
    window.addEventListener("keydown", this.onKeyDown, true);

    this.layout();
    this.applyItem();
    this.openWithAnimation();
    this.lastTickAt = this.now();
    this.tickTimer = window.setInterval(() => this.tick(), AUTO_TICK_MS);
  }

  private now(): number {
    return performance.now();
  }

  private makeButton(label: string, extraClass: string): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `acquire-nav-btn ${extraClass}`;
    btn.textContent = label;
    return btn;
  }

  private currentItem(): CollectibleItem | undefined {
    return this.items[this.index];
  }

  get itemCount(): number {
    return this.items.length;
  }

  get currentIndex(): number {
    return this.index;
  }

  /** 已在展示的弹窗追加新到卡片（按 id 去重），保持弹窗常开跳过中间开关动画。 */
  appendItems(extra: readonly CollectibleItem[]): void {
    if (this.closed || this.closing) return;
    const known = new Set(this.items.map((it) => it.id));
    const added = extra.filter((it) => !known.has(it.id));
    if (added.length === 0) return;
    this.items = [...this.items, ...added];
    this.refreshNavAndStatus();
  }

  layout(): void {
    if (this.closed || this.closing) return;
    const s = Math.min((window.innerWidth - 32) / PANEL_W, (window.innerHeight - 32) / PANEL_H);
    this.panelEl.style.setProperty("--fit-scale", String(Math.max(s, 0.2)));
  }

  private onResize = (): void => {
    this.layout();
  };

  private openWithAnimation(): void {
    void this.panelEl.offsetWidth;
    this.openRafId = window.requestAnimationFrame(() => {
      this.openRafId = null;
      if (!this.closed && !this.closing) {
        this.root.classList.add("visible");
      }
    });
  }

  private renderHint(): void {
    const km = loadSettings().keymap;
    const group = (keys: string[], label: string) => {
      const span = document.createElement("span");
      span.className = "collectible-hint-group";
      for (const k of keys) span.appendChild(kbd(keyName(k)));
      span.appendChild(document.createTextNode(label));
      return span;
    };
    const nextLabel = this.index === this.items.length - 1 ? this.lastLabel : "下一个";
    const parts: (HTMLElement | Text)[] = [];
    if (this.index > 0) {
      parts.push(group([km.left], "上一个"), document.createTextNode("·"));
    }
    parts.push(
      group([km.right, km.confirm], nextLabel),
      document.createTextNode("·"),
      group([km.undo, km.reset], "翻页"),
    );
    this.hintEl.replaceChildren(...parts);
  }

  private clearStampTimers(): void {
    if (this.stampTimer !== null) {
      window.clearTimeout(this.stampTimer);
      this.stampTimer = null;
    }
    if (this.stampDropVisualTimer !== null) {
      window.clearTimeout(this.stampDropVisualTimer);
      this.stampDropVisualTimer = null;
    }
  }

  private applyStampSealLook(item: CollectibleItem, stamped: boolean): void {
    const kindClass = item.kind === "special" ? " special" : item.kind === "achievement" ? " achievement" : "";
    this.statusSealEl.className = `collectible-stamp-seal${stamped ? " earned" : ""}${kindClass}`;
    this.statusSealEl.textContent = stamped ? item.stampText : "未印";
    this.statusCaptionEl.textContent = stamped ? "已盖印" : "未盖印";
  }

  /** 完整落印动画：lead 延迟展示「未印」→ 蓄力「印/盖印中」→ 放大砸下成章面并播音效。 */
  private playStampDrop(item: CollectibleItem, leadDelayMs = 0): void {
    this.clearStampTimers();
    const kindClass = item.kind === "special" ? " special" : item.kind === "achievement" ? " achievement" : "";
    this.statusSealEl.className = `collectible-stamp-seal${kindClass}`;
    this.statusSealEl.textContent = "未印";
    this.statusCaptionEl.textContent = "未盖印";
    this.stampTimer = window.setTimeout(() => {
      this.stampTimer = null;
      if (this.closed || this.closing || this.currentItem()?.id !== item.id) return;
      this.statusSealEl.className = `collectible-stamp-seal armed${kindClass}`;
      this.statusSealEl.textContent = "印";
      this.statusCaptionEl.textContent = "盖印中";
      this.stampDropVisualTimer = window.setTimeout(() => {
        this.stampDropVisualTimer = null;
        if (this.closed || this.closing || this.currentItem()?.id !== item.id) return;
        this.statusSealEl.className = `collectible-stamp-seal stamping earned${kindClass}`;
        this.statusSealEl.textContent = item.stampText;
        this.statusCaptionEl.textContent = "已盖印";
        audio.play("stamp", { cooldown: 0 });
        guide.notifyStampDrop(() => !this.closed && !this.closing, "reader");
      }, STAMP_DROP_DELAY_MS);
    }, Math.max(0, leadDelayMs));
  }

  private canStampItem(item: CollectibleItem): boolean {
    const ch = this.opts.chapters?.find((c) => c.id === item.chapterId);
    const chCleared = ch ? isChapterMainlineCleared(ch, this.clearedSet) : false;
    const ctx: StampCheckContext = {
      chapterMainlineCleared: chCleared,
      clearedSet: this.clearedSet,
      achievementsSet: this.achievementsSet,
    };
    return canStampCollectible(item, ctx);
  }

  private applyItem(): void {
    const item = this.currentItem();
    if (!item) return;
    this.clearStampTimers();
    this.animDone = this.mode === "stamp";
    this.textAtBottom = false;
    this.lastIdleAt = this.now();

    const ch = this.opts.chapters?.find((c) => c.id === item.chapterId);
    const short = ch ? chapterShortTitle(ch) : `第 ${item.chapterId} 章`;
    this.headerSubEl.textContent =
      this.mode === "stamp"
        ? `盖章 · ${this.index + 1} / ${this.items.length}`
        : item.kind === "achievement"
          ? `成就 · ${this.index + 1} / ${this.items.length}`
          : `${short} · ${item.kind === "main" ? "主线" : "特殊事件"} · ${this.index + 1} / ${this.items.length}`;

    this.textTitleEl.textContent = item.title;
    this.textBodyEl.textContent = "";
    for (const seg of item.segments) {
      const el = document.createElement("div");
      el.className = seg.kind === "note" ? "note-seg" : "lore-seg";
      el.textContent = seg.kind === "note" ? seg.text.replace(/^玩法注解：/, "") : seg.text;
      this.textBodyEl.appendChild(el);
    }
    this.textBodyEl.scrollTop = 0;

    this.prevBtn.style.display = this.index === 0 ? "none" : "";
    this.applyStampSealLook(item, this.stampedSet.has(item.id));
    this.lastNextLabel = "";
    this.renderHint();
    this.mountDemo(item);
    this.updateTextBottom();
    this.refreshNavAndStatus(true);
    this.scheduleNeighborPrebuilds();
    if (this.mode === "stamp" && !this.stampedSet.has(item.id) && this.canStampItem(item)) {
      this.stampedSet.add(item.id);
      this.opts.onStampItems?.([item.id]);
      this.playStampDrop(item, 200);
    }
  }

  private mountDemo(item: CollectibleItem): void {
    this.demo?.dispose();
    this.demo = null;
    if (!this.demoWorld) {
      this.demoWorld = demoRendererPool.acquire(this.stageBoxEl, {
        pixelRatioProvider: () => defaultDemoPixelRatioProvider(this.stageBoxEl),
      });
    } else if (this.demoWorld.canvas.parentElement !== this.stageBoxEl) {
      this.demoWorld.reattach(this.stageBoxEl, () => defaultDemoPixelRatioProvider(this.stageBoxEl));
    }
    const key = item.id;
    this.demoKey = key;
    const spec = collectibleDemo(item);
    const pre = peekCardPrebuild(key);
    this.demo = CollectibleDemo.fromSpec(this.stageBoxEl, spec, {
      soundGain: 0.8,
      world: this.demoWorld,
      loop: this.mode === "stamp" ? true : false,
      holdMs: this.mode === "read" ? 450 : undefined,
      level: pre?.level ?? undefined,
      terrainProvider: (mapId) => consumeCardTerrain(key, mapId),
      onComplete: () => {
        if (this.closed || this.closing || this.demoKey !== key) return;
        this.animDone = true;
        this.refreshNavAndStatus();
        // 阅读页首遍播完即完成动画达标，随后继续循环播放动画供对照阅读（盖印过卡页本身 loop: true）
        if (this.mode === "read") this.demo?.restart();
      },
    });
    scheduleCardPrebuild(key, spec, { priority: 12 });
  }

  private scheduleNeighborPrebuilds(): void {
    for (const idx of [this.index - 1, this.index + 1]) {
      const item = this.items[idx];
      if (item) scheduleCardPrebuild(item.id, collectibleDemo(item), { priority: 6 });
    }
  }

  private updateTextBottom(): void {
    const body = this.textBodyEl;
    this.textAtBottom = isTextScrolledToBottom(body.scrollTop, body.clientHeight, body.scrollHeight);
  }

  private canGoCurrent(): boolean {
    if (this.mode === "stamp") return true;
    const item = this.currentItem();
    if (!item || this.introHoldActive) return false;
    return canAdvanceAcquire(item, this.animDone, this.textAtBottom) || this.sessionReadDone.has(item.id);
  }

  /** 设置阅读页介绍期的已读/就绪锁（仅在 acquire-flow 引导尚未确认时开启）。 */
  setIntroReadingHold(hold: boolean): void {
    this.introHoldActive = hold;
    this.refreshNavAndStatus(true);
  }

  /** 带读引导结束：解除未读锁，立即把当前页记为已读达标并刷新按钮为「下一个/收集」。 */
  finishIntroReading(): void {
    this.introHoldActive = false;
    if (this.closed || this.closing || this.mode !== "read") {
      this.refreshNavAndStatus(true);
      return;
    }
    const item = this.currentItem();
    if (item && item.required) {
      this.animDone = true;
      this.textAtBottom = true;
      this.markScannedRead(item);
    }
    this.refreshNavAndStatus(true);
  }

  private markScannedRead(item: CollectibleItem): void {
    if (this.sessionReadDone.has(item.id)) return;
    this.sessionReadDone.add(item.id);
    this.opts.onReadItems?.([item.id]);
    if (!this.stampedSet.has(item.id) && this.canStampItem(item)) {
      this.stampedSet.add(item.id);
      this.opts.onStampItems?.([item.id]);
      this.playStampDrop(item);
    }
  }

  private refreshNavAndStatus(force = false): void {
    const item = this.currentItem();
    if (!item) return;
    const ready = this.canGoCurrent();
    const nextDisabled = !ready;
    if (force || this.lastNextDisabled !== nextDisabled) {
      this.nextBtn.disabled = nextDisabled;
      this.lastNextDisabled = nextDisabled;
    }
    // 必须品未完成扫描时按钮显示「扫描中」，就绪后恢复「下一个/收集」；非必须品立即显示「下一个/收集」
    const nextLabel =
      this.mode === "read" && item.required && !ready
        ? "扫描中"
        : this.index === this.items.length - 1
          ? this.lastLabel
          : "下一个";
    if (force || this.lastNextLabel !== nextLabel) {
      this.nextBtn.textContent = nextLabel;
      this.lastNextLabel = nextLabel;
    }
  }

  private tick(): void {
    if (this.closed || this.closing || this.finishing) return;
    // 引导展示期间挂起自动滚动/自动达标等自动流程，由引导系统控制
    if (guide.isAutoFlowSuspended()) {
      this.lastTickAt = this.now();
      return;
    }
    const now = this.now();
    const dt = Math.min(120, Math.max(0, now - this.lastTickAt));
    this.lastTickAt = now;

    this.updateTextBottom();
    if (!this.textAtBottom && now - this.lastIdleAt >= ACQUIRE_AUTO_SCROLL_IDLE_MS) {
      const body = this.textBodyEl;
      body.scrollTop = Math.min(
        Math.max(0, body.scrollHeight - body.clientHeight),
        body.scrollTop + (ACQUIRE_AUTO_SCROLL_PX_PER_SEC * dt) / 1000,
      );
      this.updateTextBottom();
    }

    const item = this.currentItem();
    if (
      !this.introHoldActive &&
      this.mode === "read" &&
      item &&
      item.required &&
      this.animDone &&
      this.textAtBottom &&
      !this.sessionReadDone.has(item.id)
    ) {
      this.markScannedRead(item);
    }
    this.refreshNavAndStatus();
  }

  private goPrev(): void {
    if (this.closed || this.closing || this.finishing || this.index === 0) return;
    audio.play("select", { cooldown: 0.05 });
    this.index--;
    this.applyItem();
  }

  private goNextOrCollect(): void {
    if (this.closed || this.closing || this.finishing) return;
    if (!this.canGoCurrent()) return;
    if (this.mode === "read" && this.index === this.items.length - 1) {
      // 必须品整组读完最后一页点「收集」才一起入库（本函数已由 finishing 防重入）
      this.opts.onCollectItems?.(this.items.map((it) => it.id));
    }
    if (this.index < this.items.length - 1) {
      audio.play("select", { cooldown: 0.04 });
      this.index++;
      this.applyItem();
      return;
    }
    this.finishing = true;
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.opts.onFinish?.();
    this.closeWithAnimation();
  }

  private scrollText(dir: number): void {
    this.lastIdleAt = this.now();
    this.textBodyEl.scrollBy({
      top: dir * Math.max(this.textBodyEl.clientHeight * 0.6, 60),
      behavior: "smooth",
    });
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (typeof document !== "undefined" && document.body?.dataset.lifeboatActive === "1") return;
    if (this.closed || this.closing) return;
    // 引导叠层开启期间把按键先交给引导处理（引导推进/跳过或按键穿透回本页）
    if (guide.isActive()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (this.finishing) return;

    const key = event.key.toLowerCase();
    const km = loadSettings().keymap;
    const is = (action: keyof typeof km) => key === km[action].toLowerCase();
    if (is("undo")) {
      this.scrollText(-1);
      return;
    }
    if (is("reset")) {
      this.scrollText(1);
      return;
    }
    if (event.repeat) return;
    if (is("left")) {
      this.goPrev();
      return;
    }
    if (is("right") || is("confirm")) {
      this.goNextOrCollect();
      return;
    }
  };

  private closeWithAnimation(): void {
    this.closing = true;
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.root.classList.remove("visible");
    this.root.classList.add("closing");
    this.closeTimer = window.setTimeout(() => {
      this.closeTimer = null;
      this.finishCleanup();
    }, CLOSE_ANIM_MS);
  }

  /** 外部强制立即销毁；同样走一次幂等清理与 onClosed 回调（由调用方按实例身份去重，保证引导挂起一定释放）。 */
  /** 根 DOM 是否仍在文档中（collectible-flow 状态对账用）。 */
  isAttached(): boolean {
    return this.root.isConnected;
  }

  dispose(): void {
    this.finishCleanup();
  }

  private finishCleanup(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing = false;
    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.clearStampTimers();
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("keydown", this.onKeyDown, true);
    this.demo?.dispose();
    this.demo = null;
    if (this.demoWorld) {
      demoRendererPool.release(this.demoWorld);
      this.demoWorld = null;
    }
    setGameboySuspended(this.prevGameboySuspended);
    this.root.remove();
    this.opts.onClosed();
  }
}
