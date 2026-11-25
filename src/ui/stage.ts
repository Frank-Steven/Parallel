import { cellKey, sameCell, sameOrientation, IDENTITY_ORIENTATION } from "../core/direction";
import { Direction } from "../core/direction";
import type { Orientation, Vec2 } from "../core/direction";
import { boundingRect, rectCenter } from "../renderer/geometry";
import type { Rect } from "../renderer/geometry";
import type { WorldRenderer } from "../renderer/world";
import { Character, DEFAULT_STEP_INTERVALS } from "./character";
import type { CharacterSpec } from "./character";
import {
  findPath,
  findPathToRegion,
  nearestOpenCell,
  stationsAround,
} from "./way-finder";

/**
 * 舞台：常驻世界 + 常驻角色们（数量不限，见 character.ts）。
 * 提供走位（寻路）、推箱、挤压、闲置游走能力；障碍只有「不可进入的格子」
 * 一种东西：边界之外 / 地形实心格 / 动态机关格 / 箱子（见 blocked）。
 * 所有场景共用这一个舞台——角色在场景之间连续存在，转场编排见 scene.ts。
 */

/** 角色挤压后操作生效的延迟（毫秒） */
const EFFECT_DELAY = 400;
/** 被其他角色挡住多久后绕行（毫秒） */
const DETOUR_AFTER = 400;
/** 闲置多久后开始随意走动（毫秒）：脚步间隔越大越懒 */
const WANDER_AFTER = 5000;

/** 进场信息：新角色从画面外走进来的全部参数（黑场盖满后由 releaseEntrances 统一放行；换角色时与旧角色同侧）。 */
interface Entrance {
  char: Character;
  spec: CharacterSpec;
  orientation: Orientation;
  /** 进场侧（换角色时与旧角色的出场侧相同：从同一侧画面外走进来） */
  side?: -1 | 1;
}

/** 走位/退场的占位判定阈值（格心距）：角色身体宽约 0.7 格，中心距小于此值即视觉重叠。 */
const OVERLAP_DIST = 0.75;

/**
 * 占位重叠判定：转场走位带小数偏移（收拢贴位/偏移收敛），等值比较（sameCell）
 * 在小数坐标下几乎永不命中、防重叠形同虚设——按格心距判定（切比雪夫距离）。
 */
function occupying(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) < OVERLAP_DIST && Math.abs(a.y - b.y) < OVERLAP_DIST;
}

/** 水平直走出/走进画面的路径（不含起点，含终点；转场走位中无遮拦，直线即可）。 */
function straightPathTo(from: Vec2, to: Vec2): Vec2[] {
  const path: Vec2[] = [];
  const dir = Math.sign(to.x - from.x);
  for (let x = from.x + dir; dir > 0 ? x <= to.x : x >= to.x; x += dir) {
    path.push({ x, y: from.y });
  }
  return path;
}

export class Stage {
  readonly effects: WorldRenderer["effects"];
  private characters: Character[] = [];
  /** 本次转场是否有新角色进场（用于「亮相」：到位后停留片刻再揭示） */
  private hadEntrance = false;
  /** 退场中的角色：走出画面后移除；换角色时携带新角色的进场信息。
   *  pos 随行更新：退场角色对其他角色的走位仍然是障碍（避免转场中穿过它） */
  private exiting: {
    id: string;
    pos: Vec2;
    path: Vec2[];
    stepInterval: number;
    lastStep: number;
    /** 去路被其他角色占住的起始时间（垂直换行绕行用） */
    blockedSince: number | null;
    enter?: Entrance;
  }[] = [];
  /** 待进场的新角色：黑场中登记，黑场盖满后由 releaseEntrances 放行（揭示前到位） */
  private pendingEntrances: Entrance[] = [];
  /** 进场已放行（黑场盖满后）：此后再登记的进场（换角色的替代者）立即出发 */
  private entrancesReleased = false;
  /** 放行进场的「画面外」基准视野（当前视野 ∪ 揭示视野） */
  private entranceView: Rect = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  /** 换角色时预创建的新角色（退场开始时创建，黑场换岛编制调整时入列） */
  private readonly preRegistered = new Map<
    string,
    { char: Character; spec: CharacterSpec; orientation: Orientation }
  >();
  /** 当前可活动范围（边界之外一律阻挡） */
  private bounds: Rect = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  /** 地形实心格（当前场景，转场黑场中清空） */
  private staticWalls = new Set<string>();
  /** 随场景内容变化的实心格（如设置页当前子页面的机关） */
  private dynamicWalls = new Set<string>();
  /** 登记的箱子位置；在 activeBoxes 中的箱子是障碍（当前子页面的） */
  private readonly boxCells = new Map<string, Vec2>();
  private activeBoxes = new Set<string>();
  /** 闲置游走不踩的格子（踏板可行走，但不在上面停留） */
  private noWander = new Set<string>();
  /** 角色是否自主行动（走位/游走/交互）；关卡内由游戏规则驱动，舞台停摆 */
  private charsActive = true;
  /** 转场走位中：岛屿已经撤下/尚未亮起，边界不构成阻挡（角色连续地走向新站位） */
  private traveling = false;
  private speedScale = 1;
  private squeezing = false;
  private pendingInteraction: { rect: Rect; effect: () => void; onCancel?: () => void } | null = null;
  /** 排队的交互任务（如连续点击多个踏板；当前交互完成后依次执行） */
  private readonly jobs: (() => void)[] = [];
  private readonly idleCallbacks: (() => void)[] = [];
  private readonly timeouts = new Set<number>();
  private readonly timer: number;

