import * as THREE from "three";
import { Direction } from "../core/direction";
import type { Vec2 } from "../core/direction";
import { LevelRenderer } from "../renderer/scene";
import { Blackout } from "./transition";
import { ACCENT, FLASH_COLOR } from "./theme";

/**
 * 舞台：常驻的 LevelRenderer 场景 + 两个常驻角色（A/B）。
 * 提供寻路、推箱、挤压、闪烁、淡入淡出、区域黑场能力，
 * 所有场景（主菜单/设置/存档/关卡）共用这一个舞台——角色在场景
 * 之间连续存在，永不瞬移、不凭空消失或出现。
 */

export interface Region {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 菜单/设置角色的游走路径状态。 */
interface Character {
  id: string;
  pos: Vec2;
  path: Vec2[];
  lastStep: number;
  /** 行动间隔（毫秒）：两个角色速度不同，移动不同步 */
  stepInterval: number;
  idleSince: number;
  /** 开始被对方角色挡住的时刻（用于绕行判定），未被挡为 null */
  blockedSince: number | null;
  /** 进行中的推箱：要推的箱子与后续每一步（角色格 + 箱子格） */
  pushBoxId: string | null;
  pushSteps: { char: Vec2; box: Vec2 }[];
  onPushDone: (() => void) | null;
  /** 闲置游走的活动范围 */
  region: Region;
}

/** 一组对象/实体的淡入淡出动画。 */
interface Fade {
  mats: THREE.MeshBasicMaterial[];
  objects: THREE.Object3D[];
  entityIds: string[];
  target: 0 | 1;
  onDone: (() => void) | null;
}

const STEP_DELTAS: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

/** 角色挤压后操作生效的延迟（毫秒） */
const EFFECT_DELAY = 400;

/** 角色的默认脚步间隔（毫秒）：A 慢 B 快，两角色移动不同步。场景可临时覆盖（如设置岛的 B 更快），转场时恢复。 */
export const DEFAULT_STEP_INTERVALS: [number, number] = [180, 235];

export function cellKey(p: Vec2): string {
  return `${p.x},${p.y}`;
}

export function sameCell(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}

/** BFS 寻路，返回从 from 到 to 的路径（不含起点，含终点）；不可达或重合时返回空。 */
export function findPath(walls: ReadonlySet<string>, from: Vec2, to: Vec2): Vec2[] {
  if (sameCell(from, to)) return [];
  const prev = new Map<string, Vec2 | null>([[cellKey(from), null]]);
  const queue: Vec2[] = [from];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const delta of STEP_DELTAS) {
      const next = { x: current.x + delta.x, y: current.y + delta.y };
      const key = cellKey(next);
      if (walls.has(key) || prev.has(key)) continue;
      prev.set(key, current);
      if (sameCell(next, to)) {
        const path: Vec2[] = [next];
        let back: Vec2 | null = current;
        while (back && !sameCell(back, from)) {
          path.unshift(back);
          back = prev.get(cellKey(back)) ?? null;
        }
        return path;
      }
      queue.push(next);
    }
  }
  return [];
}

/** BFS 寻路到区域内最近的格子（不含起点，含终点）；已在区域内或不可达时返回空。 */
export function findPathToRegion(
  walls: ReadonlySet<string>,
  from: Vec2,
  region: Region,
  avoid: Vec2,
): Vec2[] {
  const inRegion = (p: Vec2) =>
    p.x >= region.minX && p.x <= region.maxX && p.y >= region.minY && p.y <= region.maxY;
  if (inRegion(from) && !sameCell(from, avoid)) return [];
  const prev = new Map<string, Vec2 | null>([[cellKey(from), null]]);
  const queue: Vec2[] = [from];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const delta of STEP_DELTAS) {
      const next = { x: current.x + delta.x, y: current.y + delta.y };
      const key = cellKey(next);
      if (walls.has(key) || prev.has(key)) continue;
      prev.set(key, current);
      if (inRegion(next) && !sameCell(next, avoid)) {
        const path: Vec2[] = [next];
        let back: Vec2 | null = current;
        while (back && !sameCell(back, from)) {
          path.unshift(back);
          back = prev.get(cellKey(back)) ?? null;
        }
        return path;
      }
      queue.push(next);
    }
  }
  return [];
}

