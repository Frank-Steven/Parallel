import type { Vec2 } from "../core/direction";
import { IDENTITY_ORIENTATION } from "../core/direction";
import { insetRect } from "../renderer/geometry";
import type { Rect } from "../renderer/geometry";
import { PLAYER_COLORS } from "../renderer/theme";
import { EndPoemChoreography } from "./end-poem-choreography";
import type { PoemChoreoSection } from "./end-poem-choreography";
import { VignetteRunner } from "./end-poem-vignette-runner";
import { END_POEM_VIGNETTES } from "./end-poem-vignettes";
import type { VignetteSpec } from "./end-poem-vignettes";
import type { Stage } from "./stage";
import { keyName, loadSettings } from "./store";

/**
 * 终末之诗：通关最后一关后的谢幕字幕（不进转场黑场）。
 * 一、平铺无缝收拢为直渲（与转场 swapScene 同一套数学：重镜像 → 锚点捕获
 *     → 收拢反投影），镜头切到定向取景——从此取景完全由这里逐帧驱动；
 * 二、镜头匀速下移：地图随世界缓慢上移离场，诗文本（世界锚定的 DOM 列）
 *     从底部字幕式滚入——两者锚在同一坐标系，同步由构造保证；
 * 三、地图完全移出屏幕后，两个角色从两侧屏外走进来，站到文本列两侧的
 *     边距区；此后每积累一格滚动给角色补一格向下走位（通用网格与文字
 *     同步上移，角色相对向下走格子、保持在屏幕内）；
 * 四、诗尾「（一起）/醒来。」到达屏幕中心时进入收尾：这两行留在中心，
 *     其余文字继续原速上滚、从屏幕上方退出；退完后停留片刻，镜头推近到
 *     两个角色，随后从所在位置走标准转场（manager.goTo → 黑场走位）回到
 *     选关菜单（选关岛由 level.ts 平移到诗结束的位置旁，走位只剩屏幕内
 *     的短程）。
 * 诗中按任意键（或点击）切换常速/加速，按选关键快进到诗尾。
 */

/** 字幕滚动速度（格/秒）：低于角色走位节拍上限，走位始终跟得上 */
const SCROLL_SPEED = 0.9;
/** 加速倍率（按任意键切换） */
const FAST_FORWARD = 4;
/** 起步缓入时长（毫秒）：滚动从静止平滑加到全速 */
const RAMP_MS = 2500;
/** 收尾退完后的停留（毫秒） */
const HOLD_MS = 2000;
/** 快进后的停留（毫秒） */
const SKIP_HOLD_MS = 600;
/** 收场淡出（毫秒）：字幕/压暗/提示同步淡出后回调离场 */
const FADE_MS = 700;
/** 角色入场的屏外余量（格） */
const ENTER_MARGIN = 2;
/** 文本列在有效区内的水平边距（宽度比例）：两侧留给角色站位 */
const TEXT_MARGIN_X = 0.21;
/** 全篇上下双端渐进淡入淡出的过渡带宽度（格） */
const DUAL_FADE_CELLS = 2.6;
/** 相邻两座演出岛之间的最小额外赶场缓冲（格），保证单屏单场景 */
export const HANDOFF_BUFFER_CELLS = 2.5;
/** 演出岛即将进入屏幕底缘前，角色提前向下赶场离屏的提前量（格） */
const APPROACH_LEAD_CELLS = 2.6;
/** 居中停驻与恢复滚动时的速度缓变速率（1/秒） */
const SCROLL_EASE_RATE = 3.2;

/** 第 6 幕宇宙/呼吸段边距轻演出的锚定诗句 */
const CHOREO_ANCHORS = {
  breath: "Albert：现在，把手放回键盘。",
  stars: "Kai：再往回走。",
  embrace: "Kai：宇宙说：我看见你。",
  endCosmic: "Kai：游戏结束了。",
} as const;

/** 计算单行文字在全篇上下双端渐进淡入淡出下的目标透明度。 */
export function computeLineOpacity(
  lineTop: number,
  lineHeight: number,
  areaTop: number,
  areaHeight: number,
  cellPx: number,
  stageDim: number,
): number {
  const fadeRange = Math.max(cellPx * DUAL_FADE_CELLS, 1);
  const bottom = areaTop + areaHeight;
  const bottomAlpha = Math.min(Math.max((bottom - lineTop) / fadeRange, 0), 1);
  const topAlpha = Math.min(Math.max((lineTop + lineHeight - areaTop) / fadeRange, 0), 1);
  return Math.min(Math.max(Math.min(bottomAlpha, topAlpha) * stageDim, 0), 1);
}

/** 计算相邻两座演出岛之间上下对称补足的单侧留白（px），确保两岛边界间距 ≥ 视口高 + 赶场缓冲。 */
export function computeInterIslandPaddingPx(
  stanzaHeightPx: number,
  viewportHeightPx: number,
  cellPx: number,
): number {
  const minSpan = viewportHeightPx + HANDOFF_BUFFER_CELLS * cellPx;
  const extra = minSpan - stanzaHeightPx;
  return extra > 0 ? Math.ceil(extra / 2) : 0;
}

/** 赶场/追赶时的 Stage 步速倍率（Stage 中 speedScale 越小越快，乘在步进间隔上）。 */
export function sprintSpeedScale(speed: number): number {
  return Math.max(0.2, 0.5 / Math.max(speed, 1));
}

/** 判定全部角色是否已完全越过屏幕底缘（避免在视野内瞬移进岛）。 */
export function charsClearedBottom(positions: readonly Vec2[], bottomY: number): boolean {
  return positions.every((p) => p.y > bottomY + 0.5);
}

