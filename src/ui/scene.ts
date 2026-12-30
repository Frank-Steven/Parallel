import type { Vec2 } from "../core/direction";
import type { LevelData } from "../core/level";
import { loadLevel } from "../core/level";
import type { BackgroundKind } from "../renderer/background";
import { TRAVEL_MOTION, DEFAULT_MOTION } from "../renderer/camera";
import type { TrackTarget } from "../renderer/camera";
import type { Rect } from "../renderer/geometry";
import type { TerrainSpec } from "../renderer/map-view";
import { unionRects, insetRect } from "../renderer/geometry";
import type { Stage } from "./stage";
import type { RosterPlan } from "./roster";
import { uiScale } from "./scale";
import { audio } from "../audio";
import type { MusicKey } from "../audio/music";
import type { CharacterSpec } from "./character";
import { recordLevelStarted } from "./store";
import { levelIndex, levelUrl } from "./levels";
import { collectibleFlow } from "./collectible-flow";
import { guide } from "./guide";
import { TransitionTips } from "./transition-tips";
import type { LevelSelectPage } from "./pages/level-select";

/**
 * 场景与场景管理器：主菜单/设置/存档/关卡都是「场景」——一座岛（字符画
 * 地形 + 实心格）+ 一层 DOM + 角色编制 + 镜头追踪目标。任何 tiles 变化
 * 的切换（菜单↔菜单、菜单↔关卡、关卡↔关卡）统一走 SceneManager.go 的
 * 同一套转场，四步流程：
 * 一、旧场景淡出，保留角色——不留任的角色立即走向画面外（世界仍可见，
 *   观众看着它走出屏幕），镜头收到框住所有场上角色的矩形，世界淡入黑场；
 * 二、确定角色进出场情况和目标位置——编制差分在淡出前一次算清
 *   （roster.planRoster：谁留任、谁退场、谁进场、换角色=退场携带替代者），
 *   黑场盖满后旧岛撤下、新岛就位（交换不可见），编制落地；
 * 三、角色走位（两阶段）——第一阶段：退场角色走出画面（留任角色同场
 *   走位到新站位）；第二阶段：退场全部走完后，新角色才从视野边缘短路
 *   入场走到站位（先退后进，不并发；走位全程直渲：角色在黑场上常亮可见，
 *   转场中无遮拦；走位期间渲染位置始终跟随舞台，规则同步不会把角色甩向
 *   出生点）；
 * 四、新场景淡入——全员到位后镜头转向新岛取景（变焦拉远揭示），黑场
 *   同步淡出，运镜与淡出并行；多视角平铺待镜头就位到等效取景框后在淡出
 *   期间开张（投影逐像素一致、切换零跳变，槽直接落在最终布局）；进场
 *   角色停留片刻亮相，随后恢复交互。
 * 角色常驻同一舞台，永不瞬移、不凭空消失或出现：进出场都以「当前视野 ∪
 * 揭示视野」之外为画面外基准，不随变焦缩回屏幕内。
 */