/** 块周围的候选站位对（角色 A、B 各站一侧），按优先级排列。 */
export function sidePairs(cell: Vec2): [Vec2, Vec2][] {
  return [
    [
      { x: cell.x, y: cell.y - 1 },
      { x: cell.x, y: cell.y + 1 },
    ],
    [
      { x: cell.x - 1, y: cell.y - 1 },
      { x: cell.x + 1, y: cell.y + 1 },
    ],
    [
      { x: cell.x - 1, y: cell.y + 1 },
      { x: cell.x + 1, y: cell.y - 1 },
    ],
    [
      { x: cell.x - 1, y: cell.y },
      { x: cell.x + 1, y: cell.y },
    ],
    // 三格宽的块（侧栏、设置项块）：两侧隔两格
    [
      { x: cell.x - 2, y: cell.y },
      { x: cell.x + 2, y: cell.y },
    ],
    // 五格宽的块（主菜单选项、存档块）：两侧隔三格
    [
      { x: cell.x - 3, y: cell.y },
      { x: cell.x + 3, y: cell.y },
    ],
  ];
}

export function directionTowards(from: Vec2, to: Vec2): Direction {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? Direction.East : Direction.West;
  return dy >= 0 ? Direction.South : Direction.North;
}

/** 岛屿周界的完整围墙（界面地图不需要缺口，角色不从缺口进入）。 */
export function perimeterWalls(minX: number, minY: number, maxX: number, maxY: number): Vec2[] {
  const walls: Vec2[] = [];
  for (let x = minX; x <= maxX; x++) {
    walls.push({ x, y: minY }, { x, y: maxY });
  }
  for (let y = minY + 1; y < maxY; y++) {
    walls.push({ x: minX, y }, { x: maxX, y });
  }
  return walls;
}

