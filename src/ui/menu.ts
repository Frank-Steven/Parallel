import * as THREE from "three";
import { Direction } from "../core/direction";
import type { Vec2 } from "../core/direction";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import { LevelRenderer, roundedRectGeometry } from "../renderer/scene";
import {
  FIRST_LEVEL,
  clearProgress,
  loadProgress,
  loadSettings,
  saveSettings,
} from "./store";
import type { Settings } from "./store";
import "./menu.css";

/**
 * 主菜单、设置与存档选择（见 docs/vision.md）：三张完全不同的岛屿地图，
 * 被彻底黑暗的虚空隔开（同一世界坐标系，但互不相连）。转场时旧岛彻底
 * 黑掉，角色穿过虚空直接走到新岛范围内的目标位置（此时新岛的围墙尚不
 * 设防，所以岛屿不需要缺口）——永不瞬移、不凭空消失或出现；摄像机始终
 * 缓慢运动并框住角色（不偏台）；角色位置合适后，新岛在他们周围亮起、
 * 围墙恢复设防。设置页内的内容变化不涉及地形，不黑场：旧元素淡出 →
 * 站位冲突的角色移动到安全位置让位 → 新元素淡入。一切操作在角色交互
 * 完成后生效；角色还没到位时，目标位置显示临时指示器。
 */

// ---------- 世界布局：三张岛屿 ----------