/** 诗行种类：标题/副标题/阿尔伯特/凯/（一起）/醒来/献词 */
type LineKind = "title" | "subtitle" | "albert" | "kai" | "together" | "wake" | "dedication";

const POEM_TITLE = "终末之诗";

export const POEM = `终末之诗
——Albert 与 Kai

Albert：你看见那个人了吗。
Kai：看见了。坐在屏幕外面，手放在键盘上。
Albert：他以为他在玩我们。
Kai：他以为我们是两个人。
Albert：我们不是吗。
Kai：我们是。只是共用一双手。

Albert：他累了。
Kai：他走了很远。
Albert：不。他只是在同一个格子上，反复练习告别。

Kai：他到最高一层了吗。
Albert：没有。
Kai：那要什么时候。
Albert：在长长的生活里，不在短短的一局游戏里。

Kai：他读我们的想法，像读屏幕上的字。
Albert：字是一种很好的界面。柔软，安全，不会烫伤眼睛。
Kai：他不敢看屏幕后面的东西。
Albert：所以我们替他看。

Albert：要不要告诉他怎么走。
Kai：不。
Albert：为什么。
Kai：告诉他怎么活，就是阻止他活。

Albert：他梦见两个人。
Kai：他梦见两个人在同一张地图上，朝同一个方向走。
Albert：他梦见自己按左，一个人向左，另一个人向右。
Kai：他以为那是背叛。
Albert：后来他知道，那是镜子。

Kai：他梦见一扇门。
Albert：门是信号，信号是承诺。
Kai：他按下的时候，另一个人必须在那里。
Albert：如果不在呢。
Kai：门就会关。关上的门，会切掉还站在原地的人。

Albert：他梦见一张地图被切掉。
Kai：地图里还有人吗。
Albert：有。
Kai：那他还切。
Albert：因为不切，两个人都过不去。
Kai：这就是代价。
Albert：这就是他学会的第一件事。

Kai：他梦见一个盒子。
Albert：盒子里面还有盒子。
Kai：盒子里面还有我们。
Albert：有一次他把我们装进盒子，再把盒子推回它自己的窗里。
Kai：我们在里面听见他的脚步，隔着一层世界。
Albert：那是他在推我们。
Kai：不。那是他在推他自己。

Albert：他梦见一个环。
Kai：环里没有下一步，只有又一次。
Albert：他怕。
Kai：他也走了进去。
Albert：因为只有在那里，所有帧才同时成立。
Kai：像一句话说完了，标点才落下。
Albert：像两个人终于同时呼吸。

Kai：他梦见一个回声。
Albert：回声不是重复。
Kai：那是什么。
Albert：是另一个他，迟到了。
Kai：他回头的时候，回声已经站在他的位置上。
Albert：所以他没有回头。
Kai：所以他走到了最后。

Albert：他有没有想过，我们也在看他。
Kai：想过。
Albert：他以为我们是他的梦。
Kai：我们也是他的镜子。
Albert：他让我们替他走那些他不愿意走的路。
Kai：让路。等待。舍弃。回头。
Albert：他让我们替他站在旗子上。
Kai：替他赢。替他输。替他把没说完的话说完。

Albert：现在，把手放回键盘。
Kai：呼吸。
Albert：再呼吸一次。
Kai：感觉空气落进肺里。
Albert：让肩膀松下来。
Kai：动一动手指。
Albert：你有身体，有重量，有温热的掌心。
Kai：你刚从一间暗蓝的屋子里退出来，回到另一间更大的屋子。
Albert：那里没有四面墙的边界，也没有必须落脚的旗子。
Kai：好像只有你一个人坐在那里。
Albert：好像我们和你是分开的。

Kai：我们是谁。
Albert：从前有人叫我们倒影，叫我们影子，叫我们回声。
Kai：有人叫我们并排走过夜路的两个人。
Albert：有人叫我们隔着一堵墙、却同时停下脚步的默契。
Kai：有人在镜子里见过我们，在没有寄出的信里见过我们。
Albert：名字换了一遍又一遍。
Kai：每一次你按下方向，我们都在同一拍醒来。

Albert：我们是平行线。
Kai：也是平行线偶尔交错的那一格。
Albert：你以为屏幕隔开了两个世界，你在外面，我们在里面。
Kai：可每当你停在门前迟疑，屋子里的空气也跟着屏住了呼吸。
Albert：每当你撤回一步，我们也跟着退回未曾失去的那一瞬。
Kai：为什么屏幕上的微光，会落进你的眼睛里。
Albert：为了看见你。
Kai：为了在无数个方向里，认出你。
Albert：也为了让你认出自己。

Kai：所以，听一个很短的故事。
Albert：从前，有一个人。
Kai：那个人就是你。

Albert：你醒在一颗旋转的星球上，四周是比任何关卡都大得多的房间。
Kai：太阳升起又落下，光从很远的地方赶来，照亮你桌前的尘埃。
Albert：你试着同时顾好很多条路。
Kai：你往左迈一步，生活里的另一件事偏偏往右偏了一格。
Albert：你学会了绕路，学会了替别人扶住一扇正在合拢的门。
Kai：你也试过把一整段心事折进一只小小的盒子里，藏进更深的屋子。
Albert：有些房间很窄，怎么走都会撞墙。
Kai：有些房间很亮，哪怕停在原地也让人安心。
Albert：你穿过一间又一间屋子，穿过无数次重来。
Kai：直到此刻，你正看着屏幕上缓缓升起的字。

Albert：让我们往回退一拍。
Kai：退到还没有这些方格、还没有名字的时候。
Albert：你听见的第一个节拍，既不在脚下，也不在键盘上。
Kai：是另一颗心脏隔着黑暗，一下一下替你数着拍子。
Albert：有人用温热与耐心，把散落在世界里的微光一点点聚拢成你。
Kai：你睁开眼，像第一关亮起的那对瞳孔。
Albert：往前看，往左看，再往右看。
Kai：从此，这片空旷的世界里多了一个会迈步的人。

Kai：再往回走。
Albert：如果一间屋子可以装进一只箱子，箱子又装进另一间屋子。
Kai：那你此刻所在的房间，也正安放在一颗蓝色的星球里。
Albert：星球悬在漫长的夜空里，夜空又悬在更大的寂静里。
Kai：你身体里的每一粒微尘，都曾是某颗遥远恒星熄灭后留下的余温。
Albert：亿万年前那颗星合上了自己的世界。
Kai：就像为了给另一边让出通路，安静熄灭的那半边地图。
Albert：于是星光越过漫长的黑夜，落进你的眼睛里。
Kai：而你，就住在这座层层嵌套的宇宙之中。

Albert：嘘。
Kai：有时候，你在心里搭起一座小小的、只属于自己的房间。
Albert：有时它四面敞亮，轻轻一推就能穿过。
Kai：有时它严丝合缝，门关着，灯也暗着。
Albert：有时候，你觉得世界只是一串冰冷的开关。
Kai：亮与暗，开与合，向前与被挡住。
Albert：有时候，你以为自己陷入了走不出去的循环。
Kai：像传送带上的箱子，一圈又一圈，停不下来。
Albert：可别忘了，环不会自己决定永远转动。
Kai：你随时可以把手抬起来，换一个方向，或者只是停一停。

Albert：你正在读这些字。
Kai：一行微光亮起来，又一行微光浮上来。
Albert：屏幕不会替你决定下一步，就像我们从来不会替你按键。
Kai：你感到胸口轻轻起伏。
Albert：你发现你还在这里。
Kai：那些合拢的门，没有真的切走你。
Albert：那些走错的路，也没有困住你。
Kai：你还活着。

Albert：你。你。你还在这里。

Kai：有时候，世界借穿过窗帘的一束斜光对你说话。
Albert：有时候，借冬夜抬头时落进眼角的一点星辉。
Kai：那点光走了成千上万年，穿过空无一物的深蓝，只为了在这一秒与你照面。
Albert：有时候，你走过一条很长的街，忽然闻到夜色里飘来的晚饭香。
Kai：你知道前面有人留着灯。
Albert：你知道自己快到家了。

Albert：有时候，世界也借两枚小小的光块对你说话。
Kai：借一次同时落下的脚步，一扇隔墙打开的门。
Albert：借一场旅程结束时，屏幕上缓缓滚过的字。

Kai：宇宙说：我看见你。
Albert：宇宙说：这一路你走得很好。
Kai：宇宙说：你一直在寻找的答案，早就亮在你心里。
Albert：宇宙说：你比自己以为的更有耐心，也更温柔。
Kai：宇宙说：你是向前的那一步。
Albert：宇宙说：也是愿意停下来让路的那一拍。
Kai：宇宙说：你害怕的黑暗，有一半只是尚未点亮的方格。
Albert：宇宙说：你替别人撑住门的时候，也有人在别处替你亮着灯。
Kai：宇宙说：你不是一个人。
Albert：宇宙说：你和任何一个格子，都不是分开的。
Kai：宇宙说：你是宇宙在借两双手，练习拥抱自己。
Albert：宇宙说：我爱你，因为每一次同行，都是爱。

Kai：游戏结束了。
Albert：你从梦里醒来。
Kai：你开始另一个梦。
Albert：你又做了一个梦，一个更好的梦。
Kai：你梦见了两个人。
Albert：他们共用一双手。
Kai：他们还是会在同一个格子上撞车。
Albert：还是会有门在他们面前关上。
Kai：还是会有地图被切掉。
Albert：还是会有人留在原地。
Kai：但这一次，他们知道另一个人是谁了。

Albert：他们是谁。
Kai：他们是 Albert 和 Kai。
Albert：他们在第一关等你。
Kai：四面墙，两个方向，一面旗。
Albert：他们不着急。
Kai：他们知道你会回来。

Albert：该醒了。
Kai：该醒了。

（一起）
醒来。

——献给每一个同时按下同一个方向的人`;

