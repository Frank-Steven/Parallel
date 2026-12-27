import { cellKey, sameCell, IDENTITY_ORIENTATION } from "../core/direction";
import { Direction } from "../core/direction";
import type { Vec2 } from "../core/direction";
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
import { findEdgeEntry, pickStation, planRoster, MAX_ENTER_STEPS } from "./roster";
import type { Entrance, RosterPlan } from "./roster";
import { matchGrid, planWalk, straightPath, taperPath } from "./grid-match";
import { audio } from "../audio";

/**
 * 舞台：常驻世界 + 常驻角色们（数量不限，见 character.ts）。
 * 提供走位（寻路）、推箱、挤压、闲置游走能力；障碍只有「不可进入的格子」
 * 一种东西：边界之外 / 地形实心格 / 动态机关格 / 箱子（见 blocked）。
 * 所有场景共用这一个舞台——角色在场景之间连续存在，转场编排见 scene.ts。
 */

/** 全局节拍（毫秒）：一切自主移动（走位/游走/推箱/进出场）与交互生效都对齐到
 *  同一个节拍网格——一拍一动，全员在同一拍上起步（慢角色 = 每数拍一动）。
 *  tick 以更高频率运行，但只在越过拍点的那一拍处理移动。 */
const BEAT_MS = 90;
/** 转场走位限速（格/秒）：逻辑步进间隔下限与渲染补间最大速度共用此上限 */
const TRAVEL_MAX_CELLS_PER_SEC = 10;
/** 挤压交互的生效拍数：到位后在拍点上挤一下，数拍后操作才生效 */
const EFFECT_BEATS = 4;
/** 脚步间隔（毫秒）换算为拍数（至少一拍） */
const beatsOf = (interval: number): number => Math.max(1, Math.round(interval / BEAT_MS));
/** 被其他角色挡住多久后绕行（毫秒） */
const DETOUR_AFTER = 400;
/** 闲置多久后开始随意走动（毫秒）：脚步间隔越大越懒 */
const WANDER_AFTER = 5000;

/** 走位/退场的占位判定阈值（格心距）：角色身体宽约 0.7 格，中心距小于此值即视觉重叠。 */
const OVERLAP_DIST = 0.75;

/**
 * 占位重叠判定：转场走位带小数偏移（收拢贴位/偏移收敛），等值比较（sameCell）
 * 在小数坐标下几乎永不命中、防重叠形同虚设——按格心距判定（切比雪夫距离）。
 */
function occupying(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) < OVERLAP_DIST && Math.abs(a.y - b.y) < OVERLAP_DIST;
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY;
}

/**
 * 直线兜底入场路径（寻路不可达时）：自视野边缘入口先水平后垂直走到站位，
 * 整数格、不含起点。转场无墙，直线必通；途中占位由走步循环等待/绕行消化。
 */
function directCells(entry: Vec2, spot: Vec2): Vec2[] {
  const target = { x: Math.round(spot.x), y: Math.round(spot.y) };
  const cells: Vec2[] = [];
  const dx = Math.sign(target.x - entry.x);
  for (let x = entry.x; x !== target.x; x += dx) cells.push({ x: x + dx, y: entry.y });
  const dy = Math.sign(target.y - entry.y);
  for (let y = entry.y; y !== target.y; y += dy) cells.push({ x: target.x, y: y + dy });
  return cells;
}

/** 衔接点位置数据：各角色的屏幕（client）位置 + 反投影基准（捕获时的取景）。 */
export interface ScreenAnchor {
  points: ReadonlyMap<string, { x: number; y: number }>;
  view: Rect;
}

/** 舞台对外暴露的轻量事件钩子（解耦成就等上层业务，不反向依赖存档/toast）。 */
export interface StageHooks {
  /** 角色尚未到位时连续 3 次更换交互目标 */
  onTease?: () => void;
  /** 闲置角色开始自主游走 */
  onIdleWander?: () => void;
}

