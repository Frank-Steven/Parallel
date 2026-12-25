import type { ChapterInfo } from "./levels";
import { keyName, loadSettings } from "./store";
import { kbd } from "./page";
import { gameboySuspended, setGameboySuspended } from "./gameboy";
import { listCollectibles, chapterShortTitle } from "./collectible-data";
import type { CollectibleItem } from "./collectible-data";
import { CollectibleDemo } from "./collectible-demo";
import { showCollectibleToast } from "./collectible-toast";
import { guide } from "./guide";
import { audio } from "../audio";

export type CollectibleModalMode = "browse" | "chapter-reveal" | "ceremony-stamp";

export interface CollectibleModalOptions {
  chapters: readonly ChapterInfo[];
  names: Record<string, string>;
  cleared: Iterable<string>;
  isChapterUnlocked: (chapterIndex: number) => boolean;
  initialChapterIndex: number;
  mode?: CollectibleModalMode;
  stampedChapterIndex?: number;
  revealChapterIndex?: number;
  /** 已读收藏品卡片 id（未在集合内的卡显示白色未读小灯） */
  readIds?: Iterable<string>;
  onReadItems?: (ids: string[]) => void;
  onClosed: () => void;
}

/** 固定设计尺寸（与关卡内入场弹窗同理：设计空间排版、整体 transform 缩放，版面比例恒定） */
const PANEL_W = 1100;
const PANEL_H = 680;

/**
 * 极简收藏品弹窗：尖角无边框矩形 + 纯色块分割 + 固定设计比例整体缩放。
 * 只保留必要的分类方块标记与方形印章状态；列表仅在点击（或键盘上下选中）后切换内容。
 */
export class CollectibleModal {
  private readonly root: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;
  private readonly headerSubEl: HTMLSpanElement;
  private readonly hintEl: HTMLSpanElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly textTitleEl: HTMLDivElement;
  private readonly textBodyEl: HTMLDivElement;
  private readonly stampSealEl: HTMLDivElement;
  private readonly stampCaptionEl: HTMLDivElement;
  private readonly stageBoxEl: HTMLDivElement;

  private items: CollectibleItem[];
  private selectedIndex = 0;
  private demo: CollectibleDemo | null = null;
  private demoChapterId: string | null = null;
  private closed = false;
  private mode: CollectibleModalMode;
  private stage: "stamp" | "browse" = "browse";
  private readonly readSet: Set<string>;
  private stampTimer: number | null = null;
  private impactTimer: number | null = null;
  private readonly prevGameboySuspended: boolean;

