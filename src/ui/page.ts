import type { Vec2 } from "../core/direction";
import { cellsOfRectSnapped } from "../renderer/geometry";
import type { Scene, SceneManager } from "./scene";
import type { Stage } from "./stage";
import { SETTINGS_CHANGED, loadSettings } from "./store";
import { uiScale } from "./scale";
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
  /** 禁用态（惰性读取）：导航跳过、不可选中（如无存档时的「继续」「关卡进度」） */
  disabled?(): boolean;
}

/** 需要投影到格子的 DOM 元素。 */
export interface Projected {
  el: HTMLElement;
  cell: Vec2;
  /** 宽度（格），0 = 自适应 */
  w: number;
  align: "center" | "right" | "left";
  /** 文字缩放规格（来自 CSS 自定义属性 --fk/--fcap/--fbase）：
   *  显示字号 = min(格宽 × fk, cap × max(1, uiScale))，元素按 base 字号
   *  光栅化后 transform 缩放；
   *  null = 无文字缩放的静态元素（点击区等，宽度逐帧跟随格宽）；
   *  undefined = 未读取（project 时元素可能尚未挂载，layout 里惰性读取） */
  font?: { fk: number; cap: number; base: number } | null;
}

/** 文字设计空间格宽（px）：基准格宽的 2 倍。文字一律按设计空间尺寸光栅化
 * （CSS 里写死的设计字号），之后随镜头只做 transform 缩放——合成器缩放不触发
 * 逐帧重排与文字重光栅（移动端 WebView 文字抖动/模糊的来源）；且设计字号 =
 * 2 × 显示上限（base = 2 × cap），uiScale ≤ 2（短边 1440px）内缩放恒为
 * 向下采样，任何时刻都清晰。 */
export const DESIGN_CELL = 96;

/** 按键提示的文字缩放规格（.menu-hint；显示字号 = 基准 × 全局 UI 比例尺，见 ui/scale.ts） */
const HINT_FONT = { cap: 19, base: 38 };

/** 控件生效（挤压完成、块闪烁）后到导航/进关卡的停留（毫秒）：
 *  让「生效」被看清再离开，各页面统一节奏 */
