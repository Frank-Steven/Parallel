import type { Vec2 } from "../core/direction";
import type { LevelData } from "../core/level";
import { loadLevel } from "../core/level";
import { TRAVEL_MOTION, DEFAULT_MOTION } from "../renderer/camera";
import type { TrackTarget } from "../renderer/camera";
import type { Rect } from "../renderer/geometry";
import type { Stage } from "./stage";
import type { CharacterSpec } from "./character";
import { recordLevelStarted } from "./store";

/**
 * 场景与场景管理器：主菜单/设置/存档/关卡都是「场景」——一座岛（字符画
 * 地形 + 实心格）+ 一层 DOM + 角色编制 + 镜头追踪目标。任何 tiles 变化
 * 的切换（菜单↔菜单、菜单↔关卡、关卡↔关卡）统一走 SceneManager.go 的
 * 同一套变焦转场：
 * 一、变焦拉近——镜头从整岛取景收到角色们的包围盒上（角色是画面唯一
 *   的线索），世界同时淡入黑场；
 * 二、黑场盖满——旧岛撤下、新岛原地就位（交换不可见），角色在黑场中
 *   走位到新站位（转场中无遮拦：边界不构成阻挡，位置始终连续）；
 * 三、全员到位——镜头转向新岛的取景矩形（变焦拉远揭示新岛），黑场同步
 *   淡出，场景亮起。
 * 角色常驻同一舞台，永不瞬移、不凭空消失或出现。
 */
export interface Scene {
  readonly name: string;
  /** DOM 层，转场时随黑场隐藏/显示 */
  readonly layer: HTMLElement;
  /** 镜头默认追踪目标（矩形提供者；菜单/关卡均为整岛适配） */
  cameraTarget(): TrackTarget;
  /** 角色编制：常驻角色的 id、出生点、转场站位范围与游走范围（1 个或更多） */
  characters(): CharacterSpec[];
  /** 场景边界（之外一律阻挡；转场走位中豁免，见 Stage.setTraveling） */
  bounds(): Rect;
  /** 实心格（地形 + 实心块），场景亮起后设防 */
  solidCells(): Vec2[];
  /** 闲置游走不停留的格子（文本块覆盖范围等），换入后生效 */
  noWanderCells?(): Vec2[];
  /** 地形分组（每次换入前建造，黑场掩护下整组换上） */
  terrain(): import("three").Group;
  /** 玩法场景（关卡）：到达后角色由游戏规则驱动，舞台游走/交互停摆 */
  readonly gameplay?: boolean;
  /** 临时场景（关卡）：离开后销毁 */
  readonly ephemeral?: boolean;
  /** 转场开始（黑场开始淡入）时收尾：清悬停、丢排队请求等 */
  onDepart?(): void;
  /** 黑场盖满、旧岛撤下后：换上本场景的实体/机关状态 */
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

/** 有新角色进场时，到位后停留片刻亮相（黑场掩护下），再拉远揭示 */
const ENTRANCE_REVEAL_MS = 700;

export class SceneManager {
  readonly root = document.createElement("div");
  private readonly scenes = new Map<string, Scene>();
  private current: Scene | null = null;
  private transitioning = false;
  private readonly timeouts = new Set<number>();

