import type { Vec2 } from "../core/direction";
import { cellsOfRectSnapped } from "../renderer/geometry";
import type { Scene, SceneManager } from "./scene";
import type { Stage } from "./stage";
import { SETTINGS_CHANGED, loadSettings } from "./store";
import type { KeyAction, Settings } from "./store";

/**
 * 页面基类：菜单类场景（主菜单/设置/存档）共用的 DOM 工具与键盘导航。
 * 页面 = 一座岛 + 一层 DOM；岛上的控件块（blocks/）把网格造型放进地形组、
 * 把文字与点击区放进 DOM 层，逐帧投影对齐（layout）。
 */

/** 键盘/悬停统一的可操作项。 */
export interface KbItem {
  hover(): void;
  /** 焦点移开时清除悬停态（键盘导航下移时旧项不能留在高亮） */
  leave?(): void;
  click(): void;
  /** 左右键的调整语义（滑条调档、开关切换）；缺省时左右键按实际位置做空间导航 */
  left?(): void;
  right?(): void;
  /** 在岛屿网格上的位置（中心格）：方向键空间导航用，缺省退化为逻辑顺序 */
  pos?: Vec2;
  el?: HTMLElement;
}

/** 需要投影到格子的 DOM 元素。 */
export interface Projected {
  el: HTMLElement;
  cell: Vec2;
  /** 宽度（格），0 = 自适应 */
  w: number;
  align: "center" | "right" | "left";
}

/** 键位指示的小方块（HUD、菜单提示里框住键名）。 */
export function kbd(label: string): HTMLElement {
  const el = document.createElement("kbd");
  el.className = "kbd";
  el.textContent = label;
  return el;
}

export abstract class Page implements Scene {
  readonly layer = document.createElement("div");
  protected readonly projected: Projected[] = [];
  /** 键盘导航的上下文列表：重置键在上下文之间切换（如设置页的侧栏与内容区），上下文内上下移动 */
  protected kbContexts: KbItem[][] = [];
  protected kbContext = 0;
  protected kbIndex: number | null = null;
  protected settings: Settings = loadSettings();
  protected readonly abort = new AbortController();
  private readonly timeouts = new Set<number>();

  abstract cameraTarget(): import("../renderer/camera").TrackTarget;
  abstract characters(): import("./character").CharacterSpec[];
  abstract bounds(): import("../renderer/geometry").Rect;
  abstract solidCells(): Vec2[];
  abstract terrains(): import("../renderer/map-view").TerrainSpec[];
  abstract onSwapIn(stage: Stage): void;
  abstract onArrive(): void;

  /** 逐槽镜头追踪目标的缺省实现：单槽包 cameraTarget()（多视角平铺预备，见 Scene.cameraTargets）。 */
  cameraTargets(): import("../renderer/camera").TrackTarget[] {
    return [this.cameraTarget()];
  }

  /** 文本块占据的格子（文本块注册进来；角色闲置游走不停留其上，避免与文本重叠） */
  private readonly textRects: import("../renderer/geometry").Rect[] = [];

  /** 文本块登记覆盖范围（TextBlock 构造时调用）。 */
  registerTextRect(rect: import("../renderer/geometry").Rect): void {
    this.textRects.push(rect);
  }

  /** 闲置游走不停留的格子：文本块覆盖的格子（取整），页面可覆盖追加（如踏板行）。 */
  noWanderCells(): Vec2[] {
    return this.textRects.flatMap((r) => cellsOfRectSnapped(r));
  }

  constructor(
    readonly stage: Stage,
    readonly manager: SceneManager,
    readonly name: string,
  ) {
    this.layer.className = "page-layer hidden";
  }

  /** 页面是否正活跃（不是转场中、不是别的场景）。 */
  active(): boolean {
    return this.manager.isActive(this);
  }

  /** 控件是否可交互：页面活跃、页面不忙、没有进行中的舞台交互。 */
  interactable(): boolean {
    return this.active() && !this.busy() && !this.stage.isBusy();
  }

  /** 控件是否可以成为目标：页面活跃、不忙、不在不可打断的交互段落（挤压/推箱）中。 */
  canTarget(): boolean {
    return this.active() && !this.busy() && !this.stage.interactionLocked();
  }

  /** 键盘导航中（鼠标移走不清悬停）。 */
  get keyboardMode(): boolean {
    return this.kbIndex !== null;
  }

  /** 鼠标接管导航：清掉键盘焦点及其悬停态。 */
  mouseTakeover(): void {
    this.blurKb();
    this.kbIndex = null;
    this.kbContext = 0;
    this.syncKbdMode();
  }