export class Stage {
  readonly effects: WorldRenderer["effects"];
  private characters: Character[] = [];
  /** 本次转场的编制差分计划（planRoster 产物；startExits/applyRoster 消费） */
  private rosterPlan: RosterPlan | null = null;
  /** 退场中的角色：走出画面后移除。渲染实体已改名为「exit:原id」（见
   *  startExit）——换角色的新旧实例由此同时在场，退场、进场、留任走位并发。
   *  pos 随行更新：退场角色对其他角色的走位仍然是障碍（避免转场中穿过它） */
  private exiting: {
    id: string;
    pos: Vec2;
    path: Vec2[];
    stepInterval: number;
    lastStep: number;
    /** 去路被其他角色占住的起始时间（垂直换行绕行用） */
    blockedSince: number | null;
  }[] = [];
  /** 待进场的新角色（含换角色的替代者）：黑场中登记，退场全部走出画面
   *  后由 releaseEntrances 放行（两阶段走位：先退后进，揭示前到位） */
  private pendingEntrances: Entrance[] = [];
  /** 本次转场已预留的格子（各角色的最终落点 + 收束等待位，取整）：留任
   *  走位（walkToTargets）与进场放行（startEnter）共享——后规划的角色
   *  寻路把预留格当墙（路径不得穿过、终点不得落上），否则两人规划到
   *  同一落点/收束点，等待期或最后一步叠在一起 */
  private transitionReserved: Vec2[] = [];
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
  /** 上一个已处理的拍号（tick 只在越过拍点时处理移动/交互，见 BEAT_MS） */
  private lastBeat = -1;
  /** 待生效的挤压交互与其生效拍号（挤压在拍点上开始，数拍后生效） */
  private pendingEffect: { atBeat: number; effect: () => void } | null = null;
  private pendingInteraction: { rect: Rect; effect: () => void; onCancel?: () => void } | null = null;
  /** 角色尚未到位时连续更换交互目标的次数 */
  private teaseStreak = 0;
  private hooks: StageHooks | null = null;
  /** 排队的交互任务（如连续点击多个踏板；当前交互完成后依次执行） */
  private readonly jobs: (() => void)[] = [];
  private readonly idleCallbacks: (() => void)[] = [];
  private readonly exitsDoneCallbacks: (() => void)[] = [];
  private readonly timeouts = new Set<number>();
  private readonly timer: number;

  constructor(readonly world: WorldRenderer) {
    this.effects = world.effects;
    this.timer = window.setInterval(() => this.tick(), 50);
    this.world.addFrameListener(this.flushCompletionCallbacks);
  }

  setHooks(hooks: StageHooks | null): void {
    this.hooks = hooks;
  }

  dispose(): void {
    window.clearInterval(this.timer);
    this.world.removeFrameListener(this.flushCompletionCallbacks);
    for (const id of this.timeouts) window.clearTimeout(id);
  }

  /** 完成条件回调帧级冲刷：tick 仍在 50ms 节拍里推进走位/挤压逻辑，但
   *  「退场完毕 / 全员 idle」一满足就在当次渲染帧派发，消除每次转场三处
   *  各 0~50ms 的定时器接力死时间。 */
  private readonly flushCompletionCallbacks = (): void => {
    if (this.exitsDoneCallbacks.length > 0 && this.exiting.length === 0) {
      const callbacks = this.exitsDoneCallbacks.splice(0);
      for (const callback of callbacks) callback();
    }
    if (
      this.idleCallbacks.length > 0 &&
      this.exiting.length === 0 &&
      this.characters.every((c) => c.held || !c.busy)
    ) {
      const callbacks = this.idleCallbacks.splice(0);
      for (const callback of callbacks) callback();
    }
  };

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
   * 确定进出场与目标位置（转场四步之二）：差分当前角色与场景编制。
   * 计划一次算清（见 roster.planRoster），此后 Stage 只执行不再决策；
   * 在世界仍可见时调用安全（只读世界朝向、就地更新留任角色的范围/脚步）。
   */
  planRoster(specs: CharacterSpec[]): RosterPlan {
    this.rosterPlan = planRoster(
      this.characters,
      specs,
      (id) => this.world.orientationOf(id),
      (id) => this.world.playerColor(id),
    );
    return this.rosterPlan;
  }

  /**
   * 旧角色走出画面（转场四步之一，世界仍可见时调用；平铺场景拆回直渲收拢后
   * 补发）：不留任（删减/被取代）的角色立即径直走向画面外——观众看着它走出
   * 屏幕边缘才消失，而不是在世界变暗时原地消失。view 取「当前视野 ∪ 揭示
   * 视野」（平铺补发时再并上收拢等效框），保证转场全程它都在画面外才移除。
   * 换角色的替代者由退场携带，旧实例走出画面后从同侧进场。
   * 调用后场上只剩留任角色。
   */
  startExits(view: Rect): void {
    if (!this.rosterPlan) return;
    const now = performance.now();
    for (const exit of this.rosterPlan.exits) {
      const side = this.startExit(exit.char, now, view);
      // 换角色的编排意图：替代者从旧角色的出场侧进场（一个从这边出去、
      // 一个从这边进来）；几何不可达时 findEdgeEntry 回退另一侧
      if (exit.replacement) exit.replacement.preferredSide = side;
    }
    this.characters = this.rosterPlan.members
      .filter((member) => !member.char.held)
      .map((member) => member.char);
  }