  constructor(parent: HTMLElement, private readonly opts: CollectibleModalOptions) {
    this.prevGameboySuspended = gameboySuspended();
    setGameboySuspended(true);
    this.mode = opts.mode ?? "browse";
    this.readSet = new Set(opts.readIds ?? []);

    const revealItemId =
      this.mode === "ceremony-stamp" ? `main:${this.opts.chapters[this.opts.revealChapterIndex ?? -1]?.id}` : null;

    const computed = this.computeItems();
    this.items =
      this.mode === "ceremony-stamp" && revealItemId
        ? computed.filter((it) => it.id !== revealItemId)
        : computed;

    this.root = document.createElement("div");
    this.root.className = "collectible-modal";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", "收藏品");

    this.panelEl = document.createElement("div");
    this.panelEl.className = "collectible-panel";

    // 标题块（纯色块）：左标题，右提示与关闭/继续按钮
    const header = document.createElement("div");
    header.className = "collectible-header";
    const leftTitle = document.createElement("div");
    leftTitle.className = "collectible-header-left";
    const title = document.createElement("span");
    title.className = "collectible-title";
    title.textContent = "收藏品";
    this.headerSubEl = document.createElement("span");
    this.headerSubEl.className = "collectible-header-sub";
    leftTitle.append(title, this.headerSubEl);

    const rightHeader = document.createElement("div");
    rightHeader.className = "collectible-header-right";
    this.hintEl = document.createElement("span");
    this.hintEl.className = "collectible-hint";
    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "collectible-close-btn";
    this.closeBtn.textContent = "✕";
    this.closeBtn.title = "关闭";
    this.closeBtn.setAttribute("aria-label", "关闭");
    this.closeBtn.addEventListener("click", () => this.close());
    rightHeader.append(this.hintEl, this.closeBtn);
    header.append(leftTitle, rightHeader);

    // 主体：左纯色卡片列表块 + 右（演示色块 + 下方 文案色块/印章色块）
    const body = document.createElement("div");
    body.className = "collectible-body";

    this.listEl = document.createElement("div");
    this.listEl.className = "collectible-list";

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

    const stampBox = document.createElement("div");
    stampBox.className = "collectible-stamp-box";
    this.stampSealEl = document.createElement("div");
    this.stampSealEl.className = "collectible-stamp-seal";
    this.stampCaptionEl = document.createElement("div");
    this.stampCaptionEl.className = "collectible-stamp-caption";
    stampBox.append(this.stampSealEl, this.stampCaptionEl);

    bottomRow.append(textBox, stampBox);
    rightCol.append(this.stageBoxEl, bottomRow);
    body.append(this.listEl, rightCol);

    this.panelEl.append(header, body);
    this.root.appendChild(this.panelEl);
    parent.appendChild(this.root);

    if (this.mode === "ceremony-stamp" && opts.stampedChapterIndex !== undefined) {
      const idx = this.items.findIndex((it) => it.kind === "main" && it.chapterIndex === opts.stampedChapterIndex);
      this.selectedIndex = idx >= 0 ? idx : 0;
    } else if (this.mode === "chapter-reveal") {
      const idx = this.items.findIndex((it) => it.kind === "main" && it.chapterIndex === opts.initialChapterIndex);
      this.selectedIndex = idx >= 0 ? idx : 0;
    } else {
      const idx = this.items.findIndex((it) => it.kind === "main" && it.chapterIndex === opts.initialChapterIndex);
      this.selectedIndex = idx >= 0 ? idx : 0;
    }

    this.layout();
    this.renderList();

    if (this.mode === "browse") {
      this.stage = "browse";
      this.applySelection(true, false);
      this.updateFooter();
      this.root.classList.add("visible");
    } else if (this.mode === "chapter-reveal") {
      this.root.classList.add("visible");
      this.stage = "browse";
      this.selectedIndex = Math.max(0, this.selectedIndex);
      this.applySelection(true, false);
      this.renderList();
      this.updateFooter();
    } else {
      this.startStampCeremony();
    }
  }

  private computeItems(): CollectibleItem[] {
    return listCollectibles({
      chapters: this.opts.chapters,
      isChapterUnlocked: this.opts.isChapterUnlocked,
      cleared: this.opts.cleared,
      names: this.opts.names,
    });
  }

  /** 固定设计尺寸整体缩放适配视口（与关卡内入场弹窗同一手法）。 */
  layout(): void {
    if (this.closed) return;
    const s = Math.min((window.innerWidth - 32) / PANEL_W, (window.innerHeight - 32) / PANEL_H);
    this.panelEl.style.transform = `translate(-50%, -50%) scale(${Math.max(s, 0.2)})`;
  }

  private renderList(): void {
    this.listEl.textContent = "";
    this.items.forEach((item, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `collectible-list-item ${item.kind}${index === this.selectedIndex ? " selected" : ""}`;
      btn.tabIndex = -1;

      // 分类：极简小色块方块（暖金主线 / 紫罗兰特殊事件），不用文字标签胶囊
      const mark = document.createElement("span");
      mark.className = "collectible-item-mark";
      const name = document.createElement("span");
      name.className = "collectible-item-name";
      name.textContent = item.title;

      // 印章状态：极简小方块印色指示（已盖章显示实心红方块，未盖显示暗方块）
      const unread = document.createElement("span");
      unread.className = `collectible-item-unread${this.readSet.has(item.id) ? "" : " on"}`;
      unread.title = "未读";
      const state = document.createElement("span");
      state.className = `collectible-item-stamp ${item.kind}${item.stampEarned ? " earned" : ""}`;

      btn.append(mark, name, unread, state);

      // 仅在点击后切换内容（不监听 mouseenter 切换）
      btn.addEventListener("click", () => {
        audio.play("select", { cooldown: 0.04 });
        this.selectIndex(index);
      });
      this.listEl.appendChild(btn);
    });
  }

