import type { Vec2 } from "../core/direction";
import { IDENTITY_ORIENTATION } from "../core/direction";
import { insetRect } from "../renderer/geometry";
import type { Rect } from "../renderer/geometry";
import { PLAYER_COLORS } from "../renderer/theme";
import type { WorldRenderer } from "../renderer/world";
import { CollectibleDemo } from "./collectible-demo";
import { demoRendererPool, defaultDemoPixelRatioProvider } from "./demo-renderer-pool";
import {
  cancelCardPrebuild,
  consumeCardTerrain,
  peekCardPrebuild,
  scheduleCardPrebuild,
} from "./card-prebuild";
import { planDemoScript } from "./demo-script-plan";
import {
  buildPoemScrollTimeline,
  cameraCyForScreenY,
  poemViewHeightAt,
  screenYForWorldY,
} from "./poem-timeline";
import type { PoemScrollTimeline } from "./poem-timeline";
import { EndPoemAtmosphere } from "./end-poem-atmosphere";
import type { AtmosphereMode } from "./end-poem-atmosphere";
import { EndPoemChoreography } from "./end-poem-choreography";
import type { PoemChoreoSection } from "./end-poem-choreography";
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

/** 字幕滚动速度（格/秒）：常速基准；行程曲线巡航上限与此一致，低于角色走位节拍上限 */
const SCROLL_SPEED = 0.6;
/** 加速倍率（按任意键切换） */
const FAST_FORWARD = 4;
/** 终末之诗固定标准镜头半高（世界格数）：无论从哪座岛进入，镜头均平滑收敛至此比例，保持角色与字号恒定 */
const POEM_VIEW_H = 5.5;
/** 诗正文列宽内至少容纳的目标字数（移动端竖屏按列宽收窄字号，避免大字号溢出换行爆炸） */
const POEM_MIN_LINE_CHARS = 15;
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
/** 预模拟驻留时长外的安全余量（T 毫秒）：覆盖 rAF 量化误差，并在播完后定格一拍再继续滚动 */
const PLAN_MARGIN_MS = 700;
/** 内嵌场景提前预挂载与渲染首帧的时间余量（T 毫秒） */
const PREWARM_LEAD_MS = 2200;

function poemPrebuildKey(vignetteId: string): string {
  return `poem:${vignetteId}`;
}

/** 第 6 幕宇宙/呼吸段边距轻演出与氛围层的锚定诗句 */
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

/**
 * 中文防孤字拆分：把句末最后 2 个汉字连同紧跟标点绑定为不可拆行片段，
 * 避免长句换行时出现“单字 + 句号”孤悬在下一行的排版缺陷。
 */
export function splitKeepTail(line: string): { head: string; tail: string } {
  const chars = Array.from(line);
  const colonIdx = chars.indexOf("：");
  if (chars.length <= 6 || (colonIdx >= 0 && chars.length - colonIdx - 1 <= 4)) {
    return { head: "", tail: line };
  }
  const punctMatch = line.match(/[。！？，、；：…—」』）]+$/);
  const punctLen = punctMatch ? Array.from(punctMatch[0]).length : 0;
  let cut = Math.max(0, chars.length - (punctLen + 2));
  while (cut > 0 && /[。！？，、；：…—]/.test(chars[cut])) {
    cut -= 1;
  }
  return {
    head: chars.slice(0, cut).join(""),
    tail: chars.slice(cut).join(""),
  };
}

function appendFormattedPoemLine(el: HTMLElement, line: string): void {
  const { head, tail } = splitKeepTail(line);
  if (head) el.appendChild(document.createTextNode(head));
  const keep = document.createElement("span");
  keep.className = "end-poem-keep";
  keep.textContent = tail;
  el.appendChild(keep);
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
醒来

——献给每一个同时按下同一个方向的人`;

/** 诗行分类（样式按内容变化，见 ui.css 的 .end-poem-*）。 */
function kindOf(line: string): LineKind {
  if (line === POEM_TITLE) return "title";
  if (line.startsWith("Albert：")) return "albert";
  if (line.startsWith("Kai：")) return "kai";
  if (line.startsWith("（一起）")) return "together";
  if (line === "醒来" || line === "醒来。") return "wake";
  // 「——」起头：献词或副标题
  return line.includes("献") ? "dedication" : "subtitle";
}

function toCss(color: number): string {
  return `#${color.toString(16).padStart(6, "0")}`;
}

