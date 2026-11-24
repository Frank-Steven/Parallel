import type { Vec2 } from "../core/direction";
import type { LevelData } from "../core/level";
import { loadLevel } from "../core/level";
import { TRAVEL_MOTION, DEFAULT_MOTION } from "../renderer/camera";
import type { TrackTarget } from "../renderer/camera";
import type { Rect } from "../renderer/geometry";
import type { TerrainSpec } from "../renderer/map-view";
import { unionRects, insetRect } from "../renderer/geometry";
import type { Stage } from "./stage";
import { uiScale } from "./scale";
import type { CharacterSpec } from "./character";
import { recordLevelStarted } from "./store";

/**
 * 场景与场景管理器：主菜单/设置/存档/关卡都是「场景」——一座岛（字符画
 * 地形 + 实心格）+ 一层 DOM + 角色编制 + 镜头追踪目标。任何 tiles 变化
 * 的切换（菜单↔菜单、菜单↔关卡、关卡↔关卡）统一走 SceneManager.go 的
 * 同一套变焦转场：
 * 一、变焦拉近——不再留任的角色立即走向画面外（世界仍可见，观众看着它
 *   走出屏幕），镜头收到框住所有场上角色的矩形上，世界同时淡入黑场；
 * 二、黑场盖满——旧岛撤下、新岛原地就位（交换不可见），留任角色走位
 *   到新站位，新角色也从画面外径直走进来（走位全程直渲：角色在黑场上
 *   走位可见，转场中无遮拦；走位期间渲染位置始终跟随舞台，规则同步不
 *   会把角色甩向出生点）；
 * 三、全员到位（退场走出画面、进场到站）——镜头转向新岛的取景矩形
 *   （变焦拉远揭示新岛），黑场同步淡出，运镜与淡出并行；多视角平铺待
 *   镜头就位到等效取景框后在淡出期间开张（投影逐像素一致、切换零跳变，
 *   槽直接落在最终布局）；
 * 四、进场亮相——新角色已随揭示就位，停留片刻亮相，随后恢复交互。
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
  /** 转场代际：过期转场遗留的轮询（waitOpen）据此识别并丢弃——否则持续
   *  拖拽窗口导致镜头长期不就位时，旧轮询会在下一场景里迟发 onReveal */
  private transitionSeq = 0;
  private readonly timeouts = new Set<number>();
  /** 当前按住的键（见过 keydown 未见 keyup） */
  private readonly heldKeys = new Set<string>();
  /** 转场开始时仍按住的键：其自动重复在抵达新场景后不得触发动作——否则
   *  长按 Escape（或 keyup 丢失后的重复风暴）会穿过多级场景一路触发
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
    const scene = this.scenes.get(name)!;
    const specs = scene.characters();
    this.stage.setBounds(scene.bounds());
    this.stage.clearWalls();
    this.stage.setStaticWalls(scene.solidCells());
    this.stage.placeCharacters(specs);
    this.stage.world.setTerrains(scene.terrains());
    this.stage.world.setCameraTarget(primaryTarget(scene), true);
    this.stage.world.rig.primary.padding = scene.cameraPadding?.() ?? 1;
    scene.onSwapIn(this.stage);
    this.stage.setNoWander(scene.noWanderCells?.() ?? []);
    if (scene.gameplay) this.stage.setCharsActive(false);
    scene.layer.classList.remove("hidden");
    scene.onReveal?.(this.stage);
    scene.onArrive();
    this.current = scene;
  }

  /**
   * 全局唯一的场景切换（任何 tiles 变化都走这里）：变焦拉近 + 旧角色走出
   * 画面 → 黑场中换岛、留任角色走位、新角色从画面外走进来 → 全员到位后
   * 变焦拉远揭示新岛 → 亮相后恢复交互。
   */
  go(scene: Scene): void {
    if (this.transitioning || this.current === scene) return;
    if (!this.scenes.has(scene.name)) this.register(scene);
    // 开发诊断钩子（dev/frame-probe.ts ?probe 注入）：记录导航来源调用栈
    (window as unknown as { __navHook?: (from: string | null, to: string) => void }).__navHook?.(
      this.current?.name ?? null,
      scene.name,
    );
    const from = this.current;
    this.transitioning = true;
    const seq = ++this.transitionSeq;
    // 转场开始：当前按住的键全部标记陈旧——其自动重复不得在新场景触发动作
    for (const key of this.heldKeys) this.staleKeys.add(key);
    // 转场期间冻结平铺布局：resize/framing 变化暂不重排，转场全程按冻结时
    // 的有效屏幕区衔接（solveTiling/collapseFrame/槽位求解同源）；转场结束
    // 解冻后一次性重排，槽位平滑滑动到新布局（阶段四）
    this.stage.world.setLayoutFrozen(true);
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
    // 进出场的「画面外」基准：揭示后的视野预先算好（变焦中的当前视野会缩回
    // 屏幕内，不能按它取进出场点）；出场要走出两者并集，转场全程都在屏幕外
    const revealView = this.stage.world.previewViewRect(primaryTarget(scene)());
    const exitView = unionRects(this.stage.world.currentViewRect(), revealView);
    // 一、变焦拉近：不再留任的角色立即走向画面外（世界仍可见），镜头收到
    // 框住所有场上角色（留任 + 即将进场的站位）的矩形上，世界同时淡入黑场。
    // 平铺时例外：角色一走出所在地图就出了录制帧，会在投影槽边缘被切断——
    // 退场推迟到黑场盖满、拆回直渲并收拢之后（阶段二），在直渲里走出屏幕边缘
    const deferRosterExit = this.stage.world.isTiling();
    if (!deferRosterExit) this.stage.beginRosterExit(scene.characters(), exitView);
    this.stage.world.setCameraTarget(() => this.stage.charactersRect());
    from?.layer.classList.add("hidden");
    this.stage.world.blackout.set(1, () => {
      // 二、彻底黑场后换岛：旧岛撤下、新岛就位（交换不可见），留任角色走位
      // 平铺拆回直渲前捕获各角色在「最终平铺排列」中的实际屏幕位置与等效取景
      // 框（拆平铺会清掉布局，必须先捕获）；换地形后按等效取景框反投影收拢——
      // 世界排布镜像槽位布局，主镜头格宽与槽格宽连续，角色跨场景常亮，屏幕
      // 位置与尺寸严格连续，无跳变（docs/multiview-parabox.md 6.6）
      const tiling = this.stage.world.isTiling();
      const collapse = tiling ? this.stage.world.entityScreenPositions(this.stage.charIds()) : null;
      const cf = tiling ? this.stage.world.collapseFrame() : null;
      this.stage.world.setTerrains(scene.terrains());
      this.stage.clearWalls();
      const specs = scene.characters();
      // 收拢贴位先于 ensureCharacters/onSwapIn：它不依赖二者，且补发的退场走位
      // 必须从收拢后的屏幕精确位置起步（否则常亮角色在黑场中 visibly 跳位）
      if (collapse && collapse.size > 0) {
        const snapped = new Map<string, Vec2>();
        if (cf) {
          // 主镜头立即就位到等效取景框（padding 0 精确复刻槽位格宽与位置），
          // 角色按同一坐标架反投影——交换瞬间屏幕画面严格连续
          camera.padding = 0;
          this.stage.world.setCameraTarget(() => insetRect(cf.frame, 0.5), true);
          for (const [id, point] of collapse) {
            snapped.set(id, this.stage.world.screenToWorldFrame(point, cf.frame, cf.scale));
          }
          this.stage.snapToPositions(snapped);
          camera.padding = scene.cameraPadding?.() ?? 1;
          this.stage.world.setCameraTarget(() => this.stage.charactersRect());
        } else {
          const view = this.stage.world.currentViewRect();
          for (const [id, point] of collapse) {
            snapped.set(id, this.stage.world.screenToWorld(point, view));
          }
          this.stage.snapToPositions(snapped);
        }
      }
      // 平铺时推迟的退场此刻补发（须在 ensureCharacters 前，后者消费其预创建的
      // 替换角色）：角色已贴到收拢后位置，从直渲画面里正常走出屏幕边缘。退场
      // 终点须在转场全程的取景之外——收拢等效框（阶段二镜头）不一定被 exitView
      // 盖住，取并集防止角色在画面内走到终点被移除（可见的凭空消失）
      if (deferRosterExit) {
        const walkoutView = cf
          ? unionRects(exitView, cf.frame)
          : unionRects(exitView, this.stage.world.currentViewRect());
        this.stage.beginRosterExit(specs, walkoutView);
      }
      this.stage.ensureCharacters(specs);
      scene.onSwapIn(this.stage);
      // onSwapIn 的规则同步（world.sync）会把角色补间目标甩到规则出生点——
      // 黑场走位期间渲染位置必须跟随舞台，重断言拉回（否则常亮的角色在黑场中
      //  visibly 飞向出生点再被走位拉回，被读作位置跳变）
      this.stage.reassertRenderPositions();
      this.stage.setNoWander(scene.noWanderCells?.() ?? []);
      this.stage.walkToTargets(specs);
      // 新角色也在黑场中进场：从画面外走进来，揭示前到位（揭示时与新岛一起出现）
      this.stage.releaseEntrances(exitView);
      this.stage.whenIdle(() => {
        // 三、全员到位（旧角色走出画面、新角色到站）：镜头转向新岛取景——
        // 变焦拉远揭示新岛（运镜），黑场同步淡出，二者并行、不做额外等待
        this.stage.setBounds(scene.bounds());
        this.stage.world.setCameraTarget(primaryTarget(scene));
        camera.motion = { ...DEFAULT_MOTION };
        scene.layer.classList.remove("hidden");
        // 布局解冻时机：转场收尾（阶段四）与开平铺（平铺场景）都完成后——
        // 此后转场期间积压的 resize 一次性重排，槽位平滑滑动到新布局
        let arrived = false;
        let opened = !scene.tilingFrame?.();
        const maybeUnfreeze = () => {
          if (arrived && opened) this.stage.world.setLayoutFrozen(false);
        };
        this.stage.world.blackout.set(0, () => {
          // 四、黑场褪尽：角色已随揭示就位，有新角色进场则停留片刻亮相
          const pause = this.stage.consumeEntrance() ? ENTRANCE_REVEAL_MS : 0;
          this.later(() => {
            // 收尾：实心格恢复设防（转场全程无墙——走位/绕行不受新岛地形阻挡）
            this.stage.setStaticWalls(scene.solidCells());
            this.stage.setTraveling(false);
            this.stage.setSpeedScale(1);
            if (scene.gameplay) this.stage.setCharsActive(false);
            arrived = true;
            maybeUnfreeze();
            scene.onArrive();
            this.current = scene;
            this.transitioning = false;
            if (from?.ephemeral) this.unregister(from);
          }, pause);
        });
        if (scene.tilingFrame?.()) {
          // 平铺场景（关卡）：淡出与运镜在直渲下先行（世界排布镜像槽位
          // 布局，任意世界位置两种投影一致，网格收尾滑行也连续）；镜头
          // 就位到等效取景框后再开平铺——该取景下直渲与槽视图逐像素一致，
          // 模式切换零跳变；槽冷启动直接落在最终布局。持续拖拽窗口时镜头
          // 可能长期不就位：超时兜底直接开（衔接误差被拖拽本身掩盖）；
          // 代际校验丢弃过期转场的迟发轮询（否则会在新场景里开错平铺）
          let waited = 0;
          const waitOpen = () => {
            if (seq !== this.transitionSeq) return;
            waited += 50;
            if (this.stage.world.cameraSettled() || waited >= OPEN_FALLBACK_MS) {
              scene.onReveal?.(this.stage);
              opened = true;
              maybeUnfreeze();
            } else {
              this.later(waitOpen, 50);
            }
          };
          waitOpen();
        } else {
          // 菜单类场景：无渲染模式切换，直接揭示前装配
          scene.onReveal?.(this.stage);
        }
      });
    });
  }

  /** 按名字切换（常驻场景）。 */
  goTo(name: string): void {
    const scene = this.scenes.get(name);
    if (scene) this.go(scene);
  }

  /** 取常驻场景（页面间协调用，如主菜单通知存档页进入新游戏选槽模式）。 */
  sceneNamed<T extends Scene>(name: string): T | undefined {
    return this.scenes.get(name) as T | undefined;
  }

  /** 加载并进入关卡（临时场景，与菜单切换同一套转场）。 */
  async startLevel(url: string): Promise<void> {
    if (this.transitioning) return;
    // 旧存档可能存的是不带斜杠的文件名：统一补成 URL 形式（清单匹配依赖它）
    const normalized = url.startsWith("/") ? url : `/${url}`;
    recordLevelStarted(normalized);
    let level;
    try {
      level = await loadLevel(normalized);
    } catch (error) {
      console.error(error);
      this.toast("关卡加载失败");
      return;
    }
    this.go(this.createLevelScene(level, normalized, this.stage, this));
  }
}