  constructor(readonly world: WorldRenderer) {
    this.effects = world.effects;
    this.timer = window.setInterval(() => this.tick(), 50);
  }

  dispose(): void {
    window.clearInterval(this.timer);
    for (const id of this.timeouts) window.clearTimeout(id);
  }

  later(fn: () => void, ms: number): void {
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      fn();
    }, ms);
    this.timeouts.add(id);
  }

  /** 角色配色（含尚未进场的角色：换角色的替代者沿用旧配色、新角色按编制下标配色）。 */
  charColor(id: string): number {
    return (
      this.characters.find((char) => char.id === id)?.color ?? this.world.playerColor(id)
    );
  }

  // ---------- 障碍 ----------

  /** 不可进入 = 边界之外（转场走位中豁免）/ 地形实心 / 动态实心 /（激活时的）箱子。 */
  private blocked(x: number, y: number): boolean {
    if (
      !this.traveling &&
      (x < this.bounds.minX || x > this.bounds.maxX || y < this.bounds.minY || y > this.bounds.maxY)
    ) {
      return true;
    }
    const key = `${x},${y}`;
    if (this.staticWalls.has(key) || this.dynamicWalls.has(key)) return true;
    if (this.activeBoxes.size > 0) {
      for (const [id, cell] of this.boxCells) {
        if (this.activeBoxes.has(id) && cell.x === x && cell.y === y) return true;
      }
    }
    return false;
  }

  setBounds(bounds: Rect): void {
    this.bounds = bounds;
  }

  /** 设防：场景亮起后，地形实心格成为障碍。 */
  setStaticWalls(cells: Vec2[]): void {
    this.staticWalls = new Set(cells.map(cellKey));
  }

  /** 撤防：转场黑场中清空一切障碍，角色在新场景边界内自由走位。 */
  clearWalls(): void {
    this.staticWalls.clear();
    this.dynamicWalls.clear();
    this.noWander = new Set();
    this.activeBoxes.clear();
  }

  /** 设置随内容变化的实心格（设置页当前子页面的实心机关；音量页为空）。 */
  setDynamicWalls(cells: Vec2[]): void {
    this.dynamicWalls = new Set(cells.map(cellKey));
  }

  /** 作为障碍的箱子（当前子页面的；空 = 箱子不阻挡，隐藏子页面的箱子
   *  仍在登记表中但不妨碍走位）。 */
  setActiveBoxes(ids: string[]): void {
    this.activeBoxes = new Set(ids);
  }

  /** 登记可推的箱子。 */
  trackBox(id: string, cell: Vec2): void {
    this.boxCells.set(id, { ...cell });
  }

  boxCell(boxId: string): Vec2 | undefined {
    const cell = this.boxCells.get(boxId);
    return cell ? { ...cell } : undefined;
  }

  /** 设置闲置游走不踩的格子。 */
  setNoWander(cells: Vec2[]): void {
    this.noWander = new Set(cells.map(cellKey));
  }

  // ---------- 角色编制 ----------

  /**
   * 转场开始（世界仍可见）时先退场：不留任（删减/朝向不同被取代）的角色立即
   * 径直走向画面外——观众看着它走出屏幕边缘才消失。view 取「当前视野 ∪ 揭示
   * 视野」，保证转场全程（变焦拉近→揭示拉远）它都在画面外才移除。
   * 换角色的新角色在此预创建（held 待进场），编制调整（ensureCharacters）时入列。
   */
  beginRosterExit(specs: CharacterSpec[], view: Rect): void {
    const now = performance.now();
    const roster = new Map(specs.map((spec) => [spec.id, spec]));
    const staying: Character[] = [];
    for (const char of this.characters) {
      const spec = roster.get(char.id);
      const orientation = spec?.orientation ?? IDENTITY_ORIENTATION;
      const current = this.world.orientationOf(char.id) ?? IDENTITY_ORIENTATION;
      if (spec && sameOrientation(current, orientation)) {
        staying.push(char);
        continue;
      }
      if (spec) {
        // 换角色（同 id 不同朝向 = 镜中的另一个角色）：沿用配色，之后从同侧进场
        const replacement = new Character(spec.id, spec, specs.indexOf(spec));
        replacement.color = this.world.playerColor(spec.id);
        replacement.held = true;
        replacement.offstage = true;
        this.preRegistered.set(spec.id, { char: replacement, spec, orientation });
        this.startExit(char, now, view, {
          char: replacement,
          spec,
          orientation,
        });
      } else {
        this.startExit(char, now, view);
      }
    }
    this.characters = staying;
  }

  /**
   * 按场景编制调整角色（黑场掩护下调用）：保留的角色连续存在、从当前位置走位；
   * 新角色登记为待进场，黑场盖满后由 releaseEntrances 从画面外走进来（揭示前到位）。
   * （不留任的角色已在 beginRosterExit 走向画面外。）
   */
  ensureCharacters(specs: CharacterSpec[]): void {
    const now = performance.now();
    const previous = new Map(this.characters.map((char) => [char.id, char]));
    const next: Character[] = [];
    specs.forEach((spec, index) => {
      const orientation = spec.orientation ?? IDENTITY_ORIENTATION;
      const pre = this.preRegistered.get(spec.id);
      if (pre) {
        // 换角色的替代者：转场开始时已预创建（旧角色正在退场，走完转为待进场）
        this.preRegistered.delete(spec.id);
        pre.char.region = spec.region;
        pre.char.stepInterval =
          spec.stepInterval ?? DEFAULT_STEP_INTERVALS[index % DEFAULT_STEP_INTERVALS.length];
        next.push(pre.char);
        return;
      }
      const existing = previous.get(spec.id);
      const current = this.world.orientationOf(spec.id) ?? IDENTITY_ORIENTATION;
      if (existing && sameOrientation(current, orientation)) {
        existing.region = spec.region;
        // 场景未指定脚步间隔时恢复默认（如离开设置岛后 B 不再加速）
        existing.stepInterval =
          spec.stepInterval ?? DEFAULT_STEP_INTERVALS[index % DEFAULT_STEP_INTERVALS.length];
        next.push(existing);
        return;
      }
      // 新角色：登记为待进场（入场位置/路径在黑场盖满放行时按并集视野计算）
      const char = new Character(spec.id, spec, index);
      char.held = true;
      char.offstage = true;
      next.push(char);
      if (existing) {
        // 兜底：转场开始未预退场（正常流程不会发生），旧角色黑场中退场
        char.color = this.world.playerColor(spec.id);
        this.startExit(existing, now, this.world.currentViewRect(), {
          char,
          spec,
          orientation,
        });
      } else {
        this.pendingEntrances.push({ char, spec, orientation });
      }
    });
    // 纯删减兜底：旧角色走出画面后移除（排除已在退场中的）
    for (const char of previous.values()) {
      if (
        !specs.some((spec) => spec.id === char.id) &&
        !this.exiting.some((exit) => exit.id === char.id)
      ) {
        this.startExit(char, now, this.world.currentViewRect());
      }
    }
    this.preRegistered.clear();
    this.characters = next;
  }

  /** 旧角色退场：径直走向 view 之外一段距离（记录出场侧，换角色的新角色从同侧进场）。 */
  private startExit(char: Character, now: number, view: Rect, enter?: Entrance): void {
    const side = char.pos.x <= (view.minX + view.maxX) / 2 ? -1 : 1;
    const exitPoint = {
      x: side < 0 ? Math.floor(view.minX) - 3 : Math.ceil(view.maxX) + 3,
      y: char.pos.y,
    };
    // 退场角色属于旧世界：压到黑场遮罩之下，随世界一起变暗——否则常亮的
    // 它在黑场里独自赶路，换角色时被读作「新角色出现后又飘出屏幕」
    this.world.setEntityShaded(char.id, true);
    this.exiting.push({
      id: char.id,
      pos: { ...char.pos },
      path: straightPathTo(char.pos, exitPoint),
      // 退场提速：黑场不宜被长距离退场拖长（也决定换角色替代者何时能进场）
      stepInterval: Math.min(char.stepInterval, 90),
      lastStep: now,
      blockedSince: null,
      enter: enter ? { ...enter, side } : undefined,
    });
  }

  /**
   * 黑场盖满后：待进场的新角色从画面外（当前视野 ∪ 揭示视野之外）走进来，
   * 揭示前到位——揭示时新岛与角色一起出现，没有角色在亮起的画面里赶路。
   * 此后再登记的进场（换角色的替代者等旧实例走出画面）立即出发，不再排队。
   */
  releaseEntrances(view: Rect): void {
    this.entrancesReleased = true;
    this.entranceView = view;
    if (this.pendingEntrances.length === 0) return;
    const now = performance.now();
    for (const enter of this.pendingEntrances.splice(0)) this.startEnter(enter, now, view);
  }

  /** 转场站位的中心格（进场落点/镜头对焦用；站位是范围而非点）。 */
  private stationOf(spec: CharacterSpec): Vec2 {
    return {
      x: Math.round((spec.target.minX + spec.target.maxX) / 2),
      y: Math.round((spec.target.minY + spec.target.maxY) / 2),
    };
  }

  /** 新角色进场：从画面外（指定侧）走到站位范围内最近的格子。 */
  private startEnter(enter: Entrance, now: number, view: Rect): void {
    const { char, spec } = enter;
    this.hadEntrance = true;
    const station = this.stationOf(spec);
    const side = enter.side ?? (station.x <= (view.minX + view.maxX) / 2 ? -1 : 1);
    const entry = {
      x: side < 0 ? Math.floor(view.minX) - 3 : Math.ceil(view.maxX) + 3,
      y: station.y,
    };
    char.pos = { ...entry };
    char.held = false;
    char.region = spec.region;
    this.world.addPlayer(char.id, entry, char.color);
    this.world.teleportEntity(char.id, entry);
    this.world.setOrientation(char.id, enter.orientation);
    // 进场允许穿越界外与地形（转场表现：从画面外径直走进来）；限制搜索范围防无界寻路
    const outOfReach = (x: number, y: number) =>
      x < view.minX - 5 || x > view.maxX + 5 || y < view.minY - 5 || y > view.maxY + 5;
    // 与 walkToTargets 相同的整数化寻路 + 终点小数偏移吸收（点站位带小数时
    // 走位终点就是最终地图上的精确位置；入口本身是整数格，无需吸收起点偏移）
    const region = {
      minX: Math.round(spec.target.minX),
      minY: Math.round(spec.target.minY),
      maxX: Math.round(spec.target.maxX),
      maxY: Math.round(spec.target.maxY),
    };
    const exact =
      spec.target.minX === spec.target.maxX && spec.target.minY === spec.target.maxY
        ? { x: spec.target.minX, y: spec.target.minY }
        : null;
    const path = findPathToRegion(outOfReach, entry, region, []);
    if (path.length === 0) {
      char.offstage = false; // 入口即站位（极端）：直接算到场
    } else {
      const endCell = path[path.length - 1];
      const endOff = exact
        ? { x: exact.x - endCell.x, y: exact.y - endCell.y }
        : { x: 0, y: 0 };
      char.path = path.map((p, i) => {
        const t = (i + 1) / path.length;
        return { x: p.x + endOff.x * t, y: p.y + endOff.y * t };
      });
    }
    char.lastStep = now;
    char.idleSince = now;
  }

  /** 立即放置角色（仅启动直落使用，画面尚未呈现，不构成可见瞬移）。 */
  placeCharacters(specs: CharacterSpec[]): void {
    this.exiting.length = 0;
    this.pendingEntrances.length = 0;
    this.preRegistered.clear();
    this.hadEntrance = false;
    this.entrancesReleased = false;
    this.world.removePlayersExcept(new Set(specs.map((spec) => spec.id)));
    const previous = new Map(this.characters.map((char) => [char.id, char]));
    const now = performance.now();
    this.characters = specs.map((spec, index) => {
      let char = previous.get(spec.id);
      if (!char) {
        char = new Character(spec.id, spec, index);
        this.world.addPlayer(spec.id, spec.spawn, char.color);
      }
      char.pos = { ...spec.spawn };
      char.halt();
      char.held = false;
      char.offstage = false;
      char.region = spec.region;
      char.stepInterval =
        spec.stepInterval ?? DEFAULT_STEP_INTERVALS[index % DEFAULT_STEP_INTERVALS.length];
      char.idleSince = now;
      this.world.teleportEntity(char.id, char.pos);
      this.world.setOrientation(spec.id, spec.orientation ?? IDENTITY_ORIENTATION);
      return char;
    });
  }

  /** 角色各自寻路到站位范围内最近的格子（转场站位是范围而非点）。 */
  walkToTargets(specs: CharacterSpec[]): void {
    const now = performance.now();
    const blocked = (x: number, y: number) => this.blocked(x, y);
    this.characters.forEach((char, i) => {
      const spec = specs[i];
      // 待进场的角色放行时才走位（见 releaseEntrances）
      if (!spec || char.held) return;
      char.region = spec.region;
      // 占位按取整格计算：转场走位带小数偏移，cellKey 等值匹配对小数坐标失效
      const others = this.characters
        .filter((c) => c !== char)
        .map((c) => ({ x: Math.round(c.pos.x), y: Math.round(c.pos.y) }));
      // 两端小数偏移吸收（世界排布镜像槽位布局时出生点带小数，走位终点必须
      // 就是最终地图上的位置）：BFS 按整数格寻路（就近取整，小数起点永远踩
      // 不到整数格，会把搜索跑爆），起点与终点的小数偏移沿路径线性收敛——
      // 每步大致沿轴移动且偏移逐步归零，最后一步正好落在精确终点，揭示时
      // 与平铺槽位逐像素对齐，全程无突变
      const region = {
        minX: Math.round(spec.target.minX),
        minY: Math.round(spec.target.minY),
        maxX: Math.round(spec.target.maxX),
        maxY: Math.round(spec.target.maxY),
      };
      // 点站位才有「精确终点」（范围站位走到范围内最近的格子即可）
      const exact =
        spec.target.minX === spec.target.maxX && spec.target.minY === spec.target.maxY
          ? { x: spec.target.minX, y: spec.target.minY }
          : null;
      const start = { x: Math.round(char.pos.x), y: Math.round(char.pos.y) };
      const path = findPathToRegion(blocked, start, region, others);
      if (path.length === 0) {
        // 取整起点已在站位范围内：滑步收敛掉偏移（有精确终点就落到精确终点）
        char.path =
          exact && (char.pos.x !== exact.x || char.pos.y !== exact.y)
            ? [exact]
            : Number.isInteger(char.pos.x) && Number.isInteger(char.pos.y)
              ? []
              : [start];
      } else {
        const startOff = { x: char.pos.x - start.x, y: char.pos.y - start.y };
        const endCell = path[path.length - 1];
        const endOff = exact
          ? { x: exact.x - endCell.x, y: exact.y - endCell.y }
          : { x: 0, y: 0 };
        char.path = path.map((p, i) => {
          const t = (i + 1) / path.length;
          return {
            x: p.x + startOff.x * (1 - t) + endOff.x * t,
            y: p.y + startOff.y * (1 - t) + endOff.y * t,
          };
        });
      }
      char.idleSince = now;
    });
  }

  /** 把关卡内角色的实际位置同步回舞台角色（转场走位从正确的位置出发）。 */
  syncCharPositions(positions: ReadonlyMap<string, Vec2>): void {
    const now = performance.now();
    for (const char of this.characters) {
      const pos = positions.get(char.id);
      if (!pos) continue;
      char.pos = { ...pos };
      char.path = [];
      char.idleSince = now;
    }
  }

  /** 把角色连同网格瞬移到给定世界坐标（平铺拆回直渲的「画面位置不变」
   *  收拢：黑场中世界坐标系切换，角色在屏幕上的位置保持连续）。 */
  snapToPositions(positions: ReadonlyMap<string, Vec2>): void {
    const now = performance.now();
    for (const char of this.characters) {
      const pos = positions.get(char.id);
      if (!pos) continue;
      char.pos = { ...pos };
      char.path = [];
      char.idleSince = now;
      this.world.teleportEntity(char.id, pos);
    }
  }

  /** 转场走位模式：边界不构成阻挡（黑场中角色从旧岛位置连续走向新岛站位）。 */
  setTraveling(traveling: boolean): void {
    this.traveling = traveling;
  }

  /**
   * 转场变焦时镜头追踪的矩形：框住所有「场上角色」——留任角色取实时位置，
   * 进场中/待进场的新角色取站位（它从画面外走向站位，镜头始终框住它要
   * 走到的位置，走进来的全程留在画面里，而不是只对焦某一个角色）。
   * 退场角色不计入（它正走出画面，镜头不追，让它走出取景）。
   */
  charactersRect(): Rect {
    const points: Vec2[] = [];
    for (const char of this.characters) {
      if (!char.offstage) {
        points.push(char.pos);
        continue;
      }
      // 进场中：路径终点即站位；待进场（等放行/等旧角色退场完）：按编制算站位
      const station =
        char.path[char.path.length - 1] ?? this.pendingStation(char.id);
      if (station) points.push(station);
    }
    if (points.length === 0) return this.bounds; // 全员退场中：镜头留在旧岛
    return boundingRect(points);
  }

  /** 待进场角色的站位中心（登记在待进场队列/退场携带的进场信息/预创建表里）。 */
  private pendingStation(id: string): Vec2 | null {
    const enter =
      this.pendingEntrances.find((e) => e.char.id === id) ??
      this.exiting.find((e) => e.enter?.char.id === id)?.enter;
    if (enter) return this.stationOf(enter.spec);
    const pre = this.preRegistered.get(id);
    return pre ? this.stationOf(pre.spec) : null;
  }

  /**
   * 渲染位置对齐舞台逻辑位置（黑场掩护下、onSwapIn 之后调用）：场景的
   * onSwapIn 做规则同步（world.sync）时会把角色的补间目标甩到规则出生点
   * （多图关卡的条带远端），渲染位置随即 visibly 飞向出生点、再被舞台走位
   * 拉回——转场走位期间渲染必须跟随舞台。
   */
  reassertRenderPositions(): void {
    for (const char of this.characters) {
      if (char.held) continue; // 待进场角色放行时才落位（见 startEnter）
      this.world.teleportEntity(char.id, char.pos);
    }
  }

  /** 关卡内由游戏规则驱动角色：舞台角色逻辑停摆/恢复（游走、交互）。 */
  setCharsActive(active: boolean): void {
    this.charsActive = active;
    if (!active) {
      this.cancelInteraction();
      for (const char of this.characters) char.halt();
    }
  }

  /** 转场时的脚步加快比例（1 = 正常）。 */
  setSpeedScale(scale: number): void {
    this.speedScale = scale;
  }

  charIds(): string[] {
    return this.characters.map((char) => char.id);
  }

  // ---------- 交互 ----------

  /** 是否有进行中的交互（待挤压/挤压中/推箱）。 */
  isBusy(): boolean {
    return (
      this.pendingInteraction !== null ||
      this.squeezing ||
      this.characters.some((c) => c.pushSteps.length > 0)
    );
  }

  /** 是否处于不可打断的交互段落（挤压中/推箱；待交互仍可改目标）。 */
  interactionLocked(): boolean {
    return this.squeezing || this.characters.some((c) => c.pushSteps.length > 0);
  }

  /** 所有角色都停下后回调（转场走位、让位完成检测）。 */
  whenIdle(callback: () => void): void {
    this.idleCallbacks.push(callback);
  }

  /** 消费「本次转场有新角色进场」标记：读取并清零（亮相停顿用一次）。 */
  consumeEntrance(): boolean {
    const had = this.hadEntrance;
    this.hadEntrance = false;
    return had;
  }

  /**
   * 角色们走到矩形周围（悬停效果）。从周界站位中分配：先到先得最近站位，
   * 后来的角色在代价相当时偏向离已分配站位更远的站位（散开站两侧）。
   * 够不到的角色（如不连通的另一个区域）不参与。
   */
  walkAround(rect: Rect): void {
    // 转场中（含揭示后的进场走位）不响应悬停走位：进场路径不能被劫持
    if (this.traveling) return;
    if (this.pendingInteraction || this.characters.some((c) => c.pushSteps.length > 0)) return;
    const now = performance.now();
    const blocked = (x: number, y: number) => this.blocked(x, y);
    // 站位不能在文本块上（避免角色与文本重叠）
    const stations = stationsAround(rect).filter(
      (cell) => !blocked(cell.x, cell.y) && !this.noWander.has(cellKey(cell)),
    );
    const assigned: Vec2[] = [];
    for (const char of this.characters) {
      let best: { station: Vec2; path: Vec2[]; cost: number } | null = null;
      for (const station of stations) {
        if (assigned.some((a) => sameCell(a, station))) continue;
        const path = findPath(blocked, char.pos, station);
        if (path.length === 0 && !sameCell(char.pos, station)) continue;
        // 散开奖励：离已分配站位越远越好
        const spread = assigned.length
          ? Math.min(...assigned.map((a) => Math.abs(a.x - station.x) + Math.abs(a.y - station.y)))
          : 0;
        const cost = path.length - spread * 0.6;
        if (!best || cost < best.cost) best = { station, path, cost };
      }
      if (!best) continue;
      assigned.push(best.station);
      char.path = best.path;
      char.idleSince = now;
    }
  }

  /**
   * 站在矩形旁边的角色原地朝它挤一下（点击时的交互动作）。
   * 只有真正与块相邻的角色参与；够不到的角色不挤。
   */
  squeezeTowards(rect: Rect): void {
    for (const char of this.characters) {
      const direction = this.directionToRect(char.pos, rect);
      if (!direction) continue;
      char.path = [];
      this.world.nudge(char.id, direction);
    }
  }

  /** 角色与矩形相邻（曼哈顿距离 1）时，返回朝矩形挤压的方向，否则 null。 */
  private directionToRect(pos: Vec2, rect: Rect): Direction | null {
    if (pos.x >= rect.minX && pos.x <= rect.maxX) {
      if (pos.y === rect.minY - 1) return Direction.South;
      if (pos.y === rect.maxY + 1) return Direction.North;
      return null;
    }
    if (pos.y >= rect.minY && pos.y <= rect.maxY) {
      if (pos.x === rect.minX - 1) return Direction.East;
      if (pos.x === rect.maxX + 1) return Direction.West;
    }
    return null;
  }

  /**
   * 点击机关：显示临时指示器，角色先走到两侧（若未到位），到位后挤压，
   * 挤压完成后 effect 才生效——一切操作在角色交互之后生效。
   * 待交互阶段再次点击别处：直接改目标（打断，操作立即得到响应），
   * 旧目标的 onCancel 被调用（控件借此平息目标样式，如闪烁圆环）。
   */
  interact(rect: Rect, effect: () => void, onCancel?: () => void): void {
    if (this.interactionLocked()) return;
    this.cancelInteraction(); // 取消旧的待交互，walkAround 不被守卫拦住
    this.walkAround(rect);
    this.pendingInteraction = {
      rect,
      effect: () => {
        this.effects.hideIndicator();
        effect();
      },
      onCancel,
    };
    this.effects.showIndicator(rectCenter(rect));
  }

  /** 取消待交互（被新交互/推箱取代、舞台停摆、转场）：恢复目标样式。 */
  cancelInteraction(): void {
    const pending = this.pendingInteraction;
    if (!pending) return;
    this.pendingInteraction = null;
    this.effects.hideIndicator();
    pending.onCancel?.();
  }

  /** 停下指定角色手上的行动（走位/推箱；同组改目标换角色推箱时用）。 */
  haltChar(id: string): void {
    this.characters.find((c) => c.id === id)?.halt();
  }

  /** 找到能到达 target 的角色中路径最短的一个。 */
  pathForNearest(target: Vec2): { id: string; path: Vec2[] } | null {
    const blocked = (x: number, y: number) => this.blocked(x, y);
    let best: { id: string; path: Vec2[] } | null = null;
    for (const char of this.characters) {
      const path = findPath(blocked, char.pos, target);
      if (path.length === 0 && !sameCell(char.pos, target)) continue;
      if (!best || path.length < best.path.length) best = { id: char.id, path };
    }
    return best;
  }

  /** 让角色走到 approach 的终点后按 steps 逐步推箱，完成后回调。可打断旧的待交互/推箱。 */
  startPush(
    charId: string,
    boxId: string,
    approach: Vec2[],
    steps: { char: Vec2; box: Vec2 }[],
    onDone: () => void,
  ): void {
    this.cancelInteraction(); // 推箱取代旧的待交互
    const char = this.characters.find((c) => c.id === charId);
    if (!char) return;
    char.path = approach;
    char.pushSteps = steps;
    char.pushBoxId = boxId;
    char.onPushDone = onDone;
    char.idleSince = performance.now();
  }

  /**
   * 交互任务排队：快速连续点击多个机关时，先请求的不会被后请求的覆盖，
   * 等当前交互（待挤压/挤压/推箱）全部完成后依次执行。任务在执行时才
   * 计算路径（此时角色/箱子位置已更新）。
   */
  enqueueJob(job: () => void): void {
    this.jobs.push(job);
  }

  clearJobs(): void {
    this.jobs.length = 0;
  }

  /** 内容变化前让位：站在（或正走向）solid 格的角色，走到最近的安全格子。 */
  evacuate(forbidden: ReadonlySet<string>): void {
    const now = performance.now();
    const blocked = (x: number, y: number) => this.blocked(x, y);
    // 让位目的地也不能是文本格
    const avoid = new Set([...forbidden, ...this.noWander]);
    for (const char of this.characters) {
      const destination = char.path.length > 0 ? char.path[char.path.length - 1] : char.pos;
      const onSolid = forbidden.has(cellKey(char.pos)) || forbidden.has(cellKey(destination));
      if (!onSolid) continue;
      const others = new Set(
        this.characters.filter((c) => c !== char).map((c) => cellKey(c.pos)),
      );
      const target = nearestOpenCell(blocked, char.pos, new Set([...avoid, ...others]));
      if (target && !sameCell(target, char.pos)) {
        char.path = findPath(blocked, char.pos, target);
        char.idleSince = now;
      } else if (target) {
        char.path = [];
      }
    }
  }

  // ---------- 主循环 ----------

  private tick(): void {
    const now = performance.now();
    if (this.charsActive) {
      for (const char of this.characters) {
        if (char.held) continue; // 等旧角色走出画面后才进场走位
        // 避障对象包括正在退场的角色：走位不能穿过它（转场中旧角色尚未移除）
        const others: { pos: Vec2; path: Vec2[] }[] = [
          ...this.characters.filter((c) => c !== char),
          ...this.exiting,
        ];
        // 进场提速（与退场同理）：黑场不宜被画面外的长距离入场拖长
        const interval =
          (char.offstage ? Math.min(char.stepInterval, 120) : char.stepInterval) *
          this.speedScale;
        if (char.path.length > 0) {
          if (now - char.lastStep < interval) continue;
          // 不与其他角色重叠：对方正站在下一格就等它走开；
          // 等太久（对向相遇/对方停在路上）就绕开对方当前位置重新寻路
          const blocker = others.find((c) => occupying(c.pos, char.path[0]));
          if (blocker) {
            char.lastStep = now;
            if (char.blockedSince === null) char.blockedSince = now;
            const blockedFor = now - char.blockedSince;
            if (blockedFor > DETOUR_AFTER) {
              // 小数坐标下按取整格寻路（小数起点的 BFS 永远踩不到小数终点），
              // 起终点偏移沿路径线性收敛（同 walkToTargets）
              const destination = char.path[char.path.length - 1];
              const start = { x: Math.round(char.pos.x), y: Math.round(char.pos.y) };
              const goal = { x: Math.round(destination.x), y: Math.round(destination.y) };
              const blockedBy = (x: number, y: number) =>
                this.blocked(x, y) || occupying(blocker.pos, { x, y });
              const detour = findPath(blockedBy, start, goal);
              if (detour.length > 0) {
                const startOff = { x: char.pos.x - start.x, y: char.pos.y - start.y };
                const endOff = { x: destination.x - goal.x, y: destination.y - goal.y };
                char.path = detour.map((p, i) => {
                  const t = (i + 1) / detour.length;
                  return {
                    x: p.x + startOff.x * (1 - t) + endOff.x * t,
                    y: p.y + startOff.y * (1 - t) + endOff.y * t,
                  };
                });
                char.blockedSince = null;
              } else if (blockedFor > DETOUR_AFTER * 6) {
                // 绕行无果（极端，如终点被对方占据）：强行通过——短暂重叠好过
                // 转场被卡死（whenIdle 等不到空路径，与退场兜底一致）
                char.blockedSince = null;
                char.pos = char.path.shift()!;
                char.idleSince = now;
                this.world.moveEntity(char.id, char.pos);
                if (char.path.length === 0) char.offstage = false;
              }
            }
            continue;
          }
          char.blockedSince = null;
          const next = char.path.shift()!;
          char.pos = next;
          char.lastStep = now;
          char.idleSince = now;
          this.world.moveEntity(char.id, next);
          if (char.path.length === 0) char.offstage = false; // 进场到站
        } else if (char.pushSteps.length > 0) {
          if (now - char.lastStep < interval) continue;
          const step = char.pushSteps.shift()!;
          char.pos = step.char;
          char.lastStep = now;
          char.idleSince = now;
          this.world.moveEntity(char.id, step.char);
          if (char.pushBoxId) {
            this.world.moveEntity(char.pushBoxId, step.box);
            this.boxCells.set(char.pushBoxId, step.box);
          }
          if (char.pushSteps.length === 0) {
            char.pushBoxId = null;
            char.onPushDone?.();
            char.onPushDone = null;
          }
        } else if (!this.traveling && now - char.idleSince > WANDER_AFTER + char.stepInterval * 10) {
          // 闲置时随意走动（转场走位中不游走：边界未设防，可能走出画面）
          const target = this.randomFreeCell(char, others);
          if (target) char.path = findPath((x, y) => this.blocked(x, y), char.pos, target);
          char.idleSince = now;
        }
      }
    }

    // 退场走位：走出画面后移除；换角色的新角色转为进场（已放行则立即出发，
    // 否则待进场——黑场盖满放行后从同侧画面外走进来）。
    // 退场径直走向画面外，但不能穿过其他角色（留任/进场/其他退场）：
    // 去路被占就等它走开，等太久垂直换一行继续直出
    if (this.charsActive) {
      const occupiedByOther = (exit: (typeof this.exiting)[number], cell: Vec2) =>
        [...this.characters, ...this.exiting].some(
          (c) => c !== exit && occupying(c.pos, cell),
        );
      for (let i = this.exiting.length - 1; i >= 0; i--) {
        const exit = this.exiting[i];
        // 黑场已盖满：看不见的退场直接收尾——替代者立刻从画面外进场，不留
        // 「旧角色在黑暗里走半天才轮到新角色入场」的空窗
        if (exit.path.length > 0 && this.world.blackout.value() >= 0.98) {
          exit.path.length = 0;
        }
        if (exit.path.length > 0) {
          if (now - exit.lastStep < exit.stepInterval * this.speedScale) continue;
          if (occupiedByOther(exit, exit.path[0])) {
            exit.lastStep = now;
            if (exit.blockedSince === null) exit.blockedSince = now;
            if (now - exit.blockedSince > DETOUR_AFTER) {
              // 垂直绕行：换到上下空出的一行，之后继续径直走向画面外
              const exitX = exit.path[exit.path.length - 1].x;
              const sidestep = [exit.pos.y - 1, exit.pos.y + 1]
                .map((y) => ({ x: exit.pos.x, y }))
                .find((cell) => !occupiedByOther(exit, cell));
              if (sidestep) {
                exit.pos = sidestep;
                this.world.moveEntity(exit.id, exit.pos);
                exit.path = straightPathTo(exit.pos, { x: exitX, y: sidestep.y });
                exit.blockedSince = null;
              } else if (now - exit.blockedSince > DETOUR_AFTER * 6) {
                // 两侧都被堵死（极端）：继续走，优先保证转场不被卡死
                exit.blockedSince = null;
                exit.pos = exit.path.shift()!;
                this.world.moveEntity(exit.id, exit.pos);
              }
            }
            continue;
          }
          exit.blockedSince = null;
          exit.lastStep = now;
          exit.pos = exit.path.shift()!;
          this.world.moveEntity(exit.id, exit.pos);
        }
        if (exit.path.length > 0) continue;
        this.exiting.splice(i, 1);
        this.world.removePlayer(exit.id);
        if (exit.enter) {
          if (this.entrancesReleased) this.startEnter(exit.enter, now, this.entranceView);
          else this.pendingEntrances.push(exit.enter);
        }
      }
    }

    // 交互序列：角色到位 → 挤压 → 生效
    if (this.pendingInteraction && this.characters.every((c) => !c.busy)) {
      const { rect, effect } = this.pendingInteraction;
      this.pendingInteraction = null;
      this.squeezing = true;
      this.squeezeTowards(rect);
      this.later(() => {
        this.squeezing = false;
        effect();
      }, EFFECT_DELAY);
    }

    // 转场走位/让位完成检测（退场角色走出画面、进场角色到站才算全员到位；
    // 待进场 held 的角色不算阻碍——换角色的替代者要等旧实例走出画面才放行）
    if (
      this.idleCallbacks.length > 0 &&
      this.exiting.length === 0 &&
      this.characters.every((c) => c.held || !c.busy)
    ) {
      const callbacks = this.idleCallbacks.splice(0);
      for (const callback of callbacks) callback();
    }

    // 排队的交互任务：当前交互全部完成、角色停下后依次执行
    if (
      this.jobs.length > 0 &&
      !this.pendingInteraction &&
      !this.squeezing &&
      this.characters.every((c) => !c.busy)
    ) {
      this.jobs.shift()!();
    }
  }

  private randomFreeCell(char: Character, others: { pos: Vec2; path: Vec2[] }[]): Vec2 | null {
    const { minX, minY, maxX, maxY } = char.region;
    for (let attempt = 0; attempt < 40; attempt++) {
      const cell = {
        x: minX + Math.floor(Math.random() * (maxX - minX + 1)),
        y: minY + Math.floor(Math.random() * (maxY - minY + 1)),
      };
      if (this.blocked(cell.x, cell.y) || this.noWander.has(cellKey(cell))) continue;
      if (others.some((other) => sameCell(other.pos, cell))) continue;
      if (others.some((other) => other.path.length > 0 && sameCell(other.path[other.path.length - 1], cell))) {
        continue;
      }
      return cell;
    }
    return null;
  }
}