  /**
   * 编制落地（黑场掩护下调用，须在 startExits 之后）：留任与待进场角色
   * 按编制顺序入列（留任角色连续存在、从当前位置走位）；全部进场（含换
   * 角色的替代者）登记为待进场，退场全部走出画面后才由 releaseEntrances
   * 放行（两阶段走位：先退后进；旧实例的渲染实体已改名让位）。
   */
  applyRoster(): void {
    if (!this.rosterPlan) return;
    this.characters = this.rosterPlan.members.map((member) => member.char);
    this.pendingEntrances.push(...this.rosterPlan.entrances);
  }

  /** 旧角色退场：径直走向 view 之外一段距离。渲染实体改名为「exit:原id」
   *  让位——换角色的替代者以原 id 与退场并发进场（新角色进场同样参与走位，
   *  而不是等旧实例离场后才动）。退场角色保持常亮（高于黑场遮罩）：观众
   *  看着它从屏幕边缘走出去，而不是在世界变暗时原地消失。
   *  返回出场侧（startExits 标记替代者的优先进场侧）。 */
  private startExit(char: Character, now: number, view: Rect): -1 | 1 {
    const side = char.pos.x <= (view.minX + view.maxX) / 2 ? -1 : 1;
    const exitPoint = {
      x: side < 0 ? Math.floor(view.minX) - 3 : Math.ceil(view.maxX) + 3,
      y: char.pos.y,
    };
    const exitId = `exit:${char.id}`;
    this.world.renameEntity(char.id, exitId);
    this.exiting.push({
      id: exitId,
      pos: { ...char.pos },
      path: straightPath(char.pos, exitPoint),
      // 退场提速：黑场不宜被长距离退场拖长
      stepInterval: Math.min(char.stepInterval, 90),
      lastStep: now,
      blockedSince: null,
    });
    return side;
  }

  /**
   * 放行全部待进场的新角色（view = 进场的「屏幕外」基准：揭示视野 ∪
   * 走位期视野，见 scene.ts swapScene）——两阶段走位的第二阶段：退场
   * 全部走出画面后才放行（先退后进）；进场同样参与走位收束，全员到位
   * （含进场到站）才收束（whenIdle）。
   */
  releaseEntrances(view: Rect, solids: Vec2[]): void {
    if (this.pendingEntrances.length === 0) return;
    const now = performance.now();
    for (const enter of this.pendingEntrances.splice(0)) this.startEnter(enter, now, view, solids);
  }

  /** 转场站位的中心格（进场落点/镜头对焦用；站位是范围而非点）。 */
  private stationOf(spec: CharacterSpec): Vec2 {
    return {
      x: Math.round((spec.target.minX + spec.target.maxX) / 2),
      y: Math.round((spec.target.minY + spec.target.maxY) / 2),
    };
  }

