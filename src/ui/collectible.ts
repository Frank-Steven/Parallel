import type { ChapterInfo } from "./levels";
import { keyName, loadSettings } from "./store";
import { kbd } from "./page";
import { gameboySuspended, setGameboySuspended } from "./gameboy";
import { listCollectibles, chapterShortTitle, resolveLibraryEntryIndex, canStampCollectible, isStampIndicatorOn, isCollectibleLampOn } from "./collectible-data";
import { isChapterMainlineCleared } from "./progression";
import type { CollectibleItem } from "./collectible-data";
import { CollectibleDemo } from "./collectible-demo";
import type { DemoSpec } from "./collectible-demo";
import type { WorldRenderer } from "../renderer/world";
import { defaultDemoPixelRatioProvider, demoRendererPool } from "./demo-renderer-pool";
import {
  consumeCardTerrain,
  peekCardPrebuild,
  scheduleCardPrebuild,
} from "./card-prebuild";
import { collectibleDemo } from "./collectible-special-demos";
import { showCollectibleToast } from "./collectible-toast";
import { guide } from "./guide";
import { audio } from "../audio";
import { openExternalUrl } from "./open-external";

export interface CollectibleModalOptions {
  chapters: readonly ChapterInfo[];
  names: Record<string, string>;
  cleared: Iterable<string>;
  isChapterUnlocked: (chapterIndex: number) => boolean;
  initialChapterIndex: number;
  /** 被动自动弹窗：初始定位最近获得的收藏品（无则上次退出时的卡）；手动打开定位本章主线卡 */
  passive?: boolean;
  /** 正式入库库存 id 列表（库只展示库存中的卡片） */
  acquiredIds?: readonly string[];
  /** 自上次打开库以来新入库的卡片 id（进入焦点优先取列表中最靠上的新入库卡） */
  freshIds?: readonly string[];
  /** 库消费掉 freshIds 后回调（外部清空持久化 freshCollectibleIds） */
  onConsumeFresh?: () => void;
  /** 上次关闭弹窗时展示的卡片 id（无新入库时进入焦点回退） */
  lastExitId?: string | null;
  /** 已读卡片 id（未读白灯依据，与印章集合独立：未盖印主线卡也可已读） */
  readIds?: Iterable<string>;
  /** 已盖印章的卡片 id（已盖印章状态的持久化依据） */
  stampedIds?: Iterable<string>;
  /** 已解锁的成就 id 集合 */
  achievements?: Iterable<string>;
  /** 新盖下印章的增量回调 */
  onStampItems?: (ids: string[]) => void;
  /** 新转为已读的增量回调 */
  onReadItems?: (ids: string[]) => void;
  /** 点击终末之诗藏品卡的「重温终末之诗」按钮时，在弹窗关闭完成后触发 */
  onReplayEndPoem?: () => void;
  onClosed: (lastItemId?: string) => void;
}

/** 固定设计尺寸（与关卡内入场弹窗同理：设计空间排版、整体 transform 缩放，版面比例恒定） */
const PANEL_W = 1100;
const PANEL_H = 680;
/** 关闭缩放回弹淡出动画时长（与 CSS closing 过渡匹配） */
const CLOSE_ANIM_MS = 230;
const READ_TICK_MS = 100;
/** 落印蓄力到砸下的间隔（与 stamp-drop-flat 动效衔接） */
const STAMP_DROP_DELAY_MS = 460;

/**
 * 极简收藏品弹窗：尖角无边框矩形 + 纯色块分割 + 固定设计比例整体缩放。
 * 只保留必要的分类方块标记与方形印章状态；列表仅在点击（或键盘上下选中）后切换内容。
 * 已读与盖章独立：未读白灯看 readSet，已盖印章看 stampedSet。另有「将印未印」态（未盖印、未读、已满足盖章条件）：列表盖印指示灯亮为盖印色、白灯同时亮，切过去即落印并转已读。
 */