export const NAV_DELAY_MS = 320;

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
  /** 键盘导航的上下文列表：重置键在多上下文页面之间切换上下文（如设置页的侧栏与内容区） */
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

  /** 登记逐帧投影的 DOM 元素。带 --fk/--fcap/--fbase 的元素进设计空间
   * （宽度按 DESIGN_CELL 定格、文字 transform 缩放）；其余保持旧行为
   * （宽度逐帧跟随格宽）。 */
  project(el: HTMLElement, cell: Vec2, w: number, align: "center" | "right" | "left"): void {
    const p: Projected = { el, cell, w, align };
    this.projected.push(p);
    this.fontSpec(p);
  }

  /** 读取元素的文字缩放规格（每元素一次）。元素未挂载时（页面构造期 layer
   *  尚未入文档）getComputedStyle 读不到自定义属性——留 undefined 待下帧
   *  重试，绝不能缓存失败结果（否则全部回落成不缩放的静态模式）。 */
  private fontSpec(p: Projected): NonNullable<Projected["font"]> | null {
    if (p.font !== undefined) return p.font;
    if (!p.el.isConnected) return null;
    const style = getComputedStyle(p.el);
    const fk = parseFloat(style.getPropertyValue("--fk"));
    p.font = Number.isFinite(fk)
      ? {
          fk,
          cap: parseFloat(style.getPropertyValue("--fcap")),
          base: parseFloat(style.getPropertyValue("--fbase")),
        }
      : null;
    if (p.font && p.w > 0) p.el.style.width = `${p.w * DESIGN_CELL}px`;
    return p.font;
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

  /** 设计空间测量缓存：文字/盒尺寸（文字不变则不变，与格宽无关） */
  private readonly measureCache = new Map<HTMLElement, { text: string; dw: number; dh: number; contentW: number }>();

  /** 元素的设计空间尺寸与内容宽（文字改变时重测；visibility 隐藏不影响布局测量） */
  private measure(el: HTMLElement): { text: string; dw: number; dh: number; contentW: number } {
    const text = el.textContent ?? "";
    const cached = this.measureCache.get(el);
    if (cached && cached.text === text) return cached;
    const m = { text, dw: el.offsetWidth, dh: el.offsetHeight, contentW: el.scrollWidth };
    this.measureCache.set(el, m);
    return m;
  }

  /** 内容超出可用宽时的收缩系数（≤1；以缩放实现，不再改字号） */
  private fitOf(el: HTMLElement, avail: number): number {
    return Math.min(1, avail / Math.max(this.measure(el).contentW, 1e-4));
  }

  /** 底部按键提示（layout 时锚定到地图的水平投影范围，见 layout） */
  private readonly hints: HTMLElement[] = [];
  private readonly hintRenderers: (() => void)[] = [];

  /**
   * DOM 逐帧跟随镜头投影（仅活跃场景被管理器调用）。
   * 文字元素在设计空间（DESIGN_CELL，2× 基准）一次性光栅化，这里只写
   * translate + scale：缩放与超宽收缩都走合成器，不触发重排/重光栅，
   * 移动端 WebView 上文字渲染稳定；先全部定位（写）、测量走缓存。
   * 底部按键提示：水平居中于有效屏幕区（无 framing 时 = 屏幕中央，见
   * world.effectiveArea），缩放用全局 UI 比例尺（ui/scale.ts，与 HUD/
   * 虚拟按键边缘距共用）；可用宽取「地图设计宽 − 内边距」与「有效区宽 −
   * 内边距」的较小者——既不外凸于地图，也不压虚拟按键等专属区。
   */
  layout(): void {
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const r4 = (v: number) => Math.round(v * 10000) / 10000;
    const setProp = (el: HTMLElement, prop: "left" | "top" | "width" | "transform", value: string) => {
      if (el.style[prop] !== value) el.style[prop] = value;
    };
    const a = this.stage.world.cellToScreen({ x: 0, y: 0 });
    const b = this.stage.world.cellToScreen({ x: 1, y: 0 });
    const cellPx = b.x - a.x;
    if (this.hints.length > 0) {
      const bd = this.bounds();
      const dw = (bd.maxX - bd.minX + 1) * DESIGN_CELL;
      const area = this.stage.world.effectiveArea();
      const avail = Math.min(dw - 48, area.w - 16);
      const display = HINT_FONT.cap * uiScale();
      const base = display / HINT_FONT.base;
      for (const hint of this.hints) {
        setProp(hint, "left", `${r2(area.x + area.w / 2)}px`);
        const s = r4(base * this.fitOf(hint, avail / base));
        setProp(hint, "transform", `translate(-50%, 0) scale(${s})`);
      }
    }
    for (const p of this.projected) {
      const screen = this.stage.world.cellToScreen(p.cell);
      setProp(p.el, "left", `${r2(screen.x)}px`);
      setProp(p.el, "top", `${r2(screen.y)}px`);
      const font = this.fontSpec(p);
      if (!font) {
        if (p.w > 0) setProp(p.el, "width", `${r2(p.w * cellPx)}px`);
        const tf =
          p.align === "right"
            ? "translate(-105%, -50%)"
            : p.align === "left"
              ? "translate(5%, -50%)"
              : "translate(-50%, -50%)";
        setProp(p.el, "transform", tf);
        continue;
      }
      const m = p.w > 0 ? null : this.measure(p.el);
      const dw = p.w > 0 ? p.w * DESIGN_CELL : m!.dw;
      const dh = p.w > 0 ? this.measure(p.el).dh : m!.dh;
      const fit = p.w > 0 ? this.fitOf(p.el, dw) : 1;
      const cap = font.cap * Math.max(1, uiScale());
      const s = r4((Math.min(cellPx * font.fk, cap) / font.base) * fit);
      const tx =
        p.align === "left"
          ? 0.05 * dw * s - (dw / 2) * (1 - s)
          : p.align === "right"
            ? -0.05 * dw * s - (dw / 2) * (1 + s)
            : -dw / 2;
      setProp(p.el, "transform", `translate(${r2(tx)}px, ${r2(-dh / 2)}px) scale(${s})`);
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
    this.hintRenderers.push(render);
    render();
    window.addEventListener(SETTINGS_CHANGED, render, { signal: this.abort.signal });
  }

  /** 主动重刷动态按键提示文案（如选关页切换视角后 back 提示变化）。 */
  protected refreshHints(): void {
    for (const render of this.hintRenderers) render();
  }

  /** 提示条显隐（终末之诗等沉浸段落隐藏按键提示）。 */
  protected setHintsVisible(visible: boolean): void {
    for (const hint of this.hints) hint.style.display = visible ? "" : "none";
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
    // 禁用项不可选中：不取焦点样式、不触发悬停（停留在它上面时没有任何高亮）
    if (!item || item.disabled?.()) return;
    item.el?.classList.add("kb-focus");
    item.hover();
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
      // 跳过禁用项（不可选中）：最多绕一圈，全禁用（病态）时停回原位
      let next = this.kbIndex;
      for (let i = 0; i < items.length; i++) {
        next = (next + delta + items.length) % items.length;
        if (!items[next].disabled?.()) break;
      }
      this.kbIndex = next;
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
      if (!item.pos || item.disabled?.()) return;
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
   * 键盘导航：重置键仅在多上下文页面切换上下文（Shift 反向；主菜单等单上下文页面
   * 不响应、不移动光标）、方向键按控件实际位置空间移动（区域内到头可跳往该方向上
   * 的其他区域；定义了 left/right 的项左右键是调整语义）、确认点击；返回 true = 已处理。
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
    // 切换上下文复用键位定义中的「重置」键（仅多上下文页面；关卡不经过这里）
    if (is("reset")) {
      if (contexts.length <= 1) return false;
      event.preventDefault();
      const dir = event.shiftKey ? -1 : 1;
      // 与 moveKb 相同：首次进入键盘导航时清掉鼠标残留的悬停态
      if (this.kbIndex === null) this.clearMouseHovers();
      else this.blurKb();
      this.kbContext = (this.kbContext + dir + contexts.length) % contexts.length;
      // 切入区域的起点与「忘记高亮后重新定位」一致（分页菜单 = 当前页对应的按钮）
      const items = contexts[this.kbContext] ?? [];
      this.kbIndex = Math.max(0, Math.min(this.kbStartIndex(this.kbContext), items.length - 1));
      this.focusKb();
      return true;
    }
    // 方向只认键位定义中的绑定键（方向键要生效需在键位设置里绑定）
    const dir: Vec2 | null = is("up")
      ? { x: 0, y: -1 }
      : is("down")
        ? { x: 0, y: 1 }
        : is("left")
          ? { x: -1, y: 0 }
          : is("right")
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
    // 确认只认键位定义中的绑定键（本页所有按键控制都在键位定义里）
    if (is("confirm")) {
      event.preventDefault();
      item.click();
      return true;
    }
    return false;
  }
}
