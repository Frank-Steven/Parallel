import * as THREE from "three";
import type { Vec2 } from "../core/direction";
import { loadLevel } from "../core/level";
import type { LevelData } from "../core/level";
import { Stage } from "./stage";
import type { Region } from "./stage";
import { DEFAULT_STEP_INTERVALS } from "./stage";
import { loadSettings, recordLevelStarted } from "./store";
import type { KeyAction, Settings } from "./store";

/**
 * 场景与场景管理器：主菜单/设置/存档/关卡都是「场景」——一座岛（地形 +
 * 实心格）+ 一层 DOM + 输入处理。任何 tiles 变化的切换（菜单↔菜单、
 * 菜单↔关卡、关卡↔关卡）统一走 SceneManager.go 的同一套转场：
 * 黑场淡入（角色在遮罩之上保持常亮）→ 旧岛隐去、新岛在原地就位 →
 * 角色在黑场中走位到新站位（范围而非点）→ 全员到位后黑场淡出、
 * 新场景亮起。角色常驻同一舞台，永不瞬移、不凭空消失或出现。
 */

/** 键盘/悬停统一的可操作项。 */
export interface KbItem {
  hover(): void;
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

export interface Scene {
  readonly name: string;
  /** DOM 层（page-layer），转场时随黑场隐藏/显示 */
  readonly layer: HTMLElement;
  /** 初始落点（仅启动直落用，画面尚未呈现） */
  readonly spawns: [Vec2, Vec2];
  /** 转场站位：两个角色各自的目标区域（是范围而非点，走到最近格即可） */
  readonly targets: [Region, Region];
  /** 闲置游走的活动范围 */
  readonly regions: [Region, Region];
  /** 转场时镜头聚焦（中心格子 + 视野半高） */
  readonly view: { center: Vec2; h: number };
  /** 玩法场景（关卡）：到达后角色由游戏规则驱动，舞台游走/交互停摆 */
  readonly gameplay?: boolean;
  /** 临时场景（关卡）：离开后销毁 */
  readonly ephemeral?: boolean;
  /** 实心格（周界围墙 + 岛上实心块），随场景设防/撤防 */
  solidCells(): Vec2[];
  /** 地形分组（建造一次，同址重叠，随场景显隐） */
  terrain(): THREE.Group;
  /** 转场开始（黑场开始淡入）时收尾：清悬停、丢排队请求等 */
  onDepart?(): void;
  /** 黑场盖满、旧岛隐去后：换上本场景的实体/世界尺寸/机关状态 */
  onSwapIn(stage: Stage): void;
  /** 黑场淡出完成、场景亮起后：装配键盘导航等 */
  onArrive(): void;
  onKey?(event: KeyboardEvent): void;
  /** 逐帧 DOM 投影（仅活跃场景会被调用） */
  layout(): void;
  dispose?(): void;
}

/** 转场时角色的脚步加快比例（走位不宜拖沓） */
const TRAVEL_SPEED_SCALE = 0.55;

export class SceneManager {
  readonly root = document.createElement("div");
  private readonly scenes = new Map<string, Scene>();
  private readonly terrainGroups = new Map<string, THREE.Group>();
  private current: Scene | null = null;
  private transitioning = false;
  private readonly timeouts = new Set<number>();

  constructor(
    container: HTMLElement,
    readonly stage: Stage,
    /** 关卡场景工厂（由 main.ts 注入，避免与 scenes/levelScene.ts 循环引用） */
    private readonly createLevelScene: (
      level: LevelData,
      url: string,
      stage: Stage,
      manager: SceneManager,
    ) => Scene,
  ) {
    this.root.className = "menu-ui";
    container.appendChild(this.root);
    window.addEventListener("keydown", (event) => {
      if (!this.transitioning) this.current?.onKey?.(event);
    });
    // DOM 逐帧跟随摄像机投影；场景内文字随格子大小缩放
    this.stage.view.addFrameListener(() => {
      const a = this.stage.cellToScreen({ x: 0, y: 0 });
      const b = this.stage.cellToScreen({ x: 1, y: 0 });
      this.root.style.setProperty("--cell", `${b.x - a.x}px`);
      this.current?.layout();
    });
  }

  locked(): boolean {
    return this.transitioning;
  }