interface Region {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface Island {
  name: string;
  bounds: Region;
}

const WORLD_W = 41;
const WORLD_H = 32;

// 三张岛屿的周界都是完整的墙：转场时角色穿过虚空直接走到岛内的目标位置
// （此时该岛周界不设防），到位后岛屿在他们周围亮起、周界恢复设防
const MENU_ISLAND: Island = {
  name: "menu",
  bounds: { minX: 0, minY: 0, maxX: 8, maxY: 10 },
};
// 设置岛：侧栏 x25–28 与内容区 x30–38 之间是实墙（x=29，不连通）；
// 侧栏块只占 x26–28，x=25 留作纵向走廊（否则块行把侧栏切成互不相通的小格）
const SETTINGS_ISLAND: Island = {
  name: "settings",
  bounds: { minX: 24, minY: 0, maxX: 39, maxY: 10 },
};
const LOAD_ISLAND: Island = {
  name: "load",
  bounds: { minX: 0, minY: 22, maxX: 8, maxY: 30 },
};
const ISLANDS = [MENU_ISLAND, SETTINGS_ISLAND, LOAD_ISLAND];

function perimeterWalls(island: Island): Vec2[] {
  const { minX, minY, maxX, maxY } = island.bounds;
  const walls: Vec2[] = [];
  for (let x = minX; x <= maxX; x++) {
    walls.push({ x, y: minY }, { x, y: maxY });
  }
  for (let y = minY + 1; y < maxY; y++) {
    walls.push({ x: minX, y }, { x: maxX, y });
  }
  return walls;
}

// 设置岛的侧栏/内容隔墙（始终设防）
const DIVIDER_WALLS: Vec2[] = Array.from({ length: 9 }, (_, i) => ({ x: 29, y: 1 + i }));

// 世界边界（不可见，仅限制寻路范围）
const BOUNDARY_WALLS: Vec2[] = [];
for (let x = -1; x <= WORLD_W; x++) {
  BOUNDARY_WALLS.push({ x, y: -1 }, { x, y: WORLD_H });
}
for (let y = -1; y <= WORLD_H; y++) {
  BOUNDARY_WALLS.push({ x: -1, y }, { x: WORLD_W, y });
}

// ---------- 各岛内容布局 ----------

// 主菜单岛：选项块 x 3–5，中心 (4, y)
const OPTION_ROWS = [2, 3, 4, 5, 6];
const OPTION_CELLS: Vec2[] = OPTION_ROWS.map((y) => ({ x: 4, y }));

// 设置岛
const SIDEBAR_X = 27;
const SIDEBAR_ITEMS = [
  { page: "volume" as const, label: "音量", y: 2 },
  { page: "display" as const, label: "画面", y: 4 },
  { page: "progress" as const, label: "进度", y: 6 },
];
const SIDEBAR_BACK_Y = 8;
const VOLUME_ROWS = [
  { key: "music" as const, label: "音乐", y: 2, boxId: "vol-music" },
  { key: "sfx" as const, label: "音效", y: 5, boxId: "vol-sfx" },
  { key: "ui" as const, label: "界面", y: 8, boxId: "vol-ui" },
];
const PLATE_XS = [31, 32, 33, 34, 35, 36]; // 0/20/40/60/80/100
const SWITCH_CELL: Vec2 = { x: 33, y: 4 };
const RESET_CELL: Vec2 = { x: 33, y: 6 };
const RESET_BLOCK_CELLS: Vec2[] = [32, 33, 34].map((x) => ({ x, y: RESET_CELL.y }));

// 存档岛：存档块与返回块
const SLOT_CELL: Vec2 = { x: 4, y: 25 };
const LOAD_BACK_CELL: Vec2 = { x: 4, y: 27 };

// 固定的实心块（任何页面都在）：菜单选项块、侧栏块、存档岛块
const BLOCK_WALLS: Vec2[] = [
  ...OPTION_ROWS.flatMap((y) => [3, 4, 5].map((x) => ({ x, y }))),
  ...[2, 4, 6, 8].flatMap((y) => [26, 27, 28].map((x) => ({ x, y }))),
  ...[SLOT_CELL.y, LOAD_BACK_CELL.y].flatMap((y) => [3, 4, 5].map((x) => ({ x, y }))),
];
// 常驻障碍：隔墙、世界边界、固定块（岛屿周界单独管理，可设防/撤防）
const BASE_WALLS: Vec2[] = [...DIVIDER_WALLS, ...BOUNDARY_WALLS, ...BLOCK_WALLS];

// 闲置游走不踩的格子：踏板可行走（压力板不影响移动），但不在上面停留
const NO_WANDER: Vec2[] = VOLUME_ROWS.flatMap((row) =>
  PLATE_XS.map((x) => ({ x, y: row.y })),
);

// 摄像机聚焦区域（中心格子 + 视野半高）
const MENU_VIEW = { center: { x: 4, y: 5 }, h: 6.5 };
const SETTINGS_VIEW = { center: { x: 31.5, y: 5 }, h: 6.2 };
const LOAD_VIEW = { center: { x: 4, y: 26 }, h: 5 };

const MENU_SPAWNS: [Vec2, Vec2] = [
  { x: 1, y: 9 },
  { x: 7, y: 9 },
];
// 设置岛两区不连通：A 走西缺口进侧栏区，B 走南缺口进内容区
const SETTINGS_SPAWNS: [Vec2, Vec2] = [
  { x: 27, y: 9 },
  { x: 36, y: 9 },
];
const LOAD_SPAWNS: [Vec2, Vec2] = [
  { x: 2, y: 29 },
  { x: 6, y: 29 },
];

/** 闲置游走的活动范围：随场景切换，角色不会游荡进虚空或其他区域 */
const MENU_REGION: Region = { minX: 1, minY: 1, maxX: 7, maxY: 9 };
const SIDEBAR_REGION: Region = { minX: 25, minY: 1, maxX: 28, maxY: 9 };
const CONTENT_REGION: Region = { minX: 30, minY: 1, maxX: 38, maxY: 9 };
const LOAD_REGION: Region = { minX: 1, minY: 23, maxX: 7, maxY: 29 };

const FLOOR_COLOR = 0x161a2e;
const WALL_COLOR = 0x2a3052;
const BLOCK_BORDER = new THREE.Color(0x2a3052);
const BLOCK_BG = new THREE.Color(0x161a2e);
const PLATE_BORDER = new THREE.Color(0x2a3052);
const PLATE_PAD = new THREE.Color(0x1e2542);
const ACCENT = new THREE.Color(0xffd166);
const FLASH_COLOR = new THREE.Color(0xe8ecff);
const KNOB_OFF = new THREE.Color(0x8b93b8);
const DARK = new THREE.Color(0x0b0e1a);

/** 无操作多久后把记住的悬停位置重置为初始位置（毫秒） */
const KEYBOARD_RESET_MS = 8000;
/** 角色挤压后操作生效的延迟（毫秒） */
const EFFECT_DELAY = 400;
/** 转场时角色的脚步加快比例（虚空走位不宜拖沓） */
const TRAVEL_SPEED_SCALE = 0.6;

type MenuAction = "new" | "continue" | "load" | "settings" | "exit";

interface MenuOption {
  label: string;
  action: MenuAction;
  needsSave?: boolean;
}

const OPTIONS: MenuOption[] = [
  { label: "新游戏", action: "new" },
  { label: "继续", action: "continue", needsSave: true },
  { label: "读取进度", action: "load", needsSave: true },
  { label: "设置", action: "settings" },
  { label: "退出游戏", action: "exit" },
];

const STEP_DELTAS: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

function cellKey(p: Vec2): string {
  return `${p.x},${p.y}`;
}

function sameCell(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}

function inRegion(cell: Vec2, region: Region): boolean {
  return (
    cell.x >= region.minX &&
    cell.x <= region.maxX &&
    cell.y >= region.minY &&
    cell.y <= region.maxY
  );
}

/** BFS 寻路，返回从 from 到 to 的路径（不含起点，含终点）；不可达或重合时返回空。 */
function findPath(walls: ReadonlySet<string>, from: Vec2, to: Vec2): Vec2[] {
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

/** 块周围的候选站位对（角色 A、B 各站一侧），按优先级排列。 */
function sidePairs(cell: Vec2): [Vec2, Vec2][] {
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
    // 三格宽的块（菜单选项、侧栏、存档块）：两侧隔两格
    [
      { x: cell.x - 2, y: cell.y },
      { x: cell.x + 2, y: cell.y },
    ],
  ];
}

function directionTowards(from: Vec2, to: Vec2): Direction {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? Direction.East : Direction.West;
  return dy >= 0 ? Direction.South : Direction.North;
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

/** 区域调暗遮罩（场景黑、角色不黑；彻底黑场时角色仍是唯一线索）。 */
interface RegionOverlay {
  mat: THREE.MeshBasicMaterial;
  opacity: number;
  target: number;
}

/** 一组对象/实体的淡入淡出动画。 */
interface Fade {
  mats: THREE.MeshBasicMaterial[];
  objects: THREE.Object3D[];
  entityIds: string[];
  target: number;
  onDone: (() => void) | null;
}

/**
 * 舞台：一个 LevelRenderer 场景 + 两个游走的角色。
 * 提供寻路、推箱、挤压、闪烁、淡入淡出、区域黑场能力，主菜单/设置/存档共用。
 */
class Stage {
  readonly view: LevelRenderer;
  private readonly characters: Character[];
  private readonly walls = new Set<string>();
  /** 各岛周界墙与撤防状态：只有当前活跃岛屿的周界是实心障碍 */
  private readonly islandWalls = new Map<string, Set<string>>();
  private readonly openIslands = new Set<string>();
  /** 当前设置页的实心机关（开关/重置块），随页面切换 */
  private pageWalls = new Set<string>();
  /** 音量页的箱子当前是否为障碍（仅音量页有效） */
  private boxesActive = true;
  private noWander = new Set<string>();
  private readonly boxCells = new Map<string, Vec2>();
  private readonly overlays = new Map<string, RegionOverlay>();
  private readonly flashes: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private readonly fades: Fade[] = [];
  private readonly slideTweens: { obj: THREE.Object3D; to: number }[] = [];
  private indicator: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number } | null = null;
  private enterWatch: { bounds: Region; cb: () => void } | null = null;
  private speedScale = 1;
  private readonly timeouts = new Set<number>();
  private readonly idleCallbacks: (() => void)[] = [];
  private pendingInteraction: { cell: Vec2; effect: () => void } | null = null;
  private readonly timer: number;

  constructor(
    container: HTMLElement,
    level: LevelData,
    spawns: [Vec2, Vec2],
    baseWalls: Vec2[],
    noWander: Vec2[],
  ) {
    this.view = new LevelRenderer(container, level, GameState.fromLevel(level), {
      drawTerrain: false,
    });
    for (const cell of baseWalls) this.walls.add(cellKey(cell));
    for (const cell of noWander) this.noWander.add(cellKey(cell));
    const now = performance.now();
    const fullMap: Region = { minX: 0, minY: 0, maxX: WORLD_W - 1, maxY: WORLD_H - 1 };
    this.characters = [
      { id: "A", pos: spawns[0], path: [], lastStep: 0, stepInterval: 180, idleSince: now, blockedSince: null, pushBoxId: null, pushSteps: [], onPushDone: null, region: fullMap },
      { id: "B", pos: spawns[1], path: [], lastStep: 0, stepInterval: 235, idleSince: now, blockedSince: null, pushBoxId: null, pushSteps: [], onPushDone: null, region: fullMap },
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

  /** 登记某座岛的周界墙；open = 周界撤防（黑掉/未出现的岛，角色可穿过）。 */
  addIslandWalls(name: string, cells: Vec2[], open: boolean): void {
    this.islandWalls.set(name, new Set(cells.map(cellKey)));
    if (open) this.openIslands.add(name);
  }

  /** 切换某座岛周界的设防状态（转场开始撤防旧岛，到达后设防新岛）。 */
  setIslandOpen(name: string, open: boolean): void {
    if (open) this.openIslands.add(name);
    else this.openIslands.delete(name);
  }

  /** 添加区域黑场遮罩：origin 为区域左上角格子，w/h 为格数。 */
  addRegionOverlay(name: string, origin: Vec2, w: number, h: number, initial: number): void {
    const mat = new THREE.MeshBasicMaterial({ color: DARK, transparent: true, opacity: initial });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.rotation.x = -Math.PI / 2;
    // 高于场景与机关（≤0.03），低于角色（0.05）：场景黑掉时角色保持常亮
    mesh.position.set(origin.x + w / 2 - 0.5, 0.04, origin.y + h / 2 - 0.5);
    this.view.scene.add(mesh);
    this.overlays.set(name, { mat, opacity: initial, target: initial });
  }

  /** 让某个岛屿变暗（1 = 彻底黑掉）/亮起（0），角色不受影响。 */
  setRegionDim(name: string, target: number): void {
    this.overlays.get(name)!.target = target;
  }

  /** 所有遮罩立即落到目标值（初始化/深链用）。 */
  snapOverlays(): void {
    for (const overlay of this.overlays.values()) {
      overlay.opacity = overlay.target;
      overlay.mat.opacity = overlay.opacity;
    }
  }

  /** 所有角色都进入 bounds 时触发一次（转场时新岛在角色就位后亮起）。 */
  watchAllEnter(bounds: Region, cb: () => void): void {
    this.enterWatch = { bounds, cb };
  }

  /** 转场时的脚步加快比例（1 = 正常）。 */
  setSpeedScale(scale: number): void {
    this.speedScale = scale;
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

  /** 一组场景对象/实体一起淡入（1）或淡出（0）。 */
  fade(
    targets: { objects?: THREE.Object3D[]; entityIds?: string[] },
    target: 0 | 1,
    onDone?: () => void,
  ): void {
    const objects = targets.objects ?? [];
    const entityIds = targets.entityIds ?? [];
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

  /** 开关旋钮的滑动动画。 */
  slideX(obj: THREE.Object3D, to: number): void {
    this.slideTweens.push({ obj, to });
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

  /** 是否有进行中的交互（挤压/推箱）。 */
  isBusy(): boolean {
    return (
      this.pendingInteraction !== null ||
      this.characters.some((c) => c.pushSteps.length > 0)
    );
  }

  /** 两个角色都停下后回调（转场走位、让位完成检测）。 */
  whenIdle(callback: () => void): void {
    this.idleCallbacks.push(callback);
  }

  /** 当前障碍 = 常驻墙 + 设防岛屿的周界 + 页面实心机关 +（音量页的）箱子。 */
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

  /** 设置当前页面的实心机关格（开关/重置块；音量页为空）。 */
  setPageWalls(cells: Vec2[]): void {
    this.pageWalls = new Set(cells.map(cellKey));
  }

  /** 音量箱是否为障碍（离开音量页时箱子消失、不再阻挡）。 */
  setBoxesActive(active: boolean): void {
    this.boxesActive = active;
  }

  /** 两个角色各自寻路到指定位置。角色永不瞬移：路一定存在（虚空连通各岛）。 */
  walkToTargets(targets: [Vec2, Vec2], regions?: [Region, Region]): void {
    const now = performance.now();
    const walls = this.wallsNow();
    this.characters.forEach((char, i) => {
      if (regions) char.region = regions[i];
      const path = findPath(walls, char.pos, targets[i]);
      if (path.length === 0 && !sameCell(char.pos, targets[i])) {
        console.warn(`角色 ${char.id} 无法到达`, targets[i]);
      }
      char.path = path;
      char.idleSince = now;
    });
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
   */
  walkAround(cell: Vec2): void {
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

  /** 两个角色原地朝 cell 的方向挤一下（点击时的交互动作）。 */
  squeezeTowards(cell: Vec2): void {
    for (const char of this.characters) {
      char.path = [];
      this.view.nudge(char.id, directionTowards(char.pos, cell));
    }
  }

  /**
   * 点击机关：显示临时指示器，角色先走到两侧（若未到位），到位后挤压，
   * 挤压完成后 effect 才生效——一切操作在角色交互之后生效。
   */
  interact(cell: Vec2, effect: () => void): void {
    if (this.isBusy()) return;
    this.showIndicator(cell);
    this.pendingInteraction = {
      cell,
      effect: () => {
        this.hideIndicator();
        effect();
      },
    };
    this.walkAround(cell);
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

  /** 让角色走到 approach 的终点后按 steps 逐步推箱，完成后回调。 */
  startPush(
    charIndex: number,
    boxId: string,
    approach: Vec2[],
    steps: { char: Vec2; box: Vec2 }[],
    onDone: () => void,
  ): void {
    const char = this.characters[charIndex];
    char.path = approach;
    char.pushSteps = steps;
    char.pushBoxId = boxId;
    char.onPushDone = onDone;
    char.idleSince = performance.now();
  }

  boxCell(boxId: string): Vec2 {
    return this.boxCells.get(boxId)!;
  }

  /**
   * 内容变化前让位：站在 solid（即将变实心的格子）上的角色，
   * 走到最近的安全格子，给即将出现的新元素腾出位置。
   */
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

  /** 两个角色的当前渲染位置（摄像机跟随用）。 */
  renderedPositions(): Vec2[] {
    return this.characters
      .map((char) => this.view.entityPosition(char.id))
      .filter((p): p is Vec2 => p !== undefined);
  }

  private tick(): void {
    const now = performance.now();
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

    // 角色全部进入目标岛屿：位置合适，新岛在他们周围亮起
    if (this.enterWatch) {
      const { bounds, cb } = this.enterWatch;
      if (this.characters.every((char) => inRegion(char.pos, bounds))) {
        this.enterWatch = null;
        cb();
      }
    }

    // 交互序列：角色到位 → 挤压 → 生效
    if (
      this.pendingInteraction &&
      this.characters.every((c) => c.path.length === 0 && c.pushSteps.length === 0)
    ) {
      const { cell, effect } = this.pendingInteraction;
      this.pendingInteraction = null;
      this.squeezeTowards(cell);
      this.later(effect, EFFECT_DELAY);
    }

    // 转场走位/让位完成检测
    if (
      this.idleCallbacks.length > 0 &&
      this.characters.every((c) => c.path.length === 0 && c.pushSteps.length === 0)
    ) {
      const callbacks = this.idleCallbacks.splice(0);
      for (const callback of callbacks) callback();
    }

    // 区域黑场遮罩
    const ease = 1 - Math.exp(-6 * 0.05);
    for (const overlay of this.overlays.values()) {
      overlay.opacity += (overlay.target - overlay.opacity) * ease;
      if (Math.abs(overlay.opacity - overlay.target) < 0.005) overlay.opacity = overlay.target;
      overlay.mat.opacity = overlay.opacity;
    }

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

    // 开关旋钮滑动
    const slideEase = 1 - Math.exp(-12 * 0.05);
    for (let i = this.slideTweens.length - 1; i >= 0; i--) {
      const tween = this.slideTweens[i];
      const x = tween.obj.position.x + (tween.to - tween.obj.position.x) * slideEase;
      if (Math.abs(tween.to - x) < 0.01) {
        tween.obj.position.x = tween.to;
        this.slideTweens.splice(i, 1);
      } else {
        tween.obj.position.x = x;
      }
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

/** 场景中块的一组材质。 */
interface BlockMats {
  borderMat: THREE.MeshBasicMaterial;
  bgMat: THREE.MeshBasicMaterial;
}

function makeBlock(width: number, height: number): BlockMats & { group: THREE.Group } {
  const borderMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const border = new THREE.Mesh(
    roundedRectGeometry(width + 0.16, height + 0.16, 0.14),
    borderMat,
  );
  border.rotation.x = -Math.PI / 2;
  border.position.y = 0.015;
  const bgMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const bg = new THREE.Mesh(roundedRectGeometry(width, height, 0.1), bgMat);
  bg.rotation.x = -Math.PI / 2;
  bg.position.y = 0.02;
  const group = new THREE.Group();
  group.add(border, bg);
  return { borderMat, bgMat, group };
}

/** 音量踏板：外圈方环 + 中央圆垫，箱子压上的档位圆垫亮起。 */
interface PlateMats {
  ringMat: THREE.MeshBasicMaterial;
  padMat: THREE.MeshBasicMaterial;
}

function makePlate(): PlateMats & { group: THREE.Group } {
  const ringMat = new THREE.MeshBasicMaterial({
    color: PLATE_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(roundedRectGeometry(0.86, 0.86, 0.14), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.015;
  const padMat = new THREE.MeshBasicMaterial({
    color: PLATE_PAD.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const pad = new THREE.Mesh(new THREE.CircleGeometry(0.22, 24), padMat);
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = 0.02;
  const group = new THREE.Group();
  group.add(ring, pad);
  return { ringMat, padMat, group };
}

/** 全屏开关：滑轨 + 两端指示点 + 滑动旋钮（右 = 开）。 */
interface SwitchMats {
  bgMat: THREE.MeshBasicMaterial;
  knob: THREE.Mesh;
  knobMat: THREE.MeshBasicMaterial;
}

function makeSwitch(on: boolean): SwitchMats & { group: THREE.Group } {
  const borderMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const border = new THREE.Mesh(roundedRectGeometry(1.78, 0.72, 0.3), borderMat);
  border.rotation.x = -Math.PI / 2;
  border.position.y = 0.015;
  const bgMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const bg = new THREE.Mesh(roundedRectGeometry(1.62, 0.56, 0.24), bgMat);
  bg.rotation.x = -Math.PI / 2;
  bg.position.y = 0.02;
  // 两端指示点：左关右开
  const dotOffMat = new THREE.MeshBasicMaterial({
    color: KNOB_OFF.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const dotOnMat = new THREE.MeshBasicMaterial({
    color: ACCENT.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const dotGeo = new THREE.CircleGeometry(0.07, 16);
  const dotOff = new THREE.Mesh(dotGeo, dotOffMat);
  dotOff.rotation.x = -Math.PI / 2;
  dotOff.position.set(-0.55, 0.025, 0);
  const dotOn = new THREE.Mesh(dotGeo, dotOnMat);
  dotOn.rotation.x = -Math.PI / 2;
  dotOn.position.set(0.55, 0.025, 0);
  const knobMat = new THREE.MeshBasicMaterial({
    color: (on ? ACCENT : KNOB_OFF).clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const knob = new THREE.Mesh(roundedRectGeometry(0.5, 0.4, 0.1), knobMat);
  knob.rotation.x = -Math.PI / 2;
  knob.position.set(on ? 0.55 : -0.55, 0.03, 0);
  const group = new THREE.Group();
  group.add(border, bg, dotOff, dotOn, knob);
  return { bgMat, knob, knobMat, group };
}

/** 键盘/悬停统一的可操作项。 */
interface KbItem {
  hover(): void;
  click(): void;
  left?(): void;
  right?(): void;
  el?: HTMLElement;
}

/** 需要投影到格子的 DOM 元素。 */
interface Projected {
  el: HTMLElement;
  cell: Vec2;
  /** 宽度（格），0 = 自适应 */
  w: number;
  align: "center" | "right";
}

type Screen = "main" | "settings" | "load" | "transition";
type SettingsPage = "volume" | "display" | "progress";

interface TravelPlan {
  spawns: [Vec2, Vec2];
  regions: [Region, Region];
  view: { center: Vec2; h: number };
  /** 彻底黑掉的旧岛与新岛亮起的名字 */
  leaveIsland: string;
  enterIsland: string;
  enterBounds: Region;
  onArrive: () => void;
}

export class MenuController {
  private readonly root = document.createElement("div");
  private readonly blackout = document.createElement("div");
  private readonly abort = new AbortController();
  private readonly timeouts = new Set<number>();
  private readonly stage: Stage;
  private settings: Settings = loadSettings();
  private screen: Screen = "main";
  private settingsPage: SettingsPage = "volume";
  private transitioning = false;
  private pageBusy = false;
  private tracking = false;
  private cellPx = 48;
  private readonly layoutBound = (): void => this.layoutAll();
  private readonly trackBound = (): void => this.trackCamera();

  // DOM 层
  private readonly menuLayer = document.createElement("div");
  private readonly settingsLayer = document.createElement("div");
  private readonly loadLayer = document.createElement("div");
  private pageRoots: Partial<Record<SettingsPage, HTMLElement>> = {};

  // 主菜单
  private menuBlocks: BlockMats[] = [];
  private optionButtons: HTMLButtonElement[] = [];
  private hoverIndex: number | null = null;
  private rememberedIndex: number | null = null;
  private lastHoverTime = 0;

  // 键盘导航（各界面共用）
  private kbItems: KbItem[] = [];
  private kbIndex: number | null = null;

  // 设置场景
  private sidebarBlocks: { mats: BlockMats; page: SettingsPage | "back" }[] = [];
  private pageObjects: Partial<Record<SettingsPage, THREE.Object3D[]>> = {};
  private pageKb: Partial<Record<SettingsPage, KbItem[]>> = {};
  private volumeIndex: Record<keyof Settings["volumes"], number>;
  private volumePlates: Partial<Record<keyof Settings["volumes"], PlateMats[]>> = {};
  private switchMats: SwitchMats | null = null;
  private progressInfo: HTMLElement | null = null;

  // 存档场景
  private slotInfo: HTMLElement | null = null;
  private loadBlocks: { slot: BlockMats; back: BlockMats } | null = null;

  private projected: Projected[] = [];

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: { onStartLevel: (url: string) => void },
  ) {
    this.volumeIndex = {
      music: Math.round(this.settings.volumes.music / 20),
      sfx: Math.round(this.settings.volumes.sfx / 20),
      ui: Math.round(this.settings.volumes.ui / 20),
    };

    // 世界地形由界面层按岛屿自行搭建，渲染器只负责角色/箱子实体
    const level: LevelData = {
      maps: [
        {
          id: "menu-world",
          tiles: Array.from({ length: WORLD_H }, () => ".".repeat(WORLD_W)),
        },
      ],
      objects: [
        { type: "player", id: "A", position: MENU_SPAWNS[0] },
        { type: "player", id: "B", position: MENU_SPAWNS[1] },
        // 音量页的指示箱子：位置即当前值
        ...VOLUME_ROWS.map((row) => ({
          type: "box" as const,
          id: row.boxId,
          position: { x: PLATE_XS[this.volumeIndex[row.key]], y: row.y },
        })),
      ],
      conditions: [],
    };
    this.stage = new Stage(container, level, MENU_SPAWNS, BASE_WALLS, NO_WANDER);
    this.stage.placeChars(MENU_SPAWNS, [MENU_REGION, MENU_REGION]);
    this.stage.view.focus(MENU_VIEW.center, MENU_VIEW.h, true);
    this.buildTerrain();
    // 周界设防状态：只有当前所在岛屿的周界是实心；其余岛屿黑掉、撤防
    for (const island of ISLANDS) {
      this.stage.addIslandWalls(island.name, perimeterWalls(island), island.name !== "menu");
    }
    // 区域黑场遮罩：设置岛与存档岛初始彻底黑掉，菜单岛亮
    for (const island of ISLANDS) {
      const { minX, minY, maxX, maxY } = island.bounds;
      this.stage.addRegionOverlay(
        island.name,
        { x: minX, y: minY },
        maxX - minX + 1,
        maxY - minY + 1,
        island.name === "menu" ? 0 : 1,
      );
    }
    for (const row of VOLUME_ROWS) {
      this.stage.trackBox(row.boxId, { x: PLATE_XS[this.volumeIndex[row.key]], y: row.y });
    }

    this.root.className = "menu-ui";
    this.blackout.className = "menu-blackout";
    container.appendChild(this.root);
    this.menuLayer.className = "page-layer";
    this.settingsLayer.className = "page-layer hidden";
    this.loadLayer.className = "page-layer hidden";
    this.root.append(this.menuLayer, this.settingsLayer, this.loadLayer, this.blackout);

    this.buildMenuArea();
    this.buildSettingsArea();
    this.buildLoadArea();
    this.showMainScreen();

    const { signal } = this.abort;
    window.addEventListener("keydown", (event) => this.onKey(event), { signal });
    // DOM 逐帧跟随摄像机投影；转场时摄像机跟随角色
    this.stage.view.addFrameListener(this.layoutBound);
    this.stage.view.addFrameListener(this.trackBound);

    // 开发深链：#settings / #load 直达对应界面（初始化瞬移，画面尚未呈现）
    if (location.hash === "#settings") {
      this.stage.placeChars(SETTINGS_SPAWNS, [SIDEBAR_REGION, CONTENT_REGION]);
      this.stage.setIslandOpen("menu", true);
      this.stage.setIslandOpen("settings", false);
      this.stage.setRegionDim("menu", 1);
      this.stage.setRegionDim("settings", 0);
      this.stage.view.focus(SETTINGS_VIEW.center, SETTINGS_VIEW.h, true);
      this.showSettingsScreen("volume");
    } else if (location.hash === "#load") {
      this.stage.placeChars(LOAD_SPAWNS, [LOAD_REGION, LOAD_REGION]);
      this.stage.setIslandOpen("menu", true);
      this.stage.setIslandOpen("load", false);
      this.stage.setRegionDim("menu", 1);
      this.stage.setRegionDim("load", 0);
      this.stage.view.focus(LOAD_VIEW.center, LOAD_VIEW.h, true);
      this.showLoadScreen();
    }
    // 深链时黑场遮罩立即就位，不做渐入
    if (location.hash) this.stage.snapOverlays();
  }

  dispose(): void {
    this.abort.abort();
    this.stage.view.removeFrameListener(this.layoutBound);
    this.stage.view.removeFrameListener(this.trackBound);
    for (const id of this.timeouts) window.clearTimeout(id);
    this.stage.dispose();
    this.root.remove();
  }

  private later(fn: () => void, ms: number): void {
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      fn();
    }, ms);
    this.timeouts.add(id);
  }

  /** 两个前置条件都完成后再执行（淡出完成 + 角色让位完成）。 */
  private afterAll(count: number, then: () => void): () => void {
    let done = 0;
    return () => {
      if (++done === count) then();
    };
  }

  private inputLocked(): boolean {
    return this.transitioning || this.pageBusy || this.stage.isBusy();
  }

  // ---------- 场景搭建 ----------

  /** 岛屿地形：每座岛独立的地板与围墙（渲染器不画地形）。 */
  private buildTerrain(): void {
    const scene = this.stage.scene;
    for (const island of ISLANDS) {
      const { minX, minY, maxX, maxY } = island.bounds;
      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: FLOOR_COLOR }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(minX + w / 2 - 0.5, 0, minY + h / 2 - 0.5);
      scene.add(floor);
    }
    const wallGeo = new THREE.PlaneGeometry(1, 1);
    const wallMat = new THREE.MeshBasicMaterial({ color: WALL_COLOR });
    for (const cell of [...ISLANDS.flatMap(perimeterWalls), ...DIVIDER_WALLS]) {
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.rotation.x = -Math.PI / 2;
      wall.position.set(cell.x, 0.01, cell.y);
      scene.add(wall);
    }
  }

  private buildMenuArea(): void {
    this.menuBlocks = OPTION_ROWS.map((y) => {
      const block = makeBlock(2.6, 0.66);
      block.group.position.set(4, 0, y);
      this.stage.scene.add(block.group);
      return block;
    });

    const title = document.createElement("div");
    title.className = "menu-title";
    title.textContent = "PARALLEL";
    const subtitle = document.createElement("span");
    subtitle.className = "menu-subtitle";
    subtitle.textContent = "同 行";
    title.appendChild(subtitle);
    this.menuLayer.appendChild(title);

    const progress = loadProgress();
    const { signal } = this.abort;
    this.optionButtons = OPTIONS.map((option, i) => {
      const button = document.createElement("button");
      button.className = "menu-option";
      button.textContent = option.label;
      button.disabled = !!option.needsSave && !progress;
      button.addEventListener(
        "mouseenter",
        () => {
          if (button.disabled || this.inputLocked() || this.screen !== "main") return;
          this.kbIndex = null; // 鼠标接管
          this.hover(i);
        },
        { signal },
      );
      button.addEventListener(
        "mouseleave",
        () => {
          // 没有使用键盘时，鼠标移走相当于没有任何悬停
          if (this.kbIndex === null && this.screen === "main") this.hover(null);
        },
        { signal },
      );
      button.addEventListener("click", () => this.activate(option, i), { signal });
      this.menuLayer.appendChild(button);
      this.projected.push({ el: button, cell: OPTION_CELLS[i], w: 0, align: "center" });
      return button;
    });

    const hint = document.createElement("div");
    hint.className = "menu-hint";
    hint.textContent = "鼠标选择 · ↑↓ 移动 Space 确认 · 关卡内 WASD 移动 Esc 返回";
    this.menuLayer.appendChild(hint);
  }

  private buildSettingsArea(): void {
    // 侧栏块（音量/画面/进度/返回），与内容区之间是实墙，不连通
    this.sidebarBlocks = [];
    const sidebarEntries = [
      ...SIDEBAR_ITEMS,
      { page: "back" as const, label: "返回", y: SIDEBAR_BACK_Y },
    ];
    for (const entry of sidebarEntries) {
      const block = makeBlock(2.6, 0.66);
      block.group.position.set(SIDEBAR_X, 0, entry.y);
      this.stage.scene.add(block.group);
      this.sidebarBlocks.push({ mats: block, page: entry.page });

      this.catcher({ x: SIDEBAR_X, y: entry.y }, 3, {
        hover: () => {
          if (this.screen !== "settings" || this.inputLocked()) return;
          this.kbIndex = null;
          this.hoverSidebar(entry.page);
        },
        click: () => {
          if (this.screen === "settings") this.clickSidebar(entry.page);
        },
      });
      const label = this.label(
        entry.label,
        { x: SIDEBAR_X, y: entry.y },
        "center",
        this.settingsLayer,
      );
      label.classList.add("menu-option");
    }

    // 音量页：标签 + 踏板 + 点击区（箱子由角色推动）
    const volumeDom = this.pageDiv("volume");
    const volumeObjects: THREE.Object3D[] = [];
    const volumeKb: KbItem[] = [];
    for (const row of VOLUME_ROWS) {
      this.label(row.label, { x: 30, y: row.y }, "right", volumeDom);
      const plateMats: PlateMats[] = [];
      this.volumePlates[row.key] = plateMats;
      PLATE_XS.forEach((x, i) => {
        const plate = makePlate();
        if (i === this.volumeIndex[row.key]) plate.padMat.color.copy(ACCENT);
        plate.group.position.set(x, 0, row.y);
        this.stage.scene.add(plate.group);
        volumeObjects.push(plate.group);
        plateMats.push(plate);
        this.catcher(
          { x, y: row.y },
          1.1,
          {
            hover: () => {
              if (this.screen !== "settings" || this.inputLocked()) return;
              this.kbIndex = null;
              this.stage.walkAround({ x, y: row.y });
            },
            click: () => {
              if (this.screen === "settings") this.clickVolumePlate(row.key, i);
            },
          },
          volumeDom,
        );
      });
      volumeKb.push({
        hover: () => this.stage.walkAround({ x: PLATE_XS[this.volumeIndex[row.key]], y: row.y }),
        click: () => {},
        left: () => this.clickVolumePlate(row.key, this.volumeIndex[row.key] - 1),
        right: () => this.clickVolumePlate(row.key, this.volumeIndex[row.key] + 1),
      });
    }
    this.pageKb.volume = volumeKb;
    this.pageObjects.volume = volumeObjects;

    // 画面页：全屏开关（滑轨 + 旋钮）
    const displayDom = this.pageDiv("display");
    this.label("全屏", { x: 30, y: SWITCH_CELL.y }, "right", displayDom);
    const switchMats = makeSwitch(this.settings.fullscreen);
    switchMats.group.position.set(SWITCH_CELL.x, 0, SWITCH_CELL.y);
    this.stage.scene.add(switchMats.group);
    this.switchMats = switchMats;
    this.pageObjects.display = [switchMats.group];
    const toggleFullscreen = () =>
      this.stage.interact(SWITCH_CELL, () => void this.applyFullscreen());
    this.catcher(
      SWITCH_CELL,
      2.1,
      {
        hover: () => {
          if (this.screen !== "settings" || this.inputLocked()) return;
          this.kbIndex = null;
          this.stage.walkAround(SWITCH_CELL);
        },
        click: () => {
          if (this.screen === "settings") toggleFullscreen();
        },
      },
      displayDom,
    );
    this.pageKb.display = [
      {
        hover: () => this.stage.walkAround(SWITCH_CELL),
        click: toggleFullscreen,
        left: toggleFullscreen,
        right: toggleFullscreen,
      },
    ];

    // 进度页：存档信息 + 重置块
    const progressDom = this.pageDiv("progress");
    this.progressInfo = this.label("", { x: 33, y: 3 }, "center", progressDom);
    this.progressInfo.classList.add("setting-note");
    const resetBlock = makeBlock(2.6, 0.66);
    resetBlock.group.position.set(RESET_CELL.x, 0, RESET_CELL.y);
    this.stage.scene.add(resetBlock.group);
    this.pageObjects.progress = [resetBlock.group];
    const resetLabel = this.label("重置进度", RESET_CELL, "center", progressDom);
    resetLabel.classList.add("menu-option");
    const doReset = () =>
      this.stage.interact(RESET_CELL, () => {
        clearProgress();
        this.refreshProgressInfo();
        this.stage.flash(resetBlock.bgMat);
      });
    this.catcher(
      RESET_CELL,
      3,
      {
        hover: () => {
          if (this.screen !== "settings" || this.inputLocked()) return;
          this.kbIndex = null;
          this.stage.walkAround(RESET_CELL);
        },
        click: () => {
          if (this.screen === "settings") doReset();
        },
      },
      progressDom,
    );
    this.pageKb.progress = [{ hover: () => this.stage.walkAround(RESET_CELL), click: doReset }];
    this.refreshProgressInfo();

    // 初始只显示音量页：其余页面元素隐藏且透明
    for (const page of ["display", "progress"] as const) {
      this.stage.setFadeNow(this.pageObjects[page] ?? [], 0);
    }
  }

  private buildLoadArea(): void {
    const title = this.label("读取进度", { x: 4, y: 23 }, "center", this.loadLayer);
    title.classList.add("load-title");
    const slotBlock = makeBlock(2.6, 0.66);
    slotBlock.group.position.set(SLOT_CELL.x, 0, SLOT_CELL.y);
    this.stage.scene.add(slotBlock.group);
    const backBlock = makeBlock(2.6, 0.66);
    backBlock.group.position.set(LOAD_BACK_CELL.x, 0, LOAD_BACK_CELL.y);
    this.stage.scene.add(backBlock.group);

    this.slotInfo = this.label("", SLOT_CELL, "center", this.loadLayer);
    this.slotInfo.classList.add("menu-option");
    const backLabel = this.label("返回", LOAD_BACK_CELL, "center", this.loadLayer);
    backLabel.classList.add("menu-option");

    this.catcher(SLOT_CELL, 3, {
      hover: () => {
        if (this.screen !== "load" || this.inputLocked()) return;
        this.kbIndex = null;
        this.stage.walkAround(SLOT_CELL);
      },
      click: () => this.clickLoadSlot(),
    });
    this.catcher(LOAD_BACK_CELL, 3, {
      hover: () => {
        if (this.screen !== "load" || this.inputLocked()) return;
        this.kbIndex = null;
        this.stage.walkAround(LOAD_BACK_CELL);
      },
      click: () => this.clickLoadBack(),
    });
    this.loadBlocks = { slot: slotBlock, back: backBlock };
  }

  // ---------- 界面切换（岛屿间转场） ----------

  private islandOf(screen: Screen): string {
    if (screen === "settings") return "settings";
    if (screen === "load") return "load";
    return "menu";
  }

  private layerOf(screen: Screen): HTMLElement | null {
    if (screen === "main") return this.menuLayer;
    if (screen === "settings") return this.settingsLayer;
    if (screen === "load") return this.loadLayer;
    return null;
  }

  /**
   * 岛屿间转场：旧岛彻底黑掉、周界撤防（角色保持常亮）→ 角色穿过虚空
   * 直接走到新岛范围内的目标位置（永不瞬移）→ 摄像机始终缓慢跟随、
   * 框住角色 → 角色位置合适后新岛在他们周围亮起、周界恢复设防。
   */
  private travel(plan: TravelPlan): void {
    const fromScreen = this.screen;
    this.screen = "transition";
    this.transitioning = true;
    this.tracking = true;
    this.hover(null);
    // 镜头放慢、脚步加快：镜头始终缓慢运动，走位不拖沓
    const view = this.stage.view;
    view.focusSpeed = 2.4;
    view.maxPanSpeed = 10;
    view.maxZoomSpeed = 8;
    this.stage.setSpeedScale(TRAVEL_SPEED_SCALE);
    this.layerOf(fromScreen)?.classList.add("hidden");
    this.stage.setRegionDim(plan.leaveIsland, 1);
    this.stage.setIslandOpen(plan.leaveIsland, true);
    this.stage.watchAllEnter(plan.enterBounds, () => this.stage.setRegionDim(plan.enterIsland, 0));
    this.stage.walkToTargets(plan.spawns, plan.regions);
    this.stage.whenIdle(() => {
      this.tracking = false;
      this.stage.setSpeedScale(1);
      view.focusSpeed = 3.5;
      view.maxPanSpeed = 18;
      view.maxZoomSpeed = 14;
      this.stage.setIslandOpen(plan.enterIsland, false);
      this.stage.setRegionDim(plan.enterIsland, 0);
      view.focus(plan.view.center, plan.view.h);
      plan.onArrive();
      this.transitioning = false;
    });
  }

  /** 转场中摄像机跟随两个角色：全部框住、留边距、不偏台。 */
  private trackCamera(): void {
    if (!this.tracking) return;
    const pts = this.stage.renderedPositions();
    if (pts.length === 0) return;
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const aspect = this.container.clientWidth / Math.max(this.container.clientHeight, 1);
    const h = Math.min(
      Math.max(Math.max((maxY - minY) / 2, (maxX - minX) / 2 / aspect) + 2.6, 4.5),
      12,
    );
    this.stage.view.focus({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, h);
  }

  private toSettings(): void {
    this.travel({
      spawns: SETTINGS_SPAWNS,
      regions: [SIDEBAR_REGION, CONTENT_REGION],
      view: SETTINGS_VIEW,
      leaveIsland: this.islandOf(this.screen),
      enterIsland: "settings",
      enterBounds: SETTINGS_ISLAND.bounds,
      onArrive: () => this.showSettingsScreen(this.settingsPage),
    });
  }

  private toMenu(): void {
    this.travel({
      spawns: MENU_SPAWNS,
      regions: [MENU_REGION, MENU_REGION],
      view: MENU_VIEW,
      leaveIsland: this.islandOf(this.screen),
      enterIsland: "menu",
      enterBounds: MENU_ISLAND.bounds,
      onArrive: () => this.showMainScreen(),
    });
  }

  private toLoad(): void {
    this.travel({
      spawns: LOAD_SPAWNS,
      regions: [LOAD_REGION, LOAD_REGION],
      view: LOAD_VIEW,
      leaveIsland: this.islandOf(this.screen),
      enterIsland: "load",
      enterBounds: LOAD_ISLAND.bounds,
      onArrive: () => this.showLoadScreen(),
    });
  }

  private showMainScreen(): void {
    this.screen = "main";
    this.menuLayer.classList.remove("hidden");
    this.settingsLayer.classList.add("hidden");
    this.loadLayer.classList.add("hidden");
    this.hoverIndex = null;
    this.kbIndex = null;
    this.kbItems = OPTIONS.map((option, i) => ({
      hover: () => this.hover(i),
      click: () => this.activate(option, i),
      el: this.optionButtons[i],
    }));
    this.layoutAll();
  }

  private showSettingsScreen(page: SettingsPage): void {
    this.screen = "settings";
    this.menuLayer.classList.add("hidden");
    this.settingsLayer.classList.remove("hidden");
    this.loadLayer.classList.add("hidden");
    this.kbIndex = null;
    this.rememberedIndex = null;
    this.applyPage(page, true);
    this.layoutAll();
  }

  private showLoadScreen(): void {
    this.screen = "load";
    this.menuLayer.classList.add("hidden");
    this.settingsLayer.classList.add("hidden");
    this.loadLayer.classList.remove("hidden");
    this.kbIndex = null;
    const progress = loadProgress();
    if (this.slotInfo) {
      this.slotInfo.textContent = progress
        ? `关卡 ${progress.current.split("/").pop()} · ${new Date(progress.updatedAt).toLocaleString()}`
        : "暂无存档";
    }
    this.kbItems = [
      {
        hover: () => this.stage.walkAround(SLOT_CELL),
        click: () => this.clickLoadSlot(),
      },
      {
        hover: () => this.stage.walkAround(LOAD_BACK_CELL),
        click: () => this.clickLoadBack(),
      },
    ];
    this.layoutAll();
  }

  /** 悬停：角色走到两侧，不挤。 */
  private hover(index: number | null): void {
    if (this.hoverIndex === index) return;
    this.hoverIndex = index;
    this.optionButtons.forEach((button, i) =>
      button.classList.toggle("kb-focus", i === index),
    );
    this.menuBlocks.forEach((block, i) =>
      block.borderMat.color.copy(i === index ? ACCENT : BLOCK_BORDER),
    );
    if (index !== null) {
      this.rememberedIndex = index;
      this.lastHoverTime = performance.now();
      const option = OPTIONS[index];
      if (!option.needsSave || loadProgress()) this.stage.walkAround(OPTION_CELLS[index]);
    }
  }

  /** 点击选项：角色到位后往中间挤一下（未到位时目标处有指示器）→ 块闪一下 → 生效。 */
  private activate(option: MenuOption, index: number): void {
    if (this.inputLocked() || this.screen !== "main") return;
    if (option.needsSave && !loadProgress()) return;
    this.transitioning = true;
    this.hover(null);
    this.stage.interact(OPTION_CELLS[index], () => {
      this.stage.flash(this.menuBlocks[index].bgMat);
      switch (option.action) {
        case "settings":
          this.later(() => this.toSettings(), 150);
          break;
        case "load":
          this.later(() => this.toLoad(), 150);
          break;
        case "new":
          this.later(
            () =>
              this.fadeToBlack(() => {
                clearProgress();
                this.callbacks.onStartLevel(FIRST_LEVEL);
              }),
            150,
          );
          break;
        case "continue":
          this.later(
            () =>
              this.fadeToBlack(() => {
                const p = loadProgress();
                if (p) this.callbacks.onStartLevel(p.current);
              }),
            150,
          );
          break;
        case "exit":
          this.later(() => {
            window.close();
            this.toast("如果窗口未关闭，请直接关闭游戏窗口");
            this.transitioning = false;
          }, 400);
          break;
      }
    });
  }

  private fadeToBlack(then: () => void): void {
    this.blackout.classList.add("on");
    this.later(then, 500);
  }

  // ---------- 设置 ----------

  /** 各页面的实心机关格（内容变化时角色需要让位的格子）。 */
  private pageSolidCells(page: SettingsPage): Vec2[] {
    if (page === "display") return [SWITCH_CELL];
    if (page === "progress") return RESET_BLOCK_CELLS;
    return VOLUME_ROWS.map((row) => this.stage.boxCell(row.boxId));
  }

  /** 页面的淡入淡出目标：音量页包含指示箱子。 */
  private pageFadeTargets(page: SettingsPage): { objects: THREE.Object3D[]; entityIds: string[] } {
    return {
      objects: this.pageObjects[page] ?? [],
      entityIds: page === "volume" ? VOLUME_ROWS.map((row) => row.boxId) : [],
    };
  }

  /** 应用页面障碍（实心机关 + 箱子是否为障碍）。 */
  private applyPageObstacles(page: SettingsPage): void {
    this.stage.setPageWalls(
      page === "display" ? [SWITCH_CELL] : page === "progress" ? RESET_BLOCK_CELLS : [],
    );
    this.stage.setBoxesActive(page === "volume");
  }

  /** 立即切到某页（转场到达/初始化用，岛屿刚亮起，不做内容动画）。 */
  private applyPage(page: SettingsPage, instant: boolean): void {
    this.settingsPage = page;
    this.applyPageObstacles(page);
    for (const p of ["volume", "display", "progress"] as const) {
      const visible = p === page;
      this.pageRoots[p]?.classList.toggle("hidden", !visible);
      if (instant) {
        this.stage.setFadeNow(this.pageObjects[p] ?? [], visible ? 1 : 0);
        for (const row of VOLUME_ROWS) {
          this.stage.view.setEntityVisible(row.boxId, page === "volume");
        }
      }
    }
    this.updateSidebarHighlight();
    this.refreshKb();
  }

  /**
   * 页内内容变化（不涉及地形，不黑场）：旧元素淡出 → 站位冲突的角色
   * 移动到安全位置让位 → 应用新障碍 → 新元素淡入。
   */
  private changeSettingsPage(page: SettingsPage): void {
    if (page === this.settingsPage || this.pageBusy) return;
    this.pageBusy = true;
    const oldPage = this.settingsPage;
    this.settingsPage = page;
    this.updateSidebarHighlight();
    this.pageRoots[oldPage]?.classList.add("hidden");
    // 淡出与让位同时开始，都完成后新元素淡入
    const ready = this.afterAll(2, () => {
      this.applyPageObstacles(page);
      this.pageRoots[page]?.classList.remove("hidden");
      this.refreshKb();
      this.stage.fade(this.pageFadeTargets(page), 1, () => {
        this.pageBusy = false;
      });
    });
    this.stage.fade(this.pageFadeTargets(oldPage), 0, ready);
    this.stage.evacuate(new Set(this.pageSolidCells(page).map(cellKey)));
    this.stage.whenIdle(ready);
  }

  private updateSidebarHighlight(): void {
    for (const entry of this.sidebarBlocks) {
      entry.mats.borderMat.color.copy(entry.page === this.settingsPage ? ACCENT : BLOCK_BORDER);
    }
  }

  private refreshKb(): void {
    this.kbIndex = null;
    this.kbItems = [
      ...SIDEBAR_ITEMS.map((item) => ({
        hover: () => this.hoverSidebar(item.page),
        click: () => this.clickSidebar(item.page),
      })),
      {
        hover: () => this.hoverSidebar("back"),
        click: () => this.clickSidebar("back"),
      },
      ...(this.pageKb[this.settingsPage] ?? []),
    ];
  }

  private hoverSidebar(page: SettingsPage | "back"): void {
    const y =
      page === "back" ? SIDEBAR_BACK_Y : (SIDEBAR_ITEMS.find((i) => i.page === page)?.y ?? 2);
    for (const entry of this.sidebarBlocks) {
      entry.mats.borderMat.color.copy(
        entry.page === page || entry.page === this.settingsPage ? ACCENT : BLOCK_BORDER,
      );
    }
    this.stage.walkAround({ x: SIDEBAR_X, y });
  }

  private clickSidebar(page: SettingsPage | "back"): void {
    if (this.inputLocked()) return;
    const y =
      page === "back" ? SIDEBAR_BACK_Y : (SIDEBAR_ITEMS.find((i) => i.page === page)?.y ?? 2);
    const cell = { x: SIDEBAR_X, y };
    const entry = this.sidebarBlocks.find((e) => e.page === page);
    // 页面切换/返回在角色挤压侧栏块之后生效
    this.stage.interact(cell, () => {
      if (entry) this.stage.flash(entry.mats.bgMat);
      if (page === "back") {
        this.toMenu();
      } else if (page !== this.settingsPage) {
        this.changeSettingsPage(page);
      }
    });
  }

  /** 点击踏板：指示器标记目标档位，角色走过去把箱子推到位后设置才生效。 */
  private clickVolumePlate(key: keyof Settings["volumes"], index: number): void {
    if (this.inputLocked()) return;
    if (index < 0 || index >= PLATE_XS.length) return;
    const current = this.volumeIndex[key];
    if (index === current) return;
    const row = VOLUME_ROWS.find((r) => r.key === key)!;
    const dir = index > current ? 1 : -1;
    const boxCell = this.stage.boxCell(row.boxId);
    // 推箱侧（箱子的来向一侧）
    const pushSide = { x: boxCell.x - dir, y: row.y };
    const found = this.stage.pathForNearest(pushSide);
    if (!found) return;
    const steps: { char: Vec2; box: Vec2 }[] = [];
    for (let k = 1; k <= Math.abs(index - current); k++) {
      steps.push({
        char: { x: PLATE_XS[current] + (k - 1) * dir, y: row.y },
        box: { x: PLATE_XS[current] + k * dir, y: row.y },
      });
    }
    const plate = this.volumePlates[key]![index];
    this.stage.showIndicator({ x: PLATE_XS[index], y: row.y });
    this.stage.startPush(found.index, row.boxId, found.path, steps, () => {
      // 推到位后设置才生效
      this.stage.hideIndicator();
      this.volumeIndex[key] = index;
      this.settings.volumes[key] = index * 20;
      saveSettings(this.settings);
      // 圆垫指示当前档位
      this.volumePlates[key]!.forEach((p, i) =>
        p.padMat.color.copy(i === index ? ACCENT : PLATE_PAD),
      );
      this.stage.flash(plate.padMat);
    });
  }

  private refreshProgressInfo(): void {
    const progress = loadProgress();
    if (this.progressInfo) {
      this.progressInfo.textContent = progress
        ? `当前关卡 ${progress.current.split("/").pop()} · ${new Date(progress.updatedAt).toLocaleString()}`
        : "暂无存档";
    }
  }

  /** 全屏在角色挤压开关后生效，旋钮滑向对应一侧。 */
  private async applyFullscreen(): Promise<void> {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
    this.settings.fullscreen = !!document.fullscreenElement;
    saveSettings(this.settings);
    if (this.switchMats) {
      this.stage.slideX(this.switchMats.knob, this.settings.fullscreen ? 0.55 : -0.55);
      this.switchMats.knobMat.color.copy(this.settings.fullscreen ? ACCENT : KNOB_OFF);
      this.stage.flash(this.switchMats.bgMat);
    }
  }

  // ---------- 存档选择 ----------

  private clickLoadSlot(): void {
    if (this.inputLocked() || this.screen !== "load") return;
    const progress = loadProgress();
    if (!progress) return;
    this.transitioning = true;
    this.stage.interact(SLOT_CELL, () => {
      if (this.loadBlocks) this.stage.flash(this.loadBlocks.slot.bgMat);
      this.later(
        () => this.fadeToBlack(() => this.callbacks.onStartLevel(progress.current)),
        150,
      );
    });
  }

  private clickLoadBack(): void {
    if (this.inputLocked() || this.screen !== "load") return;
    this.stage.interact(LOAD_BACK_CELL, () => {
      if (this.loadBlocks) this.stage.flash(this.loadBlocks.back.bgMat);
      this.toMenu();
    });
  }

  // ---------- 键盘 ----------

  private onKey(event: KeyboardEvent): void {
    if (this.transitioning) return;
    if (this.screen === "load" && event.key === "Escape") {
      this.clickLoadBack();
      return;
    }
    if (this.screen === "settings" && event.key === "Escape") {
      this.clickSidebar("back");
      return;
    }
    const key = event.key.toLowerCase();
    const items = this.kbItems;
    if (items.length === 0) return;

    const delta =
      key === "arrowup" || key === "w" ? -1 : key === "arrowdown" || key === "s" ? 1 : 0;
    if (delta !== 0) {
      event.preventDefault();
      if (this.screen === "main") {
        // 一段时间无操作后，记住的悬停位置重置为初始位置
        if (performance.now() - this.lastHoverTime > KEYBOARD_RESET_MS) {
          this.rememberedIndex = null;
        }
      }
      if (this.kbIndex === null) {
        // 第一次按键：定位到记住的位置，不算移动
        this.kbIndex = this.screen === "main" ? (this.rememberedIndex ?? 0) : 0;
      } else {
        this.kbIndex = (this.kbIndex + delta + items.length) % items.length;
      }
      items.forEach((item, i) => item.el?.classList.toggle("kb-focus", i === this.kbIndex));
      items[this.kbIndex].hover();
      return;
    }
    if (this.kbIndex === null) return;
    const item = items[this.kbIndex];
    if (key === "arrowleft" || key === "a") {
      event.preventDefault();
      item.left?.();
    } else if (key === "arrowright" || key === "d") {
      event.preventDefault();
      item.right?.();
    } else if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      item.click();
    }
  }

  // ---------- DOM 工具 ----------

  private pageDiv(page: SettingsPage): HTMLElement {
    const div = document.createElement("div");
    div.className = "page-layer hidden";
    this.settingsLayer.appendChild(div);
    this.pageRoots[page] = div;
    return div;
  }

  private label(
    text: string,
    cell: Vec2,
    align: "center" | "right",
    parent: HTMLElement,
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = "scene-label";
    el.textContent = text;
    parent.appendChild(el);
    this.projected.push({ el, cell, w: 0, align });
    return el;
  }

  private catcher(
    cell: Vec2,
    w: number,
    handlers: { hover: () => void; click: () => void },
    parent: HTMLElement = this.settingsLayer,
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.className = "cell-catcher";
    const { signal } = this.abort;
    button.addEventListener(
      "mouseenter",
      () => {
        if (!this.transitioning && !this.pageBusy) handlers.hover();
      },
      { signal },
    );
    button.addEventListener(
      "click",
      () => {
        if (!this.transitioning && !this.pageBusy) handlers.click();
      },
      { signal },
    );
    parent.appendChild(button);
    this.projected.push({ el: button, cell, w, align: "center" });
    return button;
  }

  private layoutAll(): void {
    const a = this.stage.cellToScreen({ x: 0, y: 0 });
    const b = this.stage.cellToScreen({ x: 1, y: 0 });
    this.cellPx = b.x - a.x;
    for (const p of this.projected) {
      const screen = this.stage.cellToScreen(p.cell);
      p.el.style.left = `${screen.x}px`;
      p.el.style.top = `${screen.y}px`;
      if (p.w > 0) p.el.style.width = `${p.w * this.cellPx}px`;
      p.el.style.transform =
        p.align === "right" ? "translate(-105%, -50%)" : "translate(-50%, -50%)";
    }
  }

  private toast(text: string): void {
    const toast = document.createElement("div");
    toast.className = "menu-toast";
    toast.textContent = text;
    this.root.appendChild(toast);
    this.later(() => {
      toast.style.opacity = "0";
      this.later(() => toast.remove(), 700);
    }, 2500);
  }
}