export class Stage {
  readonly view: LevelRenderer;
  private readonly characters: Character[];
  private readonly walls = new Set<string>();
  /** 各岛实心格（周界 + 岛上实心块）与撤防状态：只有当前活跃岛屿是实心障碍 */
  private readonly islandWalls = new Map<string, Set<string>>();
  private readonly openIslands = new Set<string>();
  /** 当前场景的额外实心格（如设置页的开关/重置块），随内容变化 */
  private pageWalls = new Set<string>();
  /** 跟踪的箱子当前是否为障碍（仅音量页有效） */
  private boxesActive = true;
  private noWander = new Set<string>();
  private readonly boxCells = new Map<string, Vec2>();
  private blackout: Blackout;
  private readonly flashes: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private readonly fades: Fade[] = [];
  private readonly slideTweens: { obj: THREE.Object3D; to: { x?: number; z?: number } }[] = [];
  private readonly pulses: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private indicator: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number } | null = null;
  private squeezing = false;
  private speedScale = 1;
  /** 角色是否自主行动（寻路/游走/交互）；关卡内由游戏规则驱动，舞台角色逻辑停摆 */
  private charsActive = true;
  private readonly timeouts = new Set<number>();
  private readonly idleCallbacks: (() => void)[] = [];
  private pendingInteraction: { cell: Vec2; effect: () => void } | null = null;
  /** 排队的推箱请求（见 enqueuePush） */
  private readonly pushJobs: (() => void)[] = [];
  private readonly timer: number;

  constructor(container: HTMLElement, cols: number, rows: number, spawns: [Vec2, Vec2]) {
    this.view = new LevelRenderer(container, cols, rows);
    this.view.addPlayer("A", spawns[0]);
    this.view.addPlayer("B", spawns[1]);
    // 覆盖整个世界（含广角视野余量）的黑场遮罩：高于场景与机关（≤0.03），低于角色（0.05）
    this.blackout = new Blackout(this.view.scene, Math.max(cols * 3, 64), Math.max(rows * 3, 32), {
      x: cols / 2 - 0.5,
      y: rows / 2 - 0.5,
    });
    // 常驻障碍只有世界边界（岛屿实心格单独管理，可设防/撤防）
    for (let x = -1; x <= cols; x++) {
      this.walls.add(cellKey({ x, y: -1 }));
      this.walls.add(cellKey({ x, y: rows }));
    }
    for (let y = -1; y <= rows; y++) {
      this.walls.add(cellKey({ x: -1, y }));
      this.walls.add(cellKey({ x: cols, y }));
    }
    const now = performance.now();
    const fullMap: Region = { minX: 0, minY: 0, maxX: cols - 1, maxY: rows - 1 };
    this.characters = [
      { id: "A", pos: spawns[0], path: [], lastStep: 0, stepInterval: DEFAULT_STEP_INTERVALS[0], idleSince: now, blockedSince: null, pushBoxId: null, pushSteps: [], onPushDone: null, region: fullMap },
      { id: "B", pos: spawns[1], path: [], lastStep: 0, stepInterval: DEFAULT_STEP_INTERVALS[1], idleSince: now, blockedSince: null, pushBoxId: null, pushSteps: [], onPushDone: null, region: fullMap },
    ];
    this.timer = window.setInterval(() => this.tick(), 50);
  }

  get scene(): THREE.Scene {
    return this.view.scene;
  }

  cellToScreen(position: Vec2): { x: number; y: number } {
    return this.view.cellToScreen(position);
  }

  dispose(): void {
    window.clearInterval(this.timer);
    for (const id of this.timeouts) window.clearTimeout(id);
    this.view.dispose();
  }

  later(fn: () => void, ms: number): void {
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      fn();
    }, ms);
    this.timeouts.add(id);
  }

  /** 登记可推的箱子（其格子在音量页成为动态障碍）。 */
  trackBox(id: string, cell: Vec2): void {
    this.boxCells.set(id, cell);
  }

  /** 登记某座岛的实心格；open = 撤防（黑掉/未出现的岛，角色可穿过）。 */
  registerIsland(name: string, cells: Vec2[], open: boolean): void {
    this.islandWalls.set(name, new Set(cells.map(cellKey)));
    if (open) this.openIslands.add(name);
  }

  /** 注销岛屿（临时关卡场景离开后销毁）。 */
  unregisterIsland(name: string): void {
    this.islandWalls.delete(name);
    this.openIslands.delete(name);
  }

  /** 切换某座岛的设防状态（转场黑场中撤防旧岛，到达后设防新岛）。 */
  setIslandOpen(name: string, open: boolean): void {
    if (open) this.openIslands.add(name);
    else this.openIslands.delete(name);
  }

  /** 撤防所有岛（转场黑场中：角色自由走位，不受任何岛的墙阻挡）。 */
  openAllIslands(): void {
    for (const name of this.islandWalls.keys()) this.openIslands.add(name);
  }

  /** 立即把黑场置为彻底黑。 */
  blackoutNow(): void {
    this.blackout.now();
  }

  /** 黑场淡入（1 = 彻底黑掉）/淡出（0 = 亮起）；淡到位后回调一次。 */
  setBlackout(target: 0 | 1, onSettled?: () => void): void {
    this.blackout.set(target, onSettled);
  }

  /** 转场时的脚步加快比例（1 = 正常）。 */
  setSpeedScale(scale: number): void {
    this.speedScale = scale;
  }

  /** 覆盖两个角色的脚步间隔（场景级个性，如设置岛的 B 走得更快）。 */
  setStepIntervals(a: number, b: number): void {
    this.characters[0].stepInterval = a;
    this.characters[1].stepInterval = b;
  }

  /** 让材质闪一下。 */
  flash(mat: THREE.MeshBasicMaterial): void {
    this.flashes.push({ mat, base: mat.color.clone(), t: 0 });
  }

  /** 收集对象树里的所有基础材质。 */
  private collectMats(objects: THREE.Object3D[]): THREE.MeshBasicMaterial[] {
    const mats: THREE.MeshBasicMaterial[] = [];
    for (const obj of objects) {
      obj.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (mat?.isMeshBasicMaterial) mats.push(mat);
      });
    }
    return mats;
  }

  /**
   * 一组场景对象/实体一起淡入（1）或淡出（0）。可打断：与进行中动画
   * 共享对象/实体的旧动画被替换，从当前透明度直接转向新的末状态。
   */
  fade(
    targets: { objects?: THREE.Object3D[]; entityIds?: string[] },
    target: 0 | 1,
    onDone?: () => void,
  ): void {
    const objects = targets.objects ?? [];
    const entityIds = targets.entityIds ?? [];
    const objectSet = new Set(objects);
    const entitySet = new Set(entityIds);
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const fade = this.fades[i];
      if (
        fade.objects.some((o) => objectSet.has(o)) ||
        fade.entityIds.some((id) => entitySet.has(id))
      ) {
        this.fades.splice(i, 1);
      }
    }
    const mats = [
      ...this.collectMats(objects),
      ...entityIds.flatMap((id) => this.view.entityMaterials(id)),
    ];
    if (target > 0) {
      for (const obj of objects) obj.visible = true;
      for (const id of entityIds) this.view.setEntityVisible(id, true);
    }
    this.fades.push({ mats, objects, entityIds, target, onDone: onDone ?? null });
  }

  /** 让对象在若干材质上的透明度立即就位（初始化用）。 */
  setFadeNow(objects: THREE.Object3D[], opacity: number): void {
    for (const mat of this.collectMats(objects)) mat.opacity = opacity;
    for (const obj of objects) obj.visible = opacity > 0;
  }

  /** 对象的滑动动画（可打断：同一对象的旧动画直接转向新的目标位置）。 */
  slide(obj: THREE.Object3D, to: { x?: number; z?: number }): void {
    for (let i = this.slideTweens.length - 1; i >= 0; i--) {
      if (this.slideTweens[i].obj === obj) this.slideTweens.splice(i, 1);
    }
    this.slideTweens.push({ obj, to });
  }

  /** 待交互状态：材质在基础色与强调色之间脉冲，直到 stopPulse。 */
  startPulse(mat: THREE.MeshBasicMaterial): void {
    if (this.pulses.some((p) => p.mat === mat)) return;
    this.pulses.push({ mat, base: mat.color.clone(), t: 0 });
  }

  stopPulse(mat: THREE.MeshBasicMaterial): void {
    const index = this.pulses.findIndex((p) => p.mat === mat);
    if (index < 0) return;
    const [pulse] = this.pulses.splice(index, 1);
    pulse.mat.color.copy(pulse.base);
  }

  isPulsing(mat: THREE.MeshBasicMaterial): boolean {
    return this.pulses.some((p) => p.mat === mat);
  }

  /** 临时指示器：点击后角色还没到位时，在目标位置显示脉冲光圈。 */
  showIndicator(cell: Vec2): void {
    this.hideIndicator();
    const mat = new THREE.MeshBasicMaterial({
      color: ACCENT.clone(),
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.44, 28), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(cell.x, 0.035, cell.y);
    this.view.scene.add(mesh);
    this.indicator = { mesh, mat, t: 0 };
  }

  hideIndicator(): void {
    if (!this.indicator) return;
    this.view.scene.remove(this.indicator.mesh);
    this.indicator.mesh.geometry.dispose();
    this.indicator.mat.dispose();
    this.indicator = null;
  }

  moveEntity(id: string, position: Vec2): void {
    this.view.moveEntity(id, position);
  }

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

  /** 两个角色都停下后回调（转场走位、让位完成检测）。 */
  whenIdle(callback: () => void): void {
    this.idleCallbacks.push(callback);
  }

  /** 当前障碍 = 常驻墙 + 设防岛屿的周界 + 额外实心格 +（音量页的）箱子。 */
  private wallsNow(): Set<string> {
    const walls = new Set(this.walls);
    for (const [name, cells] of this.islandWalls) {
      if (this.openIslands.has(name)) continue;
      for (const key of cells) walls.add(key);
    }
    for (const key of this.pageWalls) walls.add(key);
    if (this.boxesActive) {
      for (const cell of this.boxCells.values()) walls.add(cellKey(cell));
    }
    return walls;
  }

  /** 设置当前场景的额外实心格（设置页的实心机关；音量页为空）。 */
  setPageWalls(cells: Vec2[]): void {
    this.pageWalls = new Set(cells.map(cellKey));
  }

  /** 跟踪的箱子是否为障碍（离开音量页时箱子消失、不再阻挡）。 */
  setBoxesActive(active: boolean): void {
    this.boxesActive = active;
  }

  /** 设置闲置游走不踩的格子（踏板可行走，但不在上面停留）。 */
  setNoWander(cells: Vec2[]): void {
    this.noWander = new Set(cells.map(cellKey));
  }

  /** 清空排队的推箱请求（离开音量页/转场时，箱子与角色位置已失去意义）。 */
  clearPushes(): void {
    this.pushJobs.length = 0;
  }

  /** 关卡内由游戏规则驱动角色：舞台角色逻辑停摆/恢复（游走、交互）。 */
  setCharsActive(active: boolean): void {
    this.charsActive = active;
    if (!active) {
      this.pendingInteraction = null;
      for (const char of this.characters) {
        char.path = [];
        char.pushSteps = [];
        char.pushBoxId = null;
      }
    }
  }

  /** 把关卡内角色的实际位置同步回舞台角色（转场走位从正确的位置出发）。 */
  syncCharPositions(positions: Map<string, Vec2>): void {
    const now = performance.now();
    for (const char of this.characters) {
      const pos = positions.get(char.id);
      if (!pos) continue;
      char.pos = { ...pos };
      char.path = [];
      char.idleSince = now;
    }
  }

  /** 立即放置角色（仅初始化/深链使用，画面尚未呈现，不构成可见瞬移）。 */
  placeChars(spawns: [Vec2, Vec2], regions: [Region, Region]): void {
    const now = performance.now();
    this.characters.forEach((char, i) => {
      char.pos = { ...spawns[i] };
      char.path = [];
      char.region = regions[i];
      char.idleSince = now;
      this.view.teleportEntity(char.id, spawns[i]);
    });
  }

  /**
   * 两个角色走到 cell 两侧。按总路径最短分配站位（含 A/B 互换），
   * 都不可达时（如不连通的另一个区域）回退为任一角色走到任一侧。
   * 有待交互/推箱时不改道（否则角色会在错误的位置与机关交互）。
   */
  walkAround(cell: Vec2): void {
    if (this.pendingInteraction || this.characters.some((c) => c.pushSteps.length > 0)) return;
    const now = performance.now();
    const walls = this.wallsNow();
    let best: { paths: [Vec2[], Vec2[]]; cost: number } | null = null;
    for (const pair of sidePairs(cell)) {
      for (const [targetA, targetB] of [pair, [pair[1], pair[0]]] as [Vec2, Vec2][]) {
        if (this.walls.has(cellKey(targetA)) || this.walls.has(cellKey(targetB))) continue;
        const pathA = findPath(walls, this.characters[0].pos, targetA);
        const pathB = findPath(walls, this.characters[1].pos, targetB);
        const okA = pathA.length > 0 || sameCell(this.characters[0].pos, targetA);
        const okB = pathB.length > 0 || sameCell(this.characters[1].pos, targetB);
        if (!okA || !okB) continue;
        const cost = pathA.length + pathB.length;
        if (!best || cost < best.cost) best = { paths: [pathA, pathB], cost };
      }
    }
    if (best) {
      this.characters[0].path = best.paths[0];
      this.characters[1].path = best.paths[1];
      this.characters.forEach((char) => (char.idleSince = now));
      return;
    }
    // 单侧回退
    for (const pair of sidePairs(cell)) {
      for (const target of pair) {
        if (this.walls.has(cellKey(target))) continue;
        for (const char of this.characters) {
          const path = findPath(walls, char.pos, target);
          if (path.length > 0 || sameCell(char.pos, target)) {
            char.path = path;
            char.idleSince = now;
            return;
          }
        }
      }
    }
  }

  /**
   * 站到 cell 旁边的角色原地朝它挤一下（点击时的交互动作）。
   * 只有真正在块旁的角色参与：块可能占多格，同行 |dx|≤3 或同列 |dy|≤1
   * 视为「在旁」；够不到这个角色（如不连通的另一个区域）就不挤。
   */
  squeezeTowards(cell: Vec2): void {
    for (const char of this.characters) {
      const dx = char.pos.x - cell.x;
      const dy = char.pos.y - cell.y;
      const beside = (dy === 0 && Math.abs(dx) <= 3) || (dx === 0 && Math.abs(dy) <= 1);
      if (!beside) continue;
      char.path = [];
      this.view.nudge(char.id, directionTowards(char.pos, cell));
    }
  }

  /**
   * 点击机关：显示临时指示器，角色先走到两侧（若未到位），到位后挤压，
   * 挤压完成后 effect 才生效——一切操作在角色交互之后生效。
   * 待交互阶段再次点击别处：直接改目标（打断，操作立即得到响应）。
   */
  interact(cell: Vec2, effect: () => void): void {
    if (this.interactionLocked()) return;
    this.pendingInteraction = null; // 取消旧的待交互，walkAround 不被守卫拦住
    this.walkAround(cell);
    this.pendingInteraction = {
      cell,
      effect: () => {
        this.hideIndicator();
        effect();
      },
    };
    this.showIndicator(cell);
  }

  /** 两个角色各自寻路到目标区域内最近的格子（转场站位是范围而非点）。 */
  walkToRegions(targets: [Region, Region], regions?: [Region, Region]): void {
    const now = performance.now();
    const walls = this.wallsNow();
    this.characters.forEach((char, i) => {
      if (regions) char.region = regions[i];
      char.path = findPathToRegion(walls, char.pos, targets[i], this.characters[1 - i].pos);
      char.idleSince = now;
    });
  }

  /** 找到能到达 target 的角色中路径最短的一个，返回其下标与路径。 */
  pathForNearest(target: Vec2): { index: number; path: Vec2[] } | null {
    const walls = this.wallsNow();
    let best: { index: number; path: Vec2[] } | null = null;
    this.characters.forEach((char, index) => {
      const path = findPath(walls, char.pos, target);
      if (path.length === 0 && !sameCell(char.pos, target)) return;
      if (!best || path.length < best.path.length) best = { index, path };
    });
    return best;
  }

  /** 让角色走到 approach 的终点后按 steps 逐步推箱，完成后回调。可打断旧的待交互/推箱。 */
  startPush(
    charIndex: number,
    boxId: string,
    approach: Vec2[],
    steps: { char: Vec2; box: Vec2 }[],
    onDone: () => void,
  ): void {
    this.pendingInteraction = null; // 推箱取代旧的待交互
    const char = this.characters[charIndex];
    char.path = approach;
    char.pushSteps = steps;
    char.pushBoxId = boxId;
    char.onPushDone = onDone;
    char.idleSince = performance.now();
  }

  /**
   * 推箱请求排队：快速连续点击多个机关时，先请求的不会被后请求的覆盖，
   * 等当前交互（待挤压/挤压/推箱）全部完成后依次执行。job 在执行时才
   * 计算路径（此时角色/箱子位置已更新）。
   */
  enqueuePush(job: () => void): void {
    this.pushJobs.push(job);
  }

  boxCell(boxId: string): Vec2 | undefined {
    const cell = this.boxCells.get(boxId);
    return cell ? { ...cell } : undefined;
  }

  /** 内容变化前让位：站在 solid（即将变实心的格子）上的角色，走到最近的安全格子。 */
  evacuate(solid: ReadonlySet<string>): void {
    const now = performance.now();
    const walls = this.wallsNow();
    this.characters.forEach((char, i) => {
      const onSolid =
        solid.has(cellKey(char.pos)) ||
        (char.path.length > 0 && solid.has(cellKey(char.path[char.path.length - 1])));
      if (!onSolid) return;
      const other = this.characters[1 - i];
      // BFS 找最近的可站格子：不在 solid 里、不是对方当前位置
      const prev = new Map<string, Vec2 | null>([[cellKey(char.pos), null]]);
      const queue: Vec2[] = [char.pos];
      let target: Vec2 | null = null;
      while (queue.length > 0 && !target) {
        const current = queue.shift()!;
        if (!solid.has(cellKey(current)) && !sameCell(current, other.pos)) {
          target = current;
          break;
        }
        for (const delta of STEP_DELTAS) {
          const next = { x: current.x + delta.x, y: current.y + delta.y };
          const key = cellKey(next);
          if (walls.has(key) || prev.has(key)) continue;
          prev.set(key, current);
          queue.push(next);
        }
      }
      if (target) {
        char.path = findPath(walls, char.pos, target);
        char.idleSince = now;
      }
    });
  }

  private tick(): void {
    const now = performance.now();
    if (this.charsActive) {
      this.characters.forEach((char, i) => {
        const other = this.characters[1 - i];
        const interval = char.stepInterval * this.speedScale;
        if (char.path.length > 0) {
          if (now - char.lastStep < interval) return;
          // 不与另一个角色重叠：对方正站在下一格就等它走开；
          // 等太久（对向相遇/对方停在路上）就绕开对方当前位置重新寻路
          if (sameCell(char.path[0], other.pos)) {
            char.lastStep = now;
            if (char.blockedSince === null) char.blockedSince = now;
            if (now - char.blockedSince > 400) {
              const destination = char.path[char.path.length - 1];
              const walls = this.wallsNow();
              walls.add(cellKey(other.pos));
              const detour = findPath(walls, char.pos, destination);
              if (detour.length > 0) char.path = detour;
              char.blockedSince = null;
            }
            return;
          }
          char.blockedSince = null;
          const next = char.path.shift()!;
          char.pos = next;
          char.lastStep = now;
          char.idleSince = now;
          this.view.moveEntity(char.id, next);
        } else if (char.pushSteps.length > 0) {
          if (now - char.lastStep < interval) return;
          const step = char.pushSteps.shift()!;
          char.pos = step.char;
          char.lastStep = now;
          char.idleSince = now;
          this.view.moveEntity(char.id, step.char);
          if (char.pushBoxId) {
            this.view.moveEntity(char.pushBoxId, step.box);
            this.boxCells.set(char.pushBoxId, step.box);
          }
          if (char.pushSteps.length === 0) {
            char.pushBoxId = null;
            char.onPushDone?.();
            char.onPushDone = null;
          }
        } else if (now - char.idleSince > 5000 + char.stepInterval * 10) {
          // 闲置时随意走动：目标不与对方当前位置/目的地重叠，也不踩机关
          char.path = findPath(this.wallsNow(), char.pos, this.randomFreeCell(char, other));
          char.idleSince = now;
        }
      });
    }

    // 交互序列：角色到位 → 挤压 → 生效
    if (
      this.pendingInteraction &&
      this.characters.every((c) => c.path.length === 0 && c.pushSteps.length === 0)
    ) {
      const { cell, effect } = this.pendingInteraction;
      this.pendingInteraction = null;
      this.squeezing = true;
      this.squeezeTowards(cell);
      this.later(() => {
        this.squeezing = false;
        effect();
      }, EFFECT_DELAY);
    }

    // 转场走位/让位完成检测
    if (
      this.idleCallbacks.length > 0 &&
      this.characters.every((c) => c.path.length === 0 && c.pushSteps.length === 0)
    ) {
      const callbacks = this.idleCallbacks.splice(0);
      for (const callback of callbacks) callback();
    }

    // 排队的推箱：当前交互（待挤压/挤压/推箱）全部完成、角色停下后依次执行
    if (
      this.pushJobs.length > 0 &&
      !this.pendingInteraction &&
      !this.squeezing &&
      this.characters.every((c) => c.path.length === 0 && c.pushSteps.length === 0)
    ) {
      this.pushJobs.shift()!();
    }

    // 黑场遮罩（与关卡同一套趋近曲线，tick 固定 0.05s）
    this.blackout.tick(0.05);

    // 淡入淡出
    const fadeEase = 1 - Math.exp(-8 * 0.05);
    for (let i = this.fades.length - 1; i >= 0; i--) {
      const fade = this.fades[i];
      let settled = true;
      for (const mat of fade.mats) {
        mat.opacity += (fade.target - mat.opacity) * fadeEase;
        if (Math.abs(mat.opacity - fade.target) > 0.02) settled = false;
        else mat.opacity = fade.target;
      }
      if (settled) {
        if (fade.target === 0) {
          for (const obj of fade.objects) obj.visible = false;
          for (const id of fade.entityIds) this.view.setEntityVisible(id, false);
        }
        this.fades.splice(i, 1);
        fade.onDone?.();
      }
    }

    // 开关铡刀等滑动
    const slideEase = 1 - Math.exp(-12 * 0.05);
    for (let i = this.slideTweens.length - 1; i >= 0; i--) {
      const tween = this.slideTweens[i];
      const pos = tween.obj.position;
      if (tween.to.x !== undefined) pos.x += (tween.to.x - pos.x) * slideEase;
      if (tween.to.z !== undefined) pos.z += (tween.to.z - pos.z) * slideEase;
      const doneX = tween.to.x === undefined || Math.abs(tween.to.x - pos.x) < 0.01;
      const doneZ = tween.to.z === undefined || Math.abs(tween.to.z - pos.z) < 0.01;
      if (doneX && doneZ) {
        if (tween.to.x !== undefined) pos.x = tween.to.x;
        if (tween.to.z !== undefined) pos.z = tween.to.z;
        this.slideTweens.splice(i, 1);
      }
    }

    // 待交互脉冲
    for (const pulse of this.pulses) {
      pulse.t += 0.05;
      pulse.mat.color.copy(pulse.base).lerp(ACCENT, 0.5 + 0.5 * Math.sin(pulse.t * 4));
    }

    // 临时指示器：脉冲
    if (this.indicator) {
      this.indicator.t += 0.05;
      const pulse = Math.sin(this.indicator.t * 5);
      this.indicator.mat.opacity = 0.45 + 0.3 * pulse;
      const scale = 1 + 0.08 * pulse;
      this.indicator.mesh.scale.set(scale, scale, scale);
    }

    // 闪烁
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const flash = this.flashes[i];
      flash.t += 0.05 / 0.4;
      const t = Math.min(flash.t, 1);
      flash.mat.color.copy(flash.base).lerp(FLASH_COLOR, Math.sin(Math.PI * t));
      if (flash.t >= 1) this.flashes.splice(i, 1);
    }
  }

  private randomFreeCell(char: Character, other: Character): Vec2 {
    const { minX, minY, maxX, maxY } = char.region;
    while (true) {
      const cell = {
        x: minX + Math.floor(Math.random() * (maxX - minX + 1)),
        y: minY + Math.floor(Math.random() * (maxY - minY + 1)),
      };
      if (this.wallsNow().has(cellKey(cell)) || this.noWander.has(cellKey(cell))) continue;
      if (sameCell(cell, other.pos)) continue;
      if (other.path.length > 0 && sameCell(cell, other.path[other.path.length - 1])) continue;
      return cell;
    }
  }
}