  isActive(scene: Scene): boolean {
    return this.current === scene && !this.transitioning;
  }

  later(fn: () => void, ms: number): void {
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      fn();
    }, ms);
    this.timeouts.add(id);
  }

  toast(text: string): void {
    const toast = document.createElement("div");
    toast.className = "menu-toast";
    toast.textContent = text;
    this.root.appendChild(toast);
    this.later(() => {
      toast.style.opacity = "0";
      this.later(() => toast.remove(), 700);
    }, 2500);
  }

  /** 登记场景：地形分组加入舞台（隐去），实心格登记为撤防。 */
  register(scene: Scene): void {
    this.scenes.set(scene.name, scene);
    const group = scene.terrain();
    group.visible = false;
    this.terrainGroups.set(scene.name, group);
    this.stage.scene.add(group);
    this.stage.registerIsland(scene.name, scene.solidCells(), true);
    this.root.appendChild(scene.layer);
  }

  private unregister(scene: Scene): void {
    this.scenes.delete(scene.name);
    const group = this.terrainGroups.get(scene.name);
    if (group) {
      this.stage.scene.remove(group);
      this.terrainGroups.delete(scene.name);
    }
    this.stage.unregisterIsland(scene.name);
    scene.layer.remove();
    scene.dispose?.();
  }

  /** 启动直落（无转场，画面尚未呈现；开发深链用）。 */
  start(name: string): void {
    const scene = this.scenes.get(name)!;
    for (const [island, group] of this.terrainGroups) group.visible = island === name;
    this.stage.setIslandOpen(name, false);
    this.stage.placeChars(scene.spawns, scene.regions);
    this.stage.view.focus(scene.view.center, scene.view.h, true);
    this.stage.setStepIntervals(...DEFAULT_STEP_INTERVALS);
    scene.onSwapIn(this.stage);
    if (scene.gameplay) this.stage.setCharsActive(false);
    scene.layer.classList.remove("hidden");
    scene.onArrive();
    this.current = scene;
  }

  /**
   * 全局唯一的场景切换（任何 tiles 变化都走这里）：黑场淡入 → 旧岛隐去、
   * 新岛原地就位 → 角色走位到新站位 → 全员到位后黑场淡出、场景亮起。
   */
  go(scene: Scene): void {
    if (this.transitioning || this.current === scene) return;
    if (!this.scenes.has(scene.name)) this.register(scene);
    const from = this.current;
    this.transitioning = true;
    from?.onDepart?.();
    // 角色在黑场中走位：舞台角色逻辑恢复（关卡内它处于停摆状态）
    this.stage.setCharsActive(true);
    // 镜头缓慢滑向新取景
    const view = this.stage.view;
    view.focusSpeed = 2.4;
    view.maxPanSpeed = 10;
    view.maxZoomSpeed = 8;
    this.stage.setSpeedScale(TRAVEL_SPEED_SCALE);
    from?.layer.classList.add("hidden");
    view.focus(scene.view.center, scene.view.h);
    this.stage.setBlackout(1, () => {
      // 彻底黑场后换岛：旧岛隐去、新岛就位（仍罩在黑场下，交换不可见）
      for (const [island, group] of this.terrainGroups) group.visible = island === scene.name;
      this.stage.openAllIslands();
      // 场景机关状态复位，由新场景按需设置
      this.stage.setPageWalls([]);
      this.stage.setBoxesActive(false);
      this.stage.setNoWander([]);
      // 脚步间隔恢复默认，场景可在 onSwapIn 里覆盖（如设置岛的 B 更快）
      this.stage.setStepIntervals(...DEFAULT_STEP_INTERVALS);
      scene.onSwapIn(this.stage);
      this.stage.walkToRegions(scene.targets, scene.regions);
      this.stage.whenIdle(() => {
        // 全员到位后新岛才亮起出现
        this.stage.setBlackout(0, () => {
          this.stage.setSpeedScale(1);
          view.focusSpeed = 3.5;
          view.maxPanSpeed = 18;
          view.maxZoomSpeed = 14;
          this.stage.setIslandOpen(scene.name, false);
          if (scene.gameplay) this.stage.setCharsActive(false);
          scene.layer.classList.remove("hidden");
          scene.onArrive();
          this.current = scene;
          this.transitioning = false;
          if (from?.ephemeral) this.unregister(from);
        });
      });
    });
  }

  /** 按名字切换（常驻场景）。 */
  goTo(name: string): void {
    const scene = this.scenes.get(name);
    if (scene) this.go(scene);
  }

  /** 加载并进入关卡（临时场景，与菜单切换同一套转场）。 */
  async startLevel(url: string): Promise<void> {
    if (this.transitioning) return;
    recordLevelStarted(url);
    let level;
    try {
      level = await loadLevel(url);
    } catch (error) {
      console.error(error);
      this.toast("关卡加载失败");
      return;
    }
    this.go(this.createLevelScene(level, url, this.stage, this));
  }
}