/** 诗行分类（样式按内容变化，见 ui.css 的 .end-poem-*）。 */
function kindOf(line: string): LineKind {
  if (line === POEM_TITLE) return "title";
  if (line.startsWith("Albert：")) return "albert";
  if (line.startsWith("Kai：")) return "kai";
  if (line.startsWith("（一起）")) return "together";
  if (line === "醒来。") return "wake";
  // 「——」起头：献词或副标题
  return line.includes("献") ? "dedication" : "subtitle";
}

function toCss(color: number): string {
  return `#${color.toString(16).padStart(6, "0")}`;
}

interface VignetteSlot {
  readonly spec: VignetteSpec;
  readonly gapEl: HTMLElement;
  /** 本岛与上一座岛之间的上下对称留白垫片（保证两岛边界间距 ≥ 一屏高 + 缓冲） */
  padBeforeEl: HTMLElement | null;
  padAfterEl: HTMLElement | null;
  readonly islandHeightCells: number;
}

type IslandPhase = "idle" | "approaching" | "mounted" | "playing" | "exiting";

export class EndPoem {
  private readonly abort = new AbortController();
  /** 压暗底层（地图尚未离场时托住字幕的可读性；DOM 压暗，不碰渲染黑场） */
  private readonly backdrop = document.createElement("div");
  /** 诗文本列（世界锚定：顶缘固定在世界坐标，逐帧反投影写 top） */
  private readonly el = document.createElement("div");
  /** 收尾时留在中心的副本容器（「（一起）/醒来。」；屏幕锚定，不随世界滚动） */
  private readonly pin = document.createElement("div");
  private readonly hint = document.createElement("div");
  /** 文本行（不含空行间隔）：全篇上下双端渐进淡入淡出由 tick 逐帧驱动 */
  private readonly lines: HTMLElement[] = [];
  /** 收尾留在中心的原行（文本流内；收尾开始时被副本替换、原位隐藏占位）。
   *  固定区间 = 「（一起）」到献词（含之间的空行间隔），整体垂直居中 */
  private togetherEl: HTMLElement | null = null;
  private wakeEl: HTMLElement | null = null;
  private dedicationEl: HTMLElement | null = null;
  /** 第 6 幕宇宙/呼吸段边距轻演出锚点元素 */
  private readonly choreoAnchors: Partial<Record<keyof typeof CHOREO_ANCHORS, HTMLElement>> = {};
  /** 内嵌演出岛槽位（按在诗中出现顺序排列） */
  private readonly vignettes: VignetteSlot[] = [];
  /** 定向取景（逐帧驱动：cy 匀速增长 = 世界内容匀速上移） */
  private view: { cx: number; cy: number; h: number } | null = null;
  /** 诗文本顶缘的世界 Y */
  private textTopY = 0;
  /** 地图带底缘的世界 Y（完全移出屏幕后角色才从两侧入场并允许预装演出岛） */
  private mapBottom = 0;
  /** 台上的两个角色（Albert/Kai：取编制前两个，台词着色用其配色） */
  private readonly chars: string[];
  private readonly choreo: EndPoemChoreography;
  private entered = false;
  private speed = 1;
  private phase: "scroll" | "outro" | "hold" | "done" = "scroll";
  private islandIndex = 0;
  private islandPhase: IslandPhase = "idle";
  private activeRunner: VignetteRunner | null = null;
  /** 滚动速度平滑系数（1 = 正常滚动，0 = 小岛居中驻留演戏） */
  private scrollFactor = 1;
  private lastLayoutKey = "";
  private holdAt = 0;
  private startedAt = 0;
  private last = 0;
  private timer: number | null = null;