  private renderSegments(item: CollectibleItem): void {
    this.textBodyEl.textContent = "";
    for (const seg of item.segments) {
      const el = document.createElement("div");
      el.className = seg.kind === "note" ? "note-seg" : "lore-seg";
      el.textContent = seg.kind === "note" ? seg.text.replace(/^玩法注解：/, "") : seg.text;
      this.textBodyEl.appendChild(el);
    }
  }

  private applySelection(forceDemo: boolean, stampPendingOverride: boolean): void {
    const item = this.items[this.selectedIndex];
    if (!item) return;
    const chapter = this.opts.chapters[item.chapterIndex];
    const short = chapter ? chapterShortTitle(chapter) : item.chapterId;
    this.headerSubEl.textContent = `${short} · ${item.kind === "main" ? "主线" : "特殊事件"}`;
    this.textTitleEl.textContent = item.title;
    this.renderSegments(item);
    this.textBodyEl.scrollTop = 0;

    const showEarned = item.stampEarned && !stampPendingOverride;
    this.stampSealEl.classList.remove("stamping", "armed");
    this.stampSealEl.classList.toggle("earned", showEarned);
    this.stampSealEl.classList.toggle("special", item.kind === "special");
    this.stampSealEl.textContent = showEarned ? item.stampText : "未印";
    this.stampCaptionEl.textContent = stampPendingOverride
      ? "待盖印"
      : showEarned
        ? "已盖印"
        : "未盖印";

    if (forceDemo || this.demoChapterId !== item.chapterId) {
      this.demo?.dispose();
      this.stageBoxEl.textContent = "";
      this.demo = new CollectibleDemo(this.stageBoxEl, item.chapterId);
      this.demoChapterId = item.chapterId;
    }
  }

  // ---------- 盖章仪式与关闭（纯色块极简过渡，按钮统一为关闭图标） ----------

  private startStampCeremony(): void {
    this.stage = "stamp";
    this.applySelection(true, true);
    this.stampSealEl.classList.add("armed");
    this.stampSealEl.textContent = "印";
    this.stampCaptionEl.textContent = "盖印中";
    this.root.classList.add("visible");
    this.updateFooter();

    this.stampTimer = window.setTimeout(() => {
      if (this.closed || this.stage !== "stamp") return;
      this.stampSealEl.classList.remove("armed");
      this.stampSealEl.classList.add("stamping", "earned");
      this.stampCaptionEl.textContent = "已盖印";
      audio.play("squeeze", { cooldown: 0 });
      audio.play("saveConfirm", { cooldown: 0 });

      this.impactTimer = window.setTimeout(() => this.finishStampToLibrary(), 140);
    }, 460);
  }

  /** 盖章完成后直接入库：新章节未盖章主线卡插入列表（带未读白灯），右侧仍停留在刚盖章的卡页。 */
  private finishStampToLibrary(): void {
    if (this.closed) return;
    const currentItemId = this.items[this.selectedIndex]?.id;
    const revealIndex = this.opts.revealChapterIndex;
    if (revealIndex !== undefined) {
      const all = this.computeItems();
      const newItem = all.find((it) => it.id === `main:${this.opts.chapters[revealIndex]?.id}`);
      if (newItem && !this.items.some((it) => it.id === newItem.id)) {
        const orderIdx = all.findIndex((it) => it.id === newItem.id);
        let insertAt = 0;
        this.items.forEach((it, idx) => {
          if (all.findIndex((a) => a.id === it.id) < orderIdx) insertAt = idx + 1;
        });
        this.items.splice(insertAt, 0, newItem);
      }
      if (newItem) showCollectibleToast(`解锁新章节收藏卡：《${newItem.title}》`, "collectible");
    }
    if (currentItemId !== undefined) {
      const idx = this.items.findIndex((it) => it.id === currentItemId);
      if (idx >= 0) this.selectedIndex = idx;
    }
    const stampTitle = chapterStampShort(this.opts.chapters[this.opts.stampedChapterIndex ?? -1]);
    showCollectibleToast(`《${stampTitle}》同行印章已盖下`, "stamp");
    this.stage = "browse";
    this.applySelection(false, false);
    this.renderList();
    this.updateFooter();
  }