export class CollectibleModal {
  private readonly root: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;
  private readonly headerSubEl: HTMLSpanElement;
  private readonly unreadCountEl: HTMLSpanElement;
  private readonly hintEl: HTMLSpanElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly textTitleEl: HTMLDivElement;
  private readonly textBodyEl: HTMLDivElement;
  private readonly stampBoxEl: HTMLDivElement;
  private readonly stampSealEl: HTMLDivElement;
  private readonly stampCaptionEl: HTMLDivElement;
  private readonly stageBoxEl: HTMLDivElement;

  private items: CollectibleItem[];
  private selectedIndex = 0;
  private demo: CollectibleDemo | null = null;
  private demoWorld: WorldRenderer | null = null;
  private lastSelectDelta = 1;
  private demoItemId: string | null = null;
  private closed = false;
  private closing = false;
  private replayAfterClose = false;
  private closeTimer: number | null = null;
  private openRafId: number | null = null;
  private readonly readSet: Set<string>;
  private readonly stampedSet: Set<string>;
  private readonly clearedSet: Set<string>;
  private readonly achievementsSet: Set<string>;
  private readTimer: number | null = null;
  private stampTimer: number | null = null;
  private readonly prevGameboySuspended: boolean;

  constructor(parent: HTMLElement, private readonly opts: CollectibleModalOptions) {
    this.prevGameboySuspended = gameboySuspended();
    setGameboySuspended(true);
    this.readSet = new Set(opts.readIds ?? []);
    this.stampedSet = new Set(opts.stampedIds ?? []);
    this.clearedSet = new Set(opts.cleared ?? []);
    this.achievementsSet = new Set(opts.achievements ?? []);
    this.items = this.computeItems();

    this.root = document.createElement("div");
    this.root.className = "collectible-modal";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", "收藏品");

    this.panelEl = document.createElement("div");
    this.panelEl.className = "collectible-panel";

    const header = document.createElement("div");
    header.className = "collectible-header";
    const leftTitle = document.createElement("div");
    leftTitle.className = "collectible-header-left";
    const title = document.createElement("span");
    title.className = "collectible-title";
    title.textContent = "收藏品";
    this.unreadCountEl = document.createElement("span");
    this.unreadCountEl.className = "collectible-unread-count";
    this.headerSubEl = document.createElement("span");
    this.headerSubEl.className = "collectible-header-sub";
    leftTitle.append(title, this.unreadCountEl, this.headerSubEl);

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
    this.stampBoxEl = stampBox;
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

    // 进入焦点统一规则：有新入库卡 → 列表中最靠上的新入库卡；否则上次退出时的卡；再退本章主线/首项
    this.selectedIndex = resolveLibraryEntryIndex(
      this.items,
      opts.freshIds ?? [],
      opts.lastExitId,
      opts.initialChapterIndex,
    );
    this.opts.onConsumeFresh?.();

    this.layout();
    this.renderList();
    this.applySelection(true);
    this.scrollListToSelected();
    this.updateFooter();
    window.addEventListener("resize", this.onResize);
    this.openWithAnimation();

    this.readTimer = window.setInterval(() => this.tickReading(), READ_TICK_MS);
  }