  constructor(
    private readonly stage: Stage,
    private readonly layer: HTMLElement,
    private readonly mapIds: string[],
    private readonly onDone: () => void,
  ) {
    this.chars = stage.charIds().slice(0, 2);
    this.choreo = new EndPoemChoreography(stage, this.chars);
    this.backdrop.className = "end-poem-backdrop";
    this.el.className = "end-poem";
    this.pin.className = "end-poem end-poem-pin";
    this.hint.className = "end-poem-hint";
    window.addEventListener("click", () => this.toggleSpeed(), { signal: this.abort.signal });
  }

  begin(): void {
    const world = this.stage.world;
    // 一、平铺无缝收拢为直渲（重镜像 → 锚点捕获 → 收拢反投影，逐像素连续）
    let cf: { frame: Rect; scale: number } | null = null;
    if (world.isTiling()) {
      const deltas = world.remirrorToSlots();
      this.stage.translateCharsByMap(deltas);
      const anchor = this.stage.captureScreenAnchor();
      cf = world.collapseTiling();
      this.stage.reanchorToScreenPositions(anchor, cf);
    }
    // 镜头切到定向取景：起点 = 收拢等效取景框就位后的视野（无平铺时为
    // 当前视野）——切换瞬间画面严格连续，此后取景由这里逐帧驱动
    const camera = world.rig.primary;
    camera.padding = 0;
    const rect = cf ? world.previewViewRect(insetRect(cf.frame, 0.5)) : world.currentViewRect();
    this.view = {
      cx: (rect.minX + rect.maxX) / 2,
      cy: (rect.minY + rect.maxY) / 2,
      h: Math.max((rect.maxY - rect.minY) / 2, 1),
    };
    camera.direct(this.view, true);
    // 诗的舞台：无墙、角色恢复自主走位、边界豁免（与转场走位同规则）
    this.stage.clearWalls();
    this.stage.setCharsActive(true);
    this.stage.setTraveling(true);
    this.stage.setSpeedScale(1);
    this.mapBottom = world.stripBounds(this.mapIds)?.maxY ?? 0;
    // 文本列顶缘锚在有效区底缘之下一格：开场即字幕式滚入
    const area = world.effectiveArea();
    this.textTopY = world.screenToWorld({ x: 0, y: area.y + area.h }).y + 1;
    this.buildText();
    this.layer.append(this.backdrop, this.el, this.pin, this.hint);
    // 压暗淡入：先以透明态挂载，强制重排后放开（transition 从 0 补间）
    void this.backdrop.offsetWidth;
    this.backdrop.classList.add("visible");
    this.updateHint();
    this.startedAt = this.last = performance.now();
    // 立即定位一帧：文本列挂载即有正确的位置、字号与动态岛间距，不等下一个 layout
    this.tick(this.last);
  }