/** 键位指示的小方块（HUD、菜单提示里框住键名）。 */
export function kbd(label: string): HTMLElement {
  const el = document.createElement("kbd");
  el.className = "kbd";
  el.textContent = label;
  return el;
}

/** 场景基类：DOM 工具（标签/点击区/投影布局）与键盘导航。 */
export abstract class UiScene implements Scene {
  readonly layer = document.createElement("div");
  protected readonly projected: Projected[] = [];
  protected kbItems: KbItem[] = [];
  protected kbIndex: number | null = null;
  protected settings: Settings = loadSettings();
  protected readonly abort = new AbortController();
  private readonly timeouts = new Set<number>();

  constructor(
    protected readonly stage: Stage,
    protected readonly manager: SceneManager,
    readonly name: string,
  ) {
    this.layer.className = "page-layer hidden";
  }

  abstract readonly spawns: [Vec2, Vec2];
  abstract readonly targets: [Region, Region];
  abstract readonly regions: [Region, Region];
  abstract readonly view: { center: Vec2; h: number };
  abstract solidCells(): Vec2[];
  abstract terrain(): THREE.Group;
  abstract onSwapIn(stage: Stage): void;
  abstract onArrive(): void;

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

  protected label(
    text: string,
    cell: Vec2,
    align: "center" | "right" | "left",
    parent: HTMLElement = this.layer,
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = `scene-label align-${align}`;
    el.textContent = text;
    parent.appendChild(el);
    this.projected.push({ el, cell, w: 0, align });
    return el;
  }

  /** 覆盖在场景块/踏板/开关上的透明点击区（转场/忙时不响应）。 */
  protected catcher(
    cell: Vec2,
    w: number,
    handlers: { hover: () => void; click: () => void; leave?: () => void },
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
    button.addEventListener(
      "click",
      () => {
        if (!this.manager.locked() && !this.busy()) handlers.click();
      },
      { signal },
    );
    parent.appendChild(button);
    this.projected.push({ el: button, cell, w, align: "center" });
    return button;
  }

  /** DOM 逐帧跟随摄像机投影（仅活跃场景被管理器调用）。 */
  layout(): void {
    const a = this.stage.cellToScreen({ x: 0, y: 0 });
    const b = this.stage.cellToScreen({ x: 1, y: 0 });
    const cellPx = b.x - a.x;
    for (const p of this.projected) {
      const screen = this.stage.cellToScreen(p.cell);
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

  /** 键盘导航：上下移动、左右调整、确认点击；返回 true = 已处理。 */
  protected kbNavigate(event: KeyboardEvent): boolean {
    const key = event.key.toLowerCase();
    const km = this.settings.keymap;
    const is = (action: KeyAction): boolean => key === km[action].toLowerCase();
    const items = this.kbItems;
    if (items.length === 0) return false;
    const delta =
      key === "arrowup" || is("up") ? -1 : key === "arrowdown" || is("down") ? 1 : 0;
    if (delta !== 0) {
      event.preventDefault();
      if (this.kbIndex === null) {
        // 第一次按键：定位到起点（主菜单为记住的位置），不算移动
        this.kbIndex = this.kbStartIndex();
      } else {
        this.kbIndex = (this.kbIndex + delta + items.length) % items.length;
      }
      items.forEach((item, i) => item.el?.classList.toggle("kb-focus", i === this.kbIndex));
      items[this.kbIndex].hover();
      return true;
    }
    if (this.kbIndex === null) return false;
    const item = items[this.kbIndex];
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