  /** 键盘导航模式标记（CSS 借此抑制鼠标 :hover 文字高亮，保证同一时刻只有一个高亮项）。 */
  protected syncKbdMode(): void {
    this.layer.classList.toggle("kbd-mode", this.kbIndex !== null);
  }

  /** 清掉所有项的悬停残留（进入键盘导航时调用：鼠标悬停与键盘焦点不同时存在）。 */
  private clearMouseHovers(): void {
    for (const context of this.kbContexts) {
      for (const item of context) item.leave?.();
    }
  }

  /** 控件挂 DOM 监听用的中断信号（随页面销毁）。 */
  get abortSignal(): AbortSignal {
    return this.abort.signal;
  }

  /** 页面忙状态（供控件判断；场景内忙阻断悬停/点击但不等于转场）。 */
  busyState(): boolean {
    return this.busy();
  }

  /** 场景内的忙状态（如设置页内容切换中），阻断悬停/点击但不等于转场。 */
  protected busy(): boolean {
    return false;
  }

  dispose(): void {
    this.abort.abort();
    for (const id of this.timeouts) window.clearTimeout(id);
  }

  protected later(fn: () => void, ms: number): void {
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      fn();
    }, ms);
    this.timeouts.add(id);
  }

  /** 两个前置条件都完成后再执行（淡出完成 + 角色让位完成）。 */
  protected afterAll(count: number, then: () => void): () => void {
    let done = 0;
    return () => {
      if (++done === count) then();
    };
  }

  /** 登记逐帧投影的 DOM 元素。 */
  project(el: HTMLElement, cell: Vec2, w: number, align: "center" | "right" | "left"): void {
    this.projected.push({ el, cell, w, align });
  }

  /** 覆盖在场景块/踏板/开关上的透明点击区（转场/忙时不响应）。 */
  catcher(
    cell: Vec2,
    w: number,
    handlers: { hover: () => void; click: () => void; leave?: () => void; press?: (on: boolean) => void },
    parent: HTMLElement = this.layer,
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.className = "cell-catcher";
    const { signal } = this.abort;
    button.addEventListener(
      "mouseenter",
      () => {
        if (!this.manager.locked() && !this.busy()) handlers.hover();
      },
      { signal },
    );
    button.addEventListener("mouseleave", () => handlers.leave?.(), { signal });
    // 按下高亮、松手恢复
    button.addEventListener(
      "mousedown",
      () => {
        if (!this.manager.locked() && !this.busy()) handlers.press?.(true);
      },
      { signal },
    );
    button.addEventListener("mouseup", () => handlers.press?.(false), { signal });
    button.addEventListener(
      "click",
      () => {
        if (!this.manager.locked() && !this.busy()) handlers.click();
      },
      { signal },
    );
    parent.appendChild(button);
    this.project(button, cell, w, "center");
    return button;
  }

  /** 投影元素的字号适配缓存：上次适配时的格宽与文本（都未变则跳过测量） */
  private readonly fitCache = new Map<HTMLElement, { cellPx: number; text: string }>();

  /** 底部按键提示（layout 时锚定到地图的水平投影范围，见 layout） */
  private readonly hints: HTMLElement[] = [];

  /**
   * DOM 逐帧跟随镜头投影（仅活跃场景被管理器调用）。
   * 字号始终与格子匹配：CSS 按 --cell 比例缩放（无下限），内容再宽于块宽时
   * 这里按超出比例收缩字号——文字不溢出块外。先全部定位（写），再统一测量
   * （读），最后收缩（写）：读写分离，每帧至多一次整体重排。
   * 底部按键提示：水平位置始终居中于屏幕（多地图平铺时没有唯一的地图锚点），
   * 宽度锚定地图的水平投影范围（宽不超出地图）。
   */
  layout(): void {
    const a = this.stage.world.cellToScreen({ x: 0, y: 0 });
    const b = this.stage.world.cellToScreen({ x: 1, y: 0 });
    const cellPx = b.x - a.x;
    const fitting: { el: HTMLElement; avail: number }[] = [];
    if (this.hints.length > 0) {
      const bd = this.bounds();
      // cellToScreen 给的是格心，左右各补半格外缘（Rect 为含端点格范围）
      const x0 = this.stage.world.cellToScreen({ x: bd.minX, y: 0 }).x - cellPx / 2;
      const x1 = this.stage.world.cellToScreen({ x: bd.maxX, y: 0 }).x + cellPx / 2;
      for (const hint of this.hints) {
        hint.style.left = `${window.innerWidth / 2}px`;
        hint.style.width = `${x1 - x0}px`;
        // 提示永远单行：比地图宽时收缩字号适配（减去左右各 12px 内边距）
        const text = hint.textContent ?? "";
        const cached = this.fitCache.get(hint);
        if (cached && cached.cellPx === cellPx && cached.text === text) continue;
        hint.style.fontSize = ""; // 回到 CSS 基准再测量
        this.fitCache.set(hint, { cellPx, text });
        fitting.push({ el: hint, avail: x1 - x0 - 24 });
      }
    }
    for (const p of this.projected) {
      const screen = this.stage.world.cellToScreen(p.cell);
      p.el.style.left = `${screen.x}px`;
      p.el.style.top = `${screen.y}px`;
      if (p.w > 0) p.el.style.width = `${p.w * cellPx}px`;
      p.el.style.transform =
        p.align === "right"
          ? "translate(-105%, -50%)"
          : p.align === "left"
            ? "translate(5%, -50%)"
            : "translate(-50%, -50%)";
      if (p.w <= 0) continue;
      const text = p.el.textContent ?? "";
      const cached = this.fitCache.get(p.el);
      if (cached && cached.cellPx === cellPx && cached.text === text) continue;
      p.el.style.fontSize = ""; // 回到 CSS 基准（随 --cell 缩放）再测量
      this.fitCache.set(p.el, { cellPx, text });
      fitting.push({ el: p.el, avail: p.w * cellPx });
    }
    for (const { el, avail } of fitting) {
      const shrink = Math.min(1, avail / Math.max(el.scrollWidth, 1e-4));
      if (shrink < 0.995) {
        el.style.fontSize = `${parseFloat(getComputedStyle(el).fontSize) * shrink}px`;
      }
    }
  }

  /**
   * 键盘导航起点（按上下文）：忘记高亮位置后第一次按键定位到这里。
   * 分页菜单覆盖为当前页/章对应的侧栏按钮——与常驻点亮（当前页）保持同一位置；
   * 主菜单覆盖为记住的最后悬停位置。
   */
  protected kbStartIndex(_context: number): number {
    return 0;
  }

  /** 页面底部的按键指引（各页面都提供，如同主菜单）。parts 是惰性工厂：
   *  提示里标注的是键位绑定，改键后随 SETTINGS_CHANGED 重建刷新。 */
  protected addHint(parts: () => (string | HTMLElement)[]): void {
    const hint = document.createElement("div");
    hint.className = "menu-hint";
    this.layer.appendChild(hint);
    this.hints.push(hint);
    const render = () => hint.replaceChildren(...parts());
    render();
    window.addEventListener(SETTINGS_CHANGED, render, { signal: this.abort.signal });
  }

  private currentKbItem(): KbItem | null {
    if (this.kbIndex === null) return null;
    return this.kbContexts[this.kbContext]?.[this.kbIndex] ?? null;
  }

  /** 失焦当前键盘项（子页面重建 kbContexts 前先调用，清掉旧项的焦点样式）。 */
  protected blurKb(): void {
    const item = this.currentKbItem();
    item?.leave?.();
    item?.el?.classList.remove("kb-focus");
  }

  private focusKb(): void {
    const item = this.currentKbItem();
    item?.el?.classList.add("kb-focus");
    item?.hover();
    this.syncKbdMode();
  }

  private moveKb(delta: number): void {
    const items = this.kbContexts[this.kbContext] ?? [];
    if (items.length === 0) return;
    if (this.kbIndex === null) {
      // 首次进入键盘导航：鼠标可能还悬停在某项上（起点不一定是它），
      // 清掉一切残留悬停，保证同一时刻只有一个高亮项
      this.clearMouseHovers();
      // 第一次按键：定位到起点（主菜单为记住的位置），不算移动
      this.kbIndex = Math.max(0, Math.min(this.kbStartIndex(this.kbContext), items.length - 1));
    } else {
      this.blurKb();
      this.kbIndex = (this.kbIndex + delta + items.length) % items.length;
    }
    this.focusKb();
  }

  /**
   * 方向键移动焦点：按控件实际位置的空间导航——先在当前区域内找该方向上
   * 最近的项（主向位移须大于侧向偏移，即 90° 方向锥）；区域内该方向到头、
   * 且该方向上按实际位置还有别的区域时，直接跳过去。
   * 当前项没有位置信息时沿用逻辑顺序（仅上下）。
   */
  private moveKbDirection(dir: Vec2): void {
    const items = this.kbContexts[this.kbContext] ?? [];
    if (items.length === 0) return;
    if (this.kbIndex === null) {
      // 首次进入键盘导航：鼠标可能还悬停在某项上（起点不一定是它），
      // 清掉一切残留悬停，保证同一时刻只有一个高亮项
      this.clearMouseHovers();
      // 第一次按键：定位到起点（主菜单为记住的位置），不算移动
      this.kbIndex = Math.max(0, Math.min(this.kbStartIndex(this.kbContext), items.length - 1));
      this.focusKb();
      return;
    }
    const from = this.currentKbItem()?.pos;
    if (!from) {
      if (dir.x === 0) this.moveKb(dir.y);
      return;
    }
    const within = this.spatialCandidates(dir, from, this.kbContext);
    const best =
      within[0] ??
      this.kbContexts
        .flatMap((_, context) =>
          context === this.kbContext ? [] : this.spatialCandidates(dir, from, context),
        )[0];
    if (!best) return;
    this.blurKb();
    this.kbContext = best.context;
    this.kbIndex = best.index;
    this.focusKb();
  }

  /** 该方向 90° 锥内的候选焦点（按主向距离、侧向偏移升序），不含当前项。 */
  private spatialCandidates(
    dir: Vec2,
    from: Vec2,
    context: number,
  ): { context: number; index: number; primary: number; secondary: number }[] {
    const out: { context: number; index: number; primary: number; secondary: number }[] = [];
    (this.kbContexts[context] ?? []).forEach((item, index) => {
      if (!item.pos) return;
      if (context === this.kbContext && index === this.kbIndex) return;
      const ox = item.pos.x - from.x;
      const oy = item.pos.y - from.y;
      const primary = dir.x !== 0 ? ox * dir.x : oy * dir.y;
      const secondary = dir.x !== 0 ? Math.abs(oy) : Math.abs(ox);
      if (primary <= 0 || secondary > primary) return;
      out.push({ context, index, primary, secondary });
    });
    return out.sort((a, b) => a.primary - b.primary || a.secondary - b.secondary);
  }

  /**
   * 键盘导航：重置键切换上下文（Shift 反向；只有一个上下文时充当上下移动）、
   * 方向键按控件实际位置空间移动（区域内到头可跳往该方向上的其他区域；
   * 定义了 left/right 的项左右键是调整语义）、确认点击；返回 true = 已处理。
   * 页面忙（如设置页内容切换中）时导航整体忽略——此时 kbContexts 正要被替换，
   * 操作旧项会留下残留的焦点样式。
   */
  protected kbNavigate(event: KeyboardEvent): boolean {
    if (this.busy()) return false;
    const key = event.key.toLowerCase();
    // 每次按键重读绑定：设置页改键后立刻生效（页面构造时的副本会过期）
    const km = loadSettings().keymap;
    const is = (action: KeyAction): boolean => key === km[action].toLowerCase();
    const contexts = this.kbContexts;
    if (contexts.length === 0) return false;
    // 切换上下文复用键位定义中的「重置」键（菜单里它原本无作用；关卡不经过这里）
    if (is("reset")) {
      event.preventDefault();
      const dir = event.shiftKey ? -1 : 1;
      if (contexts.length > 1) {
        // 与 moveKb 相同：首次进入键盘导航时清掉鼠标残留的悬停态
        if (this.kbIndex === null) this.clearMouseHovers();
        else this.blurKb();
        this.kbContext = (this.kbContext + dir + contexts.length) % contexts.length;
        // 切入区域的起点与「忘记高亮后重新定位」一致（分页菜单 = 当前页对应的按钮）
        const items = contexts[this.kbContext] ?? [];
        this.kbIndex = Math.max(0, Math.min(this.kbStartIndex(this.kbContext), items.length - 1));
        this.focusKb();
      } else {
        this.moveKb(dir);
      }
      return true;
    }
    const dir: Vec2 | null =
      key === "arrowup" || is("up")
        ? { x: 0, y: -1 }
        : key === "arrowdown" || is("down")
          ? { x: 0, y: 1 }
          : key === "arrowleft" || is("left")
            ? { x: -1, y: 0 }
            : key === "arrowright" || is("right")
              ? { x: 1, y: 0 }
              : null;
    if (dir) {
      event.preventDefault();
      // 左右的调整语义优先（滑条调档、开关切换等定义了 left/right 的项）
      const item = this.currentKbItem();
      if (dir.x !== 0 && item) {
        const adjust = dir.x < 0 ? item.left : item.right;
        if (adjust) {
          adjust.call(item);
          return true;
        }
      }
      this.moveKbDirection(dir);
      return true;
    }
    const item = this.currentKbItem();
    if (!item) return false;
    // 确认只用键位定义中的绑定键（备选键只有方向键，见 store.ts）
    if (is("confirm")) {
      event.preventDefault();
      item.click();
      return true;
    }
    return false;
  }
}