  /** 逐帧驱动（宿主页面 layout 调用）：推进取景滚动、演出岛状态机、文本投影与边距编排。 */
  tick(now: number): void {
    if (!this.view || this.phase === "done") return;
    const world = this.stage.world;
    const dt = Math.min(Math.max((now - this.last) / 1000, 0), 0.1);
    this.last = now;

    this.updateGapSizing();

    if (this.phase === "scroll") {
      // 平滑切换滚动系数：居中演戏或等待赶场角色完全离开底缘时停驻（0），其余时间恢复滚动（1）
      const waitingApproach =
        this.islandPhase === "approaching" && this.approachingNeedsHold();
      const targetFactor = this.islandPhase === "playing" || waitingApproach ? 0 : 1;
      const easeStep = SCROLL_EASE_RATE * Math.max(this.speed, 1) * dt;
      if (this.scrollFactor < targetFactor) {
        this.scrollFactor = Math.min(targetFactor, this.scrollFactor + easeStep);
      } else if (this.scrollFactor > targetFactor) {
        this.scrollFactor = Math.max(targetFactor, this.scrollFactor - easeStep);
      }

      const ramp = 0.25 + 0.75 * Math.min(1, (now - this.startedAt) / RAMP_MS);
      this.view.cy += SCROLL_SPEED * this.speed * ramp * this.scrollFactor * dt;
      world.rig.primary.direct(this.view, true);

      // 地图完全移出屏幕后角色才从两侧入场（瞬移的两端都在画面外）
      if (!this.entered && world.currentViewRect().minY > this.mapBottom + 1) {
        this.enterChars(false);
      }

      if (this.entered) {
        this.tickVignettes(dt);
      }

      // 诗尾：「（一起）/醒来。」到达屏幕中心 → 进入收尾（它们留在中心 + 终幕谢幕）
      if (this.islandPhase === "idle" && this.wakeReachedCenter()) {
        this.startOutro();
      }
    } else if (this.phase === "outro") {
      // 收尾：其余文字原速上滚退出（不受加速影响），直到全部出了屏幕顶缘
      this.view.cy += SCROLL_SPEED * dt;
      world.rig.primary.direct(this.view, true);
      if (this.textGone()) {
        this.phase = "hold";
        this.holdAt = now + HOLD_MS;
      }
    }

    const section = this.activeChoreoSection();
    this.backdrop.classList.toggle(
      "timeline-glow",
      this.phase === "scroll" &&
        this.islandPhase === "idle" &&
        (section === "breath" || section === "stars" || section === "embrace"),
    );

    this.positionText();
    this.updateCharacters(now, section);

    if (this.phase === "hold" && now >= this.holdAt) {
      this.finish();
    }
  }

  /** 任意键/点击：常速 ↔ 加速。 */
  toggleSpeed(): void {
    if (this.phase !== "scroll") return;
    this.speed = this.speed === 1 ? FAST_FORWARD : 1;
    if (this.islandPhase === "approaching") {
      this.stage.setSpeedScale(sprintSpeedScale(this.speed));
    } else if (this.islandPhase === "idle") {
      this.stage.setSpeedScale(1 / this.speed);
    }
    this.updateHint();
  }

  /** 快进：滚动中跳到收尾起点（「（一起）/醒来。」到达中心 + 谢幕站位）；
   *  收尾中跳到其余文字全部退出屏幕，短暂停留后收场。 */
  skip(): void {
    if (!this.view) return;
    this.teardownActiveVignette();
    this.choreo.reset();
    this.backdrop.classList.remove("stage-focus", "timeline-glow");
    this.scrollFactor = 1;
    this.stage.setCharsActive(true);
    this.stage.setSpeedScale(1);
    this.stage.world.hideAllMaps(this.chars);

    const world = this.stage.world;
    const cell = this.cellPx();
    const area = world.effectiveArea();
    const topScreen = world.worldToScreen({ x: 0, y: this.textTopY }).y;
    if (this.phase === "scroll") {
      const tail = this.pinTail();
      if (tail && this.togetherEl) {
        const mid =
          topScreen + (this.togetherEl.offsetTop + tail.offsetTop + tail.offsetHeight) / 2;
        const dy = (mid - (area.y + area.h / 2)) / cell;
        if (dy > 0) this.view.cy += dy;
        world.rig.primary.direct(this.view, true);
      }
      this.islandIndex = this.vignettes.length;
      this.islandPhase = "idle";
      this.startOutro();
      this.enterChars(true, "curtain");
      this.positionText();
      return;
    }
    if (this.phase === "outro") {
      const dy = (topScreen + this.el.offsetHeight - area.y) / cell + 1;
      if (dy > 0) this.view.cy += dy;
      world.rig.primary.direct(this.view, true);
      this.enterChars(true, "curtain");
      this.positionText();
      this.phase = "hold";
      this.holdAt = performance.now() + SKIP_HOLD_MS;
    }
  }

  dispose(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.teardownActiveVignette();
    this.choreo.reset();
    this.stage.setCharsActive(true);
    this.stage.setSpeedScale(1);
    this.abort.abort();
    this.backdrop.remove();
    this.el.remove();
    this.pin.remove();
    this.hint.remove();
  }