interface VignetteSlot {
  readonly spec: VignetteSpec;
  readonly gapEl: HTMLElement;
  readonly frameEl: HTMLElement;
  demo: CollectibleDemo | null;
  poolWorld: WorldRenderer | null;
  /** 预模拟时长 + 余量（T 毫秒） */
  planMs: number;
  dwellStartMs: number;
  dwellEndMs: number;
  mountAtMs: number;
  played: boolean;
  lastOpacity: number;
  top: number;
  height: number;
}

type IslandPhase = "idle" | "playing";

export class EndPoem {
  private readonly abort = new AbortController();
  /** 压暗底层（地图尚未离场时托住字幕的可读性；DOM 压暗，不碰渲染黑场） */
  private readonly backdrop = document.createElement("div");
  /** 第 6 幕宇宙与呼吸 Canvas 2D 氛围层 */
  private readonly atmosphere: EndPoemAtmosphere;
  /** 诗文本列（世界锚定：顶缘固定在世界坐标，逐帧反投影写 top） */
  private readonly el = document.createElement("div");
  /** 收尾时留在中心的副本容器（「（一起）/醒来。」；屏幕锚定，不随世界滚动） */
  private readonly pin = document.createElement("div");
  private readonly hint = document.createElement("div");
  /** 文本行（不含空行间隔）：缓存布局度量与上次透明度，避免每帧重复读布局与写样式 */
  private readonly lines: { el: HTMLElement; top: number; height: number; lastOpacity: number }[] = [];
  private metricsKey = "";
  private elHeight = 0;
  private pinHeadTop = 0;
  private pinTailBottom = 0;
  private readonly choreoAnchorTops: Partial<Record<keyof typeof CHOREO_ANCHORS, number>> = {};
  /** 收尾阶段（醒来定格后）纯 DOM 上滚位移（px）：冻结世界镜头与双角色，仅让上方余文滚出 */
  private outroScrollPx = 0;
  /** 上次投影后的文本根屏幕 Y：尺寸/旋转变化时据此重锚 textTopY，保持文本屏幕位置连续不跳屏 */
  private lastTopScreen: number | null = null;
  private resizeAnchorPending = false;
  /** resize 后前 2 帧抑制诗尾/收尾阈值判定，避免取景切换当帧误判跳过 */
  private phaseGuardFrames = 0;
  /** 收尾留在中心的原行（文本流内；收尾开始时被副本替换、原位隐藏占位）。
   *  固定区间 = 「（一起）」到献词（含之间的空行间隔），整体垂直居中 */
  private togetherEl: HTMLElement | null = null;
  private wakeEl: HTMLElement | null = null;
  private dedicationEl: HTMLElement | null = null;
  /** 第 6 幕宇宙/呼吸段边距轻演出锚点元素 */
  private readonly choreoAnchors: Partial<Record<keyof typeof CHOREO_ANCHORS, HTMLElement>> = {};
  /** 内嵌演出场景槽位（复用 CollectibleDemo 独立画框，按诗中出现顺序排列） */
  private readonly vignettes: VignetteSlot[] = [];
  /** 定向取景（逐帧驱动：cy 匀速增长 = 世界内容匀速上移） */
  private view: { cx: number; cy: number; h: number } | null = null;
  /** 诗文本顶缘的世界 Y */
  private textTopY = 0;
  /** 地图带底缘的世界 Y（完全移出屏幕后角色才从两侧入场） */
  private mapBottom = 0;
  /** 台上的两个角色（Albert/Kai：取编制前两个，台词着色用其配色） */
  private readonly chars: string[];
  private readonly choreo: EndPoemChoreography;
  private entered = false;
  private speed = 1;
  /** 播放期间是否触发过加速或跳过（「一字不落」成就判定） */
  private touchedPlayback = false;
  private phase: "scroll" | "outro" | "hold" | "done" = "scroll";
  private islandPhase: IslandPhase = "idle";
  private playingSlot: VignetteSlot | null = null;
  /** 诗统一时间轴时钟 T（毫秒，推进时乘 speed；镜头 cy、驻留与内嵌演示都读它） */
  private T = 0;
  private startH = POEM_VIEW_H;
  private timeline: PoemScrollTimeline | null = null;
  private tOutroStart = 0;
  private holdUntilT = 0;
  private last = 0;
  private timer: number | null = null;