  private updateFooter(): void {
    this.hintEl.textContent = "";
    const km = loadSettings().keymap;
    const group = (keys: string[], label: string) => {
      const span = document.createElement("span");
      span.className = "collectible-hint-group";
      for (const k of keys) span.appendChild(kbd(keyName(k)));
      span.appendChild(document.createTextNode(label));
      return span;
    };
    this.hintEl.append(
      group([km.up, km.down], "选择"),
      document.createTextNode("·"),
      group([km.left, km.right], "换章"),
      document.createTextNode("·"),
      group(["q", "e"], "翻页"),
      document.createTextNode("·"),
      group([km.back], "关闭"),
    );
  }

  private clearStageTimers(): void {
    if (this.stampTimer !== null) window.clearTimeout(this.stampTimer);
    if (this.impactTimer !== null) window.clearTimeout(this.impactTimer);
    this.stampTimer = this.impactTimer = null;
  }

  handleKey(event: KeyboardEvent): boolean {
    if (this.closed) return false;
    event.preventDefault();
    if (event.repeat) return true;

    const key = event.key.toLowerCase();
    const km = loadSettings().keymap;
    const is = (action: keyof typeof km) => key === km[action].toLowerCase();
    if (is("back") || is("confirm")) {
      this.close();
      return true;
    }
    if (is("up") || key === "arrowup") {
      this.moveSelection(-1);
      return true;
    }
    if (is("down") || key === "arrowdown") {
      this.moveSelection(1);
      return true;
    }
    if (is("left") || key === "arrowleft") {
      this.moveChapter(-1);
      return true;
    }
    if (is("right") || key === "arrowright") {
      this.moveChapter(1);
      return true;
    }
    if (key === "q" || key === "pageup") {
      this.scrollText(-1);
      return true;
    }
    if (key === "e" || key === "pagedown") {
      this.scrollText(1);
      return true;
    }
    return true;
  }

  /** 跳到上/下一章的主线卡（首尾循环）；当前在特殊卡上时先归到本章主线再跨章。 */
  private moveChapter(delta: number): void {
    const mainIndices = this.items
      .map((it, idx) => (it.kind === "main" ? idx : -1))
      .filter((idx) => idx >= 0);
    if (mainIndices.length === 0) return;
    const curChapter = this.items[this.selectedIndex]?.chapterIndex ?? 0;
    let target: number | undefined;
    if (delta > 0) {
      target = mainIndices.find((idx) => (this.items[idx]?.chapterIndex ?? 0) > curChapter);
      target ??= mainIndices[0];
    } else {
      for (const idx of mainIndices) {
        const ch = this.items[idx]?.chapterIndex ?? 0;
        if (ch >= curChapter) break;
        target = idx;
      }
      target ??= mainIndices[mainIndices.length - 1];
    }
    this.selectIndex(target);
  }

  private scrollText(dir: number): void {
    const body = this.textBodyEl;
    body.scrollBy({ top: dir * Math.max(body.clientHeight * 0.6, 60), behavior: "smooth" });
  }

  private moveSelection(delta: number): void {
    if (this.items.length === 0) return;
    this.selectIndex((this.selectedIndex + delta + this.items.length) % this.items.length);
  }

  private selectIndex(index: number): void {
    if (this.stage !== "browse") {
      this.stage = "browse";
      this.clearStageTimers();
    }
    this.selectedIndex = index;
    const item = this.items[index];
    if (item) this.markItemRead(item.id);
    audio.play("hover", { cooldown: 0.04 });
    this.renderList();
    this.applySelection(false, false);
    this.listEl.children[this.selectedIndex]?.scrollIntoView({ block: "nearest" });
    this.updateFooter();
  }

  private markItemRead(id: string): void {
    if (this.readSet.has(id)) return;
    this.readSet.add(id);
    this.opts.onReadItems?.([id]);
  }

  close(): void {
    if (this.closed) return;
    const current = this.items[this.selectedIndex];
    if (current) this.markItemRead(current.id);
    this.closed = true;
    this.clearStageTimers();
    this.demo?.dispose();
    this.demo = null;
    setGameboySuspended(this.prevGameboySuspended);
    this.root.remove();
    guide.notifyCollectiblePanelClosed();
    this.opts.onClosed();
  }
}

function chapterStampShort(ch: ChapterInfo | undefined): string {
  return ch ? chapterShortTitle(ch) : "";
}
