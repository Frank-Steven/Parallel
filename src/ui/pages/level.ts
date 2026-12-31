import { applyOrientation, sameCell } from "../../core/direction";
import { Direction } from "../../core/direction";
import type { Orientation, Vec2 } from "../../core/direction";
import type { Cell } from "../../core/cell";
import { normalizeOrientation } from "../../core/level";
import type { LevelData, WinCondition } from "../../core/level";
import { GameState } from "../../core/state";
import type { MovementResult } from "../../core/state";
import { gameStateJson } from "../../core/state-json";
import { audio } from "../../audio";
import { isChapterMainlineCleared, isChapterUnlocked } from "../progression";
import { collectibleFlow } from "../collectible-flow";
import { collectibleCatalog, isNonRequiredCollectibleId, selectStampPassIds } from "../collectible-data";
import { showCollectibleToast } from "../collectible-toast";
import { guide } from "../guide";
import type { LevelSelectPage } from "./level-select";
import { musicForLevel, type MusicKey } from "../../audio/music";
import { isConveyor } from "../../core/entity";
import type { Entity } from "../../core/entity";
import type { ViewportRequest } from "../../renderer/viewport-layout";
import { TRANSFER_DURATION, transferOrientationsFor } from "../../renderer/world";
import type { ThumbnailPlan } from "../../renderer/world";
import {
  displayMaps,
  doorRotationFor,
  echoBoxesFor,
  emptyConflictCells,
  hudModeFor,
  keyStylesFor,
  layoutThumbnailCards,
  layoutThumbnailOverlayRect,
  mainMaps,
  portalSpecFor,
  thumbMaps,
  transferBoxFor,
  windowPointFor,
} from "../level-views";
import type { HudMode, PxRect, ThumbnailCard } from "../level-views";
import type { ViewportRect } from "../../renderer/camera";
import { activeSignalSources, litLamps, openDoors } from "../../core/signals";
import { sealedEdges } from "../../core/queries";
import { boundsOfTiles, solidCellsOfTiles } from "../tiles";
import { uiScale, uiSpace } from "../scale";
import type { Rect } from "../../renderer/geometry";
import { insetRect } from "../../renderer/geometry";
import type { TerrainSpec } from "../../renderer/map-view";
import { assignIdentityColors, CONFLICT_RED_CSS, LAMP_MULTI_COLOR, MAP_TINTS, SIGNAL_COLORS, makeTerrain } from "../../renderer/theme";
import type { KeyShape } from "../../renderer/theme";
import type { CharacterSpec } from "../character";
import { Page, kbd } from "../page";
import { EndPoem } from "../end-poem";
import type { SceneManager } from "../scene";
import type { Stage } from "../stage";
import { keyName, loadSettings, recordLevelCleared, activeSlot } from "../store";
import { isFinalLevel, levelIndex, levelTitle, levelUrl, nextLevel, sameChapter } from "../levels";
import { isExUrl } from "../ex-levels";
import { consumeLevelTerrains, prefetchLevel } from "../level-prewarm";
import type { KeyAction } from "../store";
import {
  awardAchievement,
  awardAchievements,
  recordFlawlessClear,
  recordOracleVisit,
  resetFlawlessStreak,
} from "../achievements";
import { LevelAchievementTracker } from "../level-achievements";

/**
 * 关卡场景：与菜单一样是一座岛（关卡 tiles 搭地形），切换走 SceneManager
 * 的同一套转场——黑场盖满后换岛，角色在黑场中走到出生点，亮起后镜头
 * 缓慢就位到整图适配。到达后角色由游戏规则驱动（舞台游走/交互停摆），
 * 每步移动同步回舞台角色，退出转场从实际位置出发。
 * 关卡的玩家数量不限（一个或更多），舞台角色编制随之增减。
 * 顶部 HUD：关卡名 + 通关条件图标；撤销/重置/选关走键位（见底部提示）。
 * 有机械（传送带等）时，一次输入会经过动量循环的多个中间状态：逐帧播放
 * 呈现，播放期间不介入操作；状态进入真正的无限循环时给出提示（单帧自环
 * 只是装置顶住，不提示撤销、不播放循环音）。
 */

/** 中间状态的播放间隔（毫秒）：动量循环的每一帧都是一个合法的中间状态，逐帧呈现 */
const FRAME_MS = 140;
/** 钻箱变焦时长（毫秒，普通进出）；与 world.ts 动画时长保持一致 */
const DIVE_MS = 400;
/** 神谕空间变焦时长（毫秒）：无穷放大/缩小要读出加速感，稍长 */
const ORACLE_DIVE_MS = 650;
/** 缩略卡长按阈值（毫秒）与触发长按前允许的位移（px） */
const THUMB_LONG_PRESS_MS = 350;
const THUMB_PRESS_MOVE_EPS = 10;

/** 动作队列容量：播放中至多为用户保留 2 个操作（队列满则新输入不入队） */
const QUEUE_MAX = 2;
/** 动作在队列中滞留的时限（毫秒）：超时出队丢弃 */
const QUEUE_TTL = 1000;

/** 钻箱变焦种类：normal=普通进出；magnify=进无穷小（原地图加速放大直到看不清）；
 *  shrink=进无穷大（原地图加速缩小缩没）（docs/multiview-parabox.md 7.8） */
type DiveKind = "normal" | "magnify" | "shrink";

const ACTION_TO_DIRECTION: Partial<Record<KeyAction, Direction>> = {
  up: Direction.North,
  down: Direction.South,
  left: Direction.West,
  right: Direction.East,
};

/* ---- 通关条件 HUD 图标（内联 SVG，viewBox 0 0 24 24） ----
 * 每种条件是一个二元关系「主体 → 目标」：两端小图标只标识身份（恒常显示，
 * 不随状态变化）；达成时中间箭头发光并压绿勾，未达成不叠任何标记。
 * 切掉类条件的目标态是「不存在」：图标褪灰并压红叉（红叉是身份的一部分）。 */
const ICON_GRAY = "#7a8199";
const ICON_DIM = "#e8ecff";