  constructor(
    private readonly stage: Stage,
    private readonly layer: HTMLElement,
    private readonly mapIds: string[],
    private readonly onDone: (info?: { untouched: boolean }) => void,
    private readonly onMapDeparted?: () => void,
  ) {
    this.chars = stage.charIds().slice(0, 2);
    this.choreo = new EndPoemChoreography(stage, this.chars);
    const colorA =
      this.chars[0] !== undefined ? stage.charColor(this.chars[0]) : PLAYER_COLORS[0];
    const colorB =
      this.chars[1] !== undefined ? stage.charColor(this.chars[1]) : PLAYER_COLORS[1];
    this.atmosphere = new EndPoemAtmosphere(colorA, colorB);
    this.backdrop.className = "end-poem-backdrop";
    this.el.className = "end-poem";
    this.pin.className = "end-poem end-poem-pin";
    this.hint.className = "end-poem-hint";
    window.addEventListener("click", () => this.toggleSpeed(), { signal: this.abort.signal });
    window.addEventListener("resize", this.onViewportResize, { signal: this.abort.signal });
    window.addEventListener("orientationchange", this.onViewportResize, { signal: this.abort.signal });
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
    const camera = world.rig.primary;
    camera.padding = 0;
    // 清除关卡 HUD/缩略条的顶部保留带，使有效区覆盖全画布（避免嵌入式场景在顶部提前被判出屏）
    world.setContentInset(0);
    const rect = cf ? world.previewViewRect(insetRect(cf.frame, 0.5)) : world.currentViewRect();
    this.view = {
      cx: (rect.minX + rect.maxX) / 2,
      cy: (rect.minY + rect.maxY) / 2,
      h: Math.max((rect.maxY - rect.minY) / 2, 1),
    };
    camera.direct(this.view, true);
    this.stage.clearWalls();
    this.stage.setCharsActive(true);
    this.stage.setTraveling(true);
    this.stage.setSpeedScale(1);
    this.mapBottom = world.stripBounds(this.mapIds)?.maxY ?? 0;
    const area = world.effectiveArea();
    this.textTopY = world.screenToWorld({ x: 0, y: area.y + area.h }).y + 1;
    this.startH = this.view.h;
    this.buildText();
    this.layer.append(this.backdrop, this.atmosphere.canvas, this.el, this.pin, this.hint);
    void this.backdrop.offsetWidth;
    this.backdrop.classList.add("visible");
    this.updateHint();
    this.last = performance.now();
    this.positionText();
    this.buildInitialTimeline();
    this.tick(this.last);
  }

  private onViewportResize = (): void => {
    this.resizeAnchorPending = true;
    this.phaseGuardFrames = 2;
  };

  /** 逐帧驱动（宿主页面 layout 调用）：推进取景滚动、嵌入式演示状态机、文本投影、氛围层与角色编排。 */
  tick(now: number): void {
    if (!this.view || this.phase === "done") return;
    const world = this.stage.world;
    const dt = Math.min(Math.max((now - this.last) / 1000, 0), 0.1);
    this.last = now;

    const phaseGuarded = this.phaseGuardFrames > 0;
    if (phaseGuarded) this.phaseGuardFrames--;

    const rawDtMs = dt * 1000;
    this.T += rawDtMs * this.speed;

    if (this.phase === "scroll") {
      if (this.timeline) {
        this.view.cy = this.timeline.cyAt(this.T);
        this.view.h = poemViewHeightAt(this.T, this.startH, POEM_VIEW_H);
        world.rig.primary.direct(this.view, true);
      }

      if (!this.entered && world.currentViewRect().minY > this.mapBottom + 1) {
        this.enterChars(false);
      }

      this.positionText();
      this.tickVignettes();

      if (!phaseGuarded && this.islandPhase === "idle") {
        const reachedEnd = this.timeline
          ? this.T >= this.timeline.scrollEndMs - 1
          : this.wakeReachedCenter();
        if (reachedEnd) this.startOutro();
      }
    } else if (this.phase === "outro") {
      // 收尾：冻结世界镜头与双角色，其余 DOM 文字位移统一由时间轴差值给出
      const cell = this.cellPx();
      this.outroScrollPx = (SCROLL_SPEED * cell * (this.T - this.tOutroStart)) / 1000;
      this.positionText();
      this.tickVignettes();
      if (!phaseGuarded && this.textGone()) {
        this.phase = "hold";
        this.holdUntilT = this.T + HOLD_MS;
        this.updateHint();
      }
    } else {
      this.positionText();
    }

    const section = this.activeChoreoSection();
    this.updateCharacters(now, section);
    this.tickAtmosphere(dt, section);

    if (this.phase === "hold" && this.T >= this.holdUntilT) {
      this.finish();
    }
  }

  /** 任意键/点击：常速 ↔ 加速（实时同步加速滚动与当前播放中的嵌入式演示）。 */
  toggleSpeed(): void {
    if (this.phase === "hold") {
      this.finish();
      return;
    }
    if (this.phase !== "scroll") return;
    this.touchedPlayback = true;
    this.speed = this.speed === 1 ? FAST_FORWARD : 1;
    this.stage.setSpeedScale(1 / this.speed);
    this.updateHint();
  }

