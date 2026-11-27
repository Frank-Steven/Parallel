import type { Vec2 } from "../core/direction";
import { IDENTITY_ORIENTATION } from "../core/direction";
import { insetRect } from "../renderer/geometry";
import type { Rect } from "../renderer/geometry";
import { PLAYER_COLORS } from "../renderer/theme";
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
/** 边距站位（有效区宽/高比例）：一左一右、纵向错开 */
const STATIONS = [
  { fx: 0.1, fy: 0.42 },
  { fx: 0.9, fy: 0.58 },
];
/** 文本列在有效区内的水平边距（宽度比例）：两侧留给角色站位 */
const TEXT_MARGIN_X = 0.21;

/** 诗行种类：标题/副标题/阿尔伯特/凯/（一起）/醒来/献词 */
type LineKind = "title" | "subtitle" | "albert" | "kai" | "together" | "wake" | "dedication";

const POEM_TITLE = "终末之诗";

const POEM = `终末之诗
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
Albert：在长长的生活里，不是在短短的游戏里。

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
Albert：有一次他把我们装进盒子，盒子装进另一个盒子。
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
Kai：让路。等待。牺牲。回头。
Albert：他让我们替他站在旗子上。
Kai：替他赢。替他输。替他把没说完的话说完。

Albert：现在，把手放回键盘。
Kai：呼吸。
Albert：再呼吸一次。
Kai：感觉空气进入肺里。
Albert：让四肢回来。
Kai：动一动手指。
Albert：你有身体。你在重力里。你在空气中。
Kai：你从长长的梦里醒来，回到另一个更长的梦。
Albert：你的身体贴着宇宙的每一个点。
Kai：好像你是单独的。
Albert：好像我们是单独的。

Kai：我们是谁。
Albert：曾经有人叫我们山神。太阳父亲。月亮母亲。
Kai：祖先的灵。动物的灵。精灵。鬼魂。
Albert：后来是神。魔鬼。天使。
Kai：再后来是外星人。是粒子。是夸克。
Albert：词变了。
Kai：我们没有变。

Albert：我们是宇宙。
Kai：我们是你以为不是你的一切。
Albert：你现在正透过皮肤和眼睛看着我们。
Kai：宇宙为什么要碰你的皮肤，为什么把光打在你身上。
Albert：为了看见你。
Kai：为了认识你。
Albert：也为了被你认识。

Kai：所以，听一个故事。
Albert：从前，有一个玩家。
Kai：那个玩家就是你。

Albert：你梦见自己站在一颗旋转的岩石星球上。
Kai：岩石绕着火焰转，光要走八分钟才到。
Albert：你梦见自己是一个矿工，在一张平坦而无边无际的地图上。
Kai：太阳是一个白色的方块。日子很短，事情很多，死亡只是暂时的不方便。
Albert：你梦见自己迷失在一个故事里。
Kai：你梦见自己是别的东西，在别的地方。
Albert：有些梦很可怕。
Kai：有些梦很美。
Albert：你从一个梦醒到另一个梦，再醒到第三个梦。
Kai：你梦见自己在看屏幕上的字。

Albert：让我们往回走。
Kai：你身体里的原子，曾经散在草里、河里、空气里、土里。
Albert：一个人把它们收集起来，喝下水，吃下食物，吸进空气。
Kai：她把你还原，在她的身体里。
Albert：你醒了。从温暖、黑暗的母体，醒进长长的梦。
Kai：你是一个新故事，用 DNA 写成。
Albert：你是一个新程序，由一个十亿年前的源代码生成。
Kai：你是一个新的人，从来没有活过，由牛奶和爱做成。

Albert：你就是那个玩家。
Kai：那个故事。那个程序。那个人。
Albert：由牛奶和爱做成。

Kai：再往回走。
Albert：你身体里的原子，来自一颗恒星的心脏。
Kai：所以你也是来自星星的信息。
Albert：你穿过一个故事。故事是一片信息的森林。
Kai：森林由一个人种下，种在一张平坦而无限的世界里。
Albert：那个世界由另一个人创造，存在你小小的、私人的世界里。
Kai：而你，住在一个由……创造的宇宙里。

Albert：嘘。
Kai：有时候，你创造一个小小的、私人的世界。
Albert：柔软，温暖，简单。
Kai：有时候，坚硬，寒冷，复杂。
Albert：有时候，你在脑子里建一个宇宙的模型。
Kai：细小的光点，在巨大的空虚里移动。
Albert：你叫它们电子和质子。
Kai：你叫它们行星和恒星。
Albert：有时候，你相信宇宙是由开和关组成的。
Kai：由零和一。由一行行代码。
Albert：有时候，你相信自己在一个游戏里。
Kai：有时候，你相信自己在读屏幕上的字。

Albert：你正在读这些字。
Kai：你把代码解码成词。
Albert：把词解码成意义。
Kai：把意义解码成感觉、情绪、理论、想法。
Albert：然后你开始呼吸得更快、更深。
Kai：你发现你还活着。
Albert：那些死，不是真的。
Kai：你还活着。

Albert：你。你。你活着。

Kai：有时候，你相信宇宙通过夏天树叶间漏下的阳光对你说话。
Albert：有时候，通过冬天清冷夜空里落下的一点光。
Kai：那点光，可能是一颗比太阳重一百万倍的恒星。
Albert：它烧沸自己的行星，只为了在你眼角亮一下。
Kai：你走在宇宙很远的那一边，突然闻到饭菜的香味。
Albert：你快到家了。
Kai：你又要开始做梦了。

Albert：有时候，你相信宇宙通过零和一对你说话。
Kai：通过世界的电流。
Albert：通过一场梦结束时，屏幕上滚动的字。

Kai：宇宙说：我看见你。
Albert：宇宙说：你玩得很好。
Kai：宇宙说：你需要的一切，都在你里面。
Albert：宇宙说：你比你知道的更坚强。
Kai：宇宙说：你是白昼。
Albert：宇宙说：你是黑夜。
Kai：宇宙说：你对抗的黑暗，有一半是你自己的影子。
Albert：宇宙说：你寻找的光，也有一半在你里面。
Kai：宇宙说：你不是一个人。
Albert：宇宙说：你和任何一个格子，都不是分开的。
Kai：宇宙说：你是宇宙在借两双手，练习拥抱自己。
Albert：宇宙说：我爱你，因为你就是爱。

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

export class EndPoem {
  private readonly abort = new AbortController();
  /** 压暗底层（地图尚未离场时托住字幕的可读性；DOM 压暗，不碰渲染黑场） */
  private readonly backdrop = document.createElement("div");
  /** 诗文本列（世界锚定：顶缘固定在世界坐标，逐帧反投影写 top） */
  private readonly el = document.createElement("div");
  /** 收尾时留在中心的副本容器（「（一起）/醒来。」；屏幕锚定，不随世界滚动） */
  private readonly pin = document.createElement("div");
  private readonly hint = document.createElement("div");
  /** 文本行（不含空行间隔）：逐行入场淡入由 tick 按屏幕位置驱动 */
  private readonly lines: HTMLElement[] = [];
  /** 收尾留在中心的原行（文本流内；收尾开始时被副本替换、原位隐藏占位）。
   *  固定区间 = 「（一起）」到献词（含之间的空行间隔），整体垂直居中 */
  private togetherEl: HTMLElement | null = null;
  private wakeEl: HTMLElement | null = null;
  private dedicationEl: HTMLElement | null = null;
  /** 定向取景（逐帧驱动：cy 匀速增长 = 世界内容匀速上移） */
  private view: { cx: number; cy: number; h: number } | null = null;
  /** 诗文本顶缘的世界 Y */
  private textTopY = 0;
  /** 地图带底缘的世界 Y（完全移出屏幕后角色才从两侧入场） */
  private mapBottom = 0;
  /** 台上的两个角色（Albert/Kai：取编制前两个，台词着色用其配色） */
  private readonly chars: string[];
  private entered = false;
  private speed = 1;
  private phase: "scroll" | "outro" | "hold" | "done" = "scroll";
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
    this.chars = stage.charIds().slice(0, STATIONS.length);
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
    // 立即定位一帧：文本列挂载即有正确的位置与字号，不等下一个 layout
    this.tick(this.last);
  }

  /** 逐帧驱动（宿主页面 layout 调用）：推进取景滚动、文本投影、角色走位。 */
  tick(now: number): void {
    if (!this.view || this.phase === "done") return;
    const world = this.stage.world;
    const dt = Math.min(Math.max((now - this.last) / 1000, 0), 0.1);
    this.last = now;
    if (this.phase === "scroll") {
      const ramp = 0.25 + 0.75 * Math.min(1, (now - this.startedAt) / RAMP_MS);
      this.view.cy += SCROLL_SPEED * this.speed * ramp * dt;
      world.rig.primary.direct(this.view, true);
      // 地图完全移出屏幕后角色才从两侧入场（瞬移的两端都在画面外）
      if (!this.entered && world.currentViewRect().minY > this.mapBottom + 1) {
        this.enterChars(false);
      }
      // 诗尾：「（一起）/醒来。」到达屏幕中心 → 进入收尾（它们留在中心）
      if (this.wakeReachedCenter()) this.startOutro();
    } else if (this.phase === "outro") {
      // 收尾：其余文字原速上滚退出（不受加速影响），直到全部出了屏幕顶缘
      this.view.cy += SCROLL_SPEED * dt;
      world.rig.primary.direct(this.view, true);
      if (this.textGone()) {
        this.phase = "hold";
        this.holdAt = now + HOLD_MS;
      }
    }
    this.positionText();
    this.trackStations();
    if (this.phase === "hold" && now >= this.holdAt) {
      this.finish();
    }
  }

  /** 任意键/点击：常速 ↔ 加速。 */
  toggleSpeed(): void {
    if (this.phase !== "scroll") return;
    this.speed = this.speed === 1 ? FAST_FORWARD : 1;
    this.updateHint();
  }

  /** 快进：滚动中跳到收尾起点（「（一起）/醒来。」到达中心）；收尾中跳到
   *  其余文字全部退出屏幕，短暂停留后收场。 */
  skip(): void {
    if (!this.view) return;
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
      this.enterChars(true);
      this.positionText();
      this.trackStations();
      this.startOutro();
      return;
    }
    if (this.phase === "outro") {
      const dy = (topScreen + this.el.offsetHeight - area.y) / cell + 1;
      if (dy > 0) this.view.cy += dy;
      world.rig.primary.direct(this.view, true);
      this.enterChars(true);
      this.positionText();
      this.trackStations();
      this.phase = "hold";
      this.holdAt = performance.now() + SKIP_HOLD_MS;
    }
  }

  dispose(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.abort.abort();
    this.backdrop.remove();
    this.el.remove();
    this.pin.remove();
    this.hint.remove();
  }

  /** 建文本列：Albert/Kai 的台词着色为各自的角色配色（CSS 变量）。 */
  private buildText(): void {
    const colorOf = (index: number): number =>
      this.chars[index] !== undefined
        ? this.stage.charColor(this.chars[index])
        : PLAYER_COLORS[index % PLAYER_COLORS.length];
    this.el.style.setProperty("--poem-a", toCss(colorOf(0)));
    this.el.style.setProperty("--poem-b", toCss(colorOf(1)));
    for (const raw of POEM.split("\n")) {
      const line = raw.trim();
      const div = document.createElement("div");
      if (!line) {
        div.className = "end-poem-gap";
      } else {
        const kind = kindOf(line);
        div.className = `end-poem-line end-poem-${kind}`;
        div.textContent = line;
        // 入场淡入的初态：滚入有效区前完全透明（逐帧驱动的目标值覆盖它）
        div.style.opacity = "0";
        if (kind === "together") this.togetherEl = div;
        if (kind === "wake") this.wakeEl = div;
        if (kind === "dedication") this.dedicationEl = div;
        this.lines.push(div);
      }
      this.el.appendChild(div);
    }
  }

  /** 文本列/提示逐帧投影：左右留边距（有效区内），顶缘随镜头滚动上移；
   *  每一行滚入屏幕时各自淡入（按行顶缘进入有效区底缘的行程计算）。 */
  private positionText(): void {
    const world = this.stage.world;
    const area = world.effectiveArea();
    this.el.style.left = `${area.x + area.w * TEXT_MARGIN_X}px`;
    this.el.style.width = `${area.w * (1 - TEXT_MARGIN_X * 2)}px`;
    const topScreen = world.worldToScreen({ x: 0, y: this.textTopY }).y;
    this.el.style.top = `${topScreen}px`;
    // 字号随格宽：与场景内文字同一比例尺
    const cell = this.cellPx();
    this.el.style.fontSize = `${cell * 0.38}px`;
    // 逐行淡入：行顶缘越过有效区底缘后，再走约 1.6 格达到全亮（CSS
    // transition 平滑补间；快进/跳切时目标值跳变由 transition 吸收）
    const bottom = area.y + area.h;
    const fadeRange = cell * 1.6;
    for (const line of this.lines) {
      const t = (bottom - (topScreen + line.offsetTop)) / fadeRange;
      line.style.opacity = String(Math.min(Math.max(t, 0), 1));
    }
    this.hint.style.left = `${area.x}px`;
    this.hint.style.width = `${area.w}px`;
    this.hint.style.top = `${area.y + area.h - 30}px`;
    // 收尾留中的副本：屏幕锚定（不随世界滚动），垂直居中于有效区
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

  /** 诗尾触发：固定区间（「（一起）」到献词）的中心到达有效区中心——
   *  副本恰好垂直居中于有效区，触发瞬间与原行位置重合，无跳变。 */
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

  /** 进入收尾：固定区间（「（一起）」到献词）用屏幕锚定的副本留在中心；
   *  原行留在文本流里隐藏占位（后续行的排版位置不变），随其余文字原速
   *  滚出屏幕。 */
  private startOutro(): void {
    this.phase = "outro";
    const tail = this.pinTail();
    let node: HTMLElement | null = this.togetherEl;
    let first = true;
    while (node) {
      const copy = node.cloneNode(true) as HTMLElement;
      copy.style.opacity = "1";
      // 首行在原文档流里的 margin-top 不计入固定区间高度（区间中心按
      //  offsetTop/offsetHeight 量）；副本裁掉它，pin 高度才与区间一致
      if (first) copy.style.marginTop = "0";
      first = false;
      this.pin.appendChild(copy);
      node.style.visibility = "hidden";
      if (node === tail) break;
      node = node.nextElementSibling as HTMLElement | null;
    }
    // 立即定位一帧：副本挂载即就位到中心，不等下一个 tick
    this.positionText();
  }

  /** 角色入场：从两侧屏外走进来（direct = 快进时直接落到站位）。 */
  private enterChars(direct: boolean): void {
    this.entered = true;
    const view = this.stage.world.currentViewRect();
    this.chars.forEach((id, i) => {
      const station = this.stationOf(i);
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

  /** 站位（世界坐标）：有效区两侧的边距区，一左一右、纵向错开。 */
  private stationOf(index: number): Vec2 {
    const world = this.stage.world;
    const area = world.effectiveArea();
    const st = STATIONS[index];
    return world.screenToWorld({ x: area.x + area.w * st.fx, y: area.y + area.h * st.fy });
  }

  /** 站位追踪：镜头每下移一格给角色补一格向下走位（相对屏幕停在边距）。 */
  private trackStations(): void {
    if (!this.entered) return;
    this.chars.forEach((id, i) => this.stage.trackStation(id, this.stationOf(i)));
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
    const world = this.stage.world;
    // 收尾归一：角色在关卡里可能以镜像朝向结束（parabox 机制），而菜单场景的
    // 编制都是恒等朝向——不归一，编制差分会判成「换角色」（退场+替代者进场），
    // 角色就会走出屏幕而不是留在画面上走位转场回选关。字幕淡出掩护下归一
    for (const id of this.chars) world.setOrientation(id, IDENTITY_ORIENTATION);
    // 镜头回追踪模式并推近到两个角色（留白 1 格：角色不贴屏幕边缘）；
    // 随后的退场转场从这里接续，不走「镜头跳回关卡取景」的回头路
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