function icon(inner: string): string {
  return `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
}

/** 角色：带双眼的圆角方块 */
function playerShape(color: string): string {
  return (
    `<rect x="3" y="3" width="18" height="18" rx="5" fill="${color}"/>` +
    `<circle cx="9" cy="10" r="2.2" fill="#0b0e1a"/><circle cx="15" cy="10" r="2.2" fill="#0b0e1a"/>`
  );
}

/** 箱子：实心方块 */
function boxShape(color: string): string {
  return `<rect x="4" y="4" width="16" height="16" fill="${color}"/>`;
}

/** 目标圆环 */
function flagShape(color: string): string {
  return `<circle cx="12" cy="12" r="7.5" stroke="${color}" stroke-width="3.5" fill="none"/>`;
}

/** 地图：有颜色的框（与自指图标同语系——框即一块空间） */
function mapShape(color: string): string {
  return `<rect x="4" y="4" width="16" height="16" rx="1.5" stroke="${color}" stroke-width="3" fill="none"/>`;
}

/** 消亡态：图形褪为灰色并压上红叉 */
function crossedIcon(shape: string): string {
  return icon(
    `<g opacity="0.6">${shape}</g>` +
    `<path d="M5.5 5.5 L18.5 18.5 M18.5 5.5 L5.5 18.5" stroke="${CONFLICT_RED_CSS}" stroke-width="3" stroke-linecap="round"/>`,
  );
}

/** 自指嵌套·左：平级的两个小框 */
function twoBoxesIcon(color: string): string {
  return icon(
    `<rect x="2.5" y="7.5" width="8" height="8" stroke="${color}" stroke-width="2.5" fill="none"/>` +
    `<rect x="13.5" y="7.5" width="8" height="8" stroke="${color}" stroke-width="2.5" fill="none"/>`,
  );
}

/** 自指嵌套·右：大框套小框 */
function nestedIcon(color: string): string {
  return icon(
    `<rect x="3" y="3" width="18" height="18" stroke="${color}" stroke-width="2.5" fill="none"/>` +
    `<rect x="9" y="9" width="6" height="6" fill="${color}"/>`,
  );
}

/** 循环·左：两个平行的向下箭头 */
function parallelArrowsIcon(): string {
  return icon(
    `<g stroke="${ICON_DIM}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none">` +
    `<path d="M8 4 V16 M5 13 L8 16 L11 13"/><path d="M16 4 V16 M13 13 L16 16 L19 13"/></g>`,
  );
}

/** 循环·右：两道半圆弧，箭头首尾相接成环 */
function cycleIcon(): string {
  return icon(
    `<g stroke="${ICON_DIM}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none">` +
    `<path d="M5 12 A7 7 0 0 1 19 12"/><path d="M15.8 8.8 L19 12 L22.2 8.8"/>` +
    `<path d="M19 12 A7 7 0 0 1 5 12"/><path d="M1.8 15.2 L5 12 L8.2 15.2"/></g>`,
  );
}

/** 灯（灯泡剪影即身份：玻璃球描边 + 底部小灯座；颜色区分多盏灯，取第一个
 *  信号源的配色——与场景内条状指示器同源，但身份由形状表达，不再是方块） */
function lampIcon(color: string): string {
  return icon(
    `<circle cx="12" cy="10.5" r="6.5" stroke="${color}" stroke-width="2.5" fill="none"/>` +
    `<rect x="9.5" y="17.5" width="5" height="3" rx="1" fill="${color}"/>`,
  );
}

/** 灯的目标态：亮（灯泡本色发光）/ 灭（黯淡球），同为灯泡剪影 */
function lampStateIcon(lit: boolean, color: string): string {
  return icon(
    `<circle cx="12" cy="10.5" r="6.5" fill="${lit ? color : ICON_GRAY}"/>` +
    `<rect x="9.5" y="17.5" width="5" height="3" rx="1" fill="${ICON_DIM}" opacity="0.7"/>`,
  );
}

export class LevelPage extends Page {
  readonly gameplay = true;
  readonly ephemeral = true;
  readonly music: MusicKey;

  private state: GameState;
  private history: GameState[] = [];
  /** 与 history 同步的移动步序栈，用于开发模式状态空间定位当前游玩节点 */
  private currentMoves: Direction[] = [];
  private moveSnapshots: Direction[][] = [];
  /** 中间状态播放中（逐帧呈现动量循环）；播放期间不介入操作 */
  private playing = false;
  /** 动量循环播放链进行中（与钻箱变焦共同决定 playing 锁） */
  private chaining = false;
  /** 焦点图：最近一次有角色跨图移动的目标图，初始为出生图（docs/multiview-parabox.md 5.2）。
   *  焦点只决定成员资格（无角色时保留一图），不再影响排列——排列锚在 mapOrder */
  private focusMap: string;
  /** 槽分配：mapId → slotKey（「同一槽换图」沿用 slotKey 实现钻箱变焦，docs 7.3） */
  private slotOf = new Map<string, string>();
  /** 各图的布局次序（构造时按 rules.maps 固定写入，含 Oracle）：主区与
   *  缩略条共用的稳定锚——同一集合下排列与游玩历史无关 */
  private readonly mapOrder = new Map<string, number>();
  /** 顶部缩略条的显示集合（按固定顺序）；弱版本重排 */
  private thumbs: string[] = [];
  /** 顶部 HUD 模式（宽屏一行 / 竖屏三行） */
  private hudMode: HudMode = "wide";
  /** 顶部保留带（px，相对基础 framing 顶缘）：主图从 HUD/缩略条下方开始 */
  private topInset = 0;
  /** 入场弹窗待开/离场时隐藏缩略卡；待开期间条不占宽度、标题居中，
   *  但顶部保留带仍按最终条位预留（关闭弹窗后地图不重排） */
  private thumbnailsHidden = false;
  /** 上次写入 HUD 的形状组合（模式/条存在/条宽）：只有它变化才重启标题/
   *  条件行的 FLIP；纯 resize 不重启动画 */
  private viewShapeSignature = "";
  /** 上次写入 HUD 的布局组合（有效区/比例尺/显示与缩略集合/条宽）：
   *  变化时更新 DOM/顶部带/卡片目标，但不影响标题/条件过渡 */
  private viewLayoutSignature = "";
  /** 上次写入 WorldRenderer 的缩略计划签名 */
  private thumbPlanSignature = "";
  /** 最近一次布局的缩略卡屏幕矩形：主/缩略交接取旧卡位用 */
  private thumbCardRects = new Map<string, PxRect>();
  /** 缩略卡指针按压跟踪（未到长按阈值时计时取消/触发长按放大） */
  private thumbPress: {
    pointerId: number;
    mapId: string;
    startX: number;
    startY: number;
    timer: number;
    longTriggered: boolean;
  } | null = null;
  /** 缩略卡放大预览模式：none 无；pin 常驻放大视图（与通关文字视图同属查看类，确认/退出关闭、左右切换）；hold 长按按住放大（松手缩回） */
  private thumbOverlayMode: "none" | "pin" | "hold" = "none";
  private thumbOverlayMap: string | null = null;
  /** 进行中的钻箱变焦（docs/multiview-parabox.md 7.3/7.8）：hold 时槽留在来源图
   *  直到变焦完成（同一槽换图）；否则槽立即按正常逻辑换图 */
  private dive: {
    key: string;
    source: string;
    target: string;
    boxMap: string;
    box: Vec2;
    direction: "in" | "out";
    kind: DiveKind;
    /** 变焦期间槽留在来源图（单角色图的进入/放大）；结束时目标图承接同一槽 */
    hold: boolean;
    /** shrink 专用：收缩终点（源图内坐标，角色出界前所在格） */
    exit?: Vec2;
    /** normal 专用：容器自身朝向 */
    orientation?: Orientation;
  } | null = null;
  /** 传送动画闸门：钻箱变焦在播（crossingDive）、估算计数（crossingTransfer）
   *  或渲染层传送动画实际未播完（world.hasActiveTransfers()）时都算阻断期，
   *  阻断期内直接屏蔽新动作输入（不入队，见 enqueueOrRun）。 */
  private crossingDive = false;
  private crossingTransfer = 0;
  /** 传送动画在播（钻箱变焦/跨图转移/同图跳变；以渲染层真实状态兜底防卡顿早开闸）。 */
  private get crossing(): boolean {
    return this.crossingDive || this.crossingTransfer > 0 || this.stage.world.hasActiveTransfers();
  }
  /** 地图配色：按分配顺序从 MAP_TINTS 取色（低饱和，逐图可辨；parabox 观测窗与目标图同色） */
  private tints = new Map<string, number>();
  /** 信号源配色：被门/灯引用的信号源按声明顺序取唯一颜色（机关小灯/条状指示器
   *  与 HUD 灯图标的身份色共用，见 onSwapIn 与 renderConds） */
  private signalColors = new Map<string, number>();
  /** 本次尝试的统计：成功移动的步数与撤销次数（重置清零），通关时展示 */
  private steps = 0;
  private undos = 0;
  /** 单关成就状态机（纯逻辑计数与事件判定，见 ui/level-achievements.ts） */
  private readonly achTracker = new LevelAchievementTracker();
  /** 通关结算后点击画面的去向：清单中的下一关（连跳），null = 返回选关 */
  private clearedNext: string | null = null;
  /** 动作队列：播放中到达的输入（移动/撤销/重置）入队等待，至多 2 个；
   *  滞留 1s 的动作出队丢弃（入队与出队时惰性清理） */
  private queue: { at: number; run: () => void }[] = [];
  /** playStates 串行帧链代际标记：撤销/重置/离场后作废未执行帧，避免旧链污染新状态 */
  private playToken = 0;
  private readonly tiles: string[];
  /** 关卡名（HUD 与入场弹窗标题共用） */
  private levelName = "";
  private readonly hud: HTMLElement;
  /** HUD 内容容器（设计空间 2× 光栅化，layout 按可用宽写 transform 缩放） */
  private readonly hudCenter: HTMLElement;
  /** 宽屏顶部「标题 + 缩略条」行里的条槽位（固定设计宽度） */
  private readonly hudStripWide: HTMLElement;
  /** 竖屏第三行的条槽位（占有效宽，宽度由 layout 写入） */
  private readonly hudStripTall: HTMLElement;
  /** 关卡名元素（HUD 横/竖切换时做 FLIP 滑动） */
  private readonly hudName: HTMLElement;
  /** HUD 布局切换前标题/条件行的屏幕矩形（FLIP 起点） */
  private hudFlipFrom: { title: DOMRect; conds: DOMRect | null } | null = null;
  private hudFlipTimer: number | null = null;
  /** HUD 设计空间内容宽（测量缓存；重建条件图标后失效重测） */
  private hudDesignW: number | null = null;
  /** 通关条件图标容器（onSwapIn 时按当前配色重建） */
  private condsEl: HTMLElement | null = null;
  /** 每组条件图标的根元素及其逐行达成判定（lamps 拆成每灯一组，整条件判定
   *  对单行不适用——一行的达成只看那盏灯自己的亮灭） */
  private condEls: { el: HTMLElement; met: (state: GameState, turn?: MovementResult) => boolean }[] = [];
  /** 传送带格（`mapId:x,y`）：判断带上是否有物体，控制循环声 */
  private readonly conveyorCells = new Set<string>();
  /** 条件达成态缓存：首次渲染只建缓存、不发声 */
  private condMet: boolean[] = [];
  private condsInitialized = false;
  /** 真循环的视觉回放：循环帧、索引与定时器；回放只改渲染，不改 this.state */
  private loopFrames: GameState[] | null = null;
  private loopIndex = 0;
  private loopTimer: number | null = null;
  /** 循环回放上一帧（用于给玩家的移动补脚步；不回放箱子音） */
  private loopPrev: GameState | null = null;
  /** 本轮通关时的真循环帧段（玩家提前点进终末之诗时用于无缝续播循环） */
  private solvedLoop: { states: GameState[]; loopFrom: number } | null = null;
  /** 终末之诗开场阶段：原关卡随镜头上移离场前继续播送循环（只同步非角色实体） */
  private keepLoopInPoem = false;
  /** 真循环未通关：锁定移动，只允许撤销/重置/返回 */
  private loopLocked = false;
  /** 进关卡时的非必须品已收集集合：回选关仅在本次新获得非必须品时被动弹列表库窗 */
  private initialCollectibleIds: Set<string> | null = null;
  /** 已弹出通关浮层（真循环在播放前就可能立即结算；防止重复） */
  private clearShown = false;
  private clearOverlayPresenting = false;
  /** 正在离开本关（通关连跳/返回选关）：丢弃尚未触发的逐帧播放 */
  private leaving = false;
  /** 箱子配色（onSwapIn 时按实体重算；HUD 与入场弹窗的条件图标共用） */
  private boxColors = new Map<string, number>();
  /** 进入关卡的通关条件弹窗（打开中为非 null；按确认键默认空格关闭，点 HUD 非缩略图区重开） */
  private introEl: HTMLElement | null = null;
  /** 弹窗面板（transform 缩放目标）与设计空间自然尺寸（测量缓存，关闭即失效） */
  private introPanel: HTMLElement | null = null;
  private introRemoveTimer: number | null = null;
  private introDesign: { w: number; h: number } | null = null;
  /** 终末之诗（通关最后一关后进入；进行中拦截一切按键/点击，见 ui/end-poem.ts） */
  private poem: EndPoem | null = null;

  constructor(
    private readonly level: LevelData,
    private readonly url: string,
    stage: Stage,
    manager: SceneManager,
  ) {
    super(stage, manager, `level:${url}`);
    this.music = musicForLevel(url);
    this.tiles = level.maps[0].tiles;
    this.state = GameState.fromLevel(level);
    this.focusMap = this.initialFocusMap();
    // 固定次序/配色锚定 rules.maps 的插入顺序（声明地图在前，每张源图的
    // ε/∞ Oracle 依次在后）：缩略条与主区共用，和访问历史无关
    let mapIndex = 0;
    for (const mapId of this.state.rules.maps.keys()) {
      this.mapOrder.set(mapId, mapIndex++);
      this.tints.set(mapId, MAP_TINTS[this.tints.size % MAP_TINTS.length]);
    }

    // HUD：宽屏「标题 + 缩略条」一行、条件下一行；竖屏标题/条件/条三行
    const hud = document.createElement("div");
    hud.className = "level-hud";
    const center = document.createElement("div");
    center.className = "level-center";
    const top = document.createElement("div");
    top.className = "level-top";
    const name = document.createElement("span");
    name.className = "level-name";
    this.levelName = levelTitle(url);
    name.textContent = this.levelName;
    this.hudName = name;
    top.appendChild(name);
    const stripWide = document.createElement("div");
    stripWide.className = "level-strip level-strip-wide";
    top.appendChild(stripWide);
    center.appendChild(top);
    if (level.conditions.length > 0) {
      const conds = document.createElement("span");
      conds.className = "level-conds";
      center.appendChild(conds);
      this.condsEl = conds;
    }
    const stripTall = document.createElement("div");
    stripTall.className = "level-strip level-strip-tall";
    center.appendChild(stripTall);
    this.hudStripWide = stripWide;
    this.hudStripTall = stripTall;
    const keymap = loadSettings().keymap;
    hud.append(center);
    this.hudCenter = center;
    // 黑场掩护下淡入（onSwapIn 时置回 1），不等角色进场走完；
    // transition 在 CSS 基础规则上（只有 opacity——顶缘同帧就位，见 ui.css）
    hud.style.opacity = "0";
    // HUD 淡入淡出由本页 hudFade 逐帧精确驱动（与渲染层缩略卡透明度共用同一曲线），关闭 CSS 过渡防滞后
    hud.style.transition = "none";
    hud.style.pointerEvents = "auto";
    hud.addEventListener("click", (event) => this.onHudClickForIntro(event), { signal: this.abort.signal });
    this.hud = hud;
    this.layer.append(hud);
    // 通关提示弹窗作为查看视图覆盖在中间，不再收起 HUD 或缩略条
    this.thumbnailsHidden = false;
    this.refreshViewLayout();

    this.addHint(() => [
      kbd(keyName(keymap.up)),
      kbd(keyName(keymap.left)),
      kbd(keyName(keymap.down)),
      kbd(keyName(keymap.right)),
      " 移动 · ",
      kbd(keyName(keymap.undo)),
      " 撤销 · ",
      kbd(keyName(keymap.reset)),
      " 重置 · ",
      kbd(keyName(keymap.confirm)),
      " 目标 · ",
      kbd(keyName(keymap.back)),
      " 选关",
    ]);

    // 通关后点击画面：同章连跳下一关，跨章或没有下一关则返回选关
    // （#overlay 本身不接收指针事件）
    window.addEventListener(
      "click",
      () => {
        // 浮层延迟出现的窗口期不响应（见 showClear 的 0.5s 延迟）
        if (
          this.manager.isActive(this) &&
          this.clearShown &&
          document.getElementById("overlay")!.classList.contains("show")
        ) {
          this.proceedAfterClear();
        }
      },
      { signal: this.abort.signal },
    );

    // 缩略卡点击/长按放大预览：卡片是 WebGL 四边形，在 window 上做命中与按压跟踪
    window.addEventListener("pointerdown", (e) => this.onThumbPointerDown(e), {
      signal: this.abort.signal,
    });
    window.addEventListener("pointermove", (e) => this.onThumbPointerMove(e), {
      signal: this.abort.signal,
    });
    window.addEventListener("pointerup", (e) => this.onThumbPointerUp(e), {
      signal: this.abort.signal,
    });
    window.addEventListener("pointercancel", (e) => this.onThumbPointerCancel(e), {
      signal: this.abort.signal,
    });
    // 每渲染帧泵一次动作队列：阻断动画真实播完（hasActiveTransfers 归零）后，滞留队列及时释放
    const queuePump = () => {
      if (this.queue.length > 0) this.flushQueue();
    };
    this.stage.world.addFrameListener(queuePump);
    this.abort.signal.addEventListener("abort", () => {
      this.stage.world.removeFrameListener(queuePump);
    });
  }

  /** 最终槽位布局的预先求解（懒算缓存）：世界排布镜像槽位布局
   *  （docs/multiview-parabox.md 6.6）——地图按 origins 排布、主镜头以
   *  padding 0 追踪 insetRect(frame, 0.5) 时，黑场走位（直渲）的画面与
   *  揭示后的平铺槽画面逐像素一致，走位终点就是最终地图上的位置。 */
  private arrangement: { frame: Rect; scale: number; origins: Map<string, Vec2> } | null | undefined;

  /** 初始视口请求：与揭示时 updateTiling 的首次调用产出完全一致
   *  （成员 = 有角色的图 ∪ 出生焦点图；槽键/次序/排序同规则）。 */
  /** 初始焦点图：优先首个有角色的图（与 updateTiling 首次调用的焦点让位规则严格一致），
   *  避免声明首图无角色（如 6-c1 玩家都在 t、首图 m 只放悖论箱）时预算布局混入无人图。 */
  private initialFocusMap(): string {
    for (const entity of this.state.entities.values()) {
      if (entity.type === "player") return entity.mapId;
    }
    return this.level.maps[0].id;
  }

  private initialRequests(): ViewportRequest[] {
    const withPlayers = new Set<string>();
    for (const entity of this.state.entities.values()) {
      if (entity.type === "player") withPlayers.add(entity.mapId);
    }
    const membership = new Set([...withPlayers, withPlayers.size > 0 ? this.initialFocusMap() : this.focusMap]);
    const requests: ViewportRequest[] = [...membership].map((mapId) => ({
      slotKey: `slot:${mapId}`,
      mapId,
      cells: this.mapCells(mapId),
      order: this.orderOf(mapId),
    }));
    // 布局次序小的排最前：切分树布局上优先落在左/上（与 updateTiling 一致）
    requests.sort((a, b) => a.order - b.order);
    return requests;
  }

  private computeArrange(): { frame: Rect; scale: number; origins: Map<string, Vec2> } | null {
    if (this.arrangement === undefined) {
      this.arrangement = this.stage.world.solveTiling(
        this.initialRequests(),
        this.stage.world.contentAreaWithInset(this.topInset),
      );
    }
    return this.arrangement;
  }

  /** 等效取景框（世界格坐标，未内缩；收拢反投影用），非平铺场景为 null。 */
  tilingFrame(): Rect | null {
    return this.computeArrange()?.frame ?? null;
  }

  /** 镜头追踪目标：排布镜像槽位布局时追踪等效取景框（inset 0.5 抵消
   *  Camera.fit 的 +1 端点约定），padding 0 下直渲与平铺槽逐像素一致；
   *  求解失败时退化为整张地图带的并集（含图间空隙）。 */
  cameraTarget() {
    const arrangement = this.computeArrange();
    if (arrangement) {
      const frame = arrangement.frame;
      return () => insetRect(frame, 0.5);
    }
    return () =>
      this.stage.world.stripBounds(this.level.maps.map((map) => map.id)) ??
      boundsOfTiles(this.tiles);
  }

  /** 镜头留白：关卡内为零（与平铺槽取景一致，直渲 ↔ 录制/投影无缝切换）。 */
  cameraPadding(): number {
    return 0;
  }

  /** HUD 内容在设计空间 2× 光栅化（见 ui.css 的 .level-hud 注释），这里
   *  逐帧写 transform 缩放 = 0.85 × 全局 UI 比例尺 × 超宽收缩 fit（与底部
   *  按键提示的视觉大小看齐：提示显示字号 = 19px × 比例尺，见 page.ts 的
   *  fitOf）：可用宽 = HUD 盒宽 − 两侧内边距（gameboy 横屏时盒已收进两侧
   *  按键带之间），内容宽取设计空间自然宽（测量缓存，重建条件图标后失效
   *  重测）——任何屏宽下 HUD 都完整显示在可用区内，不溢出、不压虚拟按键 */
  layout(): void {
    super.layout();
    this.refreshViewLayout();
    const base = 0.85 * uiScale();
    this.hudDesignW ??= this.hudCenter.offsetWidth;
    const avail = this.hud.clientWidth - 32;
    const fit = Math.min(1, avail / Math.max(this.hudDesignW * base, 1e-4));
    const hudScale = base * fit;
    this.hudCenter.style.transform = `scale(${hudScale})`;
    this.playHudFlip(hudScale);
    // 入场弹窗：与 HUD 同一渲染方案——面板设计空间自然尺寸 ×（UI 比例尺 ×
    // 可用区收缩 fit），排版永不挤压（文字不折行），超界整体平滑收缩；
    // 可用区即遮罩盒（gameboy 态已让开虚拟按键带，见 ui.css）
    if (this.introEl && this.introPanel) {
      this.introDesign ??= { w: this.introPanel.offsetWidth, h: this.introPanel.offsetHeight };
      const introBase = uiScale();
      const fitW = (this.introEl.clientWidth - 32) / Math.max(this.introDesign.w * introBase, 1e-4);
      const fitH = (this.introEl.clientHeight - 32) / Math.max(this.introDesign.h * introBase, 1e-4);
      this.introPanel.style.setProperty("--intro-fit", String(introBase * Math.min(1, fitW, fitH)));
    }
    // 通关浮层：与 HUD/入场弹窗同一渲染方案——文字行不折行（CSS nowrap），
    // 逐帧测量自然排版宽（scrollWidth 不受 transform 影响）写 transform 收缩，
    // 窗口尺寸/虚拟按键带变化即时适配；基础缩放 = 0.5 × UI 比例尺（与
    // index.html 的默认缩放一致，设计空间 2× 光栅化）
    const clearOverlay = document.getElementById("overlay")!;
    if (clearOverlay.classList.contains("show")) {
      const clearBase = 0.5 * uiScale();
      const availW = clearOverlay.clientWidth - 32;
      for (const div of clearOverlay.querySelectorAll<HTMLElement>(":scope > div")) {
        const fit = Math.min(1, availW / Math.max(div.scrollWidth * clearBase, 1));
        div.style.transform = `scale(${clearBase * fit})`;
      }
    }
    this.updateThumbnailPlans();
    this.ensureHudFadeInStarted();
    if (this.thumbOverlayMode !== "none" && this.thumbOverlayMap) {
      const mapId = this.thumbOverlayMap;
      if (this.thumbnailsHidden || this.leaving || !this.thumbs.includes(mapId)) {
        this.closeThumbOverlay();
      } else {
        const target = layoutThumbnailOverlayRect(
          this.stage.world.contentAreaWithInset(this.topInset),
          this.mapCells(mapId),
        );
        const targetViewport = this.toViewportRect(target);
        this.stage.world.setThumbnailOverlayTarget(
          targetViewport,
          this.stage.world.thumbnailCardRect(mapId) ?? targetViewport,
        );
      }
    }
    // 终末之诗：滚动/文本投影/角色走位由镜头逐帧驱动
    this.poem?.tick(performance.now());
  }

  /**
   * HUD 标题/条件行的 FLIP：形状组合（模式/条存在/条宽）变化后，先量新位置，
   * 再用一个反向 translate 把它们临时放回旧屏幕位置，随后过渡到 0。translate
   * 在 `.level-center` 的 scale 内，需要按 hudScale 折算成屏幕像素。
   */
  private playHudFlip(hudScale: number): void {
    const from = this.hudFlipFrom;
    this.hudFlipFrom = null;
    if (!from) return;
    const scale = Math.max(hudScale, 1e-4);
    const items: { el: HTMLElement; from: DOMRect }[] = [{ el: this.hudName, from: from.title }];
    if (this.condsEl && from.conds) items.push({ el: this.condsEl, from: from.conds });

    const moved: HTMLElement[] = [];
    for (const { el, from: rect } of items) {
      const to = el.getBoundingClientRect();
      const dx = rect.left - to.left;
      const dy = rect.top - to.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      el.style.transition = "none";
      el.style.transform = `translate(${dx / scale}px, ${dy / scale}px)`;
      moved.push(el);
    }
    if (moved.length === 0) return;
    for (const el of moved) void el.offsetWidth;
    for (const el of moved) {
      el.style.transition = "transform 0.32s cubic-bezier(.2, .8, .2, 1)";
      el.style.transform = "translate(0, 0)";
    }
    this.hudFlipTimer = window.setTimeout(() => {
      for (const el of moved) {
        el.style.transition = "";
        el.style.transform = "";
      }
      this.hudFlipTimer = null;
    }, 360);
  }

  /** HUD 顶缘（px，绝对屏幕）：桌面/gameboy 横屏 18×比例尺；竖屏让开状态栏。 */
  private hudTopPx(): number {
    const app = document.getElementById("app");
    return app?.classList.contains("gameboy-portrait")
      ? window.innerHeight * 0.08 + 4 * uiScale()
      : 18 * uiScale();
  }

  /**
   * 顶部保留带高度（相对基础 framing 顶缘）：HUD 内容 + 缩略条行 + 主图间距。
   * 用设计常量而非实际 DOM 高度：与 HUD 的 fit 解耦，保证初始槽位排列与
   * 揭示后的布局同源；fit 变小只会多出空白，不会让条压到地图。条在入场
   * 条件弹窗待开时只收宽度（strip-pending），高度仍按最终条位预留，弹窗
   * 关闭后地图不重排。
   */
  private computeTopInset(area: { x: number; y: number; w: number; h: number }): number {
    const base = 0.85 * uiScale();
    const titleH = 36;
    const condH = this.level.conditions.length > 0 ? 26 : 0;
    const gap = 6;
    let contentH: number;
    if (this.hudMode === "wide") {
      const rowH = this.thumbs.length > 0 ? Math.max(titleH, 76) : titleH;
      contentH = rowH + (condH > 0 ? gap + condH : 0);
    } else {
      const rows = [titleH];
      if (condH > 0) rows.push(condH);
      if (this.thumbs.length > 0) rows.push(96);
      contentH = rows.reduce((sum, row) => sum + row, 0) + gap * (rows.length - 1);
    }
    const mapGap = 16 * uiSpace();
    return Math.max(0, this.hudTopPx() + contentH * base + mapGap - area.y);
  }

  /** 计算 HUD 模式/缩略集合/顶部保留带；只在组合变化时改 DOM 与世界内缩。
   *  形状组合（模式/条存在/条显示/条宽）变化才重启标题/条件行的 FLIP；
   *  纯 resize 只更新 HUD fit、顶部带与缩略卡目标，不打断正在进行的过渡。 */
  private refreshViewLayout(force = false): void {
    const area = this.stage.world.contentAreaWithInset(0);
    // 宽/竖判定用有效宽（gameboy 侧带/底部按键带已计入）；不足最小宽度时
    // 即使横屏也走三行，见 hudModeFor
    const mode = hudModeFor(area.w, area.h);
    const display = displayMaps(this.state.rules, this.state);
    const main = mainMaps(this.state, this.focusMap, this.state.rules);
    const thumbs = thumbMaps(display, main, this.mapOrder);
    const hasStrip = thumbs.length > 0;
    // 条的占位（顶部保留带）按最终状态预留；strip-pending 只收掉宽度与
    // 卡片，让标题在入场条件弹窗出现前保持居中，地图不随弹窗关闭重排
    const stripShown = hasStrip && !this.thumbnailsHidden;
    const base = 0.85 * uiScale();
    const hudW = this.hud.clientWidth > 0 ? this.hud.clientWidth : area.w;
    const tallW =
      mode === "stacked" && hasStrip
        ? Math.max(120, (hudW - 32) / Math.max(base, 1e-4))
        : 0;
    // 宽屏固定条区宽度：按「最坏缩略集合」（显示图最多只少一张主图）里
    // 卡宽最大的那些算，保证条区不会因某张图升级/降级而改变宽度，标题
    // 不左右跳。条内卡片少时在固定区内居中；多时等比缩小。
    const stripH = 76;
    const cardGap = 6;
    const cardPad = 4;
    const wideW =
      mode === "wide" && hasStrip
        ? Math.min(
            360,
            display
              .map((mapId) => {
                const cells = this.mapCells(mapId);
                return (stripH * Math.max(cells.w, 1)) / Math.max(cells.h, 1);
              })
              .sort((a, b) => b - a)
              .slice(0, Math.max(0, display.length - 1))
              .reduce((sum, width) => sum + width, 0) +
              cardGap * Math.max(0, display.length - 2) +
              cardPad * 2,
          )
        : 0;
    // 形状组合：只有它会移动标题/条件行。显示集合变化若不影响条存在与
    // 条宽（宽屏固定条区、竖屏条在独立第三行），标题/条件位置不变，
    // 不重启 FLIP。
    const shapeKey = [mode, hasStrip ? 1 : 0, stripShown ? 1 : 0, Math.round(wideW)].join("|");
    // 布局组合：有效区/比例尺/两套集合/竖屏条宽——只驱动 fit、顶部带与
    // 缩略卡目标；tallW 随宽度变化，不触发标题 FLIP。
    const layoutKey = [
      Math.round(tallW),
      Math.round(uiScale() * 1000),
      Math.round(area.w),
      Math.round(area.h),
      display.join(","),
      thumbs.join(","),
    ].join("|");
    const shapeChanged = shapeKey !== this.viewShapeSignature;
    if (!force && !shapeChanged && layoutKey === this.viewLayoutSignature) return;
    // 形状变化：先记下标题/条件行的屏幕矩形，再换模式；fit 更新后由
    // playHudFlip 用 FLIP 把它们从旧位置滑到新位置。HUD 不可见/不在活跃
    // 场景（入场黑场、弹窗打开中）时不做 FLIP。
    if (shapeChanged) {
      if (
        this.viewShapeSignature !== "" &&
        this.active() &&
        this.hud.style.opacity !== "0"
      ) {
        this.hudFlipFrom = {
          title: this.hudName.getBoundingClientRect(),
          conds: this.condsEl?.getBoundingClientRect() ?? null,
        };
        if (this.hudFlipTimer !== null) {
          window.clearTimeout(this.hudFlipTimer);
          this.hudFlipTimer = null;
        }
        for (const el of [this.hudName, this.condsEl]) {
          if (!el) continue;
          el.style.transition = "none";
          el.style.transform = "";
        }
      } else {
        this.hudFlipFrom = null;
      }
    }
    this.viewShapeSignature = shapeKey;
    this.viewLayoutSignature = layoutKey;
    this.thumbs = thumbs;
    this.hudMode = mode;
    this.hud.classList.toggle("mode-wide", mode === "wide");
    this.hud.classList.toggle("mode-stacked", mode === "stacked");
    this.hud.classList.toggle("has-strip", hasStrip);
    this.hud.classList.toggle("strip-pending", hasStrip && !stripShown);
    this.hudStripWide.style.width = wideW > 0 ? `${wideW}px` : "";
    this.hudStripTall.style.width = tallW > 0 ? `${tallW}px` : "";
    this.hudDesignW = null;
    const inset = this.computeTopInset(area);
    if (Math.abs(inset - this.topInset) > 0.01) {
      this.topInset = inset;
      if (this.active()) this.stage.world.setContentInset(inset);
    }
  }

  /** 入场弹窗/离场时隐藏缩略卡；条不占宽度、标题居中，但顶部带仍按最终
   *  条位预留。重新显示时刷新 HUD 形状（标题 FLIP 到条的左侧）并让
   *  缩略卡在下一帧重新量取、出现。 */
  private setThumbnailsHidden(hidden: boolean): void {
    if (hidden) {
      this.cancelThumbPress();
      if (this.thumbOverlayMode !== "none") this.closeThumbOverlay();
    }
    if (this.thumbnailsHidden === hidden) return;
    this.thumbnailsHidden = hidden;
    if (hidden) {
      this.thumbPlanSignature = "";
      this.stage.world.setThumbnailPlans(null);
    } else {
      this.refreshViewLayout(true);
    }
  }

  /**
   * 缩略卡：从当前模式的有效条槽位量出屏幕矩形，纯布局函数算出每张卡的
   * 外框，再换算成 WorldRenderer 的归一化屏幕矩形。支持点击/长按放大预览；
   * 正在主区交接（还有主槽）的图先隐藏，等主槽退出后卡片出现。
   */
  private updateThumbnailPlans(): void {
    // 除签名外同时校验渲染层实际持有的计划条数：setTerrains/endTiling/clearThumbnails 会在渲染层内部清空
    // thumbnailPlans 而页面签名未变，只比签名会导致清场后缩略卡迟迟（或一直）不补发
    const worldPlanCount = this.stage.world.thumbnailPlanCount();
    if (this.thumbnailsHidden || this.thumbs.length === 0) {
      if (this.thumbPlanSignature !== "" || worldPlanCount !== 0) {
        this.thumbPlanSignature = "";
        this.stage.world.setThumbnailPlans(null);
      }
      return;
    }
    const cards = this.thumbnailCards(this.thumbs);
    if (cards.length === 0) return;
    this.thumbCardRects = new Map(cards.map((card) => [card.mapId, card.rect]));
    const plans: ThumbnailPlan[] = cards.map(({ mapId, rect }) => ({
      mapId,
      rect: this.toViewportRect(rect),
      tint: this.tints.get(mapId),
      visible: !this.stage.world.hasViewportSlot(mapId),
    }));
    const signature = JSON.stringify(plans);
    if (signature === this.thumbPlanSignature && worldPlanCount === plans.length) return;
    this.thumbPlanSignature = signature;
    this.stage.world.setThumbnailPlans(plans);
  }

  /** 给定缩略集合，用当前 HUD 模式的有效条槽位算屏幕卡片矩形（无有效槽位为空）。 */
  private thumbnailCards(thumbs: readonly string[]): ThumbnailCard[] {
    if (thumbs.length === 0) return [];
    const slot = this.hudMode === "wide" ? this.hudStripWide : this.hudStripTall;
    const slotRect = slot.getBoundingClientRect();
    if (slotRect.width <= 0 || slotRect.height <= 0) return [];
    return layoutThumbnailCards(
      thumbs.map((mapId) => ({ mapId, cells: this.mapCells(mapId) })),
      { x: slotRect.left, y: slotRect.top, w: slotRect.width, h: slotRect.height },
      { padding: 4 * uiScale(), gap: 6 * uiScale() },
    );
  }

  /** 屏幕像素矩形 → 槽位/缩略卡共用的归一化矩形（y 自底向上）。 */
  private toViewportRect(rect: PxRect): ViewportRect {
    const w = Math.max(window.innerWidth, 1);
    const h = Math.max(window.innerHeight, 1);
    return {
      x: rect.x / w,
      y: 1 - (rect.y + rect.h) / h,
      w: rect.w / w,
      h: rect.h / h,
    };
  }

  /** 关卡玩家编制：出生点即转场站位（单格范围，世界坐标——排布镜像槽位
   *  布局时按预先求解的槽位原点精确落位，走位终点就是揭示后平铺槽里的
   *  最终位置；数量为关卡玩家数；朝向/镜像随关卡数据。 */
  characters(): CharacterSpec[] {
    const interior = this.bounds();
    const origins = this.computeArrange()?.origins;
    return this.level.objects
      .filter((o) => o.type === "player")
      .map((o) => {
        const mapId = o.map ?? this.level.maps[0].id;
        const origin = origins?.get(mapId);
        const spawn = origin
          ? { x: origin.x + o.position.x, y: origin.y + o.position.y }
          : this.stage.world.mapToWorld(o.position, mapId);
        return {
          id: o.id,
          spawn,
          target: { minX: spawn.x, minY: spawn.y, maxX: spawn.x, maxY: spawn.y },
          region: interior,
          orientation: normalizeOrientation(o.orientation),
        };
      });
  }

  bounds(): Rect {
    // 世界坐标（与 characters()/playerPositions 同一坐标架）：各图按镜像
    // 槽位的世界原点落位后求并集——原实现是首图 tile 本地坐标，多图关卡
    // 丢掉其余地图，且与走位的世界坐标错位
    const origins = this.computeArrange()?.origins;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const map of this.state.rules.maps.values()) {
      const origin = origins?.get(map.id);
      const local = boundsOfTiles(map.tiles);
      const lo = origin
        ? { x: origin.x + local.minX, y: origin.y + local.minY }
        : this.stage.world.mapToWorld({ x: local.minX, y: local.minY }, map.id);
      const hi = origin
        ? { x: origin.x + local.maxX, y: origin.y + local.maxY }
        : this.stage.world.mapToWorld({ x: local.maxX, y: local.maxY }, map.id);
      minX = Math.min(minX, lo.x);
      minY = Math.min(minY, lo.y);
      maxX = Math.max(maxX, hi.x);
      maxY = Math.max(maxY, hi.y);
    }
    return { minX, minY, maxX, maxY };
  }

  solidCells(): Vec2[] {
    // 世界坐标（与 characters() 的走位终点同一坐标架）：tile 本地坐标加所属
    // 图的世界原点——原实现只给首图 tile 本地坐标，转场走位的终点验收
    // （walkToTargets 的 avoid）把落在错位「墙」格上的出生点判为不可落，
    // BFS 必失败 → 走位退化为空路径 + 最后一步长滑（走位消失的根因）
    const origins = this.computeArrange()?.origins;
    const cells: Vec2[] = [];
    for (const map of this.state.rules.maps.values()) {
      const origin = origins?.get(map.id);
      for (const cell of solidCellsOfTiles(map.tiles, "W")) {
        const world = origin
          ? { x: origin.x + cell.x, y: origin.y + cell.y }
          : this.stage.world.mapToWorld(cell, map.id);
        cells.push({ x: Math.round(world.x), y: Math.round(world.y) });
      }
    }
    return cells;
  }

  terrains(): TerrainSpec[] {
    // 全部地图都建地形（先按声明 origin 落位，onSwapIn 时 arrangeMaps 重排为
    // 镜像最终槽位的世界布局），含规则构建时已生成的运行时 Oracle map。
    // 优先消费预取窗口分片预建好的单所有权地形组（黑场换场零 makeTerrain 尖峰）。
    const maps = [...this.state.rules.maps.values()];
    const prebuilt = consumeLevelTerrains(
      this.url,
      this.level,
      maps.map((m) => m.id),
    );
    if (prebuilt) {
      return prebuilt.map((t) => ({ mapId: t.mapId, group: t.group, tint: this.tintOf(t.mapId) }));
    }
    return maps.map((map) => ({
      mapId: map.id,
      group: makeTerrain(map.tiles, "W", this.tintOf(map.id)),
      tint: this.tintOf(map.id),
    }));
  }

  /** 黑场盖满后换入关卡岛：实体换为关卡实体，传送带按出口定向，目标圆环按绑定角色分段。 */
  /** 关卡 URL（健康自检与恢复用公开只读视图）。 */
  get levelUrl(): string {
    return this.url;
  }

  /** 自愈 L1 清掉卡住的待执行操作队列。 */
  clearQueueForRecovery(): void {
    this.queue = [];
  }

  /** 恢复落地专用：静默关掉入场目标卡且不重新触发引导链。 */
  closeIntroForRecovery(): void {
    if (this.introEl) this.closeIntro(false);
  }

  /** 健康快照（供运行时自检采集轻量现场信息）。 */
  healthSnapshot(): {
    levelUrl: string;
    introOpen: boolean;
    poemActive: boolean;
    clearShown: boolean;
    hudFade: number;
    queueLength: number;
    playing: boolean;
    tilingExpected: boolean | null;
  } {
    return {
      levelUrl: this.url,
      introOpen: this.introEl !== null,
      poemActive: this.poem !== null,
      clearShown: this.clearShown,
      hudFade: this.hudFade,
      queueLength: this.queue.length,
      playing: this.playing,
      tilingExpected: this.poem ? false : null,
    };
  }

  onSwapIn(stage: Stage): void {
    this.initialCollectibleIds = this.collectibleIdSet();
    this.focusMap = this.initialFocusMap();
    this.achTracker.resetAttempt();
    // 排布镜像槽位布局：地形按最终槽位的世界原点落位（在实体同步之前——
    // 实体世界坐标由视框变换给出，视框先就位才不会用错坐标架）
    const arrangement = this.computeArrange();
    if (arrangement) stage.world.arrangeMaps(arrangement.origins);
    this.slotOf.clear();
    const entities = [...this.state.entities.values()];
    this.conveyorCells.clear();
    for (const entity of entities) {
      if (isConveyor(entity)) {
        this.conveyorCells.add(`${entity.mapId}:${entity.position.x},${entity.position.y}`);
      }
    }
    // 统一身份配色：不同玩家、唯一普通箱、不同悖论盒系列之间保持最小感知色差；
    // 悖论盒与它的克隆同系列并尽量贴目标地图染色色相；普通箱未引用仍用中性灰蓝。
    const uniqueBoxes = new Set<string>();
    for (const condition of this.level.conditions) {
      if (
        condition.type === "match" ||
        condition.type === "entity-cut" ||
        condition.type === "enter-oracle"
      ) {
        uniqueBoxes.add(condition.player);
      }
    }
    const boxColors = this.boxColors;
    boxColors.clear();
    for (const [id, color] of assignIdentityColors({
      playerColors: entities.filter((e) => e.type === "player").map((e) => stage.charColor(e.id)),
      boxIds: entities.filter((e) => e.type === "box").map((entity) => entity.id),
      paraboxEntries: entities
        .filter((e) => e.type === "parabox" || e.type === "clone")
        .map((e) => ({ id: e.id, target: e.target, clone: e.type === "clone" })),
      uniqueIds: uniqueBoxes,
      mapTintOf: (mapId) => this.tintOf(mapId),
    })) {
      boxColors.set(id, color);
    }
    stage.world.setBoxes(
      entities
        .filter((e) => e.type === "box")
        .map((e) => ({ id: e.id, position: e.position, color: boxColors.get(e.id), mapId: e.mapId })),
    );
    stage.world.setConveyors(
      entities
        .filter(isConveyor)
        .map((e) => ({ position: e.position, entrance: e.entrance, exit: e.exit, mapId: e.mapId })),
    );
    const flags = entities.filter((entity) => entity.type === "flag");
    stage.world.setFlags(
      flags.map((flag) => ({
        id: flag.id,
        position: flag.position,
        mapId: flag.mapId,
        colors: this.level.conditions.flatMap((c) =>
          c.type === "match" && c.flag === flag.id
            ? [boxColors.get(c.player) ?? stage.charColor(c.player)]
            : [],
        ),
      })),
    );
    // 钥匙/钥匙孔：形状即配对标识，按钥匙声明顺序分配形状与配色（docs/vision.md）
    const keyStyles = this.keyStyles();
    stage.world.setKeys(
      entities
        .filter((e) => e.type === "key")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          shape: keyStyles.get(e.id)!.shape,
          color: keyStyles.get(e.id)!.color,
        })),
    );
    // parabox/克隆：边框 + 观测窗（观测窗贴目标地图的实时录制纹理，由渲染循环维护）
    stage.world.setParaboxes(
      entities
        .filter((e) => e.type === "parabox" || e.type === "clone")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          target: e.target,
          clone: e.type === "clone",
          color: uniqueBoxes.has(e.id) ? boxColors.get(e.id) : undefined,
          orientation: e.orientation,
        })),
    );
    // 信号源配色：被门/灯引用的信号源按关卡声明顺序各取一个唯一颜色（身份标识，
    // 角落小灯与消费装置条状指示器共用此色，docs/vision.md）
    const referencedSignals = new Set(
      entities
        .filter((e) => e.type === "door" || e.type === "lamp")
        .flatMap((e) => e.signals),
    );
    const signalColors = this.signalColors;
    signalColors.clear();
    for (const object of this.level.objects) {
      if (referencedSignals.has(object.id)) {
        signalColors.set(object.id, SIGNAL_COLORS[signalColors.size % SIGNAL_COLORS.length]);
      }
    }
    const signalSpec = (signals: string[]) =>
      signals.map((id) => ({ id, color: signalColors.get(id) ?? SIGNAL_COLORS[0] }));
    stage.world.setDevices({
      doors: entities
        .filter((e) => e.type === "door")
        .map((e) => ({
          id: e.id,
          position: e.position,
          rotation: this.doorRotation(e.mapId, e.position, e.orientation.rotation),
          mode: e.type === "door" ? e.signalMode : undefined,
          signals: e.type === "door" ? signalSpec(e.signals) : [],
          mapId: e.mapId,
        })),
      plates: entities
        .filter((e) => e.type === "plate")
        .map((e) => ({ id: e.id, position: e.position, signalColor: signalColors.get(e.id), mapId: e.mapId })),
      switches: entities
        .filter((e) => e.type === "switch")
        .map((e) => ({ id: e.id, position: e.position, signalColor: signalColors.get(e.id), mapId: e.mapId })),
      lamps: entities
        .filter((e) => e.type === "lamp")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mode: e.type === "lamp" ? e.signalMode : undefined,
          signals: e.type === "lamp" ? signalSpec(e.signals) : [],
          mapId: e.mapId,
        })),
      keyholes: entities
        .filter((e) => e.type === "keyhole")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          shape: keyStyles.get(e.key)!.shape,
          color: keyStyles.get(e.key)!.color,
          signalColor: signalColors.get(e.id),
        })),
    });
    stage.world.setPortals(this.portalSpec());
    // 实体分派 layer（多视角平铺在 onReveal 开张——走位结束之后：走位全程
    // 直渲，角色在黑场上走位可见；开张时槽直接落在最终布局，地图亮出时已
    // 就位；观测窗内容全程实时录制，与地图同时亮出目标图，
    // docs/multiview-parabox.md 6.6）
    this.stage.world.sync(this.state);
    // 机关开合/激活与实体可见性在黑场掩护下立即就位
    this.applyDeviceState(this.state, true);
    // HUD 随揭示就位（黑场掩护下淡入，不等角色进场走完——否则揭示后长时间没有关卡名）
    this.renderConds();
    // HUD 与缩略图起始均为 0，等 onReveal 平铺开张后由统一曲线同时淡入
    this.applyHudFade(0);
    // 入场通关提示弹窗期间同样保持 HUD 与缩略条显示
    this.thumbnailsHidden = false;
    this.thumbPlanSignature = "";
    this.refreshViewLayout(true);
    this.stage.world.setContentInset(this.topInset);
  }

  /**
   * 门的方向自适应：门总是置于两堵相对的墙与两格相对的空气之间，门闸总是
   * 朝有墙的两侧滑开。按门格左右/上下邻居是否墙体判定开合轴向（左右是墙 →
   * 沿 x 对开 = rotation 0；上下是墙 → rotation 1）；两个轴向看不出唯一答案
   * 时（都不是墙/都是墙）退回关卡声明的朝向。
   */
  private doorRotation(mapId: string, position: Vec2, declared: number): number {
    return doorRotationFor(
      this.level.maps.find((m) => m.id === mapId)?.tiles,
      position,
      declared,
    );
  }

  /** 各钥匙的配对形状与配色：按关卡中钥匙的声明顺序从形状表/配色表取。 */
  private keyStyles(): Map<string, { shape: KeyShape; color: number }> {
    return keyStylesFor(this.level);
  }

  /** 传送门视觉数据：一对一种颜色，两端各画一条面标记。 */
  private portalSpec() {
    return portalSpecFor(this.level);
  }

  /** 机关的开合/激活状态 + 实体可见性（被切/被吃掉的隐藏，状态恢复时重新可见）。 */
  private applyDeviceState(state: GameState, snap = false): void {
    const sources = activeSignalSources(state);
    const statics = [...state.rules.staticEntities.values()];
    // parabox 内图边缘警戒线：开口但出不去的边（随父箱位置/被切动态变化）
    const sealed = new Map<string, Set<Direction>>();
    for (const map of this.level.maps) {
      const sides = sealedEdges(state, map.id);
      if (sides && sides.length > 0) sealed.set(map.id, new Set(sides));
    }
    this.stage.world.updateDevices(
      {
        doorsOpen: openDoors(state),
        platesActive: new Set(statics.filter((e) => e.type === "plate" && sources.has(e.id)).map((e) => e.id)),
        switchesActive: new Set(statics.filter((e) => e.type === "switch" && state.switchActive(e.id)).map((e) => e.id)),
        lampsLit: litLamps(state),
        keyholesActive: new Set(
          statics.filter((e) => e.type === "keyhole" && state.keyholeActive(e.id)).map((e) => e.id),
        ),
        sourcesActive: sources,
        sealedEdges: sealed,
      },
      snap,
    );
    for (const object of this.level.objects) {
      if (
        object.type !== "player" &&
        object.type !== "box" &&
        object.type !== "key" &&
        object.type !== "parabox" &&
        object.type !== "clone"
      )
        continue;
      const entity = state.entities.get(object.id);
      // 被切/被吃掉的隐藏；无槽地图的实体照常渲染进本图录制纹理（观测窗里可见）
      this.stage.world.setEntityVisible(
        object.id,
        entity !== undefined && !state.isKeyLatched(object.id),
      );
    }
  }

  /** 对比相邻两帧状态，消失的实体播放切割裂解（连锁切割按顺序错拍）。 */
  private playCuts(before: GameState, after: GameState): void {
    let order = 0;
    let mapCut = false;
    for (const mapId of after.cutMaps) {
      if (before.cutMaps.has(mapId)) continue;
      mapCut = true;
      // 被切图当前是缩略卡：卡面也播切割（主图被切仍由实体切割表达）。
      // 切位优先取卡片当前（补间中的）屏幕矩形，取不到才退回上次布局的目标位
      const current = this.stage.world.thumbnailCardRect(mapId);
      const target = current ? undefined : this.thumbCardRects.get(mapId);
      const rect = current ?? (target ? this.toViewportRect(target) : undefined);
      if (rect) {
        this.stage.world.playThumbnailCut(mapId, rect, this.tints.get(mapId));
      }
    }
    if (mapCut) audio.play("mapCut", { cooldown: 0.2 });
    for (const id of before.entities.keys()) {
      if (after.entities.has(id)) continue;
      const entity = before.entities.get(id);
      if (!(mapCut && entity && after.isMapCut(entity.mapId))) {
        if (entity?.type === "player") audio.play("characterCut", { cooldown: 0.1 });
        else audio.play("cut", { cooldown: 0.05 });
      }
      this.stage.world.playCut(id, order++ * 0.06);
    }
  }

  /** 传送（传送门/容器进出）：两帧间位置跳变超过一格或跨图的实体播钻入/钻出动画。
   *  普通移动/传送带每帧至多走一格，跳变只会来自传送。
   *  跨图转移（parabox 进出）锚定到观测窗内与内图坐标对应的映射点、移动与缩放
   *  同时进行：进入时原体移动到窗内落点的映射处缩没，离开时分身从窗内原位置的
   *  映射处长出走到落点；单角色图另有钻箱变焦（docs 7.3）。 */
  private playTransfers(before: GameState, after: GameState): void {
    for (const entity of after.entities.values()) {
      const prev = before.entities.get(entity.id);
      if (!prev) continue;
      if (prev.mapId !== entity.mapId) {
        if (entity.mapId.startsWith("oracle:")) {
          if (entity.mapId.endsWith(":epsilon")) {
            audio.play("oracleEpsilon", { cooldown: 0.2 });
            if (entity.type === "player") recordOracleVisit("epsilon");
          } else if (entity.mapId.endsWith(":infinity")) {
            audio.play("oracleInfinity", { cooldown: 0.2 });
            if (entity.type === "player") recordOracleVisit("infinity");
          }
        }
        const box = this.transferBox(prev.mapId, entity.mapId, prev.position);
        if (box) this.gateTransfer();
        const entry = box !== undefined && box.mapId === prev.mapId;
        // 进无穷大（shrink）：角色走出边界原地缩没，不锚定箱格
        const shrink =
          entity.mapId.startsWith("oracle:") && entity.mapId.endsWith(":infinity");
        this.stage.world.playTransfer(
          entity.id,
          { position: prev.position, mapId: prev.mapId },
          { position: entity.position, mapId: entity.mapId },
          box && !shrink
            ? entry
              ? {
                  mesh: {
                    position: this.windowPoint(box.position, entity.mapId, entity.position, box.orientation),
                    mapId: prev.mapId,
                  },
                }
              : {
                  ghost: {
                    position: this.windowPoint(box.position, prev.mapId, prev.position, box.orientation),
                    mapId: entity.mapId,
                  },
                }
            : undefined,
          // 角色不从同族克隆箱复制出现：只有实际进入/退出的那个箱格播动画。
          // 箱子仍在同族箱格上回声（同一箱子共享目标空间）。
          box && !shrink && entity.type !== "player"
            ? this.echoBoxes(box, entry ? prev.mapId : entity.mapId).map((echo) => ({
                position: entry
                  ? this.windowPoint(echo.position, entity.mapId, entity.position, echo.orientation)
                  : this.windowPoint(echo.position, prev.mapId, prev.position, echo.orientation),
                mapId: echo.mapId,
              }))
            : undefined,
          transferOrientationsFor(prev.orientation, entity.orientation),
        );
        // 单角色图的钻箱变焦（updateTiling 已登记）：进入从观测窗放大铺满槽，离开缩回
        if (this.dive && this.dive.source === prev.mapId && this.dive.target === entity.mapId) {
          audio.play("diveZoom", { cooldown: 0.2 });
          this.stage.world.playDive({
            key: this.dive.key,
            boxMap: this.dive.boxMap,
            box: this.dive.box,
            overlayMap:
              this.dive.kind === "normal" && this.dive.direction === "in"
                ? this.dive.target
                : this.dive.source,
            direction: this.dive.direction,
            kind: this.dive.kind,
            // 录制相机随变焦推近/拉回（悖论与所在空间一起缩放）；多角色图的
            // 进无穷小不占用整图镜头——改用叠加层爆散（shrink 本就无需镜头）
            zoom: this.dive.kind === "normal" || (this.dive.kind === "magnify" && this.dive.hold),
            exit: this.dive.exit,
            orientation: this.dive.orientation,
            duration: (this.dive.kind === "normal" ? DIVE_MS : ORACLE_DIVE_MS) / 1000,
          });
        }
        continue;
      }
      const jump = Math.max(
        Math.abs(entity.position.x - prev.position.x),
        Math.abs(entity.position.y - prev.position.y),
      );
      if (jump >= 2) {
        audio.play("portal", { cooldown: 0.08 });
        // 同图跳变（自指 parabox/克隆、同图传送门）也要挡住排队操作：
        // 动画期间新的状态同步会被动画结束时的落位覆盖，角色视觉停在
        // 上一跳的目标格（4-8 连按 K 与克隆体重叠即由此而来）
        this.gateTransfer();
        this.stage.world.playTransfer(
          entity.id,
          { position: prev.position, mapId: prev.mapId },
          { position: entity.position, mapId: entity.mapId },
          undefined,
          undefined,
          transferOrientationsFor(prev.orientation, entity.orientation),
        );
      }
    }
  }

  /** 传送动画时长计数（跨图转移与同图跳变共用）：与 world.hasActiveTransfers() 共同
   *  组成 crossing 阻断信号；阻断期内的输入在入队侧直接丢弃，不进动作队列。 */
  private gateTransfer(): void {
    this.crossingTransfer++;
    this.later(() => {
      this.crossingTransfer--;
      this.flushQueue();
    }, TRANSFER_DURATION * 1000);
  }

  /** 跨图转移涉及的容器箱：两图之一中的 parabox/克隆，其 target 指向另一图
   *  （自指箱的目标即本图，跨图对端是运行时 Oracle map）。
   *  离开时容器恒为源图的父箱（真 parabox），优先返回；进入时本体与克隆同图
   *  都链接两图，优先取与实体原位置（near）相邻的那个（被推的正是相邻的箱）。 */
  private transferBox(fromMap: string, toMap: string, near?: Vec2): Entity | undefined {
    return transferBoxFor(this.state, fromMap, toMap, near);
  }

  /** 与本体/克隆同族（同一父箱组）且同图的其余箱格：交互动画在这些箱格上
   *  同步复制呈现（本体/克隆是同一个箱子；纯视觉，动画结束后各按本体逻辑）。 */
  private echoBoxes(
    box: Entity,
    mapId: string,
  ): { position: Vec2; mapId: string; orientation: Orientation }[] {
    return echoBoxesFor(this.state, box, mapId);
  }

  /** 内图坐标映射到观测窗内的点：观测窗把目标图录制纹理按轴向拉伸贴到
   *  边长 PARABOX_WINDOW 的正方形窗，旋转/镜像容器再按容器逆朝向映射。 */
  private windowPoint(
    boxPos: Vec2,
    innerMapId: string,
    innerPos: Vec2,
    orientation?: Orientation,
  ): Vec2 {
    return windowPointFor(this.mapCells(innerMapId), boxPos, innerPos, orientation);
  }

  /** 地图尺寸（格数；含运行时生成的 Oracle map）。 */
  private mapCells(mapId: string): { w: number; h: number } {
    const tiles = this.state.rules.maps.get(mapId)?.tiles ?? [""];
    return { w: tiles[0]?.length ?? 1, h: tiles.length };
  }

  /** 地图配色（运行时生成的 Oracle map 首次出现时按序分配）。 */
  private tintOf(mapId: string): number {
    let tint = this.tints.get(mapId);
    if (tint === undefined) {
      tint = MAP_TINTS[this.tints.size % MAP_TINTS.length];
      this.tints.set(mapId, tint);
    }
    return tint;
  }

  /** 地图的布局次序（声明顺序；运行时 Oracle map 按首次出现追加，逐图稳定）。 */
  private orderOf(mapId: string): number {
    let order = this.mapOrder.get(mapId);
    if (order === undefined) {
      order = this.mapOrder.size;
      this.mapOrder.set(mapId, order);
    }
    return order;
  }

  /**
   * 多视角平铺驱动（docs/multiview-parabox.md 第五、七章）：
   * 成员 = 有角色的图 ∪ {焦点图}；焦点 = 最后有角色跨图移动的目标图
   * （焦点图被腾空且另有有角色的图时才让位）。槽按 slotKey 调和：
   * 来源图腾空的跨图移动沿用其 slotKey（同一槽换图 = 钻箱变焦），
   * 否则开新槽（从最近的屏幕边缘滑入）。
   * animate（移动播放帧）时检测单角色图经 parabox 跨图：登记钻箱变焦——
   * 进入（in）时槽留在箱所在图直到变焦结束（观测窗放大成为地图），
   * 离开（out）时槽立即按正常逻辑换图（叠加层缩回观测窗）。
   */
  private updateTiling(state: GameState, previous?: GameState, animate = false): void {
    // 终末之诗期间镜头与取景完全由 EndPoem 直渲驱动，禁止任何残留计时器/回调把平铺重新打开
    if (this.poem) return;
    // 主/缩略交接：先按 previous 的焦点/状态记下旧划分，再在焦点更新后算新划分
    const oldFocus = this.focusMap;
    const oldMainSet = new Set(
      previous ? mainMaps(previous, oldFocus, state.rules) : [],
    );
    const oldThumbSet = previous
      ? thumbMaps(
          displayMaps(state.rules, previous),
          [...oldMainSet],
          this.mapOrder,
        )
      : [];
    const withPlayers = new Set<string>();
    for (const entity of state.entities.values()) {
      if (entity.type === "player") withPlayers.add(entity.mapId);
    }
    let crossed = false;
    if (previous) {
      for (const entity of state.entities.values()) {
        if (entity.type !== "player") continue;
        const before = previous.entities.get(entity.id);
        if (!before || before.mapId === entity.mapId) continue;
        this.focusMap = entity.mapId;
        crossed = true;
        // 单角色图经 parabox 跨图：登记钻箱变焦（移动与缩放同时进行，docs 7.3）
        if (animate && !this.dive) {
          const box = this.transferBox(before.mapId, entity.mapId, before.position);
          const sourceCount = [...previous.entities.values()].filter(
            (e) => e.type === "player" && e.mapId === before.mapId,
          ).length;
          // 神谕空间（运行时 Oracle map，docs 7.8）：进无穷小=原地图加速放大
          // （magnify），进无穷大=原地图加速缩小（shrink）；多角色图同样呈现
          const oracle = entity.mapId.startsWith("oracle:") ? entity.mapId.split(":")[2] : undefined;
          const kind: DiveKind =
            oracle === "epsilon" ? "magnify" : oracle === "infinity" ? "shrink" : "normal";
          // 目标图已在顶部缩略条（有卡可承接）：走主/缩略卡位交接（从卡
          // 展开），不让钻箱变焦在结束时用同一槽直接换图——那会跳过展开
          // 动画，也会吞掉主区的其他地图。钻箱变焦只用于条上没有卡的入口
          // （如空 Oracle）。
          const targetCard = oldThumbSet.includes(entity.mapId);
          // 目标图已在可视（有槽）：角色直接进，不做钻箱变焦
          if (
            box &&
            !targetCard &&
            (sourceCount === 1 || kind !== "normal") &&
            !this.slotOf.has(entity.mapId)
          ) {
            const direction = box.mapId === before.mapId ? "in" : "out";
            // 单角色图的进入/放大：变焦期间槽留在来源图直到变焦完成
            const hold = sourceCount === 1 && (direction === "in" || kind === "magnify");
            // 变焦叠加层锚定箱所在图的槽（观测窗在其中）；in 时来源图即箱图，
            // out 时来源图被腾空离席，箱图（目标图）的槽承接缩回动画
            const key = this.slotOf.get(box.mapId) ?? `slot:${box.mapId}`;
            this.dive = {
              key,
              source: before.mapId,
              target: entity.mapId,
              boxMap: box.mapId,
              box: { ...box.position },
              direction,
              kind,
              hold,
              exit: kind === "shrink" ? { ...before.position } : undefined,
              orientation: box.orientation,
            };
            if (hold) {
              // 变焦期间槽留在来源图；结束时目标图承接同一槽（同一槽换图）
              this.slotOf.set(entity.mapId, key);
            }
            // 进出闸门：变焦动画在播期间阻塞一切操作流入后端（endDive 开闸）
            this.crossingDive = true;
            this.later(() => this.endDive(), kind === "normal" ? DIVE_MS : ORACLE_DIVE_MS);
          }
        }
      }
    }
    // 钻箱变焦（进入/放大）进行中（含本帧刚登记）：槽留在箱所在图直到变焦结束
    // （观测窗放大成为地图/原地图加速放大），变焦叠加层由渲染层呈现
    if (this.dive?.hold) {
      // 目标图地形（Oracle map 可能首次出现）：变焦叠加层需要它的录制
      if (!this.stage.world.mapView(this.dive.target)) {
        const map = state.rules.maps.get(this.dive.target);
        if (map) {
          this.stage.world.addTerrain(
            this.dive.target,
            makeTerrain(map.tiles, "W", this.tintOf(this.dive.target)),
            this.tintOf(this.dive.target),
          );
        }
      }
      this.stage.world.setViewportRequests([
        {
          slotKey: this.dive.key,
          mapId: this.dive.source,
          cells: this.mapCells(this.dive.source),
          order: this.orderOf(this.dive.source),
        },
      ]);
      return;
    }
    if (!crossed && !withPlayers.has(this.focusMap) && withPlayers.size > 0) {
      this.focusMap = [...withPlayers][0];
    }
    const membership = new Set([...withPlayers, this.focusMap]);
    // 先让 HUD/条槽位切到新集合（条从无到有时也先有可测槽位），再算卡片
    // 目标；顶栏 FLIP 与主区顶部带由 refreshViewLayout 一并更新。
    this.refreshViewLayout();
    const newDisplay = displayMaps(state.rules, state);
    const newMainSet = new Set(mainMaps(state, this.focusMap, state.rules));
    const newThumbSet = thumbMaps(newDisplay, [...newMainSet], this.mapOrder);
    const promoted = oldThumbSet.filter((mapId) => newMainSet.has(mapId));
    const demoted = [...oldMainSet].filter(
      (mapId) => newThumbSet.includes(mapId) && newDisplay.includes(mapId),
    );
    const oldCards = new Map(this.thumbCardRects);
    if (promoted.length > 0) {
      // 缓存缺失时用旧缩略集合补算旧卡位
      for (const card of this.thumbnailCards(oldThumbSet)) {
        if (!oldCards.has(card.mapId)) oldCards.set(card.mapId, card.rect);
      }
    }
    const newCards = new Map(
      this.thumbnailCards(newThumbSet).map((card) => [card.mapId, card.rect]),
    );
    const enterRects = new Map<string, ViewportRect>();
    for (const mapId of promoted) {
      // 优先取卡片当前（补间中的）屏幕矩形：横/竖重排或缩放进行中时，
      // 主槽从观众实际看到的位置起跳；尚无卡片时才退回上次布局的目标位
      const current = this.stage.world.thumbnailCardRect(mapId);
      const card = oldCards.get(mapId);
      const rect = current ?? (card ? this.toViewportRect(card) : undefined);
      if (rect) enterRects.set(mapId, rect);
    }
    const exitByMap = new Map<string, ViewportRect>();
    for (const mapId of demoted) {
      const card = newCards.get(mapId);
      if (card) exitByMap.set(mapId, this.toViewportRect(card));
    }

    // 运行时 Oracle map 首次进入成员：补建地形（排到世界条带末尾）
    for (const mapId of membership) {
      if (this.stage.world.mapView(mapId)) continue;
      const map = state.rules.maps.get(mapId);
      if (map) this.stage.world.addTerrain(mapId, makeTerrain(map.tiles, "W", this.tintOf(mapId)), this.tintOf(mapId));
    }

    // 槽分配：存续图沿用 slotKey；新图优先承接来源图（已腾空离席）的槽
    const requests: ViewportRequest[] = [];
    const taken = new Set<string>();
    for (const mapId of membership) {
      let slotKey = this.slotOf.get(mapId);
      if (!slotKey || taken.has(slotKey)) {
        slotKey = undefined;
        // 从缩略卡升级的图优先走自己的卡位展开，不承接来源图的槽——
        // 让来源图能收向自己的缩略卡，两个方向都有连续动画。
        if (previous && !enterRects.has(mapId)) {
          for (const entity of state.entities.values()) {
            if (entity.type !== "player" || entity.mapId !== mapId) continue;
            const before = previous.entities.get(entity.id);
            if (!before || before.mapId === entity.mapId) continue;
            const sourceSlot = this.slotOf.get(before.mapId);
            if (sourceSlot && !membership.has(before.mapId) && !taken.has(sourceSlot)) {
              slotKey = sourceSlot;
              break;
            }
          }
        }
        slotKey ??= this.freeSlotKey(`slot:${mapId}`, taken);
        this.slotOf.set(mapId, slotKey);
      }
      taken.add(slotKey);
      requests.push({
        slotKey,
        mapId,
        cells: this.mapCells(mapId),
        order: this.orderOf(mapId),
        enterRect: enterRects.get(mapId),
      });
    }
    // 降级图的旧槽若仍在、且没有被新成员承接，就收向它的新缩略卡位；
    // 被承接（同一槽换图）时该槽已不属于它，退回边缘滑出/卡片直接出现。
    const exits = new Map<string, ViewportRect>();
    for (const [mapId, rect] of exitByMap) {
      const key = this.slotOf.get(mapId);
      if (key && !taken.has(key)) exits.set(key, rect);
    }
    // 离席图的槽登记一律回收：键已被承接的滞留登记会把同一 slotKey 留在
    // 两张图名下，下次分配时 fallback `slot:${mapId}` 又与承接键撞名——
    // 同一 slotKey 发出两条请求，布局器调和后只剩一个槽，另一张图凭空消失
    for (const [mapId] of [...this.slotOf]) {
      if (!membership.has(mapId)) this.slotOf.delete(mapId);
    }
    // 布局次序小的排最前：切分树布局上优先落在左/上——次序与游玩历史无关，
    // 同一成员集同一有效区比例下排列方案恒定
    requests.sort((a, b) => a.order - b.order);
    this.stage.world.setViewportRequests(requests, exits.size > 0 ? exits : undefined);
  }

  /** 生成不与本轮在席槽撞名的槽键：同名已被承接/占用时追加序号。
   *  （撞名即同一 slotKey 发出两条请求，布局器只留一个槽——见 updateTiling） */
  private freeSlotKey(base: string, taken: Set<string>): string {
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}#${n}`;
    return key;
  }

  /** 当前已收集的非必须品 id 集合（用于进出关卡前后对比是否获得了新非必须品）。 */
  private collectibleIdSet(): Set<string> {
    return new Set(
      (activeSlot()?.slot.acquiredCollectibles ?? []).filter(isNonRequiredCollectibleId),
    );
  }

  /**
   * 动作队列：阻断性穿梭动画（crossing）直接阻断新动作；真循环锁定（loopLocked）只阻断移动，
   * 撤销/重置（allowLoopLocked=true）立即执行以打断循环；其余仅动量帧播放期间入队（至多 QUEUE_MAX 个，带 TTL）。
   */
  private enqueueOrRun(run: () => void, allowLoopLocked = false): void {
    if (this.crossing) return;
    if (this.loopLocked) {
      if (allowLoopLocked) run();
      return;
    }
    if (!this.playing) {
      run();
      return;
    }
    const now = performance.now();
    this.queue = this.queue.filter((entry) => now - entry.at < QUEUE_TTL);
    if (this.queue.length >= QUEUE_MAX) return;
    this.queue.push({ at: now, run });
  }

  /** 每次最多出队一个动作（同一渲染帧内绝不连跑多个逻辑步，避免多格位移合成斜滑）；
   *  其余未出队的由每渲染帧泵（addFrameListener）在后续帧放行。 */
  private flushQueue(): void {
    if (this.clearShown || this.leaving) {
      this.queue = [];
      return;
    }
    if (this.playing || this.crossing) return;
    const now = performance.now();
    while (this.queue.length > 0) {
      const entry = this.queue.shift()!;
      if (now - entry.at >= QUEUE_TTL) continue; // 滞留超时，出队丢弃
      entry.run();
      return;
    }
  }

  /** 钻箱变焦结束：进入的槽换到目标图（同一槽换图），恢复输入。 */
  private endDive(): void {
    if (!this.dive) return;
    this.dive = null;
    this.crossingDive = false;
    // 页面已离场（转场中）或已进入终末之诗：变焦登记作废——不得驱动共享世界或重开平铺
    // （updateTiling 会把旧关卡的槽位请求重新塞进布局器，干扰进行中的转场或终末之诗直渲镜头）
    if (this.leaving || this.poem) return;
    this.updateTiling(this.state);
    // 动量循环播放链可能仍在进行：锁只释放到它结束
    this.playing = this.chaining;
    this.flushQueue();
  }

  /** 一组条件的内容：左/右图标 HTML、文字说明与逐行达成判定。 */
  private condGroups(): {
    left: string;
    right: string;
    text: string;
    condition: WinCondition;
    met: (state: GameState, turn?: MovementResult) => boolean;
  }[] {
    const stage = this.stage;
    const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
    const entityColor = (id: string) => hex(this.boxColors.get(id) ?? stage.charColor(id));
    const entityType = (id: string) =>
      this.level.objects.find((object) => object.id === id)?.type;
    /** 绑定实体小图形：角色=带眼睛的圆角方块，其余=方块（查静态声明而非
     *  动态状态——被切实体的图标仍要显示） */
    const entityIcon = (id: string, color = entityColor(id)) =>
      icon(entityType(id) === "player" ? playerShape(color) : boxShape(color));
    const mapColor = (mapId: string) => hex(this.tints.get(mapId) ?? 0x7a8199);
    /** 自指嵌套的配色：parabox 目标地图的 tint（嵌套的目标是「它里面的空间」） */
    const selfContainColor = (paraboxId: string) => {
      const parabox = this.level.objects.find(
        (object) => object.id === paraboxId && object.type === "parabox",
      );
      return parabox?.type === "parabox" ? mapColor(parabox.target) : ICON_DIM;
    };
    const groups: {
      left: string;
      right: string;
      text: string;
      condition: WinCondition;
      met?: (state: GameState, turn?: MovementResult) => boolean;
    }[] = [];
    for (const condition of this.level.conditions) {
      switch (condition.type) {
        case "match":
          groups.push({
            left: entityIcon(condition.player),
            right: icon(flagShape(entityColor(condition.player))),
            text: "抵达同色旗帜",
            condition,
          });
          break;
        case "enter-oracle":
          groups.push({
            left: entityIcon(condition.player),
            right: `<span class="cond-oracle">${condition.kind === "infinity" ? "∞" : "ε"}</span>`,
            text: condition.kind === "infinity" ? "进入无穷空间" : "进入无穷小空间",
            condition,
          });
          break;
        case "lamps": {
          // on/off 拆成每灯一组：灯泡图标本色 → 目标态（亮 / 灭）。
          // 灯泡颜色规则与场景一致：单信号随信号色，多信号聚合用统一暖白
          const lampColor = (id: string): string => {
            const lamp = this.level.objects.find((o) => o.id === id && o.type === "lamp");
            const colors =
              lamp?.type === "lamp"
                ? lamp.signals.map((s) => this.signalColors.get(s) ?? SIGNAL_COLORS[0])
                : [];
            return hex(colors.length === 1 ? colors[0] : LAMP_MULTI_COLOR);
          };
          for (const id of condition.on) {
            groups.push({
              left: lampIcon(lampColor(id)),
              right: lampStateIcon(true, lampColor(id)),
              text: "点亮这盏灯",
              condition,
              // 逐行判定：这一行的达成只看这盏灯自己的亮灭（整条件判定是
              // 全部灯齐备，对单行不适用）
              met: (state) => state.entities.has(id) && litLamps(state).has(id),
            });
          }
          for (const id of condition.off) {
            groups.push({
              left: lampIcon(lampColor(id)),
              right: lampStateIcon(false, lampColor(id)),
              text: "熄灭这盏灯",
              condition,
              met: (state) => !state.entities.has(id) || !litLamps(state).has(id),
            });
          }
          break;
        }
        case "map-cut":
          groups.push({
            left: icon(mapShape(mapColor(condition.map))),
            right: crossedIcon(mapShape(ICON_GRAY)),
            text: "让这张地图被切掉",
            condition,
          });
          break;
        case "entity-cut": {
          const shape = entityType(condition.player) === "player" ? playerShape : boxShape;
          groups.push({
            left: entityIcon(condition.player),
            right: crossedIcon(shape(ICON_GRAY)),
            text: entityType(condition.player) === "player" ? "让这个角色被切掉" : "让这个物体被切掉",
            condition,
          });
          break;
        }
        case "self-contain": {
          const color = selfContainColor(condition.player);
          groups.push({ left: twoBoxesIcon(color), right: nestedIcon(color), text: "让空间套住它自己", condition });
          break;
        }
        case "loop":
          groups.push({ left: parallelArrowsIcon(), right: cycleIcon(), text: "制造无限循环", condition });
          break;
      }
    }
    // 默认逐行判定 = 整条件判定（lamps 等拆行的条件已在构建时给出自己的判定）
    return groups.map((group) => ({
      ...group,
      met: group.met ?? ((state: GameState, turn?: MovementResult) => state.isConditionMet(group.condition, turn)),
    }));
  }

  /** 一组条件的 DOM：左图标 → 箭头 → 右图标（达成时箭头上压绿勾，
   *  见文件头部的图标约定）。HUD 与入场弹窗共用。 */
  private buildCondGroup({ left, right }: { left: string; right: string }): HTMLElement {
    const group = document.createElement("span");
    group.className = "cond";
    const leftEl = document.createElement("span");
    leftEl.className = "cond-icon";
    leftEl.innerHTML = left;
    const arrow = document.createElement("span");
    arrow.className = "cond-arrow";
    arrow.textContent = "→";
    const check = document.createElement("span");
    check.className = "cond-check";
    check.textContent = "✓";
    arrow.appendChild(check);
    const rightEl = document.createElement("span");
    rightEl.className = "cond-icon";
    rightEl.innerHTML = right;
    group.append(leftEl, arrow, rightEl);
    return group;
  }

  /** HUD 通关条件图标：重建每组「左图标 → 箭头 → 右图标」。 */
  private renderConds(): void {
    if (!this.condsEl) return;
    this.condsEl.replaceChildren();
    this.condEls = [];
    this.condMet = [];
    this.condsInitialized = false;
    // 条件组内容变了：HUD 设计空间内容宽缓存失效（layout 下次测量）
    this.hudDesignW = null;
    for (const group of this.condGroups()) {
      const el = this.buildCondGroup(group);
      this.condsEl.append(el);
      this.condEls.push({ el, met: group.met });
    }
    this.updateConds();
  }

  /** 按当前状态刷新每组条件的达成态（达成：箭头压绿勾、发光）。 */
  private updateConds(turn?: MovementResult): void {
    let newlyMet = false;
    this.condEls.forEach(({ el, met }, index) => {
      const metNow = met(this.state, turn);
      el.classList.toggle("met", metNow);
      if (this.condsInitialized && metNow && this.condMet[index] === false && !this.state.isSolved(turn)) {
        newlyMet = true;
      }
      this.condMet[index] = metNow;
    });
    this.condMet.length = this.condEls.length;
    if (!this.condsInitialized) this.condsInitialized = true;
    if (newlyMet) audio.play("condition", { cooldown: 0.12 });
  }

  /** 黑场盖满、走位结束之后：多视角平铺在黑场掩护下开张（槽直接落在
   *  最终布局，不做可见滑动——走位全程直渲，角色在黑场上走位可见；
   *  地图亮出时已排在最终位置，无亮出后再重排的跳变）。 */
  onReveal(): void {
    this.updateTiling(this.state);
    this.layout();
    this.ensureHudFadeInStarted();
  }

  /** 亮起后：角色位置同步回舞台（走位终点即出生点），朝向/镜像就位。 */
  onArrive(): void {
    this.stage.syncCharPositions(this.playerPositions());
    this.stage.world.sync(this.state);
    // 平铺成员就位后刷新机关与实体可见性（录制/投影已接管呈现）
    this.applyDeviceState(this.state, true);
    this.syncConveyor(this.state);
    this.ensureHudFadeInStarted();
    this.openIntro();
    if (!this.introEl) this.notifyEntryGuides();
    const next = nextLevel(this.url);
    if (next) prefetchLevel(next, 3);
  }

  /**
   * 进入关卡的通关条件弹窗（文字版查看视图）：按确认键（默认空格）关闭/打开，打开期间左/右与缩略图放大视图循环切换，
   * 退出键只关闭视图不退关；关闭后可点击 HUD 区（不含缩略图区）重新弹出或切到该视图。
   */
  private openIntro(): void {
    if (this.level.conditions.length === 0 || this.introEl) return;
    if (this.introRemoveTimer !== null) {
      window.clearTimeout(this.introRemoveTimer);
      this.introRemoveTimer = null;
    }
    const overlay = document.createElement("div");
    overlay.className = "level-intro";
    const panel = document.createElement("div");
    panel.className = "level-intro-panel";
    const title = document.createElement("div");
    title.className = "level-intro-title";
    title.textContent = this.levelName;
    panel.appendChild(title);
    const conds = document.createElement("div");
    conds.className = "level-intro-conds";
    for (const group of this.condGroups()) {
      const row = document.createElement("div");
      row.className = "level-intro-cond";
      const el = this.buildCondGroup(group);
      el.classList.toggle("met", group.met(this.state));
      const text = document.createElement("span");
      text.className = "level-intro-cond-text";
      text.textContent = group.text;
      row.append(el, text);
      conds.appendChild(row);
    }
    panel.appendChild(conds);
    const hint = document.createElement("div");
    hint.className = "level-intro-hint";
    const km = loadSettings().keymap;
    hint.replaceChildren("按 ", kbd(keyName(km.confirm)), " 关闭 · ", kbd(keyName(km.left)), kbd(keyName(km.right)), " 切换视图");
    panel.appendChild(hint);
    overlay.appendChild(panel);
    this.layer.appendChild(overlay);
    // 放大通关提示时保持 HUD 可见（透明度由统一 hudFade 控制器持有，此处不改写）
    // 淡入：先以透明态挂载，强制重排后放开（transition 从 0 补间）
    void overlay.offsetWidth;
    overlay.classList.add("visible");
    this.introEl = overlay;
    this.introPanel = panel;
    this.introDesign = null;
    // 关卡目标页提示：告诉玩家以后新要素加入时先看这里（全局确认一次）
    guide.notifyLevelGoalGuide(
      () => Boolean(this.active() && this.introEl !== null && !this.leaving && !this.poem),
      () => { if (this.introEl) this.closeIntro(); },
    );
  }

  /** 关闭入场弹窗（淡出后移除；关闭即恢复操作，不等淡出结束）。 */
  private closeIntro(withGuides = true): void {
    const el = this.introEl;
    if (!el) return;
    guide.notifyLevelGoalClosed();
    this.introEl = null;
    this.introPanel = null;
    this.introDesign = null;
    // 弹窗关闭后保持缩略图条可见（HUD 透明度由统一 hudFade 控制器持有）
    this.setThumbnailsHidden(false);
    el.classList.remove("visible");
    el.style.pointerEvents = "none";
    if (this.introRemoveTimer !== null) window.clearTimeout(this.introRemoveTimer);
    this.introRemoveTimer = window.setTimeout(() => {
      this.introRemoveTimer = null;
      el.remove();
    }, 300);
    if (!withGuides) return; // 在同一类查看视图内部切换时不重复触发引导链
    guide.notifyHudReopenGuide(() => this.active() && !this.introEl && !this.clearShown && !this.poem && !this.leaving);
    this.notifyEntryGuides();
  }

  /** 查看视图是否打开：放大文字通关提示（introEl）或缩略图放大视图（thumbOverlayMode 非 none）。 */
  private inspectViewOpen(): boolean {
    return Boolean(this.introEl) || (this.thumbOverlayMode != null && this.thumbOverlayMode !== "none");
  }

  /** 本类查看视图的键列表：["goal"（文字版通关提示）, ...各缩略图 mapId] */
  private inspectViewKeys(): string[] {
    const keys: string[] = [];
    if (this.level.conditions.length > 0) keys.push("goal");
    for (const mapId of this.thumbs) if (!keys.includes(mapId)) keys.push(mapId);
    return keys;
  }

  /** 打开查看类中指定视图（goal = 通关条件文字视图；其余为对应地图缩略图放大视图）。 */
  private openInspectView(key: string): void {
    if (key === "goal") {
      if (this.level.conditions.length === 0) return;
      if (this.thumbOverlayMode !== "none") this.closeThumbOverlay();
      if (!this.introEl) this.openIntro();
      return;
    }
    if (!this.thumbs.includes(key)) return;
    if (this.introEl) this.closeIntro(false);
    if (this.thumbnailsHidden) this.setThumbnailsHidden(false);
    this.openThumbOverlay(key, "pin");
  }

  /** 在游戏中按确认打开默认查看视图（优先文字版通关提示，无通关条件则首张三视图/缩略图）。 */
  private openDefaultInspectView(): void {
    const keys = this.inspectViewKeys();
    if (keys.length > 0) this.openInspectView(keys[0]);
  }

  /** 查看视图打开时按左/右在该类各视图间循环切换。 */
  private cycleInspectView(delta: number): void {
    const keys = this.inspectViewKeys();
    if (keys.length <= 1) return;
    const cur = this.introEl ? "goal" : (this.thumbOverlayMap ?? "");
    const idx = keys.indexOf(cur);
    const next = keys[(idx < 0 ? 0 : idx + delta + keys.length) % keys.length];
    this.openInspectView(next);
  }

  private closeAllInspectViews(withGuides = true): void {
    if (this.thumbOverlayMode !== "none") this.closeThumbOverlay();
    if (this.introEl) this.closeIntro(withGuides);
  }

  /** 点击 HUD 区（排除缩略图条槽与缩略卡命中点）重新弹出通关目标弹窗。 */
  private onHudClickForIntro(event: MouseEvent): void {
    if (!this.manager.isActive(this) || this.introEl || this.leaving || this.poem || this.clearShown) return;
    if (collectibleFlow.isOpen() || this.thumbOverlayMode === "hold") return;
    if (document.getElementById("overlay")?.classList.contains("show")) return;
    const target = event.target;
    if (target instanceof Element && target.closest(".level-strip")) return;
    if (this.stage.world.thumbnailCardAt(event.clientX, event.clientY)) return;
    event.preventDefault();
    this.openInspectView("goal");
  }

  /** 关卡画面引导链：先整体介绍关卡画面（level-overview），原地接续移动、撤销、重置教学。 */
  private notifyEntryGuides(): void {
    const km = loadSettings().keymap;
    const moveKeys = [km.up, km.left, km.down, km.right].map((k) => k.toLowerCase());
    const canShow = () => this.active() && !this.introEl && !this.clearShown && !this.poem && !this.leaving;
    guide.notifyLevelOverviewGuide(canShow);
    guide.notifyMoveGuide(canShow, () => this.moveGuideTargetRect(), moveKeys);
  }

  /** 所有玩家所在格（图内 ±0.5 角点投影成屏幕矩形）的屏幕并集，作移动引导镂空。 */
  private moveGuideTargetRect(): { x: number; y: number; width: number; height: number } | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const e of this.state.entities.values()) {
      if (e.type !== "player") continue;
      const a = this.stage.world.cellToScreen(
        { x: e.position.x - 0.5, y: e.position.y - 0.5 },
        e.mapId,
      );
      const b = this.stage.world.cellToScreen(
        { x: e.position.x + 0.5, y: e.position.y + 0.5 },
        e.mapId,
      );
      minX = Math.min(minX, a.x);
      minY = Math.min(minY, a.y);
      maxX = Math.max(maxX, b.x);
      maxY = Math.max(maxY, b.y);
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, width: Math.max(maxX - minX, 10), height: Math.max(maxY - minY, 10) };
  }

  onDepart(): void {
    guide.dismissForSceneChange();
    if (this.introEl) {
      // 通关提示面板随关卡层一起淡出后移除，不瞬时消失
      const el = this.introEl;
      el.classList.remove("visible");
      el.style.pointerEvents = "none";
      this.introEl = null;
      this.introPanel = null;
      this.introDesign = null;
      if (this.introRemoveTimer !== null) window.clearTimeout(this.introRemoveTimer);
      this.introRemoveTimer = window.setTimeout(() => {
        this.introRemoveTimer = null;
        el.remove();
      }, 320);
    } else if (this.introRemoveTimer !== null) {
      window.clearTimeout(this.introRemoveTimer);
      this.introRemoveTimer = null;
    }
    this.playToken++;
    this.queue = [];
    this.leaving = true;
    this.poem?.dispose();
    this.poem = null;
    this.solvedLoop = null;
    this.stopLoopPresentation();
    this.loopLocked = false;
    this.clearShown = false;
    audio.setConveyor(false);
    // 退出关卡：HUD 文字与缩略图同时同步淡出（不立即硬切缩略图计划）
    this.startHudFade(0, 320);
    // 平铺保持渲染到黑场盖满（地图排列在转场期间不变）；退回直渲由
    // WorldRenderer.setTerrains 在黑场掩护下完成（docs/multiview-parabox.md 6.6）
    document.getElementById("overlay")!.classList.remove("show");
    // 被切角色的网格只是隐藏（舞台角色常驻），离开时恢复可见，不影响后续场景
    for (const object of this.level.objects) {
      if (object.type === "player") this.stage.world.setEntityVisible(object.id, true);
    }
  }

  private hudFade = 1;
  private hudFadeRafId: number | null = null;
  private hudFadeAnim: { from: number; to: number; startAt: number; durationMs: number } | null = null;

  /** 同时把同一不透明度写到 HUD 文字（DOM）与缩略卡（WebGL composite）上。 */
  private applyHudFade(value: number): void {
    const v = Math.max(0, Math.min(1, value));
    this.hudFade = v;
    this.hud.style.opacity = String(v);
    this.stage.world.setThumbnailFade(v);
  }

  /** 平滑启动 HUD 与缩略图的同步淡入/淡出（smoothstep 曲线，rAF 逐帧驱动）。 */
  /** 只有在缩略卡真正可渲染（平铺已开张）时才启动统一淡入，避免 HUD 先淡入而缩略图在平铺开后满亮突现。 */
  private ensureHudFadeInStarted(): void {
    if (this.poem || this.leaving || this.hudFade > 0 || this.hudFadeAnim) return;
    if (this.thumbs.length > 0 && !this.stage.world.isTiling()) return;
    this.startHudFade(1, 380);
  }

  private startHudFade(to: number, durationMs: number): void {
    this.stopHudFadeLoop();
    this.hudFadeAnim = { from: this.hudFade, to, startAt: performance.now(), durationMs };
    const step = () => {
      const anim = this.hudFadeAnim;
      if (!anim) return;
      const t = anim.durationMs <= 0 ? 1 : Math.min(1, (performance.now() - anim.startAt) / anim.durationMs);
      const eased = t * t * (3 - 2 * t);
      this.applyHudFade(anim.from + (anim.to - anim.from) * eased);
      if (t < 1) {
        this.hudFadeRafId = window.requestAnimationFrame(step);
      } else {
        this.hudFadeRafId = null;
        this.hudFadeAnim = null;
      }
    };
    this.hudFadeRafId = window.requestAnimationFrame(step);
  }

  private stopHudFadeLoop(): void {
    if (this.hudFadeRafId !== null) {
      window.cancelAnimationFrame(this.hudFadeRafId);
      this.hudFadeRafId = null;
    }
    this.hudFadeAnim = null;
  }

  override dispose(): void {
    this.stopHudFadeLoop();
    super.dispose();
  }

  private playerPositions(): Map<string, Vec2> {
    return this.playerPositionsOf(this.state);
  }

  private playerPositionsOf(state: GameState): Map<string, Vec2> {
    // 世界坐标：角色可能在任意地图里（转场走位从实际画面位置出发）
    return new Map(
      [...state.entities.values()]
        .filter((e) => e.type === "player")
        .map((e) => [e.id, this.stage.world.mapToWorld(e.position, e.mapId)]),
    );
  }

  /** 导出当前游戏状态为可回读的关卡 JSON（dev 调试函数使用）。 */
  stateJson(): string {
    return gameStateJson(this.state, this.level);
  }

  private openThumbOverlay(mapId: string, mode: "pin" | "hold"): void {
    const target = this.toViewportRect(
      layoutThumbnailOverlayRect(
        this.stage.world.contentAreaWithInset(this.topInset),
        this.mapCells(mapId),
      ),
    );
    const source = this.stage.world.thumbnailCardRect(mapId) ?? target;
    this.thumbOverlayMode = mode;
    this.thumbOverlayMap = mapId;
    this.stage.world.openThumbnailOverlay(mapId, target, source, this.tints.get(mapId));
    awardAchievement("closer-look");
  }

  private closeThumbOverlay(): void {
    this.thumbOverlayMode = "none";
    this.thumbOverlayMap = null;
    this.stage.world.closeThumbnailOverlay();
  }

  private cancelThumbPress(): void {
    if (!this.thumbPress) return;
    window.clearTimeout(this.thumbPress.timer);
    this.thumbPress = null;
  }

  private thumbPointerInteractive(): boolean {
    return (
      this.manager.isActive(this) &&
      !this.leaving &&
      !this.introEl &&
      !this.poem &&
      !this.thumbnailsHidden &&
      !this.clearShown &&
      !document.getElementById("overlay")!.classList.contains("show")
    );
  }

  private onThumbPointerDown(event: PointerEvent): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!this.thumbPointerInteractive() || this.thumbPress) return;
    const hit = this.stage.world.thumbnailCardAt(event.clientX, event.clientY);
    if (!hit) {
      // 点击弹出态下点画面其它位置也缩回（触屏无键盘时同样能关闭）
      if (this.thumbOverlayMode === "pin") this.closeThumbOverlay();
      return;
    }
    const press = {
      pointerId: event.pointerId,
      mapId: hit,
      startX: event.clientX,
      startY: event.clientY,
      timer: -1,
      longTriggered: false,
    };
    press.timer = window.setTimeout(() => {
      if (this.thumbPress !== press || press.longTriggered) return;
      press.longTriggered = true;
      if (!this.thumbPointerInteractive()) {
        this.cancelThumbPress();
        return;
      }
      this.openThumbOverlay(press.mapId, "hold");
    }, THUMB_LONG_PRESS_MS);
    this.thumbPress = press;
  }

  private onThumbPointerMove(event: PointerEvent): void {
    const press = this.thumbPress;
    if (!press || event.pointerId !== press.pointerId || press.longTriggered) return;
    if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) > THUMB_PRESS_MOVE_EPS) {
      this.cancelThumbPress();
    }
  }

  private onThumbPointerUp(event: PointerEvent): void {
    const press = this.thumbPress;
    if (!press || event.pointerId !== press.pointerId) return;
    const { mapId, longTriggered } = press;
    this.cancelThumbPress();
    if (longTriggered) {
      if (this.thumbOverlayMode === "hold") this.closeThumbOverlay();
      return;
    }
    // 短按松开时手指已离开原卡：不触发点击放大
    if (this.stage.world.thumbnailCardAt(event.clientX, event.clientY) !== mapId) return;
    if (this.thumbOverlayMode === "hold") {
      this.closeThumbOverlay();
    } else if (this.thumbOverlayMode === "pin" && this.thumbOverlayMap === mapId) {
      this.closeThumbOverlay();
    } else {
      this.openThumbOverlay(mapId, "pin");
    }
  }

  private onThumbPointerCancel(event: PointerEvent): void {
    if (this.thumbPress && this.thumbPress.pointerId === event.pointerId) {
      this.cancelThumbPress();
    }
    if (this.thumbOverlayMode === "hold") this.closeThumbOverlay();
  }

  onKey(event: KeyboardEvent): void {
    if (!this.manager.isActive(this)) return;
    if (import.meta.env.DEV && event.key === "F9" && !event.repeat) {
      if (!collectibleFlow.isOpen() && !this.poem) {
        event.preventDefault();
        void import("../../dev/state-space/overlay").then((m) =>
          m.openStateSpaceOverlay({
            initialLevelPath: this.url,
            playerMoves: this.currentMoves.slice(),
          }),
        );
        return;
      }
    }
    if (collectibleFlow.isOpen()) {
      event.preventDefault();
      return;
    }
    // 终末之诗：任意键切换常速/加速，选关键快进到诗尾（消费该键）
    if (this.poem) {
      event.preventDefault();
      if (event.repeat) return;
      const back = loadSettings().keymap.back;
      if (event.key.toLowerCase() === back.toLowerCase()) this.poem.skip();
      else this.poem.toggleSpeed();
      return;
    }
    // 统一查看类视图（放大文字通关提示 + 缩略图放大视图）：确认开关、左右切换视图、退出只关视图不退出关卡，其余键吞掉
    if (this.inspectViewOpen()) {
      event.preventDefault();
      if (event.repeat) return;
      const km = loadSettings().keymap;
      const key = event.key.toLowerCase();
      if (key === km.back.toLowerCase()) {
        this.closeAllInspectViews(true);
        return;
      }
      if (key === km.confirm.toLowerCase()) {
        this.closeAllInspectViews(true);
        return;
      }
      if (key === km.left.toLowerCase() || key === km.right.toLowerCase()) {
        this.cycleInspectView(key === km.left.toLowerCase() ? -1 : 1);
        return;
      }
      return;
    }
    // 通关结算：连续通关（有下一关连跳）时按确认键继续、退出键回选关；返回选关型结算按任意键都返回选关。
    // 浮层延迟出现的窗口期不响应（见 showClear 的 0.5s 延迟）
    if (
      this.clearShown &&
      document.getElementById("overlay")!.classList.contains("show")
    ) {
      event.preventDefault();
      if (this.clearedNext) {
        const km = loadSettings().keymap;
        const key = event.key.toLowerCase();
        if (key === km.confirm.toLowerCase()) this.proceedAfterClear();
        else if (key === km.back.toLowerCase()) this.exit();
        return;
      }
      this.proceedAfterClear();
      return;
    }
    const keymap = loadSettings().keymap;
    const key = event.key.toLowerCase();
    const is = (action: KeyAction): boolean => key === keymap[action].toLowerCase();
    if (is("undo")) {
      event.preventDefault();
      this.enqueueOrRun(() => this.undo(), true);
      return;
    }
    if (is("reset")) {
      event.preventDefault();
      this.enqueueOrRun(() => this.reset(), true);
      return;
    }
    if (is("back")) {
      this.exit();
      return;
    }
    // 未打开查看视图时按「确认」打开文字版通关提示/缩略图放大视图
    if (is("confirm")) {
      event.preventDefault();
      if (event.repeat) return;
      this.openDefaultInspectView();
      return;
    }
    // 真循环未通关或已通关等待结算浮层：不再接受任何移动键，只能撤销/重置/返回
    if (this.loopLocked || this.clearShown) return;
    // 移动只认键位定义中的绑定键（方向键要生效需在键位设置里绑定）
    let direction: Direction | undefined;
    for (const action of Object.keys(ACTION_TO_DIRECTION) as KeyAction[]) {
      if (is(action)) {
        direction = ACTION_TO_DIRECTION[action];
        break;
      }
    }
    if (direction === undefined) return;
    event.preventDefault();
    this.enqueueOrRun(() => this.move(direction!));
  }

  private move(direction: Direction): void {
    // 中间状态播放中不能介入（动量循环的每帧都是合法中间状态，必须呈现完）；
    // parabox/传送穿梭阻断期同样不得介入（入队侧已直接丢弃，这里兜底）；
    // 真循环未通关或已通关/离场时锁定移动（与 TUI 一致）
    if (this.playing || this.crossing || this.loopLocked || this.clearShown || this.leaving) return;
    this.stopLoopPresentation();
    this.solvedLoop = null;
    const previous = this.state;
    const result = previous.applyMovement(direction);
    const { states, loopFrom, conflicts } = result;
    if (states.length === 0) {
      // 一步都没动（含被装置顶住的原地循环）：主动操作也要有挤压反馈
      const blockedEarned = this.achTracker.onBlocked();
      if (blockedEarned.length > 0) awardAchievements(blockedEarned);
      audio.play("blocked", { cooldown: 0.08 });
      this.nudgeUnmoved(previous, previous, direction);
      return;
    }
    this.history.push(previous);
    const curMoves = (this.currentMoves ??= []);
    (this.moveSnapshots ??= []).push(curMoves.slice());
    curMoves.push(direction);
    this.steps++;
    const moveEarned = this.achTracker.onMove(direction, previous, states, this.history.length);
    if (moveEarned.length > 0) awardAchievements(moveEarned);
    // 单帧自环（loopFrom === states.length - 1）是装置把物体顶住，不是真正的
    // 无限循环：只保留被挡反馈，不提示撤销
    const realLoop = loopFrom !== undefined && loopFrom < states.length - 1;
    if (realLoop && loopFrom !== undefined) {
      // 在动画播放前先判断胜负：TUI 同款，循环内所有帧都满足条件才算胜
      if (this.loopSolved(states, loopFrom, result)) {
        this.solvedLoop = { states, loopFrom };
        this.showClear();
      } else {
        this.announceLoop();
      }
    }
    // 挤压/被挡反馈在帧播放前先起，让「角色挤一下」发生在开关点亮/循环开始之前
    this.nudgeUnmoved(previous, states[0], direction);
    this.playStates(states, previous, realLoop, loopFrom, result, conflicts);
    // 完成一次真实移动后触发撤销/重置教学（未确认过的部分才会排入；与移动引导同组原地接续）
    guide.notifyMoveActions(
      () => this.active() && !this.introEl && !this.clearShown && !this.poem && !this.leaving,
      () => this.moveGuideTargetRect(),
    );
  }

  /** 逐帧播放中间状态，最后一帧落定后做反馈与通关判定。 */
  private playStates(
    states: GameState[],
    previous: GameState,
    realLoop: boolean,
    loopFrom: number | undefined,
    turn: MovementResult,
    conflicts: Cell[][],
  ): void {
    const token = ++this.playToken;
    this.playing = true;
    this.chaining = true;
    const runFrame = (index: number): void => {
      if (this.leaving || token !== this.playToken) return;
      const state = states[index];
      const before = index === 0 ? previous : states[index - 1];
      this.state = state;
      // 先更新平铺成员（必要时补建 Oracle 地形、登记钻箱变焦），传送动画与同步都需要视框就位
      this.updateTiling(state, before, true);
      this.playCuts(before, state);
      const frameEarned = this.achTracker.onFrame(before, state);
      if (frameEarned.length > 0) awardAchievements(frameEarned);
      this.playTransfers(before, state);
      if (this.movedPlayersOffConveyor(before, state) > 0) audio.step();
      this.playDeviceSounds(before, state);
      this.syncConveyor(state);
      this.stage.world.sync(state);
      this.stage.syncCharPositions(this.playerPositions());
      this.applyDeviceState(state);
      this.updateConds(index === states.length - 1 ? turn : undefined);
      this.flashConflicts(state, conflicts[index] ?? []);
      if (index < states.length - 1) {
        // 串行链式排帧：当前帧应用后再计 FRAME_MS，卡顿恢复也不会多帧定时器同拍齐发
        this.later(() => runFrame(index + 1), FRAME_MS);
        return;
      }
      const turnEarned = this.achTracker.onTurnEnd(previous, states);
      if (turnEarned.length > 0) awardAchievements(turnEarned);
      // 钻箱变焦期间保持锁定：变焦结束（endDive）才恢复输入
      this.chaining = false;
      this.playing = this.dive !== null;
      this.finishMove(previous, realLoop, turn);
      if (realLoop && loopFrom !== undefined) {
        this.startLoopPresentation(states, loopFrom);
      }
      this.flushQueue();
    };
    this.later(() => runFrame(0), FRAME_MS);
  }

  /** 冲突格红叉：本轮触发落点仲裁的格子上，空格才压红叉。
   *  开着的门按空位处理，其余实体（开关/踏板/目标环/箱子/角色等）占格
   *  时不画叉。 */
  private flashConflicts(state: GameState, cells: Cell[]): void {
    if (cells.length === 0) return;
    const emptyCells = emptyConflictCells(state, cells);
    if (emptyCells.length > 0) {
      this.stage.effects.markConflicts(emptyCells);
      const conflictEarned = this.achTracker.onConflict(emptyCells.length);
      if (conflictEarned.length > 0) awardAchievements(conflictEarned);
    }
  }

  /** 显然无法达成：有未达成的条件，其必需的角色/目标已不存在
   *  （如 match 的角色或旗帜被切掉）。用于提示玩家可以撤销。 */
  private conditionsFeasible(state: GameState): boolean {
    return this.level.conditions.every((condition) => {
      if (state.isConditionMet(condition)) return true;
      switch (condition.type) {
        case "match":
          return state.entities.has(condition.player) && state.entities.has(condition.flag);
        case "enter-oracle":
          return state.entities.has(condition.player);
        default:
          return true;
      }
    });
  }

  /** 真循环胜利判定：循环内每一帧都要满足全部条件（与 TUI/求解器一致）。 */
  private loopSolved(states: GameState[], loopFrom: number, turn: MovementResult): boolean {
    for (let i = loopFrom; i < states.length; i++) {
      if (!states[i].isSolved(turn)) return false;
    }
    return true;
  }

  private finishMove(previous: GameState, realLoop: boolean, turn: MovementResult): void {
    // 真循环的提示与结算已在帧播放前完成（见 move）
    if (realLoop) return;
    const solved = this.state.isSolved(turn);
    if (solved) {
      this.showClear();
      return;
    }
    // 显然无法达成（如目标物被切掉）：可行→不可行的跃变时提示可以撤销
    const undoKey = keyName(loadSettings().keymap.undo);
    if (this.conditionsFeasible(previous) && !this.conditionsFeasible(this.state)) {
      this.manager.toast(`目标无法达成了——可以按 ${undoKey} 撤销`);
    }
  }

  /** 真循环未通关：立即提示并锁定移动；撤销/重置后解锁。 */
  private announceLoop(): void {
    this.loopLocked = true;
    awardAchievement("hamster-wheel");
    const undoKey = keyName(loadSettings().keymap.undo);
    this.manager.toast(`进入无限循环，按 ${undoKey} 撤销`);
  }

  /** 立即结算通关（真循环可早于动画播放）：写进度、压传送带、弹浮层。 */
  private showClear(): void {
    if (this.clearShown) return;
    this.clearShown = true;
    this.loopLocked = false;
    this.queue = [];
    audio.play("solve", { cooldown: 0.5 });
    audio.setConveyorDucked(true);
    // 通关：写入进度并解锁清单中的下一关，结算展示本次尝试的统计。
    // 连跳只限「首次通关（解锁新关）且下一关同章」：重复通关已通关的关、
    // 跨章（或已是最后一关）都返回选关页
    const firstClear = !(activeSlot()?.slot.cleared.includes(this.url) ?? false);
    const next = nextLevel(this.url);
    // 收集与盖印分开：先快照关前已收集集合，再写入通关进度（章节必须品自动收集、非教程特殊卡达成即收集）。
    const slotBefore = activeSlot()?.slot;
    const preCollected = new Set(slotBefore?.acquiredCollectibles ?? []);
    recordLevelCleared(this.url, next);
    // 连跳去向必须在盖印窗之前确定：否则打开盖印窗提前 return 会把本关首次连跳错退成「返回选关」
    this.clearedNext = firstClear && next && sameChapter(this.url, next) ? next : null;
    if (this.clearedNext) prefetchLevel(this.clearedNext, 14);
    if (next && next !== this.clearedNext) prefetchLevel(next, 10);
    try {
      const chapters = levelIndex().chapters;
      const clearedAfter = new Set(activeSlot()?.slot.cleared ?? []);
      const { earned, flawless } = this.achTracker.onClear({
        url: this.url,
        steps: this.steps,
        undos: this.undos,
        chapters,
        clearedAfter,
      });
      if (earned.length > 0) awardAchievements(earned);
      if (flawless) recordFlawlessClear(this.url, chapters);
    } catch {
      /* 成就判定异常不影响通关流程 */
    }
    try {
      const chapters = levelIndex().chapters;
      const slotAfter = activeSlot()?.slot;
      const clearedSet = new Set(slotAfter?.cleared ?? []);
      const achievementsSet = new Set(slotAfter?.achievements ?? []);
      const stampedSet = new Set(slotAfter?.stampedCollectibles ?? []);
      const catalog = collectibleCatalog({
        chapters,
        isChapterUnlocked: () => true,
        cleared: slotAfter?.cleared ?? [],
        names: levelIndex().names,
        stampedIds: [...stampedSet],
        achievements: [...achievementsSet],
      });
      // 1) 新获得的非必须特殊卡：只弹 toast（成就 toast 由 awardAchievements 弹），不弹阅读窗、不弹列表库窗，绝不打断盖印阅读
      const newSpecialIds = new Set(
        (slotAfter?.acquiredCollectibles ?? []).filter(
          (id) => !preCollected.has(id) && id.startsWith("special:") && isNonRequiredCollectibleId(id),
        ),
      );
      catalog
        .filter((it) => newSpecialIds.has(it.id))
        .forEach((item, idx) => {
          window.setTimeout(() => {
            showCollectibleToast(`新收藏已入库 · 《${item.title}》`, "collectible");
          }, 220 + idx * 260);
        });
      // 2) 必须品（本章主线卡全通后可盖、必须特殊卡如 1-4 对应关卡通关后可盖）走盖印窗一张张点过落印；非必须品不弹阅读窗
      const stampIds = selectStampPassIds(
        catalog,
        slotAfter?.acquiredCollectibles ?? [],
        stampedSet,
        (it) => {
          const ch = chapters[it.chapterIndex];
          return {
            chapterMainlineCleared: ch ? isChapterMainlineCleared(ch, clearedSet) : false,
            clearedSet,
            achievementsSet,
          };
        },
      );
      if (stampIds.length > 0) {
        if (collectibleFlow.openStampPass(stampIds, { onDone: () => this.presentClearOverlay() })) return;
      }
    } catch {
      /* 收藏盖章流程异常不影响通关结算 */
    }
    this.presentClearOverlay();
  }

  private presentClearOverlay(): void {
    if (this.leaving || !this.clearShown || this.clearOverlayPresenting) return;
    this.clearOverlayPresenting = true;
    const stats = document.getElementById("overlay-stats");
    if (stats) stats.textContent = `${this.steps} 步 · ${this.undos} 次撤销`;
    const hint = document.getElementById("overlay-hint");
    if (hint) {
      if (this.clearedNext) {
        const km = loadSettings().keymap;
        hint.replaceChildren(
          "点击或按 ",
          kbd(keyName(km.confirm)),
          " 进入下一关 · 按 ",
          kbd(keyName(km.back)),
          " 返回选关",
        );
      } else {
        hint.textContent = "点击或按任意键返回选关";
      }
    }
    this.later(() => {
      if (this.leaving || !this.clearShown) return;
      const overlay = document.getElementById("overlay")!;
      overlay.classList.add("show");
      guide.notifyLevelClearGuide(
        () => this.active() && this.clearShown && !this.leaving && !this.poem && !collectibleFlow.isOpen(),
        () => {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const child of Array.from(overlay.children)) {
            const r = child.getBoundingClientRect();
            if (r.width <= 0) continue;
            minX = Math.min(minX, r.left);
            minY = Math.min(minY, r.top);
            maxX = Math.max(maxX, r.right);
            maxY = Math.max(maxY, r.bottom);
          }
          return Number.isFinite(minX)
            ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
            : null;
        },
      );
    }, 500);
  }

  /** 本帧移动了的、且不在传送带上的角色数（跨图也算移动）。
   *  带上的角色被带面音覆盖，不再叠脚步。 */
  private movedPlayersOffConveyor(before: GameState, after: GameState): number {
    let count = 0;
    for (const entity of after.entities.values()) {
      if (entity.type !== "player") continue;
      const prev = before.entities.get(entity.id);
      if (!prev) continue;
      const moved =
        prev.mapId !== entity.mapId ||
        prev.position.x !== entity.position.x ||
        prev.position.y !== entity.position.y;
      if (moved && !this.isOnConveyor(entity.mapId, entity.position)) count++;
    }
    return count;
  }

  private isOnConveyor(mapId: string, position: Vec2): boolean {
    return this.conveyorCells.has(`${mapId}:${position.x},${position.y}`);
  }

  /** 传送带循环声：带上有任意可移动物体就起循环，离开后淡出并释放；
   *  通关后由 finishMove 压低音量。 */
  private syncConveyor(state: GameState): void {
    if (this.conveyorCells.size === 0) return;
    let occupied = false;
    for (const entity of state.entities.values()) {
      if (entity.type === "conveyor") continue;
      if (this.isOnConveyor(entity.mapId, entity.position)) {
        occupied = true;
        break;
      }
    }
    audio.setConveyor(occupied);
  }

  /** 对比相邻两帧的关联状态，播放门/压力板/开关/钥匙/灯的音效。
   *  静止的推导状态不产生声音；门/板/开关被切掉时不补音。 */
  private playDeviceSounds(before: GameState, after: GameState): void {
    const beforeSources = activeSignalSources(before);
    const afterSources = activeSignalSources(after);
    const beforeDoors = openDoors(before);
    const afterDoors = openDoors(after);
    let opened = false;
    let closed = false;
    for (const id of afterDoors) {
      if (!beforeDoors.has(id) && after.entities.has(id)) opened = true;
    }
    for (const id of beforeDoors) {
      if (!afterDoors.has(id) && after.entities.has(id)) closed = true;
    }
    if (opened) audio.play("doorOpen", { cooldown: 0.08 });
    if (closed) audio.play("doorClose", { cooldown: 0.08 });

    for (const entity of after.rules.staticEntities.values()) {
      if (after.isMapCut(entity.mapId) || !after.entities.has(entity.id)) continue;
      if (entity.type === "plate") {
        const was = beforeSources.has(entity.id);
        const now = afterSources.has(entity.id);
        if (now && !was) {
          audio.play("plateDown", { cooldown: 0.06 });
          this.later(() => audio.play("plateActivate", { cooldown: 0.1 }), 70);
        } else if (was && !now) {
          audio.play("plateUp", { cooldown: 0.06 });
        }
      } else if (entity.type === "switch") {
        if (before.switchActive(entity.id) !== after.switchActive(entity.id)) {
          audio.play("switch", { cooldown: 0.06 });
          const swEarned = this.achTracker.onSwitchToggle(1);
          if (swEarned.length > 0) awardAchievements(swEarned);
        }
      } else if (entity.type === "keyhole") {
        if (!before.keyholeActive(entity.id) && after.keyholeActive(entity.id)) {
          audio.keyInsert();
        }
      }
    }

    const beforeLit = litLamps(before);
    const afterLit = litLamps(after);
    let lit = 0;
    let unlit = 0;
    for (const id of afterLit) if (!beforeLit.has(id)) lit++;
    for (const id of beforeLit) if (!afterLit.has(id)) unlit++;
    if (lit > 0) audio.lampOn(afterLit.size - 1);
    if (unlit > 0) audio.play("lampOff", { cooldown: 0.08 });
  }

  /**
   * 真循环的视觉回放：初段帧播放完后，循环回放环内的帧，直到玩家操作或转场。
   * 只改渲染，不改 this.state——状态仍停在回合终态，撤销/下一输入的语义不变。
   */
  private startLoopPresentation(states: GameState[], loopFrom: number): void {
    const keepInPoem = this.keepLoopInPoem;
    this.stopLoopPresentation();
    this.keepLoopInPoem = keepInPoem;
    const frames = states.slice(loopFrom);
    if (frames.length === 0) return;
    this.loopFrames = frames;
    this.loopIndex = 0;
    this.loopPrev = this.state;
    const tick = () => {
      const frames = this.loopFrames;
      if (!frames || (this.leaving && !this.keepLoopInPoem)) return;
      const frame = frames[this.loopIndex];
      this.loopIndex = (this.loopIndex + 1) % frames.length;
      this.presentLoopFrame(frame);
      this.loopTimer = window.setTimeout(tick, FRAME_MS);
    };
    this.loopTimer = window.setTimeout(tick, FRAME_MS);
  }

  private stopLoopPresentation(): void {
    this.keepLoopInPoem = false;
    this.loopFrames = null;
    this.loopIndex = 0;
    this.loopPrev = null;
    if (this.loopTimer !== null) {
      window.clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
  }

  private presentLoopFrame(state: GameState): void {
    const previous = this.loopPrev;
    this.loopPrev = state;
    if (this.keepLoopInPoem) {
      // 终末之诗期间角色由 EndPoem 接管编排，只续播非角色实体与机关的循环
      this.stage.world.sync(state, { skipPlayers: true });
      this.applyDeviceState(state);
      return;
    }
    // 循环回放里玩家仍然有声（含站在传送带上被带走）；箱子保持静音
    if (previous && this.movedPlayersOffConveyor(previous, state) > 0) audio.step();
    this.stage.world.sync(state);
    this.stage.syncCharPositions(this.playerPositionsOf(state));
    this.applyDeviceState(state);
    this.syncConveyor(state);
  }

  /** 被挡住的玩家朝尝试方向挤一下（对比输入前后的位置）。 */
  private nudgeUnmoved(before: GameState, after: GameState, direction: Direction): void {
    for (const entity of before.entities.values()) {
      if (entity.type !== "player") continue;
      const next = after.entities.get(entity.id);
      // 本轮被切掉的玩家不在新状态里：不挤压（否则空指针会中断收尾流程）
      if (!next) continue;
      if (next.mapId === entity.mapId && sameCell(next.position, entity.position)) {
        this.stage.world.nudge(entity.id, applyOrientation(entity.orientation, direction));
      }
    }
  }

  private undo(): void {
    if (this.crossing || this.dive) return;
    // 打断尚未播完的循环中间帧链（playToken 作废后续帧回调）
    this.playing = false;
    this.chaining = false;
    this.playToken++;
    this.queue = [];
    this.stopLoopPresentation();
    this.solvedLoop = null;
    this.loopLocked = false;
    const wasClearPending =
      this.clearShown && !document.getElementById("overlay")?.classList.contains("show");
    this.clearShown = false;
    this.clearOverlayPresenting = false;
    const previous = this.history.pop();
    if (!previous) return;
    this.currentMoves = this.moveSnapshots?.pop() ?? [];
    resetFlawlessStreak();
    const undoEarned = this.achTracker.onUndo({
      hadClearPending: wasClearPending,
      remainingHistory: this.history.length,
    });
    if (undoEarned.length > 0) awardAchievements(undoEarned);
    audio.play("undo", { cooldown: 0.05 });
    this.undos++;
    const current = this.state;
    this.state = previous;
    this.clearedNext = null;
    document.getElementById("overlay")!.classList.remove("show");
    this.updateTiling(this.state, current);
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    this.applyDeviceState(this.state);
    this.updateConds();
    audio.setConveyorDucked(false);
    this.syncConveyor(this.state);
    guide.notifyMoveActionDone("undo");
  }

  private reset(): void {
    if (this.crossing || this.dive) return;
    this.playing = false;
    this.chaining = false;
    this.playToken++;
    this.queue = [];
    this.stopLoopPresentation();
    this.solvedLoop = null;
    this.loopLocked = false;
    this.clearShown = false;
    this.clearOverlayPresenting = false;
    this.achTracker.onReset();
    resetFlawlessStreak();
    audio.play("reset", { cooldown: 0.1 });
    this.history.push(this.state);
    (this.moveSnapshots ??= []).push((this.currentMoves ??= []).slice());
    this.currentMoves = [];
    const current = this.state;
    this.state = GameState.fromLevel(this.level);
    this.steps = 0;
    this.undos = 0;
    this.clearedNext = null;
    document.getElementById("overlay")!.classList.remove("show");
    this.updateTiling(this.state, current);
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    this.applyDeviceState(this.state);
    this.updateConds();
    audio.setConveyorDucked(false);
    this.syncConveyor(this.state);
    guide.notifyMoveActionDone("reset");
  }

  /** 通关结算后的去向：同章还有下一关则连跳进入（不回选关页）；已是清单
   *  最后一关则进入终末之诗；其余返回选关。 */
  private proceedAfterClear(): void {
    if (this.poem) return;
    if (!this.clearedNext && isFinalLevel(this.url)) {
      this.leaving = true;
      // 末关带真循环（如 10-3 阁楼）：进入终末之诗时保持循环继续运转，
      // 直到原关卡随镜头完全滚出屏幕顶缘再静默收尾
      if (this.loopTimer !== null || this.solvedLoop) {
        this.keepLoopInPoem = true;
        if (this.loopTimer === null && this.solvedLoop) {
          this.startLoopPresentation(this.solvedLoop.states, this.solvedLoop.loopFrom);
        }
      }
      this.beginEndPoem();
      return;
    }
    this.leaving = true;
    this.stopLoopPresentation();
    if (this.clearedNext) void this.manager.startLevel(this.clearedNext);
    else this.exit();
  }

  /**
   * 通关最后一关：进入终末之诗（ui/end-poem.ts）——地图随镜头缓慢上移
   *  离场（不走黑场转场），诗文字幕式滚动，两个角色从两侧入场站边距；
   *  诗结束后由 onDone 走标准转场回选关菜单。
   */
  private beginEndPoem(): void {
    // 钻箱变焦/跨图转移还在播：等它落定再收拢平铺（收拢瞬时切换渲染帧）
    if (this.crossing) {
      this.later(() => this.beginEndPoem(), 120);
      return;
    }
    this.clearShown = false;
    document.getElementById("overlay")!.classList.remove("show");
    this.stopHudFadeLoop();
    this.applyHudFade(0);
    this.setHintsVisible(false);
    // 终末之诗的曲目：第 1 章（p003，暖、克制——结局与开篇同曲，见 audio/music.ts）
    audio.playMusic("p003");
    const poem = new EndPoem(
      this.stage,
      this.layer,
      this.level.maps.map((map) => map.id),
      (info) => {
        if (this.poem !== poem) return;
        this.poem = null;
        if (info?.untouched) awardAchievement("read-every-word");
        // 诗滚到哪里，选关岛就在哪里出现：把角色与镜头平移到选关岛旁（整数格
        // 保持网格对齐），随后的转场走位只剩屏幕内的短程，不再长途回岛
        const levelsScene = this.manager.sceneNamed("levels");
        if (levelsScene) {
          const bounds = levelsScene.bounds();
          const charsRect = this.stage.charactersRect();
          this.stage.shiftChars({
            x: Math.round((bounds.minX + bounds.maxX) / 2 - (charsRect.minX + charsRect.maxX) / 2),
            y: Math.round((bounds.minY + bounds.maxY) / 2 - (charsRect.minY + charsRect.maxY) / 2),
          });
        }
        // 角色已平移到选关岛旁，而关卡地形还留在诗的位置：对直渲隐藏全部
        // 地图（角色保持可见），否则黑场淡入期间会闪回原关卡场景
        this.stage.world.hideAllMaps(this.stage.charIds());
        // 终末之诗后的回选关属于末章通关的被动退出：末章盖印或新收藏入册应自动打开收藏品页
        this.exit();
      },
      () => {
        // 原关卡完全滚出屏幕顶缘（或快进）后停掉后台循环与传送带底噪
        this.stopLoopPresentation();
        audio.setConveyor(false, true);
      },
    );
    this.poem = poem;
    poem.begin();
  }

  /** 退出关卡回选关（主动、通关被动或终末之诗结束）：仅当本次关卡内新获得收藏品才被动弹窗，否则只落回原章。 */
  private exit(): void {
    this.leaving = true;
    this.stopLoopPresentation();
    const levelsScene = this.manager.sceneNamed<LevelSelectPage>("levels");
    if (isExUrl(this.url)) {
      levelsScene?.requestReturnEx(this.url);
      this.manager.goTo("levels");
      return;
    }
    const chapters = levelIndex().chapters;
    const homeIdx = Math.max(
      0,
      chapters.findIndex((ch) =>
        [...ch.levels, ...(ch.challenges ?? [])].some((f) => levelUrl(f) === this.url),
      ),
    );
    const cleared = activeSlot()?.slot.cleared ?? [];
    const nextIdx = homeIdx + 1 < chapters.length && isChapterUnlocked(chapters, homeIdx + 1, cleared)
      ? homeIdx + 1
      : undefined;
    const gainedNew =
      this.initialCollectibleIds !== null &&
      [...this.collectibleIdSet()].some((id) => !this.initialCollectibleIds!.has(id));
    if (gainedNew) {
      levelsScene?.requestPassiveExit(homeIdx, nextIdx);
    } else {
      levelsScene?.requestReturnChapter(homeIdx, nextIdx);
    }
    this.manager.goTo("levels");
  }
}