  /** 跳过（全程仅一次）：等同原先连续两次跳过——诗行一次性全部滚出屏幕顶缘，
   *  固定收尾块（「（一起）」到献词）屏幕居中短暂停留后收场。 */
  skip(): void {
    if (!this.view || this.phase === "done") return;
    if (this.phase === "hold") {
      this.finish();
      return;
    }
    this.touchedPlayback = true;
    this.disposeActiveDemo();
    this.choreo.reset();
    this.backdrop.classList.remove("stage-focus");
    this.speed = 1;
    this.updateHint();
    this.stage.setCharsActive(true);
    this.stage.setSpeedScale(1);

    const world = this.stage.world;
    const area = world.effectiveArea();
    if (this.phase === "scroll") {
      for (const slot of this.vignettes) slot.played = true;
      // 镜头同步落到诗尾取景（地图已完全移出屏幕顶缘），避免停留/收场时仍看到地图在原位缩放或上移
      this.view.h = POEM_VIEW_H;
      const outroCy = this.timeline
        ? this.timeline.outroCy
        : this.cyForTargetTopScreen(area.y + area.h / 2 - (this.pinHeadTop + this.pinTailBottom) / 2);
      this.view.cy = outroCy;
      world.rig.primary.direct(this.view, true);
      this.startOutro();
      this.enterChars(true, "curtain");
    }

    // 此时必处于 outro：直接把纯 DOM 收尾位移推到文本列底缘越过屏幕顶缘，随后转入短暂停留
    this.metricsKey = "";
    this.positionText();
    const cell = this.cellPx();
    const baseTop = this.textBaseScreenY();
    const heightPx = this.elHeight || this.el.offsetHeight;
    this.outroScrollPx = Math.max(this.outroScrollPx, baseTop + heightPx - area.y + cell * 2);
    this.T = this.tOutroStart + (this.outroScrollPx / Math.max(SCROLL_SPEED * cell, 1e-3)) * 1000;
    this.positionText();
    this.phase = "hold";
    this.holdUntilT = this.T + SKIP_HOLD_MS;
    this.updateHint();
  }

  dispose(): void {
    this.cancelPrebuilds();
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.disposeActiveDemo();
    this.atmosphere.dispose();
    this.choreo.reset();
    this.stage.setCharsActive(true);
    this.stage.setSpeedScale(1);
    this.abort.abort();
    this.backdrop.remove();
    this.el.remove();
    this.pin.remove();
    this.hint.remove();
  }

