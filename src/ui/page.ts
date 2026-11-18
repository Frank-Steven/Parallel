import type { Vec2 } from "../core/direction";
import { cellsOfRectSnapped } from "../renderer/geometry";
import type { Scene, SceneManager } from "./scene";
import type { Stage } from "./stage";
import { loadSettings } from "./store";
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
  left?(): void;
  right?(): void;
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
  /** 键盘导航的上下文列表：Tab 在上下文之间切换（如设置页的侧栏与内容区），上下文内上下移动 */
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
  abstract terrain(): import("three").Group;
  abstract onSwapIn(stage: Stage): void;
  abstract onArrive(): void;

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

  /** DOM 逐帧跟随镜头投影（仅活跃场景被管理器调用）。 */
  layout(): void {
    const a = this.stage.world.cellToScreen({ x: 0, y: 0 });
    const b = this.stage.world.cellToScreen({ x: 1, y: 0 });
    const cellPx = b.x - a.x;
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
    }
  }

  /** 键盘导航起点（主菜单覆盖为记住的最后悬停位置）。 */
  protected kbStartIndex(): number {
    return 0;
  }

  /** 页面底部的按键指引（各页面都提供，如同主菜单）。 */
  protected addHint(parts: (string | HTMLElement)[]): void {
    const hint = document.createElement("div");
    hint.className = "menu-hint";
    hint.append(...parts);
    this.layer.appendChild(hint);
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
      this.kbIndex = Math.max(0, Math.min(this.kbStartIndex(), items.length - 1));
    } else {
      this.blurKb();
      this.kbIndex = (this.kbIndex + delta + items.length) % items.length;
    }
    this.focusKb();
  }

  /** 把键盘焦点移动到指定上下文的指定项（二维网格导航用，如选关页的左右换列）。 */
  protected kbFocus(context: number, index: number): void {
    const items = this.kbContexts[context] ?? [];
    if (index < 0 || index >= items.length) return;
    if (this.kbIndex === null) this.clearMouseHovers();
    else this.blurKb();
    this.kbContext = context;
    this.kbIndex = index;
    this.focusKb();
  }

  /**
   * 键盘导航：Tab 切换上下文（Shift+Tab 反向；只有一个上下文时充当上下移动）、
   * 上下在上下文内移动、左右调整、确认点击；返回 true = 已处理。
   * 页面忙（如设置页内容切换中）时导航整体忽略——此时 kbContexts 正要被替换，
   * 操作旧项会留下残留的焦点样式。
   */
  protected kbNavigate(event: KeyboardEvent): boolean {
    if (this.busy()) return false;
    const key = event.key.toLowerCase();
    const km = this.settings.keymap;
    const is = (action: KeyAction): boolean => key === km[action].toLowerCase();
    const contexts = this.kbContexts;
    if (contexts.length === 0) return false;
    if (key === "tab") {
      event.preventDefault();
      const dir = event.shiftKey ? -1 : 1;
      if (contexts.length > 1) {
        // 与 moveKb 相同：首次进入键盘导航时清掉鼠标残留的悬停态
        if (this.kbIndex === null) this.clearMouseHovers();
        else this.blurKb();
        this.kbContext = (this.kbContext + dir + contexts.length) % contexts.length;
        this.kbIndex = 0;
        this.focusKb();
      } else {
        this.moveKb(dir);
      }
      return true;
    }
    const delta = key === "arrowup" || is("up") ? -1 : key === "arrowdown" || is("down") ? 1 : 0;
    if (delta !== 0) {
      event.preventDefault();
      this.moveKb(delta);
      return true;
    }
    const item = this.currentKbItem();
    if (!item) return false;
    if (key === "arrowleft" || is("left")) {
      event.preventDefault();
      item.left?.();
      return true;
    }
    if (key === "arrowright" || is("right")) {
      event.preventDefault();
      item.right?.();
      return true;
    }
    if (is("confirm") || event.key === "Enter") {
      event.preventDefault();
      item.click();
      return true;
    }
    return false;
  }
}
