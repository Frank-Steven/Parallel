import { cellKey, sameCell } from "../core/direction";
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

export class Stage {
  readonly effects: WorldRenderer["effects"];
  private characters: Character[] = [];
  /** 当前可活动范围（边界之外一律阻挡） */
  private bounds: Rect = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  /** 地形实心格（当前场景，转场黑场中清空） */
  private staticWalls = new Set<string>();
  /** 随场景内容变化的实心格（如设置页当前子页面的机关） */
  private dynamicWalls = new Set<string>();
  /** 登记的箱子位置；boxesActive 时箱子是障碍（仅音量页） */
  private readonly boxCells = new Map<string, Vec2>();
  private boxesActive = false;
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
    if (this.boxesActive) {
      for (const cell of this.boxCells.values()) {
        if (cell.x === x && cell.y === y) return true;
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
    this.boxesActive = false;
  }

  /** 设置随内容变化的实心格（设置页当前子页面的实心机关；音量页为空）。 */
  setDynamicWalls(cells: Vec2[]): void {
    this.dynamicWalls = new Set(cells.map(cellKey));
  }

  /** 登记的箱子是否为障碍（离开音量页时箱子消失、不再阻挡）。 */
  setBoxesActive(active: boolean): void {
    this.boxesActive = active;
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
   * 按场景编制调整角色（黑场掩护下调用）：新增的角色在出生点创建，
   * 不再需要的角色移除，保留的角色连续存在、从当前位置走位。
   */
  ensureCharacters(specs: CharacterSpec[]): void {
    this.world.removePlayersExcept(new Set(specs.map((spec) => spec.id)));
    const previous = new Map(this.characters.map((char) => [char.id, char]));
    this.characters = specs.map((spec, index) => {
      const existing = previous.get(spec.id);
      if (existing) {
        existing.region = spec.region;
        // 场景未指定脚步间隔时恢复默认（如离开设置岛后 B 不再加速）
        existing.stepInterval =
          spec.stepInterval ?? DEFAULT_STEP_INTERVALS[index % DEFAULT_STEP_INTERVALS.length];
        return existing;
      }
      const char = new Character(spec.id, spec, index);
      this.world.addPlayer(spec.id, spec.spawn);
      this.world.teleportEntity(spec.id, spec.spawn);
      return char;
    });
  }

  /** 立即放置角色（仅启动直落使用，画面尚未呈现，不构成可见瞬移）。 */
  placeCharacters(specs: CharacterSpec[]): void {
    this.ensureCharacters(specs);
    const now = performance.now();
    this.characters.forEach((char, i) => {
      char.pos = { ...specs[i].spawn };
      char.halt();
      char.region = specs[i].region;
      char.idleSince = now;
      this.world.teleportEntity(char.id, char.pos);
    });
  }

  /** 角色各自寻路到站位范围内最近的格子（转场站位是范围而非点）。 */
  walkToTargets(specs: CharacterSpec[]): void {
    const now = performance.now();
    const blocked = (x: number, y: number) => this.blocked(x, y);
    this.characters.forEach((char, i) => {
      const spec = specs[i];
      if (!spec) return;
      char.region = spec.region;
      const others = this.characters.filter((c) => c !== char).map((c) => c.pos);
      char.path = findPathToRegion(blocked, char.pos, spec.target, others);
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

  /** 转场走位模式：边界不构成阻挡（黑场中角色从旧岛位置连续走向新岛站位）。 */
  setTraveling(traveling: boolean): void {
    this.traveling = traveling;
  }

  /** 所有角色当前位置的包围盒（转场变焦时镜头追踪的矩形）。 */
  charactersRect(): Rect {
    return boundingRect(this.characters.map((char) => char.pos));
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

  /**
   * 角色们走到矩形周围（悬停效果）。从周界站位中分配：先到先得最近站位，
   * 后来的角色在代价相当时偏向离已分配站位更远的站位（散开站两侧）。
   * 够不到的角色（如不连通的另一个区域）不参与。
   */
  walkAround(rect: Rect): void {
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
        const others = this.characters.filter((c) => c !== char);
        const interval = char.stepInterval * this.speedScale;
        if (char.path.length > 0) {
          if (now - char.lastStep < interval) continue;
          // 不与其他角色重叠：对方正站在下一格就等它走开；
          // 等太久（对向相遇/对方停在路上）就绕开对方当前位置重新寻路
          const blocker = others.find((c) => sameCell(c.pos, char.path[0]));
          if (blocker) {
            char.lastStep = now;
            if (char.blockedSince === null) char.blockedSince = now;
            if (now - char.blockedSince > DETOUR_AFTER) {
              const destination = char.path[char.path.length - 1];
              const blockedBy = (x: number, y: number) =>
                this.blocked(x, y) || sameCell(blocker.pos, { x, y });
              const detour = findPath(blockedBy, char.pos, destination);
              if (detour.length > 0) char.path = detour;
              char.blockedSince = null;
            }
            continue;
          }
          char.blockedSince = null;
          const next = char.path.shift()!;
          char.pos = next;
          char.lastStep = now;
          char.idleSince = now;
          this.world.moveEntity(char.id, next);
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
        } else if (now - char.idleSince > WANDER_AFTER + char.stepInterval * 10) {
          // 闲置时随意走动
          const target = this.randomFreeCell(char, others);
          if (target) char.path = findPath((x, y) => this.blocked(x, y), char.pos, target);
          char.idleSince = now;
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

    // 转场走位/让位完成检测
    if (this.idleCallbacks.length > 0 && this.characters.every((c) => !c.busy)) {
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

  private randomFreeCell(char: Character, others: Character[]): Vec2 | null {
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