  /** 建文本列：Albert/Kai 的台词着色为各自的角色配色，中文防孤字排版，并在锚定句后嵌入固定高度舞台框。 */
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
        appendFormattedPoemLine(div, line);
        div.style.opacity = "0";
        if (kind === "together") this.togetherEl = div;
        if (kind === "wake") this.wakeEl = div;
        if (kind === "dedication") this.dedicationEl = div;
        for (const [key, anchor] of choreoEntries) {
          if (line === anchor) this.choreoAnchors[key] = div;
        }
        this.lines.push({ el: div, top: 0, height: 0, lastOpacity: 0 });
      }
      this.el.appendChild(div);

      const spec = vignetteByAnchor.get(line);
      if (spec) {
        const gapEl = document.createElement("div");
        gapEl.className = "end-poem-stage-gap";
        gapEl.dataset.vignette = spec.id;
        const frameEl = document.createElement("div");
        frameEl.className = "end-poem-stage-frame";
        gapEl.appendChild(frameEl);
        this.el.appendChild(gapEl);
        const plan = planDemoScript(spec.level, spec.inputs, {
          stepGapMs: spec.stepMs,
          holdMs: spec.holdAfterMs,
        });
        scheduleCardPrebuild(
          poemPrebuildKey(spec.id),
          { data: spec.rawLevel, moves: spec.inputs },
          { stepGapMs: spec.stepMs, holdMs: spec.holdAfterMs, priority: 14, group: "poem-prebuild" },
        );
        this.vignettes.push({
          spec,
          gapEl,
          frameEl,
          demo: null,
          poolWorld: null,
          planMs: plan.durationMs + PLAN_MARGIN_MS,
          dwellStartMs: 0,
          dwellEndMs: 0,
          mountAtMs: 0,
          played: false,
          lastOpacity: 0,
          top: 0,
          height: 0,
        });
      }
    }
  }

  /** 当前 T 所处的驻留段对应 vignette 槽（无则 null）。 */
  private activeDwellSlot(): VignetteSlot | null {
    if (!this.timeline) return null;
    for (const seg of this.timeline.dwells) {
      if (this.T >= seg.startMs && this.T < seg.endMs) {
        return this.vignettes[seg.vignetteIndex ?? -1] ?? null;
      }
    }
    return null;
  }

  /** 推进嵌入式演示生命周期：按时间轴 T 提前 prewarmMs 预挂载（复用池化渲染器与预建地形，
   *  挂载即渲首帧后暂停），到驻留窗口居中开播，窗口结束即恢复滚动，滑出顶缘释放回池。 */
  private tickVignettes(): void {
    const world = this.stage.world;
    const area = world.effectiveArea();
    const cell = this.cellPx();
    const topScreen = this.textBaseScreenY() - this.outroScrollPx;
    const unmountTop = Math.min(area.y, 0) - 60;
    const mountBottom = area.y + area.h + 100;
    const activeDwell = this.phase === "scroll" ? this.activeDwellSlot() : null;
    let nextPlaying: VignetteSlot | null = null;

    for (const slot of this.vignettes) {
      const frameTop = topScreen + slot.top;
      const frameBottom = frameTop + slot.height;
      const inRange = frameTop <= mountBottom && frameBottom >= unmountTop;

      const wantMount =
        this.phase === "scroll" &&
        !slot.played &&
        (this.T >= slot.mountAtMs || inRange) &&
        this.T <= slot.dwellEndMs + 1500;

      // 预挂载一旦建立，在正式驻留开始前即使尚未进入 inRange 也保持挂载（不再反复装卸）；
      // 播完后必须等画框滑出屏幕（此时按位置透明度早已归零）才释放回池，绝不按时间强制清场
      const canRelease =
        slot.demo !== null &&
        slot !== activeDwell &&
        slot !== this.playingSlot &&
        (slot.played || this.T >= slot.dwellEndMs) &&
        !inRange;

      if (wantMount && !slot.demo) {
        this.mountSlotDemo(slot);
      } else if (canRelease) {
        this.releaseSlotDemo(slot);
      }

      const rawAlpha = slot.demo
        ? computeLineOpacity(frameTop, frameBottom - frameTop, area.y, area.h, cell, 1)
        : 0;
      const quantized = Math.round(rawAlpha * 50) / 50;
      if (quantized !== slot.lastOpacity) {
        slot.lastOpacity = quantized;
        slot.frameEl.style.opacity = String(quantized);
      }

      if (activeDwell === slot && !slot.played) nextPlaying = slot;
    }

    if (nextPlaying !== this.playingSlot) {
      if (this.playingSlot && this.T >= this.playingSlot.dwellEndMs - 50) {
        this.playingSlot.played = true;
      }
      this.playingSlot = nextPlaying;
      this.backdrop.classList.toggle("stage-focus", nextPlaying !== null);
    }
    if (this.playingSlot) {
      const slot = this.playingSlot;
      if (!slot.demo) this.mountSlotDemo(slot);
      if (slot.demo && slot.demo.isPaused && !slot.demo.isCompleted) slot.demo.start();
    }
    this.islandPhase = nextPlaying ? "playing" : "idle";
  }

  private mountSlotDemo(slot: VignetteSlot): void {
    if (slot.demo) return;
    const world = demoRendererPool.acquire(slot.frameEl, {
      pixelRatioProvider: () => defaultDemoPixelRatioProvider(slot.frameEl),
    });
    slot.poolWorld = world;
    const key = poemPrebuildKey(slot.spec.id);
    const pre = peekCardPrebuild(key);
    slot.demo = CollectibleDemo.fromSpec(
      slot.frameEl,
      { data: slot.spec.rawLevel, moves: slot.spec.inputs },
      {
        loop: false,
        startPaused: true,
        world,
        level: pre?.level ?? slot.spec.level,
        terrainProvider: (mapId) => consumeCardTerrain(key, mapId),
        nowProvider: () => this.T,
        speed: () => 1,
        stepGapMs: slot.spec.stepMs,
        holdMs: slot.spec.holdAfterMs,
      },
    );
    slot.lastOpacity = -1;
  }

  private releaseSlotDemo(slot: VignetteSlot): void {
    slot.demo?.dispose();
    slot.demo = null;
    if (slot.poolWorld) {
      demoRendererPool.release(slot.poolWorld);
      slot.poolWorld = null;
    }
    slot.lastOpacity = 0;
    slot.frameEl.style.opacity = "0";
  }

  /** 按目标镜头半高 POEM_VIEW_H 闭式反解锚点 cy：与开场 view.h 从初始大值向 5.5 收敛的过程无关，
   *  保证手机（初始 startH 远大于 5.5）驻留时内嵌画框精确落在目标屏幕位置。 */
  private cyForTargetTopScreen(targetTopScreen: number): number {
    const rect = this.stage.world.canvas.getBoundingClientRect();
    return cameraCyForScreenY(this.textTopY, targetTopScreen, POEM_VIEW_H, rect.top, rect.height);
  }

  private buildInitialTimeline(): void {
    if (!this.view) return;
    const area = this.stage.world.effectiveArea();
    const dwells = this.vignettes.map((slot) => {
      const targetTop = area.y + area.h * 0.52 - slot.top - slot.height / 2;
      return {
        cy: this.cyForTargetTopScreen(targetTop),
        dwellMs: slot.planMs,
        prewarmMs: PREWARM_LEAD_MS,
      };
    });
    const targetOutroTop = area.y + area.h / 2 - (this.pinHeadTop + this.pinTailBottom) / 2;
    this.timeline = buildPoemScrollTimeline({
      startCy: this.view.cy,
      outroCy: this.cyForTargetTopScreen(targetOutroTop),
      cruiseSpeed: SCROLL_SPEED,
      dwells,
    });
    this.syncSlotWindows();
    this.view.cy = this.timeline.cyAt(this.T);
    this.stage.world.rig.primary.direct(this.view, true);
  }

  /** 尺寸/取景区有效高度变化后：从当前 T、当前 cy 原地接续，按限速 cruiseSpeed 重建剩余行程时长。
   *  不沿用旧时间窗硬套新 cy（否则距离变大会把巡航速度顶超上限），当前驻留段保持原结束时刻与当前镜头位置。 */
  private reanchorTimelineAfterMetrics(): void {
    if (!this.timeline || !this.view || this.phase !== "scroll") return;
    const world = this.stage.world;
    const area = world.effectiveArea();
    const remaining = this.vignettes
      .map((slot, idx) => ({ slot, idx }))
      .filter(({ slot }) => !slot.played && this.T < slot.dwellEndMs)
      .map(({ slot, idx }) => {
        const isActive = this.T >= slot.dwellStartMs && this.T < slot.dwellEndMs;
        const targetTop = area.y + area.h * 0.52 - slot.top - slot.height / 2;
        return {
          cy: isActive ? this.view!.cy : this.cyForTargetTopScreen(targetTop),
          dwellMs: isActive ? slot.dwellEndMs - this.T : slot.planMs,
          prewarmMs: PREWARM_LEAD_MS,
          index: idx,
        };
      });
    const targetOutroTop = area.y + area.h / 2 - (this.pinHeadTop + this.pinTailBottom) / 2;
    this.timeline = buildPoemScrollTimeline({
      startAtMs: this.T,
      startCy: this.view.cy,
      outroCy: this.cyForTargetTopScreen(targetOutroTop),
      cruiseSpeed: SCROLL_SPEED,
      dwells: remaining,
    });
    this.syncSlotWindows();
    this.view.h = poemViewHeightAt(this.T, this.startH, POEM_VIEW_H);
    world.rig.primary.direct(this.view, true);
  }

  private syncSlotWindows(): void {
    if (!this.timeline) return;
    for (const seg of this.timeline.dwells) {
      const slot = this.vignettes[seg.vignetteIndex ?? -1];
      if (!slot) continue;
      slot.dwellStartMs = seg.startMs;
      slot.dwellEndMs = seg.endMs;
      slot.mountAtMs = seg.mountAtMs;
    }
  }

  private cancelPrebuilds(): void {
    for (const slot of this.vignettes) cancelCardPrebuild(poemPrebuildKey(slot.spec.id));
  }

  private disposeActiveDemo(): void {
    for (const slot of this.vignettes) this.releaseSlotDemo(slot);
    this.playingSlot = null;
    this.islandPhase = "idle";
    this.backdrop.classList.remove("stage-focus");
  }

  /** 判断当前屏幕中心对应的边距轻演出段落。 */
  private activeChoreoSection(): PoemChoreoSection {
    if (this.phase === "outro" || this.phase === "hold") return "curtain";
    if (this.islandPhase === "playing") return "watching";
    const world = this.stage.world;
    const area = world.effectiveArea();
    const centerScreenY = area.y + area.h * 0.55;
    const topScreen = this.textBaseScreenY();
    const passed = (key: keyof typeof CHOREO_ANCHORS): boolean => {
      const y = this.choreoAnchorTops[key];
      return y !== undefined && topScreen + y <= centerScreenY;
    };

    if (passed("endCosmic")) return "default";
    if (passed("embrace")) return "embrace";
    if (passed("stars")) return "stars";
    if (passed("breath")) return "breath";
    return "default";
  }

  private tickAtmosphere(dt: number, section: PoemChoreoSection): void {
    const mode: AtmosphereMode =
      this.phase === "scroll" &&
      this.islandPhase === "idle" &&
      (section === "breath" || section === "stars" || section === "embrace")
        ? section
        : "none";
    const world = this.stage.world;
    const area = world.effectiveArea();
    const posA = this.chars[0] ? world.entityPosition(this.chars[0]) : undefined;
    const posB = this.chars[1] ? world.entityPosition(this.chars[1]) : undefined;
    const screenA = posA ? world.worldToScreen(posA) : null;
    const screenB = posB ? world.worldToScreen(posB) : null;
    this.atmosphere.tick(dt, mode, area, screenA, screenB);
  }

  /** 文本列/提示逐帧投影：用 GPU translate3d 驱动纵向滚动（零 Layout/Paint），
   *  所有 offsetTop/offsetHeight 度量只在尺寸或字号变化时缓存一次。 */
  private positionText(): void {
    const world = this.stage.world;
    const area = world.effectiveArea();
    const cell = this.cellPx();
    if (this.resizeAnchorPending && this.view) {
      this.resizeAnchorPending = false;
      this.metricsKey = "";
      if (this.lastTopScreen !== null) {
        // 保持上一帧文本根在屏幕上的位置不变（只改世界锚点 textTopY，不动滚动镜头进度；闭式逆投影不依赖相机矩阵刷新时机）
        const rect = world.canvas.getBoundingClientRect();
        const targetWorldScreenY = this.lastTopScreen + this.outroScrollPx;
        const u = (targetWorldScreenY - rect.top) / Math.max(rect.height, 1e-4) - 0.5;
        this.textTopY = this.view.cy + 2 * this.view.h * u;
      }
    }
    const topScreen = this.textBaseScreenY() - this.outroScrollPx;
    this.lastTopScreen = topScreen;
    this.el.style.transform = `translate3d(0, ${topScreen}px, 0)`;

    const columnW = area.w * (1 - TEXT_MARGIN_X * 2);
    const fontPxNum = Math.max(11, Math.min(cell * 0.38, columnW / POEM_MIN_LINE_CHARS));
    const nextKey = `${Math.round(area.x)}:${Math.round(area.y)}:${Math.round(area.w)}:${Math.round(area.h)}:${fontPxNum.toFixed(2)}`;
    if (nextKey !== this.metricsKey) {
      this.metricsKey = nextKey;
      const leftPx = `${area.x + area.w * TEXT_MARGIN_X}px`;
      const widthPx = `${columnW}px`;
      const fontPx = `${fontPxNum}px`;
      this.el.style.left = leftPx;
      this.el.style.width = widthPx;
      this.el.style.fontSize = fontPx;
      this.hint.style.left = `${area.x}px`;
      this.hint.style.width = `${area.w}px`;
      this.hint.style.top = `${area.y + area.h - 30}px`;

      for (const item of this.lines) {
        item.top = item.el.offsetTop;
        item.height = item.el.offsetHeight || cell * 0.8;
      }
      for (const slot of this.vignettes) {
        slot.top = slot.gapEl.offsetTop;
        slot.height = slot.gapEl.offsetHeight;
      }
      for (const key of Object.keys(CHOREO_ANCHORS) as (keyof typeof CHOREO_ANCHORS)[]) {
        const anchorEl = this.choreoAnchors[key];
        if (anchorEl) this.choreoAnchorTops[key] = anchorEl.offsetTop;
      }
      this.elHeight = this.el.offsetHeight;
      if (this.togetherEl) this.pinHeadTop = this.togetherEl.offsetTop;
      const tail = this.pinTail();
      if (tail) this.pinTailBottom = tail.offsetTop + tail.offsetHeight;

      if (this.pin.firstChild) {
        this.pin.style.left = leftPx;
        this.pin.style.width = widthPx;
        this.pin.style.fontSize = fontPx;
        this.pin.style.top = `${area.y + area.h / 2 - this.pin.offsetHeight / 2}px`;
      }
      if (this.timeline && this.phase === "scroll") {
        this.reanchorTimelineAfterMetrics();
      }
    }

    const stageDim = this.islandPhase === "playing" ? 0.38 : 1;
    for (const item of this.lines) {
      const lineTop = topScreen + item.top;
      const raw = computeLineOpacity(lineTop, item.height, area.y, area.h, cell, stageDim);
      const quantized = Math.round(raw * 50) / 50;
      if (quantized !== item.lastOpacity) {
        item.lastOpacity = quantized;
        item.el.style.opacity = String(quantized);
      }
    }
  }

  /** 诗列根（未加 outro 滚动偏移）的屏幕 client Y：按当前定向视野 view 闭式计算，与 cyForTargetTopScreen 精确互逆。 */
  private textBaseScreenY(): number {
    const world = this.stage.world;
    const view = this.view;
    const rect = world.canvas.getBoundingClientRect();
    if (!view) return world.worldToScreen({ x: 0, y: this.textTopY }).y;
    return screenYForWorldY(this.textTopY, view.cy, view.h, rect.top, rect.height);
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
    if (!this.togetherEl || !this.pinTail()) return false;
    const world = this.stage.world;
    const area = world.effectiveArea();
    const topScreen = this.textBaseScreenY() - this.outroScrollPx;
    const mid = topScreen + (this.pinHeadTop + this.pinTailBottom) / 2;
    return mid <= area.y + area.h / 2;
  }

  /** 收尾完成：文本列底缘已滚出屏幕顶缘（其余文字全部退出）。 */
  private textGone(): boolean {
    const world = this.stage.world;
    const area = world.effectiveArea();
    const topScreen = this.textBaseScreenY() - this.outroScrollPx;
    return topScreen + this.elHeight < area.y;
  }

  /** 进入收尾：固定区间（「（一起）」到献词）用屏幕锚定的副本留在中心，
   *  冻结镜头与双角色（停在原地不再滑动或走动），仅让其余上方文字淡出退出。 */
  private startOutro(): void {
    this.phase = "outro";
    this.speed = 1;
    this.updateHint();
    this.tOutroStart = this.T;
    this.outroScrollPx = 0;
    this.islandPhase = "idle";
    this.stage.setSpeedScale(1);
    for (const id of this.chars) this.stage.haltChar(id);
    this.stage.setCharsActive(false);
    const tail = this.pinTail();
    if (!this.pin.firstChild) {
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
    }
    this.metricsKey = "";
    this.positionText();
  }

  /** 角色入场：从两侧屏外走进来（direct = 快进时直接落到目标站位）。 */
  private enterChars(direct: boolean, section: PoemChoreoSection = "default"): void {
    if (!this.entered) {
      this.entered = true;
      this.onMapDeparted?.();
    }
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

  /** 站位（世界坐标）：随段落切换常规边距 / 观演边距 / 靠拢边距 / 终幕对称谢幕位。 */
  private stationOf(index: number, section: PoemChoreoSection): Vec2 {
    const world = this.stage.world;
    const area = world.effectiveArea();
    const stations = this.choreo.stationsForProgress(section);
    const st = stations[index] ?? stations[0];
    return world.screenToWorld({ x: area.x + area.w * st.fx, y: area.y + area.h * st.fy });
  }

  /** 角色走位与轻量编排：醒来收尾阶段双角色完全静止（不走动不滑动），仅保持轻眨眼致意。 */
  private updateCharacters(now: number, section: PoemChoreoSection): void {
    if (!this.entered) return;
    if (section === "curtain") {
      this.choreo.tick(now, "curtain", 1);
      return;
    }
    if (section === "watching") {
      this.chars.forEach((id, i) => this.stage.walkToStation(id, this.stationOf(i, section)));
      this.choreo.tick(now, section, this.speed);
      return;
    }
    this.chars.forEach((id, i) => this.stage.trackStation(id, this.stationOf(i, section)));
    this.choreo.tick(now, section, this.speed);
  }

  private updateHint(): void {
    if (this.phase === "hold" || this.phase === "done") {
      this.hint.textContent = "";
      return;
    }
    const back = keyName(loadSettings().keymap.back);
    this.hint.textContent = `按任意键${this.speed === 1 ? "加速" : "恢复"} · ${back} 跳过`;
  }

  /** 收场：字幕淡出，镜头回追踪模式并推近到两个角色（随后的退场转场
   *  从这里接续，不走「镜头跳回关卡取景」的回头路）。 */
  private finish(): void {
    if (this.phase === "done") return;
    this.phase = "done";
    const untouched = !this.touchedPlayback;
    this.disposeActiveDemo();
    this.choreo.reset();
    this.stage.setCharsActive(true);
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
    this.atmosphere.canvas.classList.add("fade");
    this.el.classList.add("fade");
    this.pin.classList.add("fade");
    this.hint.classList.add("fade");
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.dispose();
      this.onDone({ untouched });
    }, FADE_MS);
  }
}