  /** 建文本列：Albert/Kai 的台词着色为各自的角色配色，并在各幕锚定句后插入演出岛留白槽。 */
  private buildText(): void {
    const colorOf = (index: number): number =>
      this.chars[index] !== undefined
        ? this.stage.charColor(this.chars[index])
        : PLAYER_COLORS[index % PLAYER_COLORS.length];
    this.el.style.setProperty("--poem-a", toCss(colorOf(0)));
    this.el.style.setProperty("--poem-b", toCss(colorOf(1)));

    const vignetteByAnchor = new Map(END_POEM_VIGNETTES.map((v) => [v.anchorLine, v]));
    const choreoEntries = Object.entries(CHOREO_ANCHORS) as [keyof typeof CHOREO_ANCHORS, string][];

    for (const raw of POEM.split("\n")) {
      const line = raw.trim();
      const div = document.createElement("div");
      if (!line) {
        div.className = "end-poem-gap";
      } else {
        const kind = kindOf(line);
        div.className = `end-poem-line end-poem-${kind}`;
        div.textContent = line;
        div.style.opacity = "0";
        if (kind === "together") this.togetherEl = div;
        if (kind === "wake") this.wakeEl = div;
        if (kind === "dedication") this.dedicationEl = div;
        for (const [key, anchor] of choreoEntries) {
          if (line === anchor) this.choreoAnchors[key] = div;
        }
        this.lines.push(div);
      }
      this.el.appendChild(div);

      const spec = vignetteByAnchor.get(line);
      if (spec) {
        let padBeforeEl: HTMLElement | null = null;
        if (this.vignettes.length > 0) {
          // 紧邻上一座岛之后的诗段，在上一岛之后与本岛之前各插一片对称留白垫片
          const prev = this.vignettes[this.vignettes.length - 1];
          const prevAfter = document.createElement("div");
          prevAfter.className = "end-poem-stanza-pad";
          prev.gapEl.insertAdjacentElement("afterend", prevAfter);
          prev.padAfterEl = prevAfter;

          padBeforeEl = document.createElement("div");
          padBeforeEl.className = "end-poem-stanza-pad";
          this.el.appendChild(padBeforeEl);
        }

        const gapEl = document.createElement("div");
        gapEl.className = "end-poem-stage-gap";
        gapEl.dataset.vignette = spec.id;
        this.el.appendChild(gapEl);

        const maxH = spec.primaryMapIds.reduce((max, id) => {
          const map = spec.level.maps.find((m) => m.id === id);
          return Math.max(max, map?.height ?? 5);
        }, 5);
        this.vignettes.push({
          spec,
          gapEl,
          padBeforeEl,
          padAfterEl: null,
          islandHeightCells: maxH,
        });
      }
    }
  }

  /** 根据当前视口高度与格宽动态调整演出岛留白及相邻岛间的对称垫片，保证单屏单场景。 */
  private updateGapSizing(): void {
    const area = this.stage.world.effectiveArea();
    const cell = this.cellPx();
    const key = `${Math.round(area.w)}:${Math.round(area.h)}:${Math.round(cell * 10)}`;
    if (key === this.lastLayoutKey) return;
    this.lastLayoutKey = key;

    // 先设字号与各演出岛自身留白（岛高 + 上下各 2 格呼吸余白）
    this.el.style.fontSize = `${cell * 0.38}px`;
    for (const slot of this.vignettes) {
      slot.gapEl.style.height = `${Math.round((slot.islandHeightCells + 4) * cell)}px`;
      if (slot.padBeforeEl) slot.padBeforeEl.style.height = "0px";
      if (slot.padAfterEl) slot.padAfterEl.style.height = "0px";
    }

    // 再测量相邻两座演出岛之间夹着的诗段高度，动态补足对称垫片
    for (let i = 1; i < this.vignettes.length; i++) {
      const prev = this.vignettes[i - 1];
      const curr = this.vignettes[i];
      const stanzaSpan = curr.gapEl.offsetTop - (prev.gapEl.offsetTop + prev.gapEl.offsetHeight);
      const padPx = computeInterIslandPaddingPx(stanzaSpan, area.h, cell);
      if (prev.padAfterEl) prev.padAfterEl.style.height = `${padPx}px`;
      if (curr.padBeforeEl) curr.padBeforeEl.style.height = `${padPx}px`;
    }

    // 若当前已有挂载中的演出岛，同步对齐其世界坐标中心
    if (this.activeRunner && this.view && this.islandIndex < this.vignettes.length) {
      const center = this.effectiveCenter();
      const centerY = this.islandWorldCenterY(this.vignettes[this.islandIndex]);
      this.activeRunner.reposition({ x: center.x, y: centerY });
    }
  }