  /**
   * 新角色进场（黑场掩护下，view = 进场的「屏幕外」基准）：首选「视野边缘
   * 短路入场」——换角色优先从旧角色的出场侧、新角色优先从近侧，自视野边
   * 缘外一格出发常亮走几格短路到站位（一个从这边出去、一个从这边进来；
   * 路短读作上台就位，横跨屏幕的长路才读作掠过）。两侧都没有 ≤
   * MAX_ENTER_STEPS 的入口时仍取最短可行入口；寻路完全不可达（站位被预留
   * 格围死）时兜底为自视野边缘直线走向站位——任何情况下入场都必须从屏幕
   * 外一步步走进来，绝不原地落位淡入。几何求解（站位选择/入口搜索）见
   * roster.ts 的纯函数。
   */
  private startEnter(enter: Entrance, now: number, view: Rect, solids: Vec2[]): void {
    const { char, spec } = enter;
    const pointTarget =
      spec.target.minX === spec.target.maxX && spec.target.minY === spec.target.maxY;
    // 占位/避让按「目标位置」判定（留任角色正在走位，当前位置不是终点——
    // 站位选了别人的目标格，最后一步就会叠上去）；新岛实心格与他人已预留
    // 的落点/收束等待位同样不可落
    const targetOf = (c: Character) => c.finalStep ?? c.path[c.path.length - 1] ?? c.pos;
    const solidKeys = new Set(solids.map(cellKey));
    const reservedKeys = new Set(this.transitionReserved.map(cellKey));
    const taken = (cell: Vec2) =>
      solidKeys.has(cellKey(cell)) ||
      reservedKeys.has(cellKey(cell)) ||
      this.characters.some((c) => c !== char && occupying(targetOf(c), cell));
    const spot = pickStation(spec, taken);
    const nearSide = spot.x <= (view.minX + view.maxX) / 2 ? -1 : 1;
    const others = [
      ...this.characters
        .filter((c) => c !== char)
        .map((c) => {
          const target = targetOf(c);
          return { x: Math.round(target.x), y: Math.round(target.y) };
        }),
      ...solids,
    ];
    const found = findEdgeEntry({
      // 预留格当墙：路径不得穿过别人要站的地方（穿过则收束点可能占位）
      blocked: (x, y) => this.blocked(x, y) || reservedKeys.has(`${x},${y}`),
      view,
      station: spot,
      target: spec.target,
      taken,
      others,
      preferredSide: enter.preferredSide ?? nearSide,
      maxSteps: MAX_ENTER_STEPS,
    });
    // 寻路不可达的兜底入口与路径：自视野边缘（首选侧）直线走向站位——
    // 转场无墙，途中占位由走步循环的等待/绕行消化，保证任何情况下都走位入场
    const entry = found?.entry ?? {
      x: (enter.preferredSide ?? nearSide) < 0 ? Math.floor(view.minX) - 1 : Math.ceil(view.maxX) + 1,
      y: Math.min(Math.max(Math.round(spot.y), Math.floor(view.minY)), Math.ceil(view.maxY)),
    };
    const cells = found?.path ?? directCells(entry, spot);
    const exact = pointTarget ? { x: spec.target.minX, y: spec.target.minY } : null;
    // 与留任走位同一套匹配与收束构造（grid-match.planWalk）：入口在公共
    // 网格的边缘整数格上（偏移 0），终点匹配到新地图的网格
    const plan = planWalk(cells, matchGrid(entry), exact ? matchGrid(exact) : null);
    char.held = false;
    char.region = spec.region;
    char.lastStep = now;
    char.idleSince = now;
    // offstage 保持 true：走步提速（offstage 角色脚步间隔收紧），镜头按
    // 站位对焦（charactersRect 取路径终点）；到站时走步循环自行复位
    char.pos = { ...entry };
    char.offstage = true;
    char.path = plan.path;
    char.finalStep = plan.finalStep;
    this.reserve(plan);
    this.world.addPlayer(char.id, char.pos, char.color);
    this.world.teleportEntity(char.id, char.pos);
    this.world.setOrientation(char.id, enter.orientation);
    // 平铺开张后角色靠所属图的录制纹理呈现：layer 必须在揭示前就分派好
    // （规则同步在进场之后才跑，等它分派会在揭示后缺席一段再弹出=闪烁），
    // 按走位终点（揭示时的所在位置）判定所属图
    this.world.assignEntityLayerAt(char.id, plan.destination);
  }