  constructor(
    container: HTMLElement,
    readonly stage: Stage,
    /** 关卡场景工厂（由 main.ts 注入，避免与 pages/level.ts 循环引用） */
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
      // 游戏接管一切 DOM 键盘操作（滚动/焦点跳转等默认行为一律拦截；
      // 浏览器级快捷键如刷新/开发者工具不受影响）
      event.preventDefault();
      if (!this.transitioning) this.current?.onKey?.(event);
    });
    // DOM 逐帧跟随镜头投影；场景内文字随格子大小缩放。
    // 所有可见层都投影：转场中新层在镜头变焦就位前已显示，投影不能落下。
    this.stage.world.addFrameListener(() => {
      const a = this.stage.world.cellToScreen({ x: 0, y: 0 });
      const b = this.stage.world.cellToScreen({ x: 1, y: 0 });
      this.root.style.setProperty("--cell", `${b.x - a.x}px`);
      for (const scene of this.scenes.values()) {
        if (!scene.layer.classList.contains("hidden")) scene.layout();
      }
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

  register(scene: Scene): void {
    this.scenes.set(scene.name, scene);
    this.root.appendChild(scene.layer);
  }

  private unregister(scene: Scene): void {
    this.scenes.delete(scene.name);
    scene.layer.remove();
    scene.dispose?.();
  }

  /** 启动直落（无转场，画面尚未呈现；开发深链用）。 */
  start(name: string): void {
    const scene = this.scenes.get(name)!;
    const specs = scene.characters();
    this.stage.setBounds(scene.bounds());
    this.stage.clearWalls();
    this.stage.setStaticWalls(scene.solidCells());
    this.stage.placeCharacters(specs);
    this.stage.world.setTerrain(scene.terrain());
    this.stage.world.setCameraTarget(scene.cameraTarget(), true);
    scene.onSwapIn(this.stage);
    this.stage.setNoWander(scene.noWanderCells?.() ?? []);
    if (scene.gameplay) this.stage.setCharsActive(false);
    scene.layer.classList.remove("hidden");
    scene.onArrive();
    this.current = scene;
  }

  /**
   * 全局唯一的场景切换（任何 tiles 变化都走这里）：变焦拉近收到角色们
   * 身上 + 黑场淡入 → 黑场中换岛、角色走位到新站位 → 变焦拉远揭示新岛 +
   * 黑场淡出。
   */
  go(scene: Scene): void {
    if (this.transitioning || this.current === scene) return;
    if (!this.scenes.has(scene.name)) this.register(scene);
    const from = this.current;
    this.transitioning = true;
    from?.onDepart?.();
    // 清理未完成的交互与排队任务（onCancel 平息控件的目标样式）
    this.stage.cancelInteraction();
    this.stage.clearJobs();
    // 角色在黑场中走位：舞台角色逻辑恢复（关卡内它处于停摆状态）
    this.stage.setCharsActive(true);
    const camera = this.stage.world.rig.primary;
    camera.motion = { ...TRAVEL_MOTION };
    this.stage.setSpeedScale(TRAVEL_SPEED_SCALE);
    // 转场走位无遮拦：旧岛已撤、新岛未亮起，边界不构成阻挡
    this.stage.setTraveling(true);
    // 一、变焦拉近：镜头收到角色们的包围盒上，世界同时淡入黑场
    this.stage.world.setCameraTarget(() => this.stage.charactersRect());
    from?.layer.classList.add("hidden");
    this.stage.world.blackout.set(1, () => {
      // 二、彻底黑场后换岛：旧岛撤下、新岛就位（交换不可见），角色走位
      this.stage.world.setTerrain(scene.terrain());
      this.stage.clearWalls();
      const specs = scene.characters();
      this.stage.ensureCharacters(specs);
      scene.onSwapIn(this.stage);
      this.stage.setNoWander(scene.noWanderCells?.() ?? []);
      this.stage.walkToTargets(specs);
      this.stage.whenIdle(() => {
        // 有新角色进场时停留片刻亮相（角色高于黑场遮罩、常亮可见），再拉远揭示
        const pause = this.stage.consumeEntrance() ? ENTRANCE_REVEAL_MS : 0;
        this.later(() => {
          // 三、全员到位：镜头转向新岛取景（变焦拉远揭示），黑场同步淡出
          this.stage.setTraveling(false);
          this.stage.setBounds(scene.bounds());
          this.stage.world.setCameraTarget(scene.cameraTarget());
          scene.layer.classList.remove("hidden");
          this.stage.world.blackout.set(0, () => {
            camera.motion = { ...DEFAULT_MOTION };
            this.stage.setSpeedScale(1);
            this.stage.setStaticWalls(scene.solidCells());
            if (scene.gameplay) this.stage.setCharsActive(false);
            scene.onArrive();
            this.current = scene;
            this.transitioning = false;
            if (from?.ephemeral) this.unregister(from);
          });
        }, pause);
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