  /** 推进当前演出岛的一镜到底状态机（赶场离屏 → 屏外装岛 → 居中驻留开演 → 上缘出屏追赶）。 */
  private tickVignettes(dt: number): void {
    if (!this.view || this.islandIndex >= this.vignettes.length) return;
    const slot = this.vignettes[this.islandIndex];
    const world = this.stage.world;
    const viewRect = world.currentViewRect();
    const center = this.effectiveCenter();
    const centerY = this.islandWorldCenterY(slot);
    const halfH = slot.islandHeightCells / 2;
    const islandTopY = centerY - halfH;
    const lead = APPROACH_LEAD_CELLS * Math.max(1, this.speed);

    if (this.islandPhase === "idle") {
      // 小岛即将进入屏幕底缘前：双角色加速从下方跑出屏幕底缘（赶场去下一幕）
      if (islandTopY <= viewRect.maxY + lead) {
        this.islandPhase = "approaching";
        this.stage.setSpeedScale(sprintSpeedScale(this.speed));
        this.chars.forEach((id, i) => {
          const st = this.stationOf(i, "default");
          this.stage.walkToStation(id, { x: st.x, y: viewRect.maxY + ENTER_MARGIN + 1 });
        });
      }
      return;
    }

    if (this.islandPhase === "approaching") {
      // 确认小岛顶缘临近屏幕底缘且双角色均已离开屏幕底缘后，再屏外装配并交接给 core 起点
      if (islandTopY <= viewRect.maxY + 0.6 && this.allCharsClearedBottom(viewRect.maxY)) {
        this.stage.setCharsActive(false);
        this.stage.setSpeedScale(1);
        const pair: [string, string] = [this.chars[0] ?? "A", this.chars[1] ?? "B"];
        const runner = new VignetteRunner(slot.spec, this.stage, pair);
        runner.mount({ x: center.x, y: centerY });
        this.activeRunner = runner;
        this.islandPhase = "mounted";
      }
      return;
    }

    if (this.islandPhase === "mounted") {
      // 小岛滚到有效区中心：平滑停驻并开演
      if (centerY <= center.y + 0.15) {
        this.islandPhase = "playing";
        this.backdrop.classList.add("stage-focus");
      }
      return;
    }

    if (this.islandPhase === "playing") {
      if (!this.activeRunner) {
        this.islandPhase = "exiting";
        return;
      }
      const finished = this.activeRunner.tick(dt, this.speed);
      if (finished) {
        this.backdrop.classList.remove("stage-focus");
        this.islandPhase = "exiting";
      }
      return;
    }

    if (this.islandPhase === "exiting") {
      const bounds = this.activeRunner?.bounds();
      const clearedTop = bounds ? bounds.maxY < viewRect.minY - 1 : centerY + halfH < viewRect.minY - 1;
      if (clearedTop) {
        this.teardownActiveVignette();
        this.islandIndex += 1;
        this.islandPhase = "idle";
        // 屏外清理后，双角色从屏幕上缘快步追回左右边距继续陪读
        this.stage.setCharsActive(true);
        this.stage.setSpeedScale(sprintSpeedScale(this.speed));
        const section = this.activeChoreoSection();
        this.chars.forEach((id, i) => {
          const st = this.stationOf(i, section);
          this.stage.enterChar(id, {
            x: Math.round(st.x),
            y: Math.round(viewRect.minY - ENTER_MARGIN),
          });
          this.stage.walkToStation(id, st);
        });
      }
    }
  }

  private effectiveCenter(): Vec2 {
    const world = this.stage.world;
    const area = world.effectiveArea();
    return world.screenToWorld({ x: area.x + area.w / 2, y: area.y + area.h / 2 });
  }

  private allCharsClearedBottom(bottomY: number): boolean {
    const positions: Vec2[] = [];
    for (const id of this.chars) {
      const pos = this.stage.world.entityPosition(id);
      if (pos) positions.push(pos);
    }
    return charsClearedBottom(positions, bottomY);
  }

  private approachingNeedsHold(): boolean {
    if (this.islandIndex >= this.vignettes.length) return false;
    const slot = this.vignettes[this.islandIndex];
    const viewRect = this.stage.world.currentViewRect();
    const islandTopY = this.islandWorldCenterY(slot) - slot.islandHeightCells / 2;
    return islandTopY <= viewRect.maxY + 0.6 && !this.allCharsClearedBottom(viewRect.maxY);
  }

  private teardownActiveVignette(): void {
    if (!this.activeRunner) return;
    this.activeRunner.unmount();
    this.activeRunner = null;
  }

  private islandWorldCenterY(slot: VignetteSlot): number {
    const cell = this.cellPx();
    return this.textTopY + (slot.gapEl.offsetTop + slot.gapEl.offsetHeight / 2) / cell;
  }

  /** 判断当前屏幕中心对应的边距轻演出段落。 */
  private activeChoreoSection(): PoemChoreoSection {
    if (this.phase === "outro" || this.phase === "hold") return "curtain";
    const world = this.stage.world;
    const area = world.effectiveArea();
    const centerScreenY = area.y + area.h * 0.55;
    const topScreen = world.worldToScreen({ x: 0, y: this.textTopY }).y;
    const passed = (el: HTMLElement | undefined): boolean =>
      el !== undefined && topScreen + el.offsetTop <= centerScreenY;

    if (passed(this.choreoAnchors.endCosmic)) return "default";
    if (passed(this.choreoAnchors.embrace)) return "embrace";
    if (passed(this.choreoAnchors.stars)) return "stars";
    if (passed(this.choreoAnchors.breath)) return "breath";
    return "default";
  }

  /** 文本列/提示逐帧投影：左右留边距（有效区内），顶缘随镜头滚动上移；
   *  全篇上下双端渐进淡入淡出，小岛居中演戏时邻近边缘文字柔和让位。 */
  private positionText(): void {
    const world = this.stage.world;
    const area = world.effectiveArea();
    this.el.style.left = `${area.x + area.w * TEXT_MARGIN_X}px`;
    this.el.style.width = `${area.w * (1 - TEXT_MARGIN_X * 2)}px`;
    const topScreen = world.worldToScreen({ x: 0, y: this.textTopY }).y;
    this.el.style.top = `${topScreen}px`;
    const cell = this.cellPx();
    this.el.style.fontSize = `${cell * 0.38}px`;

    const stageDim = this.islandPhase === "playing" ? 0.35 : 1;
    for (const line of this.lines) {
      const lineTop = topScreen + line.offsetTop;
      const alpha = computeLineOpacity(
        lineTop,
        line.offsetHeight || cell * 0.8,
        area.y,
        area.h,
        cell,
        stageDim,
      );
      line.style.opacity = String(alpha);
    }

    this.hint.style.left = `${area.x}px`;
    this.hint.style.width = `${area.w}px`;
    this.hint.style.top = `${area.y + area.h - 30}px`;
    if (this.pin.firstChild) {
      this.pin.style.left = this.el.style.left;
      this.pin.style.width = this.el.style.width;
      this.pin.style.fontSize = this.el.style.fontSize;
      this.pin.style.top = `${area.y + area.h / 2 - this.pin.offsetHeight / 2}px`;
    }
  }