  private computeItems(): CollectibleItem[] {
    return listCollectibles({
      chapters: this.opts.chapters,
      isChapterUnlocked: this.opts.isChapterUnlocked,
      cleared: this.opts.cleared,
      stampedIds: [...this.stampedSet],
      names: this.opts.names,
      achievements: this.opts.achievements,
      acquiredIds: this.opts.acquiredIds,
      keymap: loadSettings().keymap,
    });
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
        this.scrollListToSelected();
      }
    });
  }

  /** 库内幂等补齐已读与盖章（列表不再判断动画播完/滚动到底）；引导期间由引导系统挂起自动流程。 */
  private tickReading(): void {
    if (this.closed || this.closing || guide.isAutoFlowSuspended()) return;
    const item = this.items[this.selectedIndex];
    if (!item) return;
    if (!this.readSet.has(item.id)) this.markSelectedRead();
    if (!this.stampedSet.has(item.id)) this.tryStampSelected(true);
  }

  private renderList(): void {
    this.listEl.textContent = "";
    let unreadCount = 0;
    for (const item of this.items) {
      if (isCollectibleLampOn(this.readSet.has(item.id))) unreadCount++;
    }
    const dot = document.createElement("span");
    dot.className = "collectible-unread-count-dot";
    this.unreadCountEl.classList.toggle("zero", unreadCount === 0);
    this.unreadCountEl.replaceChildren(dot, document.createTextNode(`未读 ${unreadCount}`));
    this.items.forEach((item, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `collectible-list-item ${item.kind}${index === this.selectedIndex ? " selected" : ""}`;
      btn.tabIndex = -1;

      const mark = document.createElement("span");
      mark.className = "collectible-item-mark";
      const name = document.createElement("span");
      name.className = "collectible-item-name";
      name.textContent = item.title;

      const isRead = this.readSet.has(item.id);
      const isStamped = this.stampedSet.has(item.id);
      const lampOn = isCollectibleLampOn(isRead);
      const indicatorEarned = isStampIndicatorOn(isStamped);
      const unread = document.createElement("span");
      unread.className = `collectible-item-unread${lampOn ? " on" : ""}`;
      unread.title = "未读";
      const state = document.createElement("span");
      state.className = `collectible-item-stamp ${item.kind}${indicatorEarned ? " earned" : ""}`;

      btn.append(mark, name, unread, state);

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

    if (item.replayEndPoem && this.opts.onReplayEndPoem) {
      const actions = document.createElement("div");
      actions.className = "collectible-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "collectible-replay-btn";
      btn.textContent = "重温终末之诗";
      btn.addEventListener("click", () => {
        if (this.closed || this.closing) return;
        audio.play("select", { cooldown: 0.04 });
        this.replayAfterClose = true;
        this.close();
      });
      actions.appendChild(btn);
      this.textBodyEl.appendChild(actions);
    }

    if (item.links && item.links.length > 0) {
      const credits = document.createElement("div");
      credits.className = "collectible-credits";

      const intro = document.createElement("div");
      intro.className = "collectible-credits-intro";
      intro.textContent = "感谢游玩《Parallel》——这个方格世界由以下两位作者共同打造，项目已在 GitHub 开源：";
      credits.appendChild(intro);

      const repoLinks = item.links.filter((l) => l.icon === "github");
      const authorLinks = item.links.filter((l) => l.icon === "avatar");

      const appendGroup = (label: string, groupLinks: readonly (typeof item.links)[number][]) => {
        if (groupLinks.length === 0) return;
        const row = document.createElement("div");
        row.className = "collectible-credit-group";
        const tag = document.createElement("span");
        tag.className = "collectible-credit-group-label";
        tag.textContent = label;
        row.appendChild(tag);
        for (const link of groupLinks) {
          const a = document.createElement("a");
          a.className = "collectible-credit-link";
          a.href = link.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.addEventListener("click", (event) => {
            // 拦截默认锚点导航：Tauri WebView 内绝不能原地跳转打开链接
            event.preventDefault();
            audio.play("select", { cooldown: 0.04 });
            void openExternalUrl(link.url);
          });

          if (link.icon === "github") {
            const icon = document.createElement("span");
            icon.className = "collectible-credit-icon";
            icon.setAttribute("aria-hidden", "true");
            icon.innerHTML =
              '<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor">' +
              '<path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38' +
              ' 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59' +
              '-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09' +
              '-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 ' +
              '3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83' +
              '-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 ' +
              '1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>';
            a.appendChild(icon);
          } else {
            const avatarWrap = document.createElement("span");
            avatarWrap.className = "collectible-credit-avatar";
            const fallback = document.createElement("span");
            fallback.className = "collectible-credit-initials";
            fallback.textContent = link.fallbackInitials ?? link.label.slice(0, 2);
            avatarWrap.appendChild(fallback);
            if (link.avatarUrl) {
              const img = document.createElement("img");
              img.src = link.avatarUrl;
              img.alt = link.label;
              img.width = 20;
              img.height = 20;
              img.loading = "lazy";
              img.addEventListener("load", () => {
                img.classList.add("loaded");
              });
              img.addEventListener("error", () => {
                img.remove();
              });
              avatarWrap.appendChild(img);
            }
            a.appendChild(avatarWrap);
          }

          const text = document.createElement("span");
          text.className = "collectible-credit-label";
          text.textContent = link.label;
          a.appendChild(text);
          row.appendChild(a);
        }
        credits.appendChild(row);
      };

      appendGroup("作者", authorLinks);
      appendGroup("项目", repoLinks);
      this.textBodyEl.appendChild(credits);
    }
  }

  private applySelection(forceDemo: boolean): void {
    const item = this.items[this.selectedIndex];
    if (!item) return;
    const chapter = this.opts.chapters[item.chapterIndex];
    const short = chapter ? chapterShortTitle(chapter) : item.chapterId;
    this.headerSubEl.textContent =
      item.kind === "achievement"
        ? "成就"
        : `${short} · ${item.kind === "main" ? "主线" : "特殊事件"}`;
    this.textTitleEl.textContent = item.title;
    this.renderSegments(item);
    this.textBodyEl.scrollTop = 0;

    const earned = this.stampedSet.has(item.id);
    this.clearStampTimers();
    this.stampSealEl.classList.remove("stamping", "armed");
    this.stampSealEl.classList.toggle("earned", earned);
    this.stampSealEl.classList.toggle("special", item.kind === "special");
    this.stampSealEl.classList.toggle("achievement", item.kind === "achievement");
    this.stampSealEl.textContent = earned ? item.stampText : "未印";
    this.stampCaptionEl.textContent = earned ? "已盖印" : "未盖印";
    const stampable = !earned && this.canStampItem(item);
    this.stampBoxEl.classList.toggle("stampable", stampable);
    this.stampBoxEl.title = stampable ? "满足盖章条件 · 点击盖章" : earned ? "已盖印" : "未满足盖章条件";

    if (forceDemo || this.demoItemId !== item.id) {
      this.mountDemo(item.id, collectibleDemo(item));
      this.demoItemId = item.id;
    }
    this.scheduleNeighborPrebuilds();
  }

  /** 跨卡切换原地复用同一 WorldRenderer 与 canvas DOM：旧会话 dispose 后立刻挂新会话并同步渲首帧，无黑闪。 */
  private mountDemo(key: string, spec: DemoSpec): void {
    this.demo?.dispose();
    this.demo = null;
    const ratioProvider = () => defaultDemoPixelRatioProvider(this.stageBoxEl);
    if (!this.demoWorld) {
      this.demoWorld = demoRendererPool.acquire(this.stageBoxEl, { pixelRatioProvider: ratioProvider });
    } else if (this.demoWorld.canvas.parentElement !== this.stageBoxEl) {
      this.demoWorld.reattach(this.stageBoxEl, ratioProvider);
    }
    const pre = peekCardPrebuild(key);
    this.demo = CollectibleDemo.fromSpec(this.stageBoxEl, spec, {
      soundGain: 0.8,
      world: this.demoWorld,
      level: pre?.level ?? undefined,
      terrainProvider: (mapId) => consumeCardTerrain(key, mapId),
    });
    scheduleCardPrebuild(key, spec, { priority: 12 });
  }

  /** 按上次切换方向优先预建邻卡（前后 1~3 张），分片在帧预算内执行。 */
  private scheduleNeighborPrebuilds(): void {
    const n = this.items.length;
    if (n === 0) return;
    const dir = this.lastSelectDelta >= 0 ? 1 : -1;
    const offsets = [dir, -dir, 2 * dir, -2 * dir, 3 * dir, -3 * dir];
    const seen = new Set<number>([this.selectedIndex]);
    offsets.forEach((step, rank) => {
      const idx = (((this.selectedIndex + step) % n) + n) % n;
      if (seen.has(idx)) return;
      seen.add(idx);
      const item = this.items[idx];
      if (item) scheduleCardPrebuild(item.id, collectibleDemo(item), { priority: 8 - rank });
    });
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
      group([km.undo, km.reset], "翻页"),
      document.createTextNode("·"),
      group([km.back], "关闭"),
    );
  }

  private clearStampTimers(): void {
    if (this.stampTimer !== null) window.clearTimeout(this.stampTimer);
    this.stampTimer = null;
  }

  handleKey(event: KeyboardEvent): boolean {
    if (this.closed || this.closing) {
      event.preventDefault();
      return true;
    }
    event.preventDefault();
    if (event.repeat) return true;

    const key = event.key.toLowerCase();
    const km = loadSettings().keymap;
    const is = (action: keyof typeof km) => key === km[action].toLowerCase();
    if (is("back") || is("confirm")) {
      this.close();
      return true;
    }
    if (is("up")) {
      this.moveSelection(-1);
      return true;
    }
    if (is("down")) {
      this.moveSelection(1);
      return true;
    }
    if (is("left")) {
      this.moveChapter(-1);
      return true;
    }
    if (is("right")) {
      this.moveChapter(1);
      return true;
    }
    if (is("undo")) {
      this.scrollText(-1);
      return true;
    }
    if (is("reset")) {
      this.scrollText(1);
      return true;
    }
    return true;
  }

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
    if (index !== this.selectedIndex) this.lastSelectDelta = index - this.selectedIndex;
    this.selectedIndex = index;
    this.applySelection(false);
    this.tickReading();
    this.renderList();
    audio.play("hover", { cooldown: 0.04 });
    this.scrollListToSelected();
    this.updateFooter();
  }

  private canStampItem(item: CollectibleItem): boolean {
    return canStampCollectible(item, {
      chapterMainlineCleared: this.isChapterClearedFor(item),
      clearedSet: this.clearedSet,
      achievementsSet: this.achievementsSet,
    });
  }

  private isChapterClearedFor(item: CollectibleItem): boolean {
    if (item.kind !== "main") return false;
    const ch = this.opts.chapters[item.chapterIndex];
    return ch ? isChapterMainlineCleared(ch, this.opts.cleared) : false;
  }

  /** 把选中行滚动到可视列表内（只改 listEl.scrollTop，不带动外层页面/弹窗滚动；按变换比例换算回未缩放坐标）。 */
  private scrollListToSelected(): void {
    const row = this.listEl.children[this.selectedIndex] as HTMLElement | undefined;
    if (!row || this.closed) return;
    const listRect = this.listEl.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const sy = listRect.height / Math.max(this.listEl.offsetHeight, 1);
    const s = sy > 1e-3 ? sy : 1;
    const rowTop = (rowRect.top - listRect.top) / s + this.listEl.scrollTop;
    const rowH = rowRect.height / s;
    const viewH = this.listEl.clientHeight;
    const pad = 10;
    let next = this.listEl.scrollTop;
    if (rowTop < next + pad) {
      next = Math.max(0, rowTop - pad);
    } else if (rowTop + rowH > next + viewH - pad) {
      next = Math.max(0, rowTop + rowH - viewH + pad);
    }
    this.listEl.scrollTop = next;
  }

  /** 已读动作：只写已读集合 readCollectibles，不动盖章或收集状态。 */
  private markSelectedRead(): void {
    const item = this.items[this.selectedIndex];
    if (!item || this.closed || this.closing) return;
    const id = item.id;
    if (!this.readSet.has(id)) {
      this.readSet.add(id);
      this.opts.onReadItems?.([id]);
      this.renderList();
    }
  }

  /** 独立盖章动作：只检查盖章条件并写盖章集合，绝不改已读集合。 */
  private tryStampSelected(animate: boolean): void {
    const item = this.items[this.selectedIndex];
    if (!item || this.closed || this.closing) return;
    const id = item.id;
    if (this.stampedSet.has(id) || !this.canStampItem(item)) return;
    this.stampedSet.add(id);
    item.stampEarned = true;
    this.opts.onStampItems?.([id]);
    this.renderList();
    if (animate && !this.closing) {
      this.playStampDrop(item);
      return;
    }
    this.stampSealEl.classList.remove("stamping", "armed");
    this.stampSealEl.classList.add("earned");
    this.stampSealEl.textContent = item.stampText;
    this.stampCaptionEl.textContent = "已盖印";
  }

  private playStampDrop(item: CollectibleItem): void {
    this.clearStampTimers();
    this.stampSealEl.classList.remove("stamping", "earned");
    this.stampSealEl.classList.toggle("special", item.kind === "special");
    this.stampSealEl.classList.toggle("achievement", item.kind === "achievement");
    this.stampSealEl.classList.add("armed");
    this.stampSealEl.textContent = "印";
    this.stampCaptionEl.textContent = "盖印中";

    this.stampTimer = window.setTimeout(() => {
      this.stampTimer = null;
      if (this.closed || this.closing || this.items[this.selectedIndex]?.id !== item.id) return;
      this.stampSealEl.classList.remove("armed");
      void this.stampSealEl.offsetWidth;
      this.stampSealEl.classList.add("stamping", "earned");
      this.stampSealEl.textContent = item.stampText;
      this.stampCaptionEl.textContent = "已盖印";
      audio.play("stamp", { cooldown: 0 });
      guide.notifyStampDrop(() => !this.closed && !this.closing, "library");
      if (item.kind === "main") {
        const ch = this.opts.chapters[item.chapterIndex];
        const short = ch ? chapterShortTitle(ch) : item.title;
        showCollectibleToast(`《${short}》同行印章已盖下`, "stamp");
      } else if (item.kind === "achievement") {
        showCollectibleToast(`成就印章已盖下 · ${item.title}`, "stamp-achievement");
      } else {
        showCollectibleToast(`特别印章已盖下 · ${item.title}`, "stamp-special");
      }
    }, STAMP_DROP_DELAY_MS);
  }

  /** 关闭动画：反向缩大并淡出，过渡结束后移除 DOM 并触发一次 onClosed（关闭中吞键防穿透）。 */
  close(): void {
    if (this.closed || this.closing) return;
    this.closing = true;
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    const current = this.items[this.selectedIndex];
    this.clearStampTimers();
    if (this.readTimer !== null) {
      window.clearInterval(this.readTimer);
      this.readTimer = null;
    }
    const lastId = current?.id;
    this.root.classList.remove("visible");
    this.root.classList.add("closing");
    this.closeTimer = window.setTimeout(() => {
      this.closeTimer = null;
      const wasOpen = !this.closed;
      const shouldReplay = this.replayAfterClose;
      this.replayAfterClose = false;
      this.finishCleanup();
      if (wasOpen) {
        this.opts.onClosed(lastId);
        if (shouldReplay) this.opts.onReplayEndPoem?.();
      }
    }, CLOSE_ANIM_MS);
  }

  /** 立即静默销毁（页面离场等场景）：不等动画、不触发 onClosed。 */
  dispose(): void {
    if (this.closed) return;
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
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.clearStampTimers();
    if (this.readTimer !== null) {
      window.clearInterval(this.readTimer);
      this.readTimer = null;
    }
    window.removeEventListener("resize", this.onResize);
    this.demo?.dispose();
    this.demo = null;
    if (this.demoWorld) {
      demoRendererPool.release(this.demoWorld);
      this.demoWorld = null;
    }
    setGameboySuspended(this.prevGameboySuspended);
    this.root.remove();
    guide.notifyCollectiblePanelClosed();
  }
}