export interface Scene {
  readonly name: string;
  /** DOM 层，转场时随黑场隐藏/显示 */
  readonly layer: HTMLElement;
  /** 镜头默认追踪目标（矩形提供者；菜单/关卡均为整岛适配） */
  cameraTarget(): TrackTarget;
  /** 镜头追踪留白（格，缺省 1）：关卡取 0——与平铺槽的精确取景一致，
   *  直渲 ↔ 录制/投影切换无缝（docs/multiview-parabox.md 第八章） */
  cameraPadding?(): number;
  /** 等效取景框（世界格坐标；世界排布镜像槽位布局的关卡场景提供）：
   *  非 null 时揭示淡出与运镜在直渲下先行，镜头就位到 cameraTarget
   *  （= 等效取景框）后才开平铺——该取景下直渲与槽视图逐像素一致，
   *  模式切换零跳变（docs/multiview-parabox.md 6.6） */
  tilingFrame?(): Rect | null;
  /**
   * 逐槽镜头追踪目标（多视角平铺预备，docs/multiview-parabox.md 第八章）：
   * 缺省实现包 cameraTarget() 的单元素数组（见 ui/page.ts），
   * 当前管理器只消费第一个（主槽）。
   */
  cameraTargets?(): TrackTarget[];
  /** 角色编制：常驻角色的 id、出生点、转场站位范围与游走范围（1 个或更多） */
  characters(): CharacterSpec[];
  /** 场景边界（之外一律阻挡；转场走位中豁免，见 Stage.setTraveling） */
  bounds(): Rect;
  /** 实心格（地形 + 实心块），场景亮起后设防 */
  solidCells(): Vec2[];
  /** 闲置游走不停留的格子（文本块覆盖范围等），换入后生效 */
  noWanderCells?(): Vec2[];
  /** 各地图的地形分组（每次换入前建造，黑场掩护下整组换上；当前均为单图） */
  terrains(): TerrainSpec[];
  /** 玩法场景（关卡）：到达后角色由游戏规则驱动，舞台游走/交互停摆 */
  readonly gameplay?: boolean;
  /** 背景音乐：场景换入时交叉淡化到该曲目（缺省保持当前曲目） */
  readonly music?: MusicKey;
  /** 全局背景（缺省 "starfield"）：换岛（黑场掩护）与启动直落时应用——
   *  开场动画用纯黑背景启动，进主菜单时由这里切回（见 ui/opening.ts） */
  readonly background?: BackgroundKind;
  /** 临时场景（关卡）：离开后销毁 */
  readonly ephemeral?: boolean;
  /** 转场开始（黑场开始淡入）时收尾：清悬停、丢排队请求等 */
  onDepart?(): void;
  /** 黑场盖满、旧岛撤下后：换上本场景的实体/机关状态 */
  onSwapIn(stage: Stage): void;
  /** 揭示装配（多视角平铺在此开张，槽直接落在最终布局）：平铺场景在
   *  揭示淡出期间、镜头就位到等效取景框后调用；菜单类场景在走位结束、
   *  淡出开始时调用 */
  onReveal?(stage: Stage): void;
  /** 黑场淡出完成、场景亮起后：装配键盘导航等 */
  onArrive(): void;
  onKey?(event: KeyboardEvent): void;
  /** 逐帧 DOM 投影（仅活跃场景会被调用） */
  layout(): void;
  dispose?(): void;
}

/** 场景的主槽追踪目标：cameraTargets 的第一个（缺省包 cameraTarget()）。 */
function primaryTarget(scene: Scene): TrackTarget {
  return scene.cameraTargets?.()[0] ?? scene.cameraTarget();
}

/** 转场时角色的脚步比例（0.8：略放缓，走位平静从容、不拖沓） */
const TRAVEL_SPEED_SCALE = 0.8;

/** 有新角色进场时，到位后停留片刻亮相（揭示后、恢复交互前） */
const ENTRANCE_REVEAL_MS = 900;

/** 开平铺等「镜头就位到等效取景框」的宽限：持续拖拽窗口时镜头可能长期
 *  不就位，超时直接开（衔接误差被拖拽本身掩盖，且布局冻结保证槽位与世界
 *  排布同源） */
const OPEN_FALLBACK_MS = 2000;