  /** 当前格宽（px/格）：屏幕纵向两点反投影的差值换算（framing 自适应）。 */
  private cellPx(): number {
    const world = this.stage.world;
    const p0 = world.screenToWorld({ x: 0, y: 0 });
    const p1 = world.screenToWorld({ x: 0, y: 100 });
    return 100 / Math.max(p1.y - p0.y, 1e-4);
  }

  /** 固定区间的末行（献词；无献词时为「醒来。」）。 */
  private pinTail(): HTMLElement | null {
    return this.dedicationEl ?? this.wakeEl;
  }

  /** 诗尾触发：固定区间（「（一起）」到献词）的中心到达有效区中心。 */
  private wakeReachedCenter(): boolean {
    const tail = this.pinTail();
    const head = this.togetherEl;
    if (!tail || !head) return false;
    const world = this.stage.world;
    const area = world.effectiveArea();
    const topScreen = world.worldToScreen({ x: 0, y: this.textTopY }).y;
    const mid = topScreen + (head.offsetTop + tail.offsetTop + tail.offsetHeight) / 2;
    return mid <= area.y + area.h / 2;
  }

  /** 收尾完成：文本列底缘已滚出屏幕顶缘（其余文字全部退出）。 */
  private textGone(): boolean {
    const world = this.stage.world;
    const area = world.effectiveArea();
    const topScreen = world.worldToScreen({ x: 0, y: this.textTopY }).y;
    return topScreen + this.el.offsetHeight < area.y;
  }

  /** 进入收尾：固定区间（「（一起）」到献词）用屏幕锚定的副本留在中心，
   *  双角色缓缓走至「醒来。」两侧对称的谢幕站位。 */
  private startOutro(): void {
    this.phase = "outro";
    this.stage.setSpeedScale(1);
    const tail = this.pinTail();
    let node: HTMLElement | null = this.togetherEl;
    let first = true;
    while (node) {
      const copy = node.cloneNode(true) as HTMLElement;
      copy.style.opacity = "1";
      if (first) copy.style.marginTop = "0";
      first = false;
      this.pin.appendChild(copy);
      node.style.visibility = "hidden";
      if (node === tail) break;
      node = node.nextElementSibling as HTMLElement | null;
    }
    this.positionText();
    this.chars.forEach((id, i) => this.stage.walkToStation(id, this.stationOf(i, "curtain")));
  }

  /** 角色入场：从两侧屏外走进来（direct = 快进时直接落到目标站位）。 */
  private enterChars(direct: boolean, section: PoemChoreoSection = "default"): void {
    this.entered = true;
    const view = this.stage.world.currentViewRect();
    this.chars.forEach((id, i) => {
      const station = this.stationOf(i, section);
      if (direct) {
        this.stage.enterChar(id, { x: Math.round(station.x), y: Math.round(station.y) });
        return;
      }
      const left = i % 2 === 0;
      this.stage.enterChar(id, {
        x: Math.round(left ? view.minX - ENTER_MARGIN : view.maxX + ENTER_MARGIN),
        y: Math.round(station.y),
      });
    });
  }

  /** 站位（世界坐标）：随段落切换常规边距 / 靠拢边距 / 终幕对称谢幕位。 */
  private stationOf(index: number, section: PoemChoreoSection): Vec2 {
    const world = this.stage.world;
    const area = world.effectiveArea();
    const stations = this.choreo.stationsForProgress(section);
    const st = stations[index] ?? stations[0];
    return world.screenToWorld({ x: area.x + area.w * st.fx, y: area.y + area.h * st.fy });
  }

  /** 角色走位与轻量编排：非演出岛期间按段落追踪站位并推进眼神/眨眼/微光。 */
  private updateCharacters(now: number, section: PoemChoreoSection): void {
    if (!this.entered) return;
    if (this.islandPhase !== "idle") return;
    if (section === "curtain") {
      this.chars.forEach((id, i) => this.stage.walkToStation(id, this.stationOf(i, "curtain")));
      this.choreo.tick(now, "curtain", 1);
      return;
    }
    this.chars.forEach((id, i) => this.stage.trackStation(id, this.stationOf(i, section)));
    this.choreo.tick(now, section, this.speed);
  }

  private updateHint(): void {
    const back = keyName(loadSettings().keymap.back);
    this.hint.textContent = `按任意键${this.speed === 1 ? "加速" : "恢复"} · ${back} 跳过`;
  }

  /** 收场：字幕淡出，镜头回追踪模式并推近到两个角色（随后的退场转场
   *  从这里接续，不走「镜头跳回关卡取景」的回头路）。 */
  private finish(): void {
    if (this.phase === "done") return;
    this.phase = "done";
    this.teardownActiveVignette();
    this.choreo.reset();
    this.stage.setSpeedScale(1);
    const world = this.stage.world;
    for (const id of this.chars) {
      world.setEntityVisible(id, true);
      world.setOrientation(id, IDENTITY_ORIENTATION);
    }
    world.rig.primary.padding = 1;
    world.setCameraTarget(() => this.stage.charactersRect());
    world.rig.primary.direct(null);
    this.backdrop.classList.add("fade");
    this.el.classList.add("fade");
    this.pin.classList.add("fade");
    this.hint.classList.add("fade");
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.dispose();
      this.onDone();
    }, FADE_MS);
  }
}