  /** 立即放置角色（仅启动直落使用，画面尚未呈现，不构成可见瞬移）。 */
  placeCharacters(specs: CharacterSpec[]): void {
    this.exiting.length = 0;
    this.pendingEntrances.length = 0;
    this.rosterPlan = null;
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

  /** 预留一个走位计划的落点与收束等待位（取整格）：后续角色的寻路把
   *  预留格当墙（见 walkToTargets/startEnter）。 */
  private reserve(plan: { destination: Vec2; waiting: Vec2 }): void {
    this.transitionReserved.push(
      { x: Math.round(plan.destination.x), y: Math.round(plan.destination.y) },
      { x: Math.round(plan.waiting.x), y: Math.round(plan.waiting.y) },
    );
  }

  /**
   * 角色各自寻路到站位范围内最近的格子（转场站位是范围而非点）。
   * 起终点都先匹配到公共网格（matchGrid：起点分解当前位置、终点分解
   * 精确目标），BFS 在整数格上进行，路径由 planWalk 收敛两端偏移并
   * 扣留最后一步。solids = 新岛实心格（揭示前不设防：路径可穿过，
   * 但终点格不得落在上面——否则最后一步正好走上墙）；他人的落点与
   * 收束等待位按编制顺序先计划先占（transitionReserved，路径不得穿过），
   * 否则两人规划到同一格子，等待期或最后一步叠在一起。
   */
  walkToTargets(specs: CharacterSpec[], solids: Vec2[]): void {
    const now = performance.now();
    this.transitionReserved = [];
    this.characters.forEach((char, i) => {
      const spec = specs[i];
      // 待进场的角色放行时才走位（见 releaseEntrances）
      if (!spec || char.held) return;
      char.region = spec.region;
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
      const start = matchGrid(char.pos);
      // 预留格当墙（路径不得穿过别人要站的地方）；只滤实心格当终点。
      // 他人当前位置不滤终点：那格只是暂被占用（典型如两人互换站位，
      // 目标格恰是对方起点），滤掉会让 BFS 判目标不可达、排出空路径
      // 而双方原地互等成死局；占位由走步循环的等待/绕行/强行通过消化
      const reservedKeys = new Set(this.transitionReserved.map(cellKey));
      const blockedBy = (x: number, y: number) => this.blocked(x, y) || reservedKeys.has(`${x},${y}`);
      const path = findPathToRegion(blockedBy, start.cell, region, solids);
      const plan = planWalk(path, start, exact ? matchGrid(exact) : null);
      char.path = plan.path;
      char.finalStep = plan.finalStep;
      char.idleSince = now;
      this.reserve(plan);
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

  // ---------- 衔接点重锚（渲染连续的唯一事实来源：屏幕位置） ----------

  /**
   * 角色逻辑位置随所属图平移（WorldRenderer.remirrorToSlots 重排世界排布后
   * 调用：渲染侧实体已随图平移，这里只同步舞台坐标——两端同位移，屏幕
   * 位置不变；锚点捕获（captureScreenAnchor）在其后进行，看到的屏幕位置
   * 与重镜像前一致）。
   */
  translateCharsByMap(deltas: ReadonlyMap<string, Vec2>): void {
    if (deltas.size === 0) return;
    const now = performance.now();
    for (const char of this.characters) {
      const delta = deltas.get(this.world.mapOf(char.id) ?? "");
      if (!delta) continue;
      char.pos = { x: char.pos.x + delta.x, y: char.pos.y + delta.y };
      char.path = [];
      char.idleSince = now;
    }
  }

  /** 终末之诗收场：把全体角色与镜头一起平移 delta（整数格，保持网格对齐）。
   *  诗的滚动把角色带到远离各岛屿的世界深处，而各场景的地形都在原点附近的
   *  固定坐标——不平移的话，转场的公共网格匹配会让角色长途跋涉回岛（读作
   *  飞场）。角色与镜头同步移动，屏幕画面不变。 */
  shiftChars(delta: Vec2): void {
    if (delta.x === 0 && delta.y === 0) return;
    const now = performance.now();
    for (const char of this.characters) {
      char.pos = { x: char.pos.x + delta.x, y: char.pos.y + delta.y };
      char.path = [];
      char.finalStep = null;
      char.idleSince = now;
      this.world.teleportEntity(char.id, char.pos);
    }
    this.world.setCameraTarget(() => this.charactersRect(), true);
  }

  /**
   * 捕获角色们的屏幕位置与反投影基准（渲染帧切换前调用）：
   * 平铺 = 槽投影，直渲 = 主镜头投影。多地图网格可能互不对齐，一切渲染帧
   * 切换（换岛/收拢/开平铺）都必须先把角色匹配到公共网格——屏幕位置是
   * 唯一不随帧切换改变的事实。
   */
  captureScreenAnchor(): ScreenAnchor {
    const points = this.world.isTiling()
      ? this.world.entityScreenPositions(this.charIds())
      : new Map(this.characters.map((char) => [char.id, this.world.worldToScreen(char.pos)]));
    return { points, view: this.world.currentViewRect() };
  }

  /**
   * 渲染帧切换后按锚点重投影：角色屏幕位置逐像素连续，世界坐标落到新帧
   * 的对应点（frame = 平铺收拢的等效取景框基准；缺省按捕获时的取景反投影
   * ——与锚点捕获互为逆运算，直渲切换是精确的恒等重锚）。在补间中途被
   * 重锚的角色丢弃残留路径，走位由后续流程重新计算。
   */
  reanchorToScreenPositions(
    anchor: ScreenAnchor,
    frame?: { frame: Rect; scale: number } | null,
  ): void {
    const now = performance.now();
    for (const char of this.characters) {
      const point = anchor.points.get(char.id);
      if (!point) continue;
      const pos = frame
        ? this.world.screenToWorldFrame(point, frame.frame, frame.scale)
        : this.world.screenToWorld(point, anchor.view);
      char.pos = pos;
      char.path = [];
      char.idleSince = now;
      this.world.teleportEntity(char.id, pos);
    }
  }

  /**
   * 平铺开张（直渲 → 平铺的渲染帧切换）后按槽投影重锚：与主镜头投影
   * 不一致的角色落到槽内对应点（世界排布镜像槽位布局时为零位移恒等；
   * 不一致在此显式修正，不再依赖不变式）。
   */
  reanchorToSlots(anchor: ScreenAnchor): void {
    for (const char of this.characters) {
      const point = anchor.points.get(char.id);
      if (!point) continue;
      const mapId = this.world.mapOf(char.id);
      const pos = mapId ? this.world.screenToWorldSlot(point, mapId) : null;
      if (!pos) continue;
      const delta = Math.abs(pos.x - char.pos.x) + Math.abs(pos.y - char.pos.y);
      if (delta < 0.01) continue;
      char.pos = pos;
      char.path = [];
      char.finalStep = null;
      this.world.teleportEntity(char.id, pos);
    }
  }

  /**
   * 最后一步：走位在离目标一步处收束（退场走出、进场入场、留任逼近），
   * 全员到位后统一落位进目标多地图的网格位置——目标网格与公共网格的
   * 残余对齐误差由这一步吸收，落位是揭示前最后一次位置变化。
   */
  completeFinalSteps(): void {
    for (const char of this.characters) {
      if (!char.finalStep) continue;
      char.path.push(char.finalStep);
      char.finalStep = null;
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
    this.world.setEntitySpeedLimit(traveling ? TRAVEL_MAX_CELLS_PER_SEC : null);
  }

  /**
   * 转场变焦时镜头追踪的矩形：框住所有「场上角色」——留任角色取实时位置，
   * 待进场/进场中的新角色取站位（黑场盖满后它从视野边缘短路走位到站位，
   * 镜头始终框住它要去的位置，而不是只对焦某一个角色）。
   * 退场角色不计入（它正走出画面，镜头不追，让它走出取景）。
   */
  charactersRect(): Rect {
    const points: Vec2[] = [];
    for (const char of this.characters) {
      if (!char.offstage) {
        points.push(char.pos);
        continue;
      }
      // 进场中取路径终点（站位；最后一步扣留期间取扣留的目标格）；
      // 待进场（等放行/等旧角色退场完）按编制算站位
      const station =
        char.finalStep ?? char.path[char.path.length - 1] ?? this.pendingStation(char.id);
      if (station) points.push(station);
    }
    if (points.length === 0) return this.bounds; // 全员退场中：镜头留在旧岛
    return boundingRect(points);
  }

  /** 待进场角色的站位中心（编制计划里的进场信息；待放行/等旧角色退场完都查得到）。 */
  private pendingStation(id: string): Vec2 | null {
    const enter = this.rosterPlan?.entrances.find((e) => e.char.id === id);
    return enter ? this.stationOf(enter.spec) : null;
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

  /** 舞台是否处于可自主游走状态（非关卡停摆、非转场走位、无待交互/挤压/推箱动作）。 */
  isWanderCapable(): boolean {
    return (
      this.charsActive &&
      !this.traveling &&
      this.characters.length > 0 &&
      this.pendingInteraction === null &&
      !this.squeezing &&
      this.pendingEffect === null &&
      !this.characters.some((c) => c.pushSteps.length > 0)
    );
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

  /**
   * 终末之诗：把角色瞬移到世界坐标并清空走位（瞬移的两端都在画面外，
   *  不可见；随后的走位由 trackStation 逐格补齐）。
   */
  enterChar(id: string, pos: Vec2): void {
    const char = this.characters.find((c) => c.id === id);
    if (!char) return;
    char.pos = { ...pos };
    char.path = [];
    char.finalStep = null;
    char.offstage = false;
    char.idleSince = performance.now();
    this.world.teleportEntity(id, pos);
  }

  /**
   * 终末之诗的站位追踪：补直线走位（先横后纵；纵向只向下补、不向上回退）
   *  使角色抵达站位——镜头匀速下移时站位随之下移，角色逐格向下走、相对
   *  屏幕停在边距区。诗的舞台无墙（clearWalls）且边界豁免（traveling），
   *  直线必通，无需寻路。
   */
  trackStation(id: string, station: Vec2): void {
    const char = this.characters.find((c) => c.id === id);
    if (!char) return;
    const last = char.path.length > 0 ? char.path[char.path.length - 1] : char.pos;
    const tx = Math.round(station.x);
    const ty = Math.round(station.y);
    let x = Math.round(last.x);
    const y0 = Math.round(last.y);
    const steps: Vec2[] = [];
    while (x !== tx) {
      x += Math.sign(tx - x);
      steps.push({ x, y: y0 });
    }
    for (let y = y0 + 1; y <= ty; y++) steps.push({ x: tx, y });
    if (steps.length > 0) char.path.push(...steps);
  }

  /**
   * 终末之诗的双向站位走位（先横后纵，支持上下任意方向）：用于赶场离屏、
   * 追赶归位与终幕对称谢幕站位。目标格未变化时保留现有路径（不破坏绕行）。
   */
  walkToStation(id: string, station: Vec2): void {
    const char = this.characters.find((c) => c.id === id);
    if (!char) return;
    const tx = Math.round(station.x);
    const ty = Math.round(station.y);
    const currentGoal = char.path.length > 0 ? char.path[char.path.length - 1] : char.pos;
    if (Math.round(currentGoal.x) === tx && Math.round(currentGoal.y) === ty) return;
    let x = Math.round(char.pos.x);
    let y = Math.round(char.pos.y);
    const steps: Vec2[] = [];
    while (x !== tx) {
      x += Math.sign(tx - x);
      steps.push({ x, y });
    }
    while (y !== ty) {
      y += Math.sign(ty - y);
      steps.push({ x, y });
    }
    char.path = steps;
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

  /** 退场角色全部走出画面后回调（转场两阶段走位：先退完才放行进场）。 */
  whenExitsDone(callback: () => void): void {
    this.exitsDoneCallbacks.push(callback);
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
      if (!best) {
        // 未分配到可达站位的角色直接停下游走，绝不让旧游走路径混入待交互的 idle 等待
        char.path = [];
        char.idleSince = now;
        continue;
      }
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
    const prev = this.pendingInteraction;
    if (prev && !sameRect(prev.rect, rect)) {
      this.teaseStreak++;
      if (this.teaseStreak >= 3) this.hooks?.onTease?.();
    }
    this.cancelPending(false); // 取消旧的待交互，walkAround 不被守卫拦住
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
    this.cancelPending(true);
  }

  private cancelPending(resetTease: boolean): void {
    if (resetTease) this.teaseStreak = 0;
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
    const beat = Math.floor(now / BEAT_MS);
    const onBeat = beat > this.lastBeat;
    if (onBeat) this.lastBeat = beat;
    // 常规移动与交互只在拍点上处理（一拍一动，全员同一拍起步）；转场走位
    // （traveling）按毫秒间隔+实际步长限速走步，避免拍点取整把间隔压成一拍飞奔
    if (this.charsActive && (onBeat || this.traveling)) {
      for (const char of this.characters) {
        if (char.held) continue; // 待进场角色放行时才走位（见 releaseEntrances）
        // 避障对象包括正在退场的角色：走位不能穿过它（转场中旧角色尚未移除）
        const others: { pos: Vec2; path: Vec2[] }[] = [
          ...this.characters.filter((c) => c !== char),
          ...this.exiting,
        ];
        // 进场提速（与退场同理）：黑场不宜被画面外的长距离入场拖长
        const intervalMs =
          (char.offstage ? Math.min(char.stepInterval, 120) : char.stepInterval) *
          this.speedScale;
        const every = beatsOf(intervalMs);
        if (char.path.length > 0) {
          if (this.traveling) {
            const nextStep = char.path[0];
            const dist = Math.hypot(nextStep.x - char.pos.x, nextStep.y - char.pos.y);
            const reqMs = Math.max(intervalMs, (dist * 1000) / TRAVEL_MAX_CELLS_PER_SEC);
            if (now - char.lastStep < reqMs) continue;
          } else if (beat - Math.floor(char.lastStep / BEAT_MS) < every) continue;
          // 不与其他角色重叠：对方正站在下一格就等它走开；
          // 等太久（对向相遇/对方停在路上）就绕开对方当前位置重新寻路
          const blocker = others.find((c) => occupying(c.pos, char.path[0]));
          if (blocker) {
            char.lastStep = now;
            if (char.blockedSince === null) char.blockedSince = now;
            const blockedFor = now - char.blockedSince;
            if (blockedFor > DETOUR_AFTER) {
              // 起终点匹配到公共网格再寻路（小数起点的 BFS 永远踩不到整数格），
              // 偏移沿路径线性收敛（grid-match：与 walkToTargets 同一套匹配）
              const start = matchGrid(char.pos);
              const end = matchGrid(char.path[char.path.length - 1]);
              const blockedBy = (x: number, y: number) =>
                this.blocked(x, y) || occupying(blocker.pos, { x, y });
              const detour = findPath(blockedBy, start.cell, end.cell);
              if (detour.length > 0) {
                char.path = taperPath(detour, start.offset, end.offset);
                char.blockedSince = null;
              } else if (blockedFor > DETOUR_AFTER * 6) {
                // 绕行无果（极端，如终点被对方占据）：强行通过——短暂重叠好过
                // 转场被卡死（whenIdle 等不到空路径，与退场兜底一致）
                char.blockedSince = null;
                char.pos = char.path.shift()!;
                char.idleSince = now;
                this.world.moveEntity(char.id, char.pos);
                if (char.path.length === 0 && !char.finalStep) char.offstage = false;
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
          // 进场到站（扣留最后一步时到位于收束点，仍视为未进站）
          if (char.path.length === 0 && !char.finalStep) char.offstage = false;
        } else if (char.pushSteps.length > 0) {
          if (!onBeat && this.traveling) continue;
          if (beat - Math.floor(char.lastStep / BEAT_MS) < every) continue;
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
        } else if (
          !this.traveling &&
          !this.pendingInteraction &&
          !this.pendingEffect &&
          now - char.idleSince > WANDER_AFTER + char.stepInterval * 10
        ) {
          // 闲置时随意走动（转场走位中不游走：边界未设防，可能走出画面）
          const target = this.randomFreeCell(char, others);
          if (target) {
            const path = findPath((x, y) => this.blocked(x, y), char.pos, target);
            char.path = path;
            if (path.length > 0) this.hooks?.onIdleWander?.();
          }
          char.idleSince = now;
        }
      }
    }

    // 退场走位：走出画面后移除（换角色的替代者在全部退场完成后统一放行，
    // 见 whenExitsDone，不在这里接力）。
    // 退场径直走向画面外，但不能穿过其他角色（留任/进场/其他退场）：
    // 去路被占就等它走开，等太久垂直换一行继续直出
    if (this.charsActive && (onBeat || this.traveling)) {
      const occupiedByOther = (exit: (typeof this.exiting)[number], cell: Vec2) =>
        [...this.characters, ...this.exiting].some(
          (c) => c !== exit && occupying(c.pos, cell),
        );
      for (let i = this.exiting.length - 1; i >= 0; i--) {
        const exit = this.exiting[i];
        if (exit.path.length > 0) {
          const exitIntervalMs = exit.stepInterval * this.speedScale;
          if (this.traveling) {
            const nextExit = exit.path[0];
            const dist = Math.hypot(nextExit.x - exit.pos.x, nextExit.y - exit.pos.y);
            const reqMs = Math.max(exitIntervalMs, (dist * 1000) / TRAVEL_MAX_CELLS_PER_SEC);
            if (now - exit.lastStep < reqMs) continue;
          } else if (
            beat - Math.floor(exit.lastStep / BEAT_MS) < beatsOf(exitIntervalMs)
          )
            continue;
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
                exit.path = straightPath(exit.pos, { x: exitX, y: sidestep.y });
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
      }
    }

    // 交互序列：角色到位 →（拍点上）挤压 → 数拍后生效
    if (onBeat && this.pendingInteraction && this.characters.every((c) => !c.busy)) {
      const { rect, effect } = this.pendingInteraction;
      this.pendingInteraction = null;
      this.teaseStreak = 0;
      this.squeezing = true;
      audio.play("squeeze", { cooldown: 0.05 });
      this.squeezeTowards(rect);
      this.pendingEffect = { atBeat: beat + EFFECT_BEATS, effect };
    }
    if (onBeat && this.pendingEffect && beat >= this.pendingEffect.atBeat) {
      const { effect } = this.pendingEffect;
      this.pendingEffect = null;
      this.squeezing = false;
      effect();
    }

    // 退场收束/全员 idle 完成回调（帧级冲刷与这里共用同一幂等方法）
    this.flushCompletionCallbacks();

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