export class SceneManager {
  readonly root = document.createElement("div");
  private readonly scenes = new Map<string, Scene>();
  private current: Scene | null = null;
  private transitioning = false;
  private transitionStartedAt = 0;
  private pendingTarget: Scene | null = null;
  /** 转场代际：过期转场遗留的轮询（waitOpen）据此识别并丢弃——否则持续
   *  拖拽窗口导致镜头长期不就位时，旧轮询会在下一场景里迟发 onReveal */
  private transitionSeq = 0;
  private readonly transitionTips = new TransitionTips();
  private readonly timeouts = new Set<number>();
  /** 当前按住的键（见过 keydown 未见 keyup） */
  private readonly heldKeys = new Set<string>();
  /** 转场开始时仍按住的键：其自动重复在抵达新场景后不得触发动作——否则
   *  长按返回键（或 keyup 丢失后的重复风暴）会穿过多级场景一路触发
   *  「返回」/「确认」，表现为无指令的页面连跳；松开重按（repeat=false）即恢复 */
  private readonly staleKeys = new Set<string>();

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
      if (document.body?.dataset.lifeboatActive === "1") return; // 救生面板独占键盘
      // 引导优先裁决（含虚拟按键派发的 isTrusted=false 合成键与引导弹出间隙）；已消费则不再进场景
      if (guide.handleSceneKeydown(event)) return;
      // 游戏接管一切 DOM 键盘操作（滚动/焦点跳转等默认行为一律拦截；
      // 浏览器级快捷键如刷新/开发者工具不受影响）
      event.preventDefault();
      if (!event.repeat) {
        // 重新按下：解除陈旧标记（陈旧键的重复被拦截，松开后第一次按下到达这里）
        this.staleKeys.delete(event.key);
        this.heldKeys.add(event.key);
      } else if (this.staleKeys.has(event.key)) {
        return;
      }
      if (!this.transitioning) this.current?.onKey?.(event);
    });
    window.addEventListener("keyup", (event) => {
      this.heldKeys.delete(event.key);
      this.staleKeys.delete(event.key);
    });
    // 焦点丢失时 keyup 可能永远不到达：清空按住记录，避免把键永久误判为按住
    window.addEventListener("blur", () => {
      this.heldKeys.clear();
      this.staleKeys.clear();
    });
    // DOM 逐帧跟随镜头投影（文字的格宽缩放由 Page.layout 以 transform 实现）。
    // 所有可见层都投影：转场中新层在镜头变焦就位前已显示，投影不能落下。
    this.stage.world.addFrameListener(() => {
      for (const scene of this.scenes.values()) {
        if (!scene.layer.classList.contains("hidden")) scene.layout();
      }
    });
  }

  locked(): boolean {
    return this.transitioning;
  }

  /** 转场健康快照（自检判断转场卡死用）。 */
  healthSnapshot(): {
    transitioning: boolean;
    lockedMs: number;
    sceneName: string | null;
    targetName: string | null;
    heldKeyCount: number;
  } {
    return {
      transitioning: this.transitioning,
      lockedMs: this.transitioning ? Math.max(0, performance.now() - this.transitionStartedAt) : 0,
      sceneName: this.current?.name ?? null,
      targetName: this.pendingTarget?.name ?? null,
      heldKeyCount: this.heldKeys.size,
    };
  }

  clearHeldKeys(): void {
    this.heldKeys.clear();
    this.staleKeys.clear();
  }

  /**
   * 无转场、无黑场、无走位的即时落地（恢复/重载回现场专用）：
   * 递增 transitionSeq 让旧转场所有迟到的 await 续体直接失效早退，随后把目标场景按 start() 语义直接落到舞台。
   * 内部任何单步异常都只记录不抛出，且必定保证 transitioning=false 与布局解冻。
   */
  instantLand(target: Scene): void {
    this.transitionTips.forceHide();
    ++this.transitionSeq;
    this.transitioning = false;
    this.pendingTarget = null;
    this.clearHeldKeys();

    const others = [...this.scenes.values()];
    for (const other of others) {
      if (other === target) continue;
      other.layer.classList.add("hidden");
      if (other.ephemeral) this.unregister(other);
    }
    if (!this.scenes.has(target.name)) this.register(target);

    const world = this.stage.world;
    try {
      this.stage.cancelInteraction();
      this.stage.clearJobs();
      world.setLayoutFrozen(false);
      world.blackout.forceClear();
      this.stage.setBounds(target.bounds());
      this.stage.clearWalls();
      this.stage.placeCharacters(target.characters());
      world.setBackground(target.background ?? "starfield");
      if (!target.gameplay) world.setContentInset(0);
      world.setTerrains(target.terrains());
      world.rig.primary.direct(null);
      world.rig.primary.motion = { ...DEFAULT_MOTION };
      world.rig.primary.padding = target.cameraPadding?.() ?? 1;
      world.setCameraTarget(primaryTarget(target), true);
      this.stage.setTraveling(false);
      this.stage.setSpeedScale(1);
      this.stage.setCharsActive(!target.gameplay);
      target.onSwapIn(this.stage);
      this.stage.setNoWander(target.noWanderCells?.() ?? []);
      this.stage.setStaticWalls(target.solidCells());
    } catch (error) {
      console.error("[SceneManager] instantLand 舞台装配部分失败（继续落定场景）", error);
    }
    this.current = target;
    this.transitioning = false;
    target.layer.classList.remove("hidden");
    try {
      world.blackout.forceClear();
      target.onReveal?.(this.stage);
    } catch (error) {
      console.error("[SceneManager] instantLand onReveal 异常", error);
    }
    try {
      target.onArrive();
    } catch (error) {
      console.error("[SceneManager] instantLand onArrive 异常", error);
    }
    try {
      audio.playMusic(target.music ?? null);
      world.renderNow();
    } catch {
      /* 音频/补帧非关键路径 */
    }
  }

  /** 自愈 L1：转场卡死强解，直接落定到转场目标场景（无目标则回当前场景）并撤黑场。 */
  forceSettleTransition(): boolean {
    const target = this.pendingTarget ?? this.current;
    if (!target) {
      this.transitionTips.forceHide();
      this.transitioning = false;
      this.stage.world.setLayoutFrozen(false);
      this.stage.world.blackout.forceClear();
      return false;
    }
    this.instantLand(target);
    return true;
  }

  /** 救生/自愈回主菜单：关掉可能卡死的阅读/弹窗流程与引导，直接落到主菜单场景。 */
  recoverToMenu(): boolean {
    collectibleFlow.dispose();
    guide.dismissForSceneChange();
    guide.reconcile();
    const menu = this.scenes.get("menu");
    if (!menu) return false;
    this.instantLand(menu);
    return true;
  }

  /** 自愈 L2：原地重建当前关卡场景并直接落到可操作状态（自动关闭目标卡）。 */
  async rebuildCurrentLevelForRecovery(): Promise<boolean> {
    const cur = this.current as (Scene & { levelUrl?: string; closeIntroForRecovery?: () => void }) | null;
    const url = cur?.levelUrl;
    if (!url || !cur) return false;
    collectibleFlow.dispose();
    try {
      const level = await loadLevel(url);
      const fresh = this.createLevelScene(level, url, this.stage, this);
      this.instantLand(fresh);
      (fresh as Scene & { closeIntroForRecovery?: () => void }).closeIntroForRecovery?.();
      return true;
    } catch (error) {
      console.error("[SceneManager] L2 本关重建失败，改回主菜单", error);
      this.recoverToMenu();
      return false;
    }
  }

  /** 重载后恢复现场：直接进入指定关卡（跳过进关前阅读打断与开场目标卡），失败时回主菜单。 */
  async enterLevelImmediateForRecovery(url: string): Promise<boolean> {
    const normalized = url.startsWith("/") ? url : `/${url}`;
    collectibleFlow.dispose();
    try {
      const level = await loadLevel(normalized);
      const fresh = this.createLevelScene(level, normalized, this.stage, this);
      this.instantLand(fresh);
      (fresh as Scene & { closeIntroForRecovery?: () => void }).closeIntroForRecovery?.();
      return true;
    } catch (error) {
      console.error("[SceneManager] 重载恢复进关失败，回主菜单", error);
      this.recoverToMenu();
      return false;
    }
  }

  isActive(scene: Scene): boolean {
    return this.current === scene && !this.transitioning;
  }

  currentScene(): Scene | null {
    return this.current;
  }

  later(fn: () => void, ms: number): void {
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      fn();
    }, ms);
    this.timeouts.add(id);
  }

  toast(text: string, kind: "info" | "denied" = "info"): void {
    audio.play(kind === "denied" ? "denied" : "toast", { cooldown: 0.1 });
    const toast = document.createElement("div");
    toast.className = "menu-toast";
    toast.textContent = text;
    // 设计空间 26px 光栅化后按全局 UI 比例尺缩放（与 HUD/提示同尺，见
    // ui/scale.ts）：r=1 时显示 13px，小屏平滑收缩，不触发文字重光栅
    const s = 0.5 * uiScale();
    toast.style.transform = `scale(${s})`;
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
    this.transitionTips.forceHide();
    const scene = this.scenes.get(name)!;
    const specs = scene.characters();
    this.stage.setBounds(scene.bounds());
    this.stage.clearWalls();
    this.stage.setStaticWalls(scene.solidCells());
    this.stage.placeCharacters(specs);
    this.stage.world.setBackground(scene.background ?? "starfield");
    this.stage.world.setTerrains(scene.terrains());
    this.stage.world.setCameraTarget(primaryTarget(scene), true);
    this.stage.world.rig.primary.padding = scene.cameraPadding?.() ?? 1;
    scene.onSwapIn(this.stage);
    this.stage.setNoWander(scene.noWanderCells?.() ?? []);
    if (scene.gameplay) this.stage.setCharsActive(false);
    scene.layer.classList.remove("hidden");
    scene.onReveal?.(this.stage);
    scene.onArrive();
    audio.playMusic(scene.music ?? null);
    this.current = scene;
  }

  /**
   * 全局唯一的场景切换（任何 tiles 变化都走这里），四步流程：
   * 一、旧场景淡出，保留角色（本方法同步启动）；二、确定角色进出场情况和
   * 目标位置（编制差分一次算清，roster.planRoster）；三、角色走位——
   * 退场角色退出，进场角色走位到指定地点；四、新场景淡入。
   * 二~四的异步编排见 runTransition。
   */
  go(scene: Scene, force = false): void {
    if (this.transitioning || (!force && this.current === scene)) return;
    if (!this.scenes.has(scene.name)) this.register(scene);
    // 进入 gameplay 关卡时不放转场 whoosh（听感反馈：进关太吵）；菜单间保留
    if (!scene.gameplay) audio.play("transitionOut", { cooldown: 0.2 });
    const from = this.current;
    this.transitioning = true;
    this.transitionStartedAt = performance.now();
    this.pendingTarget = scene;
    const seq = ++this.transitionSeq;
    // 转场开始：当前按住的键全部标记陈旧——其自动重复不得在新场景触发动作
    for (const key of this.heldKeys) this.staleKeys.add(key);
    // 转场期间冻结平铺布局：resize/framing 变化暂不重排，转场全程按冻结时
    // 的有效屏幕区衔接（solveTiling/collapseFrame/槽位求解同源）；转场结束
    // 解冻后一次性重排，槽位平滑滑动到新布局（阶段四）
    this.stage.world.setLayoutFrozen(true);
    // 平铺重镜像：游玩中槽位成员动态变化（地图腾空离席/焦点切换会重排槽位、
    // 改变格宽），而世界排布只在换入时镜像一次槽位布局——漂移会破坏收拢
    // 反投影依赖的不变式，把角色锚到错误的网格位置（黑场中长途走位读作飞场）。
    // 先按当前槽布局重排世界（槽位不动，地图与实体同位移，屏幕内容不变），
    // 再走锚点捕获/反投影流程——重锚退化为零位移恒等，走位从真实位置出发
    if (this.stage.world.isTiling()) {
      const deltas = this.stage.world.remirrorToSlots();
      this.stage.translateCharsByMap(deltas);
    }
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
    // 镜头留白提前就位：揭示视野（revealView）与收拢反投影都按新场景的
    // 最终取景计算（原在阶段三设置就太迟了）
    this.stage.world.rig.primary.padding = scene.cameraPadding?.() ?? 1;
    // 出场的「画面外」基准：揭示后的视野预先算好（变焦中的当前视野会缩回
    // 屏幕内，不能按它取出场点）；出场要走出两者并集，转场全程都在屏幕外。
    // 入场基准更宽（揭示视野 ∪ 走位期视野），在 swapScene 走位开始后计算
    const revealView = this.stage.world.previewViewRect(primaryTarget(scene)());
    const exitView = unionRects(this.stage.world.currentViewRect(), revealView);
    // 二、确定进出场与目标位置：编制差分一次算清（走位在黑场掩护下执行）
    const plan = this.stage.planRoster(scene.characters());
    // 一、旧场景淡出，保留角色：不留任的角色立即走向画面外（观众看着它走出
    // 屏幕边缘才消失），镜头收到框住所有场上角色的矩形上，世界同时淡入黑场。
    // 平铺时例外：角色一走出所在地图就出了录制帧，会在投影槽边缘被切断——
    // 退场推迟到黑场盖满、拆回直渲并收拢之后（见 swapScene），在直渲里走出屏幕边缘
    const deferRosterExit = this.stage.world.isTiling();
    if (!deferRosterExit) this.stage.startExits(exitView);
    this.stage.world.setCameraTarget(() => this.stage.charactersRect());
    from?.layer.classList.add("hidden");
    void this.runTransition(scene, from, plan, seq, { deferRosterExit, exitView, revealView });
  }

  /**
   * 转场的异步编排（go 的续体；黑场与走位收束都是 await 的，七步线性可读，
   * 每一步都从上一步的结束状态开始、停在正确的衔接状态）：
   * 一、旧场景物体消失（go 中已启动淡出与退场）→ 二、角色匹配公共网格
   * （黑场掩护下锚点重锚）→ 三、进出场差分落地 → 四、新场景布局匹配
   * 公共网格 → 五、走位收束（退场走出、进场入场、留任逼近到离目标一步）
   * → 六、最后一步落位进目标网格 → 七、新场景淡入，亮相后恢复交互。
   */
  private async runTransition(
    scene: Scene,
    from: Scene | null,
    plan: RosterPlan,
    seq: number,
    views: { deferRosterExit: boolean; exitView: Rect; revealView: Rect },
  ): Promise<void> {
    try {
      // 一、旧场景物体消失：黑场盖满（旧岛撤下不可见）
      await this.blackoutTo(1);
      if (seq !== this.transitionSeq) return;
      this.transitionTips.begin(seq);
      // 二~五：换岛重锚、编制落地、布局匹配、走位开始（见 swapScene）
      this.swapScene(scene, views);
      // 黑场盖满期间预编译新场景与合成层着色器，摊平揭示首帧编译尖峰
      this.stage.world.prewarmMaterials();
      // 音乐在黑场下切换：角色走位结束时新曲目已淡入，揭示时听感已就位
      audio.playMusic(scene.music ?? null);
      // 五、走位收束（两阶段）：先等退场角色全部走出画面，新角色才放行
      // 入场（先退后进，不并发）；留任走位与退场同场进行，不收它限制
      await this.exitsDone();
      if (seq !== this.transitionSeq) return;
      this.releaseEntrances(scene, views);
      await this.stageIdle();
      if (seq !== this.transitionSeq) return;
      // 六、最后一步：统一落位进目标多地图的网格位置（揭示前最后一次位置
      // 变化；目标网格与公共网格的残余对齐误差由这一步吸收）
      this.stage.completeFinalSteps();
      await this.stageIdle();
      if (seq !== this.transitionSeq) return;
      // 七、新场景淡入：镜头转向新岛取景——变焦拉远揭示新岛（运镜），
      // 黑场同步淡出，二者并行、不做额外等待
      this.transitionTips.end(seq);
      this.revealScene(scene);
      const revealDone = this.blackoutTo(0);
      // 揭示装配：平铺场景（关卡）待镜头就位到等效取景框后开张——直渲 →
      // 平铺也是渲染帧切换，同一套锚点重投影保持角色屏幕位置连续（槽直接
      // 落在最终布局，docs/multiview-parabox.md 6.6）；菜单类场景无渲染
      // 模式切换，直接揭示前装配
      const opened = scene.tilingFrame?.()
        ? this.waitCameraSettled(seq).then((fresh) => {
            if (!fresh) return;
            // 镜头未就位（超时放行）：跳过重锚直接开张——布局冻结保证槽位与
            // 世界排布同源，角色走位落点本就精确镜像槽位；若按变焦中途的取景
            // 捕获锚点、再按最终槽投影反算，只会把角色 teleport 到错误位置
            // （随后规则同步把它长距离拉回正确出生点——可见的跳位与飞回）
            if (!this.stage.world.cameraSettled()) {
              scene.onReveal?.(this.stage);
              return;
            }
            const openAnchor = this.stage.captureScreenAnchor();
            scene.onReveal?.(this.stage);
            this.stage.reanchorToSlots(openAnchor);
          })
        : (scene.onReveal?.(this.stage), Promise.resolve(true));
      await revealDone;
      if (seq !== this.transitionSeq) return;
      // 进场亮相：新角色已随揭示就位，停留片刻再恢复交互
      if (plan.entrances.length > 0) await this.delay(ENTRANCE_REVEAL_MS);
      // 收尾：实心格恢复设防（转场全程无墙——走位/绕行不受新岛地形阻挡）
      this.stage.setStaticWalls(scene.solidCells());
      this.stage.setTraveling(false);
      this.stage.setSpeedScale(1);
      if (scene.gameplay) this.stage.setCharsActive(false);
      scene.onArrive();
      this.current = scene;
      this.transitioning = false;
      this.pendingTarget = null;
      if (from?.ephemeral && from !== scene) this.unregister(from);
      // 开平铺（平铺场景）完成后转场才算收尾——此后转场期间积压的 resize
      // 一次性重排，槽位平滑滑动到新布局（解冻在 finally 中统一执行）
      await opened;
    } catch (error) {
      console.error(error);
      if (seq === this.transitionSeq) this.transitionTips.forceHide();
      // 转场异常兜底解锁：绝不能让 transitioning 永久为 true 把游戏锁死在黑场/旧页
      if (seq === this.transitionSeq) {
        this.transitioning = false;
        this.pendingTarget = null;
        this.stage.setTraveling(false);
        this.stage.setSpeedScale(1);
        this.stage.setCharsActive(!this.current?.gameplay);
        this.stage.world.blackout.set(0, () => {});
      }
    } finally {
      // 布局解冻：过期转场（seq 已变）不解冻，布局冻结已属下一场转场；
      // 其余情况（含异常中断）都必须解冻，否则冻结残留会让关卡内的 resize
      // 永远被吞——槽矩形保持旧画布的归一化值，画面随画布比例变化而拉伸
      if (seq === this.transitionSeq) this.stage.world.setLayoutFrozen(false);
    }
  }

  /**
   * 黑场掩护下换上新场景（七步之二~四）：角色匹配公共网格（锚点重锚）→
   * 编制落地 → 新场景布局匹配公共网格 → 走位开始（留任走位 + 进场放行）。
   */
  private swapScene(
    scene: Scene,
    views: { deferRosterExit: boolean; exitView: Rect; revealView: Rect },
  ): void {
    const camera = this.stage.world.rig.primary;
    // 二、角色匹配同一个网格：换岛前捕获各角色的屏幕位置（衔接点位置数据），
    // 换岛后按同一基准反投影重锚——屏幕位置是渲染帧切换间唯一不变的事实，
    // 连续性由构造保证，不依赖「世界排布镜像槽位」不变式。平铺拆回直渲时
    // 以等效取景框为反投影基准：主镜头格宽与槽格宽连续，角色尺寸不跳变
    // （docs/multiview-parabox.md 6.6）
    const tiling = this.stage.world.isTiling();
    const anchor = this.stage.captureScreenAnchor();
    const cf = tiling ? this.stage.world.collapseFrame() : null;
    this.stage.world.setBackground(scene.background ?? "starfield");
    // 顶部保留带只属关卡（HUD/缩略条占位）：换出到非关卡场景即取消，
    // 否则菜单顶部会残留关卡留下的空白；换入关卡由 LevelPage.onSwapIn
    // 按实际 HUD 高度设置（见 level.ts），此处不动以保留旧值到换入时
    if (!scene.gameplay) this.stage.world.setContentInset(0);
    this.stage.world.setTerrains(scene.terrains());
    this.stage.clearWalls();
    const specs = scene.characters();
    // 重锚先于 startExits/applyRoster/onSwapIn：补发的退场走位必须从重锚后
    // 的屏幕精确位置起步（否则常亮角色在黑场中 visibly 跳位）
    this.stage.reanchorToScreenPositions(anchor, cf);
    if (cf) {
      // 主镜头就位到等效取景框（padding 0 精确复刻槽位格宽与位置）——交换
      // 瞬间屏幕画面严格连续；随后镜头继续追踪场上角色
      camera.padding = 0;
      this.stage.world.setCameraTarget(() => insetRect(cf.frame, 0.5), true);
      camera.padding = scene.cameraPadding?.() ?? 1;
      this.stage.world.setCameraTarget(() => this.stage.charactersRect());
    }
    // 平铺时推迟的退场此刻补发（须在 applyRoster 前：applyRoster 以全编制
    // 覆盖场上角色列表，顺序颠倒会把待进场角色丢掉）：角色已重锚到收拢后
    // 位置，从直渲画面里正常走出屏幕边缘。退场终点须在转场全程的取景之外
    // ——收拢等效框（阶段二镜头）不一定被 exitView 盖住，取并集防止角色在
    // 画面内走到终点被移除（可见的凭空消失）
    if (views.deferRosterExit) {
      const walkoutView = cf
        ? unionRects(views.exitView, cf.frame)
        : unionRects(views.exitView, this.stage.world.currentViewRect());
      this.stage.startExits(walkoutView);
    }
    // 三、编制落地（进出场差分在 go 中已算清：planRoster）
    this.stage.applyRoster();
    // 四、新场景布局匹配公共网格（地形/机关状态换入，多地图镜像槽位排布）
    scene.onSwapIn(this.stage);
    // onSwapIn 的规则同步（world.sync）会把角色补间目标甩到规则出生点——
    // 黑场走位期间渲染位置必须跟随舞台，重断言拉回（否则常亮的角色在黑场中
    //  visibly 飞向出生点再被走位拉回，被读作位置跳变）
    this.stage.reassertRenderPositions();
    this.stage.setNoWander(scene.noWanderCells?.() ?? []);
    // 五、走位开始：留任走到离目标一步处；新角色保持待进场（held），等退场
    // 全部走出画面后才放行（见 runTransition 的两阶段收束）。实心格此刻
    // 不设防（走位可穿过），但终点格不得落在上面——传入做终点验收
    const solids = scene.solidCells();
    this.stage.walkToTargets(specs, solids);
  }

  /**
   * 第二阶段走位：放行全部待进场角色（退场已全部走出画面后调用）。
   * 入场的「屏幕外」基准 = 揭示视野 ∪ 走位期视野：走位期镜头框住所有角色
   * 与站位（charactersRect），可能比揭示视野大——只按揭示视野取入口，
   * 角色会在黑场中 visibly 出现在画面内，而不是从屏幕外走进来。
   */
  private releaseEntrances(
    scene: Scene,
    views: { exitView: Rect; revealView: Rect },
  ): void {
    const enterView = unionRects(
      unionRects(views.revealView, this.stage.world.previewViewRect(this.stage.charactersRect())),
      this.stage.world.currentViewRect(),
    );
    this.stage.releaseEntrances(enterView, scene.solidCells());
  }

  /** 揭示开始（四步之四的镜头部分）：转向新岛取景，黑场淡出与运镜并行。 */
  private revealScene(scene: Scene): void {
    if (!scene.gameplay) audio.play("transitionIn", { cooldown: 0.2 });
    const camera = this.stage.world.rig.primary;
    this.stage.setBounds(scene.bounds());
    this.stage.world.setCameraTarget(primaryTarget(scene));
    camera.motion = { ...DEFAULT_MOTION };
    scene.layer.classList.remove("hidden");
  }

  /** 黑场渐变（1 = 盖满换岛，0 = 褪尽揭示）。 */
  private blackoutTo(value: 0 | 1): Promise<void> {
    return new Promise((resolve) => this.stage.world.blackout.set(value, resolve));
  }

  /** 舞台全员到位（退场走出画面、进场到站、留任到站位）。 */
  private stageIdle(): Promise<void> {
    return new Promise((resolve) => this.stage.whenIdle(resolve));
  }

  /** 退场角色全部走出画面（两阶段走位的第一阶段收束；无退场时立即）。 */
  private exitsDone(): Promise<void> {
    return new Promise((resolve) => this.stage.whenExitsDone(resolve));
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => this.later(resolve, ms));
  }

  /**
   * 等镜头就位到等效取景框（开平铺的前置）：持续拖拽窗口时镜头可能长期
   * 不就位，超时直接开（衔接误差被拖拽本身掩盖，且布局冻结保证槽位与世界
   * 排布同源）；代际校验丢弃过期转场的迟发轮询（resolve false = 已过期，
   * 否则会在新场景里开错平铺）
   */
  private waitCameraSettled(seq: number): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value: boolean) => {
        if (done) return;
        done = true;
        this.stage.world.removeFrameListener(onFrame);
        window.clearTimeout(timer);
        resolve(value);
      };
      const onFrame = () => {
        if (seq !== this.transitionSeq) {
          finish(false);
          return;
        }
        if (this.stage.world.cameraSettled()) finish(true);
      };
      this.stage.world.addFrameListener(onFrame);
      const timer = window.setTimeout(() => finish(seq === this.transitionSeq), OPEN_FALLBACK_MS);
      onFrame();
    });
  }


  /** 无转场直接落到常驻场景（重载恢复现场用）。 */
  landNamedImmediate(name: string): boolean {
    const scene = this.scenes.get(name);
    if (!scene) return false;
    collectibleFlow.dispose();
    this.instantLand(scene);
    return true;
  }

  /** 按名字切换（常驻场景）。 */
  goTo(name: string): void {
    const scene = this.scenes.get(name);
    if (scene) this.go(scene);
  }

  /** 重新进入当前场景（用于选关页重播终末之诗后走标准黑场转场恢复岛屿、角色与音乐）。 */
  reenter(scene: Scene): void {
    this.go(scene, true);
  }

  /** 取常驻场景（页面间协调用，如主菜单通知存档页进入新游戏选槽模式）。 */
  sceneNamed<T extends Scene>(name: string): T | undefined {
    return this.scenes.get(name) as T | undefined;
  }

  /** 标准进入关卡：若本章必须品尚未初章细读（含主菜单「继续」、中断了上次阅读重进）先走读卡流程，读完统一回选关页对应章节，不直接进关；已细读过才直接进关。 */
  async startLevel(url: string): Promise<void> {
    if (this.transitioning) return;
    const normalized = url.startsWith("/") ? url : `/${url}`;
    if (collectibleFlow.openBeforeLevelEntry(normalized, () => this.landOnLevelSelectAfterReading(normalized))) {
      return;
    }
    await this.startLevelNow(normalized);
  }

  /** 读卡流程结束统一回选关页并落在目标关卡所在章节（玩家自行点关进入，不代跳进第一关）。 */
  private landOnLevelSelectAfterReading(normalized: string): void {
    const chapters = levelIndex().chapters;
    const chIdx = chapters.findIndex((ch) =>
      [...ch.levels, ...(ch.challenges ?? [])].some((f) => levelUrl(f) === normalized),
    );
    const levelsScene = this.sceneNamed<LevelSelectPage>("levels");
    if (this.current?.name === "levels" && levelsScene) {
      if (chIdx >= 0) levelsScene.selectChapter(chIdx);
      return;
    }
    if (levelsScene && chIdx >= 0) levelsScene.requestReturnChapter(chIdx);
    this.goTo("levels");
  }

  /** 加载并进入关卡（临时场景，与菜单切换同一套转场）。 */
  private async startLevelNow(normalized: string): Promise<void> {
    if (this.transitioning) return;
    recordLevelStarted(normalized);
    let level;
    try {
      level = await loadLevel(normalized);
    } catch (error) {
      console.error(`[startLevel] 加载关卡失败 ${normalized}`, error);
      const detail = error instanceof Error ? error.message : String(error);
      this.toast(import.meta.env.DEV ? `关卡加载失败：${detail}` : "关卡加载失败", "denied");
      return;
    }
    this.go(this.createLevelScene(level, normalized, this.stage, this));
  }
}
