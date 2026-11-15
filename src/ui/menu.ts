import * as THREE from "three";
import { Direction } from "../core/direction";
import type { Vec2 } from "../core/direction";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import { LevelRenderer, roundedRectGeometry } from "../renderer/scene";
import {
  FIRST_LEVEL,
  KEY_ACTION_LABELS,
  clearProgress,
  keyName,
  loadProgress,
  loadSettings,
  saveSettings,
} from "./store";
import type { KeyAction, Settings } from "./store";
import { Blackout, MENU_VIEW_H } from "./transition";
import type { Handoff } from "./transition";
import "./menu.css";

/**
 * 主菜单、设置与存档选择（见 docs/vision.md）：三张完全不同的岛屿地图，
 * 岛屿之间没有相对位置关系——它们重叠放置在同一区域，同一时刻只存在
 * 一座。转场时黑场淡入、旧岛彻底黑掉（角色在遮罩之上保持常亮，是跨
 * 场景的唯一线索），黑场中旧岛隐去、新岛几乎在原地生成，角色在黑场里
 * 走一两步就到新站位（全程留在画面内，永不瞬移、不凭空消失或出现）；
 * 全员到位后黑场淡出、新岛亮起出现、实心格恢复设防。镜头始终缓慢运动，
 * 但三座岛同址，几乎不用动。设置页内的内容变化不涉及地形，不黑场：
 * 旧元素淡出 → 站位冲突的角色移动到安全位置让位 → 新元素淡入。一切
 * 操作在角色交互完成后生效；角色还没到位时，目标位置显示临时指示器。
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

const WORLD_W = 20;
const WORLD_H = 11;

// 三座岛屿之间没有相对位置关系：它们重叠放置在同一区域，同一时刻只存在一座。
// 转场时旧岛在黑场中隐去、新岛几乎在原地生成，角色在黑场里走一两步就到新
// 站位、全程留在画面内。岛屿周界都是完整的墙：只有活跃岛屿的墙（周界 + 岛上
// 实心块）设防，转场黑场中撤防，角色直接穿过
const MENU_ISLAND: Island = {
  name: "menu",
  bounds: { minX: 5, minY: 0, maxX: 15, maxY: 10 },
};
// 设置岛：侧栏走廊 x5–9（宽 5）与内容区 x11–18 之间是实墙（x=10，不连通）；
// 侧栏块只占 x6–8 居中，x5/x9 两列留作纵向走廊（否则块行把侧栏切成互不相通的小格）
const SETTINGS_ISLAND: Island = {
  name: "settings",
  bounds: { minX: 4, minY: 0, maxX: 19, maxY: 10 },
};
const LOAD_ISLAND: Island = {
  name: "load",
  bounds: { minX: 5, minY: 0, maxX: 15, maxY: 10 },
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

// 设置岛的侧栏/内容隔墙（随设置岛一起设防/撤防）
const DIVIDER_WALLS: Vec2[] = Array.from({ length: 9 }, (_, i) => ({ x: 10, y: 1 + i }));

// 世界边界（不可见，仅限制寻路范围）
const BOUNDARY_WALLS: Vec2[] = [];
for (let x = -1; x <= WORLD_W; x++) {
  BOUNDARY_WALLS.push({ x, y: -1 }, { x, y: WORLD_H });
}
for (let y = -1; y <= WORLD_H; y++) {
  BOUNDARY_WALLS.push({ x: -1, y }, { x: WORLD_W, y });
}

// ---------- 各岛内容布局 ----------

// 主菜单岛（11×11 带框正方形）：选项块占岛内侧 x3–7（世界 x8–12），
// 中心 (10, y)，五行 y3–7
const OPTION_ROWS = [3, 4, 5, 6, 7];
const OPTION_CELLS: Vec2[] = OPTION_ROWS.map((y) => ({ x: 10, y }));
/** 主菜单/存档按钮块宽 4.6（五格），两侧站位隔三格 */
const MENU_BLOCK_W = 4.6;

// 设置岛：侧栏按钮居中于宽 5 的走廊（x5–9），按钮之间没有间隔（y3–7）
const SIDEBAR_X = 7;
const SIDEBAR_ITEMS = [
  { page: "volume" as const, label: "音量", y: 3 },
  { page: "display" as const, label: "画面", y: 4 },
  { page: "keys" as const, label: "键位", y: 5 },
  { page: "progress" as const, label: "进度", y: 6 },
];
const SIDEBAR_BACK_Y = 7;
// 内容区：设置项文字左对齐于同一列，控件右对齐于同一列（右缘 x17；
// x18 整列留作推箱通道——箱子在右缘时角色要站到它右侧才能往左推）
const CONTENT_LABEL_X = 11.4;
const VOLUME_ROWS = [
  { key: "music" as const, label: "音乐", y: 2, boxId: "vol-music" },
  { key: "sfx" as const, label: "音效", y: 5, boxId: "vol-sfx" },
  { key: "ui" as const, label: "界面", y: 8, boxId: "vol-ui" },
];
const PLATE_XS = [12, 13, 14, 15, 16, 17]; // 0/20/40/60/80/100，右对齐
const SWITCH_CELL: Vec2 = { x: 17, y: 5 };
const RESET_CELL: Vec2 = { x: 16, y: 5 };
const RESET_BLOCK_CELLS: Vec2[] = [15, 16, 17].map((x) => ({ x, y: RESET_CELL.y }));

// 存档岛（与主菜单同为 11×11）：存档块与返回块
const SLOT_CELL: Vec2 = { x: 10, y: 4 };
const LOAD_BACK_CELL: Vec2 = { x: 10, y: 6 };

/**
 * 每座岛的实心格 = 周界 + 岛上实心块（设置岛含隔墙）。
 * 岛屿重叠放置，实心格必须随岛设防/撤防，否则会在别的岛上留下幻影墙。
 */
function islandSolidCells(island: Island): Vec2[] {
  const perimeter = perimeterWalls(island);
  switch (island.name) {
    case "menu":
      return [...perimeter, ...OPTION_ROWS.flatMap((y) => [8, 9, 10, 11, 12].map((x) => ({ x, y })))];
    case "settings":
      return [
        ...perimeter,
        ...DIVIDER_WALLS,
        ...[3, 4, 5, 6, 7].flatMap((y) => [6, 7, 8].map((x) => ({ x, y }))),
      ];
    default:
      return [
        ...perimeter,
        ...[SLOT_CELL.y, LOAD_BACK_CELL.y].flatMap((y) =>
          [8, 9, 10, 11, 12].map((x) => ({ x, y })),
        ),
      ];
  }
}

// 常驻障碍只有世界边界（岛屿实心格单独管理，可设防/撤防）
const BASE_WALLS: Vec2[] = BOUNDARY_WALLS;

// 闲置游走不踩的格子：踏板可行走（压力板不影响移动），但不在上面停留
const NO_WANDER: Vec2[] = VOLUME_ROWS.flatMap((row) =>
  PLATE_XS.map((x) => ({ x, y: row.y })),
);

// 摄像机聚焦区域（中心格子 + 视野半高）：三座岛同址，镜头几乎不动
// MENU_VIEW_H 同时是关卡退出时镜头对齐的角色大小（见 ui/transition.ts）
const MENU_VIEW = { center: { x: 10, y: 5 }, h: MENU_VIEW_H };
const SETTINGS_VIEW = { center: { x: 11.5, y: 5 }, h: 6.2 };
const LOAD_VIEW = { center: { x: 10, y: 5 }, h: 5.5 };

const MENU_SPAWNS: [Vec2, Vec2] = [
  { x: 7, y: 9 },
  { x: 13, y: 9 },
];
// 设置岛两区不连通：A 住侧栏区，B 住内容区
const SETTINGS_SPAWNS: [Vec2, Vec2] = [
  { x: 5, y: 9 },
  { x: 16, y: 9 },
];
const LOAD_SPAWNS: [Vec2, Vec2] = [
  { x: 7, y: 8 },
  { x: 13, y: 8 },
];

/** 转场站位范围：角色走到范围内最近的格子即可（不必精确到点） */
const MENU_TARGETS: [Region, Region] = [
  { minX: 6, minY: 8, maxX: 9, maxY: 9 },
  { minX: 11, minY: 8, maxX: 14, maxY: 9 },
];
const SETTINGS_TARGETS: [Region, Region] = [
  { minX: 5, minY: 8, maxX: 9, maxY: 9 },
  { minX: 11, minY: 9, maxX: 18, maxY: 9 },
];
const LOAD_TARGETS: [Region, Region] = [
  { minX: 6, minY: 8, maxX: 9, maxY: 9 },
  { minX: 11, minY: 8, maxX: 14, maxY: 9 },
];

/** 闲置游走的活动范围：随场景切换，角色不会游荡进虚空或其他区域 */
const MENU_REGION: Region = { minX: 6, minY: 1, maxX: 14, maxY: 9 };
const SIDEBAR_REGION: Region = { minX: 5, minY: 1, maxX: 9, maxY: 9 };
const CONTENT_REGION: Region = { minX: 11, minY: 1, maxX: 18, maxY: 9 };
const LOAD_REGION: Region = { minX: 6, minY: 1, maxX: 14, maxY: 9 };

const FLOOR_COLOR = 0x161a2e;
const WALL_COLOR = 0x2a3052;
const BLOCK_BORDER = new THREE.Color(0x2a3052);
const BLOCK_BG = new THREE.Color(0x161a2e);
const PLATE_BORDER = new THREE.Color(0x2a3052);
const PLATE_PAD = new THREE.Color(0x1e2542);
const ACCENT = new THREE.Color(0xffd166);
const FLASH_COLOR = new THREE.Color(0xe8ecff);
const KNOB_OFF = new THREE.Color(0x8b93b8);
/** 点亮（当前生效）状态的底色：基底色调一点强调色 */
const LIT_BG = BLOCK_BG.clone().lerp(ACCENT, 0.16);

/** 无操作多久后把记住的悬停位置重置为初始位置（毫秒） */
const KEYBOARD_RESET_MS = 8000;
/** 角色挤压后操作生效的延迟（毫秒） */
const EFFECT_DELAY = 400;
/** 转场时角色的脚步加快比例（走位不宜拖沓） */
const TRAVEL_SPEED_SCALE = 0.55;

type MenuAction = "new" | "continue" | "load" | "settings" | "exit";

interface MenuOption {
  label: string;
  action: MenuAction;
}

const OPTIONS: MenuOption[] = [
  { label: "新游戏", action: "new" },
  { label: "继续", action: "continue" },
  { label: "读取进度", action: "load" },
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

/** BFS 寻路到区域内最近的格子（不含起点，含终点）；已在区域内或不可达时返回空。 */
function findPathToRegion(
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

function directionTowards(from: Vec2, to: Vec2): Direction {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? Direction.East : Direction.West;
  return dy >= 0 ? Direction.South : Direction.North;
}

/** 把格子坐标钳制到区域内（转场落位：反投影可能落在墙外，钳到岛内才走得到）。 */
function clampToRegion(cell: Vec2, region: Region): Vec2 {
  return {
    x: Math.min(region.maxX, Math.max(region.minX, Math.round(cell.x))),
    y: Math.min(region.maxY, Math.max(region.minY, Math.round(cell.y))),
  };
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
  /** 各岛实心格（周界 + 岛上实心块）与撤防状态：只有当前活跃岛屿是实心障碍 */
  private readonly islandWalls = new Map<string, Set<string>>();
  private readonly openIslands = new Set<string>();
  /** 当前设置页的实心机关（开关/重置块），随页面切换 */
  private pageWalls = new Set<string>();
  /** 音量页的箱子当前是否为障碍（仅音量页有效） */
  private boxesActive = true;
  private noWander = new Set<string>();
  private readonly boxCells = new Map<string, Vec2>();
  private blackout: Blackout | null = null;
  private readonly flashes: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private readonly fades: Fade[] = [];
  private readonly slideTweens: { obj: THREE.Object3D; to: { x?: number; z?: number } }[] = [];
  private readonly pulses: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private indicator: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number } | null = null;
  private squeezing = false;
  /** 进行中的无缝衔接漂移（黑场中直线走向交接位置，无视几何障碍） */
  private drifting: { targets: Vec2[]; done: () => void } | null = null;
  private speedScale = 1;
  private readonly timeouts = new Set<number>();
  private readonly idleCallbacks: (() => void)[] = [];
  private pendingInteraction: { cell: Vec2; effect: () => void } | null = null;
  /** 排队的推箱请求（见 enqueuePush） */
  private readonly pushJobs: (() => void)[] = [];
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

  /** 登记某座岛的实心格；open = 撤防（黑掉/未出现的岛，角色可穿过）。 */
  addIslandWalls(name: string, cells: Vec2[], open: boolean): void {
    this.islandWalls.set(name, new Set(cells.map(cellKey)));
    if (open) this.openIslands.add(name);
  }

  /** 切换某座岛的设防状态（转场黑场中撤防旧岛，到达后设防新岛）。 */
  setIslandOpen(name: string, open: boolean): void {
    if (open) this.openIslands.add(name);
    else this.openIslands.delete(name);
  }

  /** 添加覆盖整个世界的黑场遮罩（与关卡共用 ui/transition.ts 的同一套黑场）。 */
  addBlackout(w: number, h: number): void {
    this.blackout = new Blackout(this.view.scene, w, h);
  }

  /** 立即把黑场置为彻底黑（从黑场中抵达的入场起点）。 */
  blackoutNow(): void {
    this.blackout?.now();
  }

  /** 黑场淡入（1 = 彻底黑掉）/淡出（0 = 亮起）；淡到位后回调一次。 */
  setBlackout(target: 0 | 1, onSettled?: () => void): void {
    this.blackout?.set(target, onSettled);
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

  /** 各角色当前的屏幕像素位置（经补间后的实际画面位置，转场交接用）。 */
  charScreens(): { x: number; y: number }[] {
    return this.characters.map((char) =>
      this.view.cellToScreen(this.view.entityPosition(char.id) ?? char.pos),
    );
  }

  /**
   * 无缝衔接：黑场中只有角色可见（几何障碍不可见），角色沿直线漂移
   * 到目标格（可为分数坐标），无视墙体与寻路；到位后回调一次。
   */
  driftCharsTo(targets: Vec2[], done: () => void): void {
    const now = performance.now();
    const free: Region = { minX: 0, minY: 0, maxX: WORLD_W - 1, maxY: WORLD_H - 1 };
    this.pendingInteraction = null;
    this.characters.forEach((char, i) => {
      char.path = [];
      char.pushSteps = [];
      char.pushBoxId = null;
      char.idleSince = now;
      char.region = free;
      if (targets[i]) this.view.moveEntity(char.id, targets[i]);
    });
    this.drifting = { targets, done };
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

  /** 清空排队的推箱请求（离开音量页/转场时，箱子与角色位置已失去意义）。 */
  clearPushes(): void {
    this.pushJobs.length = 0;
  }

  /** 立即放置角色（仅初始化/深链/转场全员离屏后使用，均不可见，不构成可见瞬移）。 */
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

    // 转场走位/让位完成检测（漂移衔接期间不算「停下」）
    if (
      this.idleCallbacks.length > 0 &&
      !this.drifting &&
      this.characters.every((c) => c.path.length === 0 && c.pushSteps.length === 0)
    ) {
      const callbacks = this.idleCallbacks.splice(0);
      for (const callback of callbacks) callback();
    }

    // 无缝衔接漂移：补间实际位置足够接近终点即算到位（终点可为分数格）
    if (this.drifting) {
      const { targets, done } = this.drifting;
      const arrived = this.characters.every((char, i) => {
        if (!targets[i]) return true;
        const pos = this.view.entityPosition(char.id);
        return pos !== undefined && Math.hypot(pos.x - targets[i].x, pos.y - targets[i].y) < 0.05;
      });
      if (arrived) {
        this.drifting = null;
        this.characters.forEach((char, i) => {
          if (!targets[i]) return;
          char.pos = { x: Math.round(targets[i].x), y: Math.round(targets[i].y) };
          this.view.teleportEntity(char.id, targets[i]);
        });
        done();
      }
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
    this.blackout?.tick(0.05);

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

/** 全屏开关：1×1 铡刀——边框 + 上下滑动的刀闸（推下 = 合闸 = 开）。 */
interface SwitchMats {
  frameMat: THREE.MeshBasicMaterial;
  baseMat: THREE.MeshBasicMaterial;
  blade: THREE.Mesh;
  bladeMat: THREE.MeshBasicMaterial;
}

const BLADE_OFF_Z = -0.24;
const BLADE_ON_Z = 0.24;

function makeSwitch(on: boolean): SwitchMats & { group: THREE.Group } {
  const frameMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BORDER.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const frame = new THREE.Mesh(roundedRectGeometry(0.86, 0.86, 0.14), frameMat);
  frame.rotation.x = -Math.PI / 2;
  frame.position.y = 0.015;
  const baseMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const base = new THREE.Mesh(roundedRectGeometry(0.7, 0.7, 0.1), baseMat);
  base.rotation.x = -Math.PI / 2;
  base.position.y = 0.02;
  // 刀闸：一根可上下推动的横杆，底端合闸位置有一个触点
  const bladeMat = new THREE.MeshBasicMaterial({
    color: (on ? ACCENT : KNOB_OFF).clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const blade = new THREE.Mesh(roundedRectGeometry(0.46, 0.15, 0.06), bladeMat);
  blade.rotation.x = -Math.PI / 2;
  blade.position.set(0, 0.03, on ? BLADE_ON_Z : BLADE_OFF_Z);
  const contactMat = new THREE.MeshBasicMaterial({
    color: KNOB_OFF.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const contact = new THREE.Mesh(new THREE.CircleGeometry(0.07, 16), contactMat);
  contact.rotation.x = -Math.PI / 2;
  contact.position.set(0, 0.025, BLADE_ON_Z);
  const group = new THREE.Group();
  group.add(frame, base, blade, contact);
  return { frameMat, baseMat, blade, bladeMat, group };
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
  align: "center" | "right" | "left";
}

type Screen = "main" | "settings" | "load" | "transition";
type SettingsPage = "volume" | "display" | "keys" | "progress";

interface TravelPlan {
  /** 转场站位：两个角色各自的目标区域（是范围而非点，走到最近格即可） */
  targets: [Region, Region];
  regions: [Region, Region];
  view: { center: Vec2; h: number };
  /** 彻底黑掉的旧岛与新岛亮起的名字 */
  leaveIsland: string;
  enterIsland: string;
  onArrive: () => void;
}

export class MenuController {
  private readonly root = document.createElement("div");
  private readonly abort = new AbortController();
  private readonly timeouts = new Set<number>();
  private readonly stage: Stage;
  private settings: Settings = loadSettings();
  private screen: Screen = "main";
  private settingsPage: SettingsPage = "volume";
  private transitioning = false;
  private pageBusy = false;
  private cellPx = 48;
  private readonly layoutBound = (): void => this.layoutAll();
  /** 每座岛一个分组（地形 + 岛上内容），同址重叠，同时只显示一座 */
  private readonly islandGroups: Record<string, THREE.Group> = {};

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
  private keyRows: { action: KeyAction; button: HTMLButtonElement }[] = [];
  private capturing: KeyAction | null = null;
  private sidebarHover: SettingsPage | "back" | null = null;

  // 存档场景
  private slotInfo: HTMLElement | null = null;
  private slotNote: HTMLElement | null = null;
  private loadBlocks: { slot: BlockMats; back: BlockMats } | null = null;

  private projected: Projected[] = [];

  constructor(
    container: HTMLElement,
    private readonly callbacks: { onStartLevel: (url: string, handoff: Handoff) => void },
    options?: { arrive?: Handoff },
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
    // 设防状态：只有当前所在岛屿的实心格是障碍；其余岛屿隐去、撤防
    for (const island of ISLANDS) {
      this.stage.addIslandWalls(island.name, islandSolidCells(island), island.name !== "menu");
    }
    // 覆盖整个世界的黑场遮罩：转场时淡入，换岛后淡出
    this.stage.addBlackout(WORLD_W, WORLD_H);
    // 从关卡返回（arrive）：场景从黑场中开始（角色落位在收尾统一处理）
    if (options?.arrive) this.stage.blackoutNow();
    for (const row of VOLUME_ROWS) {
      this.stage.trackBox(row.boxId, { x: PLATE_XS[this.volumeIndex[row.key]], y: row.y });
      // 音量箱是设置岛的机关，初始隐去（到设置岛音量页时才出现）
      this.stage.view.setEntityVisible(row.boxId, false);
    }

    this.root.className = "menu-ui";
    container.appendChild(this.root);
    this.menuLayer.className = "page-layer";
    this.settingsLayer.className = "page-layer hidden";
    this.loadLayer.className = "page-layer hidden";
    this.root.append(this.menuLayer, this.settingsLayer, this.loadLayer);

    this.buildMenuArea();
    this.buildSettingsArea();
    this.buildLoadArea();
    this.showIsland("menu");
    this.showMainScreen();

    const { signal } = this.abort;
    window.addEventListener("keydown", (event) => this.onKey(event), { signal });
    // DOM 逐帧跟随摄像机投影
    this.stage.view.addFrameListener(this.layoutBound);

    // 开发深链：#settings / #load 直达对应界面（初始化瞬移，画面尚未呈现）
    if (location.hash === "#settings") {
      this.stage.placeChars(SETTINGS_SPAWNS, [SIDEBAR_REGION, CONTENT_REGION]);
      this.stage.setIslandOpen("menu", true);
      this.stage.setIslandOpen("settings", false);
      this.showIsland("settings");
      this.stage.view.focus(SETTINGS_VIEW.center, SETTINGS_VIEW.h, true);
      this.showSettingsScreen("volume");
    } else if (location.hash === "#load") {
      this.stage.placeChars(LOAD_SPAWNS, [LOAD_REGION, LOAD_REGION]);
      this.stage.setIslandOpen("menu", true);
      this.stage.setIslandOpen("load", false);
      this.showIsland("load");
      this.stage.view.focus(LOAD_VIEW.center, LOAD_VIEW.h, true);
      this.showLoadScreen();
    }

    // 抵达模式收尾：黑场两端的角色是同两个——按交接的屏幕位置落位（钳制
    // 到岛内，反投影可能落在周界墙外），黑场中走到菜单站位，全员到位后
    // 黑场才淡出、界面亮起（与岛屿间转场的揭示相同）
    if (options?.arrive) {
      const spawns = options.arrive.playerScreens.map((s) =>
        clampToRegion(this.stage.view.screenToCell(s), MENU_REGION),
      ) as [Vec2, Vec2];
      this.menuLayer.classList.add("hidden");
      this.stage.placeChars(spawns, [MENU_REGION, MENU_REGION]);
      this.stage.walkToRegions(MENU_TARGETS);
      this.stage.whenIdle(() => {
        this.stage.setBlackout(0, () => this.menuLayer.classList.remove("hidden"));
      });
    }
  }

  dispose(): void {
    this.abort.abort();
    this.stage.view.removeFrameListener(this.layoutBound);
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

  /**
   * 界面级输入锁（转场/页面切换中）。进行中的交互不锁输入：
   * 待交互阶段点击别处会改目标，推箱中点击别的踏板会改推（打断动画）。
   */
  private inputLocked(): boolean {
    return this.transitioning || this.pageBusy;
  }

  // ---------- 场景搭建 ----------

  /** 岛屿地形：每座岛一个分组（地板 + 围墙），同址重叠，同时只显示一座。 */
  private buildTerrain(): void {
    const wallGeo = new THREE.PlaneGeometry(1, 1);
    for (const island of ISLANDS) {
      const group = new THREE.Group();
      const { minX, minY, maxX, maxY } = island.bounds;
      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: FLOOR_COLOR }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(minX + w / 2 - 0.5, 0, minY + h / 2 - 0.5);
      group.add(floor);
      const wallMat = new THREE.MeshBasicMaterial({ color: WALL_COLOR });
      const walls = [...perimeterWalls(island), ...(island.name === "settings" ? DIVIDER_WALLS : [])];
      for (const cell of walls) {
        const wall = new THREE.Mesh(wallGeo, wallMat);
        wall.rotation.x = -Math.PI / 2;
        wall.position.set(cell.x, 0.01, cell.y);
        group.add(wall);
      }
      this.islandGroups[island.name] = group;
      this.stage.scene.add(group);
    }
  }

  /** 同一时刻只存在一座岛：显示指定岛的分组，其余隐去。 */
  private showIsland(name: string): void {
    for (const island of ISLANDS) {
      this.islandGroups[island.name].visible = island.name === name;
    }
  }

  private buildMenuArea(): void {
    this.menuBlocks = OPTION_ROWS.map((y) => {
      const block = makeBlock(MENU_BLOCK_W, 0.66);
      block.group.position.set(10, 0, y);
      this.islandGroups.menu.add(block.group);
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

    const { signal } = this.abort;
    // 所有按钮同一套逻辑：悬停高亮 + 角色走到两侧，点击挤压后生效；
    // 没有存档时「读取进度」不禁用，点击后挤压照常、然后提示暂无存档
    this.optionButtons = OPTIONS.map((option, i) => {
      const button = document.createElement("button");
      button.className = "menu-option";
      button.textContent = option.label;
      button.addEventListener(
        "mouseenter",
        () => {
          if (this.inputLocked() || this.screen !== "main") return;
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
    const km = this.settings.keymap;
    hint.textContent = `鼠标选择 · ${keyName(km.up)}${keyName(km.down)} 移动 ${keyName(km.confirm)} 确认 · ${keyName(km.back)} 返回`;
    this.menuLayer.appendChild(hint);
  }

  private buildSettingsArea(): void {
    const { signal } = this.abort;
    // 侧栏块（音量/画面/键位/进度/返回），与内容区之间是实墙，不连通
    this.sidebarBlocks = [];
    const sidebarEntries = [
      ...SIDEBAR_ITEMS,
      { page: "back" as const, label: "返回", y: SIDEBAR_BACK_Y },
    ];
    for (const entry of sidebarEntries) {
      const block = makeBlock(2.6, 0.66);
      block.group.position.set(SIDEBAR_X, 0, entry.y);
      this.islandGroups.settings.add(block.group);
      this.sidebarBlocks.push({ mats: block, page: entry.page });

      this.catcher({ x: SIDEBAR_X, y: entry.y }, 3, {
        hover: () => {
          if (this.screen !== "settings" || this.inputLocked()) return;
          this.kbIndex = null;
          this.hoverSidebar(entry.page);
        },
        leave: () => {
          // 没有使用键盘时，鼠标移走相当于没有任何悬停
          if (this.kbIndex === null) {
            this.sidebarHover = null;
            this.refreshSidebarStyles();
          }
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
      this.label(row.label, { x: CONTENT_LABEL_X, y: row.y }, "left", volumeDom);
      const plateMats: PlateMats[] = [];
      this.volumePlates[row.key] = plateMats;
      PLATE_XS.forEach((x, i) => {
        const plate = makePlate();
        if (i === this.volumeIndex[row.key]) plate.padMat.color.copy(ACCENT);
        plate.group.position.set(x, 0, row.y);
        this.islandGroups.settings.add(plate.group);
        volumeObjects.push(plate.group);
        plateMats.push(plate);
        this.catcher(
          { x, y: row.y },
          1.1,
          {
            hover: () => {
              if (this.screen !== "settings" || this.inputLocked()) return;
              this.kbIndex = null;
              plate.ringMat.color.copy(ACCENT);
              this.stage.walkAround({ x, y: row.y });
            },
            leave: () => {
              if (!this.stage.isPulsing(plate.ringMat)) plate.ringMat.color.copy(PLATE_BORDER);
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

    // 画面页：全屏开关（1×1 铡刀，任意方向推动都切换）
    const displayDom = this.pageDiv("display");
    this.label("全屏", { x: CONTENT_LABEL_X, y: SWITCH_CELL.y }, "left", displayDom);
    const switchMats = makeSwitch(this.settings.fullscreen);
    switchMats.group.position.set(SWITCH_CELL.x, 0, SWITCH_CELL.y);
    this.islandGroups.settings.add(switchMats.group);
    this.switchMats = switchMats;
    this.pageObjects.display = [switchMats.group];
    const toggleFullscreen = () => {
      this.stage.startPulse(switchMats.frameMat);
      this.stage.interact(SWITCH_CELL, () => {
        this.stage.stopPulse(switchMats.frameMat);
        switchMats.frameMat.color.copy(BLOCK_BORDER);
        void this.applyFullscreen();
      });
    };
    this.catcher(
      SWITCH_CELL,
      1.2,
      {
        hover: () => {
          if (this.screen !== "settings" || this.inputLocked()) return;
          this.kbIndex = null;
          switchMats.frameMat.color.copy(ACCENT);
          this.stage.walkAround(SWITCH_CELL);
        },
        leave: () => {
          if (!this.stage.isPulsing(switchMats.frameMat)) {
            switchMats.frameMat.color.copy(BLOCK_BORDER);
          }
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

    // 键位页：动作与绑定的列表（点击或确认后按新键绑定，方向键是移动的备选）
    const keysDom = this.pageDiv("keys");
    this.label("点击后按新键绑定 · 方向键始终是移动备选", { x: 14.5, y: 1 }, "center", keysDom).classList.add(
      "setting-note",
    );
    this.pageObjects.keys = [];
    const keyActions = Object.keys(KEY_ACTION_LABELS) as KeyAction[];
    this.keyRows = keyActions.map((action, i) => {
      const y = 2 + i * 0.85;
      this.label(KEY_ACTION_LABELS[action], { x: CONTENT_LABEL_X, y }, "left", keysDom);
      const button = document.createElement("button");
      button.className = "key-binding";
      button.textContent = keyName(this.settings.keymap[action]);
      button.addEventListener(
        "click",
        () => {
          if (this.screen === "settings" && !this.inputLocked()) this.captureKey(action);
        },
        { signal },
      );
      keysDom.appendChild(button);
      this.projected.push({ el: button, cell: { x: 17.2, y }, w: 1.8, align: "center" });
      return { action, button };
    });
    this.pageKb.keys = keyActions.map((action, i) => ({
      hover: () => {
        this.keyRows.forEach((row) =>
          row.button.classList.toggle("kb-focus", row.action === action),
        );
        this.stage.walkAround({ x: 17, y: Math.round(2 + i * 0.85) });
      },
      click: () => this.captureKey(action),
    }));

    // 进度页：存档信息 + 重置块
    const progressDom = this.pageDiv("progress");
    this.progressInfo = this.label("", { x: 14.5, y: 2.5 }, "center", progressDom);
    this.progressInfo.classList.add("setting-note", "multiline");
    const resetBlock = makeBlock(2.6, 0.66);
    resetBlock.group.position.set(RESET_CELL.x, 0, RESET_CELL.y);
    this.islandGroups.settings.add(resetBlock.group);
    this.pageObjects.progress = [resetBlock.group];
    const resetLabel = this.label("重置进度", RESET_CELL, "center", progressDom);
    resetLabel.classList.add("menu-option");
    const doReset = () => {
      this.stage.startPulse(resetBlock.borderMat);
      this.stage.interact(RESET_CELL, () => {
        this.stage.stopPulse(resetBlock.borderMat);
        resetBlock.borderMat.color.copy(BLOCK_BORDER);
        clearProgress();
        this.refreshProgressInfo();
        this.stage.flash(resetBlock.bgMat);
      });
    };
    this.catcher(
      RESET_CELL,
      3,
      {
        hover: () => {
          if (this.screen !== "settings" || this.inputLocked()) return;
          this.kbIndex = null;
          resetBlock.borderMat.color.copy(ACCENT);
          this.stage.walkAround(RESET_CELL);
        },
        leave: () => {
          if (!this.stage.isPulsing(resetBlock.borderMat)) {
            resetBlock.borderMat.color.copy(BLOCK_BORDER);
          }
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
    for (const page of ["display", "keys", "progress"] as const) {
      this.stage.setFadeNow(this.pageObjects[page] ?? [], 0);
    }
  }

  private buildLoadArea(): void {
    const title = this.label("读取进度", { x: 11, y: 2 }, "center", this.loadLayer);
    title.classList.add("load-title");
    const slotBlock = makeBlock(MENU_BLOCK_W, 0.66);
    slotBlock.group.position.set(SLOT_CELL.x, 0, SLOT_CELL.y);
    this.islandGroups.load.add(slotBlock.group);
    const backBlock = makeBlock(MENU_BLOCK_W, 0.66);
    backBlock.group.position.set(LOAD_BACK_CELL.x, 0, LOAD_BACK_CELL.y);
    this.islandGroups.load.add(backBlock.group);

    this.slotInfo = this.label("", SLOT_CELL, "center", this.loadLayer);
    this.slotInfo.classList.add("menu-option");
    this.slotNote = this.label("", { x: SLOT_CELL.x, y: SLOT_CELL.y + 0.75 }, "center", this.loadLayer);
    this.slotNote.classList.add("setting-note");
    const backLabel = this.label("返回", LOAD_BACK_CELL, "center", this.loadLayer);
    backLabel.classList.add("menu-option");

    const hoverBlock = (block: BlockMats, on: boolean) => {
      if (!this.stage.isPulsing(block.borderMat)) {
        block.borderMat.color.copy(on ? ACCENT : BLOCK_BORDER);
      }
    };
    // 点击区必须挂在存档层：挂错层会随别的页面一起隐藏，鼠标点不到
    this.catcher(
      SLOT_CELL,
      5,
      {
        hover: () => {
          if (this.screen !== "load" || this.inputLocked()) return;
          this.kbIndex = null;
          hoverBlock(slotBlock, true);
          this.stage.walkAround(SLOT_CELL);
        },
        leave: () => hoverBlock(slotBlock, false),
        click: () => this.clickLoadSlot(),
      },
      this.loadLayer,
    );
    this.catcher(
      LOAD_BACK_CELL,
      5,
      {
        hover: () => {
          if (this.screen !== "load" || this.inputLocked()) return;
          this.kbIndex = null;
          hoverBlock(backBlock, true);
          this.stage.walkAround(LOAD_BACK_CELL);
        },
        leave: () => hoverBlock(backBlock, false),
        click: () => this.clickLoadBack(),
      },
      this.loadLayer,
    );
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
   * 岛屿间转场（岛屿同址、原地换岛）：黑场淡入，旧岛彻底黑掉（角色在
   * 遮罩之上保持常亮，是跨场景的唯一线索）→ 黑场中旧岛隐去、新岛几乎
   * 在原地就位（仍罩在黑场下）、撤防旧岛 → 角色在黑场里走一两步到新
   * 站位（岛屿之间没有相对位置，几乎不用走，全程留在画面内，永不瞬移）
   * → 全员到位后黑场才淡出、新岛亮起出现，恢复设防。
   */
  private travel(plan: TravelPlan): void {
    const fromScreen = this.screen;
    this.screen = "transition";
    this.transitioning = true;
    this.hover(null);
    this.clearVolumePending();
    this.resetControlHovers();
    // 镜头缓慢滑向新取景（三座岛同址，镜头几乎不动）
    const view = this.stage.view;
    view.focusSpeed = 2.4;
    view.maxPanSpeed = 10;
    view.maxZoomSpeed = 8;
    this.stage.setSpeedScale(TRAVEL_SPEED_SCALE);
    this.layerOf(fromScreen)?.classList.add("hidden");
    view.focus(plan.view.center, plan.view.h);
    this.stage.setBlackout(1, () => {
      // 彻底黑场后换岛：旧岛隐去、新岛就位（仍罩在黑场下，交换不可见）
      this.showIsland(plan.enterIsland);
      this.stage.setIslandOpen(plan.leaveIsland, true);
      // 音量箱是实体、在遮罩之上：换岛时一并隐去，到达后按页面恢复
      for (const row of VOLUME_ROWS) this.stage.view.setEntityVisible(row.boxId, false);
      this.stage.walkToRegions(plan.targets, plan.regions);
      this.stage.whenIdle(() => {
        // 全员到位后新岛才亮起出现
        this.stage.setBlackout(0, () => {
          this.stage.setSpeedScale(1);
          view.focusSpeed = 3.5;
          view.maxPanSpeed = 18;
          view.maxZoomSpeed = 14;
          this.stage.setIslandOpen(plan.enterIsland, false);
          plan.onArrive();
          this.transitioning = false;
        });
      });
    });
  }

  private toSettings(): void {
    this.travel({
      targets: SETTINGS_TARGETS,
      regions: [SIDEBAR_REGION, CONTENT_REGION],
      view: SETTINGS_VIEW,
      leaveIsland: this.islandOf(this.screen),
      enterIsland: "settings",
      onArrive: () => this.showSettingsScreen(this.settingsPage),
    });
  }

  private toMenu(): void {
    this.travel({
      targets: MENU_TARGETS,
      regions: [MENU_REGION, MENU_REGION],
      view: MENU_VIEW,
      leaveIsland: this.islandOf(this.screen),
      enterIsland: "menu",
      onArrive: () => this.showMainScreen(),
    });
  }

  private toLoad(): void {
    this.travel({
      targets: LOAD_TARGETS,
      regions: [LOAD_REGION, LOAD_REGION],
      view: LOAD_VIEW,
      leaveIsland: this.islandOf(this.screen),
      enterIsland: "load",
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
      this.slotInfo.textContent = progress ? `关卡 ${progress.current.split("/").pop()}` : "暂无存档";
    }
    if (this.slotNote) {
      this.slotNote.textContent = progress
        ? new Date(progress.updatedAt).toLocaleString()
        : "";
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
      this.stage.walkAround(OPTION_CELLS[index]);
    }
  }

  /** 点击选项：角色到位后往中间挤一下（未到位时目标处有指示器）→ 块闪一下 → 生效。 */
  private activate(option: MenuOption, index: number): void {
    if (this.inputLocked() || this.screen !== "main") return;
    this.transitioning = true;
    this.hover(null);
    this.menuBlocks.forEach((block, i) => {
      this.stage.stopPulse(block.borderMat);
      block.borderMat.color.copy(BLOCK_BORDER);
      if (i === index) this.stage.startPulse(block.borderMat);
    });
    this.stage.interact(OPTION_CELLS[index], () => {
      this.stage.stopPulse(this.menuBlocks[index].borderMat);
      this.menuBlocks[index].borderMat.color.copy(BLOCK_BORDER);
      this.stage.flash(this.menuBlocks[index].bgMat);
      switch (option.action) {
        case "settings":
          this.later(() => this.toSettings(), 150);
          break;
        case "load":
          // 无存档也走同一套挤压/闪块流程，只是生效时提示而非转场
          if (loadProgress()) {
            this.later(() => this.toLoad(), 150);
          } else {
            this.toast("暂无存档");
            this.transitioning = false;
          }
          break;
        case "new":
          this.later(() => {
            clearProgress();
            this.departToLevel(FIRST_LEVEL);
          }, 150);
          break;
        case "continue": {
          // 与「读取进度」同一套逻辑：无存档时挤压照常，生效时提示
          const p = loadProgress();
          if (p) {
            this.later(() => this.departToLevel(p.current), 150);
          } else {
            this.toast("暂无存档");
            this.transitioning = false;
          }
          break;
        }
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

  /**
   * 离开菜单进入关卡：与岛屿间转场同一套黑场——界面文字淡出、3D 黑场
   * 淡入（角色在遮罩之上保持常亮），彻底黑掉后交出角色衔接信息（屏幕
   * 位置 + 每格像素），由关卡侧让同两个角色从完全相同的位置继续。
   */
  private departToLevel(url: string): void {
    this.layerOf(this.screen)?.classList.add("hidden");
    this.stage.setBlackout(1, () => this.callbacks.onStartLevel(url, this.handoff()));
  }

  /** 转场交接信息：角色当前屏幕位置与每格像素（黑场彻底盖上时现算）。 */
  private handoff(): Handoff {
    return { playerScreens: this.stage.charScreens(), cellPx: this.stage.view.cellPx() };
  }

  /**
   * 菜单→关卡衔接（黑场中由关卡侧驱动）：角色直线漂移到这些屏幕位置
   * （关卡出生点在过渡视野下的投影），到位后回调。
   */
  walkCharsToScreens(screens: { x: number; y: number }[], done: () => void): void {
    const targets = screens.map((s) => this.stage.view.screenToCell(s));
    this.stage.driftCharsTo(targets, done);
  }

  // ---------- 设置 ----------

  /** 各页面的实心机关格（内容变化时角色需要让位的格子）。 */
  private pageSolidCells(page: SettingsPage): Vec2[] {
    if (page === "display") return [SWITCH_CELL];
    if (page === "progress") return RESET_BLOCK_CELLS;
    if (page === "volume") return VOLUME_ROWS.map((row) => this.stage.boxCell(row.boxId));
    return [];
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
    for (const p of ["volume", "display", "keys", "progress"] as const) {
      const visible = p === page;
      this.pageRoots[p]?.classList.toggle("hidden", !visible);
      if (instant) {
        this.stage.setFadeNow(this.pageObjects[p] ?? [], visible ? 1 : 0);
        for (const row of VOLUME_ROWS) {
          this.stage.view.setEntityVisible(row.boxId, page === "volume");
        }
      }
    }
    this.refreshSidebarStyles();
    this.refreshKb();
  }

  /**
   * 页内内容变化（不涉及地形，不黑场）：旧元素淡出 → 站位冲突的角色
   * 移动到安全位置让位 → 应用新障碍 → 新元素淡入。
   */
  private changeSettingsPage(page: SettingsPage): void {
    if (page === this.settingsPage || this.pageBusy) return;
    this.pageBusy = true;
    this.clearVolumePending();
    this.resetControlHovers();
    const oldPage = this.settingsPage;
    this.settingsPage = page;
    this.refreshSidebarStyles();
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

  /** 侧栏三态：点亮 = 当前页（底色点亮），悬停 = 边框强调，待交互 = 边框脉冲。 */
  private refreshSidebarStyles(): void {
    for (const entry of this.sidebarBlocks) {
      const lit = entry.page === this.settingsPage;
      const hovered = entry.page === this.sidebarHover;
      entry.mats.bgMat.color.copy(lit ? LIT_BG : BLOCK_BG);
      if (!this.stage.isPulsing(entry.mats.borderMat)) {
        entry.mats.borderMat.color.copy(hovered ? ACCENT : BLOCK_BORDER);
      }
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
    this.sidebarHover = page;
    this.refreshSidebarStyles();
    const y =
      page === "back" ? SIDEBAR_BACK_Y : (SIDEBAR_ITEMS.find((i) => i.page === page)?.y ?? 2);
    this.stage.walkAround({ x: SIDEBAR_X, y });
  }

  private clickSidebar(page: SettingsPage | "back"): void {
    if (this.inputLocked()) return;
    const y =
      page === "back" ? SIDEBAR_BACK_Y : (SIDEBAR_ITEMS.find((i) => i.page === page)?.y ?? 2);
    const cell = { x: SIDEBAR_X, y };
    const entry = this.sidebarBlocks.find((e) => e.page === page);
    if (entry) this.stage.startPulse(entry.mats.borderMat);
    // 页面切换/返回在角色挤压侧栏块之后生效
    this.stage.interact(cell, () => {
      if (entry) {
        this.stage.stopPulse(entry.mats.borderMat);
        this.stage.flash(entry.mats.bgMat);
      }
      this.refreshSidebarStyles();
      if (page === "back") {
        this.toMenu();
      } else if (page !== this.settingsPage) {
        this.changeSettingsPage(page);
      }
    });
  }

  /** 各行已排队/进行中的目标档位（快速连点时同行最后一次点击生效，不同行依次调整） */
  private volumePending: Partial<Record<keyof Settings["volumes"], number>> = {};

  /**
   * 点击踏板：目标档位脉冲提示，推箱请求排队——快速调整多个滑块时
   * 先点的不会被遗忘，当前推箱完成后依次执行；执行时角色走过去把
   * 箱子推到位，推到位后设置才生效。
   */
  private clickVolumePlate(key: keyof Settings["volumes"], index: number): void {
    if (this.inputLocked()) return;
    if (index < 0 || index >= PLATE_XS.length) return;
    const effective = this.volumePending[key] ?? this.volumeIndex[key];
    if (index === effective) return;
    // 同一行只保留最后一个目标：替换旧目标并恢复其踏板样式
    const old = this.volumePending[key];
    if (old !== undefined) {
      const oldPlate = this.volumePlates[key]![old];
      this.stage.stopPulse(oldPlate.ringMat);
      oldPlate.ringMat.color.copy(PLATE_BORDER);
    }
    this.volumePending[key] = index;
    this.stage.startPulse(this.volumePlates[key]![index].ringMat);
    this.stage.enqueuePush(() => this.runVolumePush(key));
  }

  /** 执行一行的推箱（从队列取出时才计算路径，位置是最新的）。 */
  private runVolumePush(key: keyof Settings["volumes"]): void {
    const index = this.volumePending[key];
    if (index === undefined) return;
    delete this.volumePending[key];
    const row = VOLUME_ROWS.find((r) => r.key === key)!;
    const plate = this.volumePlates[key]![index];
    const current = this.volumeIndex[key];
    if (index === current) {
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
      return;
    }
    const dir = index > current ? 1 : -1;
    const boxCell = this.stage.boxCell(row.boxId);
    // 推箱侧（箱子的来向一侧）
    const pushSide = { x: boxCell.x - dir, y: row.y };
    const found = this.stage.pathForNearest(pushSide);
    if (!found) {
      // 站位不可达（布局错误防护）：恢复踏板样式，不留下卡住的脉冲
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
      return;
    }
    const steps: { char: Vec2; box: Vec2 }[] = [];
    for (let k = 1; k <= Math.abs(index - current); k++) {
      steps.push({
        char: { x: PLATE_XS[current] + (k - 1) * dir, y: row.y },
        box: { x: PLATE_XS[current] + k * dir, y: row.y },
      });
    }
    this.stage.showIndicator({ x: PLATE_XS[index], y: row.y });
    this.stage.startPush(found.index, row.boxId, found.path, steps, () => {
      // 推到位后设置才生效
      this.stage.hideIndicator();
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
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

  /** 离开音量页/转场时丢弃排队的推箱，并恢复待执行踏板的样式。 */
  private clearVolumePending(): void {
    this.stage.clearPushes();
    for (const key of Object.keys(this.volumePending) as (keyof Settings["volumes"])[]) {
      const plate = this.volumePlates[key]![this.volumePending[key]!];
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
    }
    this.volumePending = {};
  }

  /**
   * 页面切换/转场时层被隐藏，指针可能收不到 mouseleave，悬停色会卡住：
   * 统一恢复所有控件的悬停色（脉冲中的待交互控件不动）。
   */
  private resetControlHovers(): void {
    for (const plates of Object.values(this.volumePlates)) {
      for (const plate of plates ?? []) {
        if (!this.stage.isPulsing(plate.ringMat)) plate.ringMat.color.copy(PLATE_BORDER);
      }
    }
    if (this.switchMats && !this.stage.isPulsing(this.switchMats.frameMat)) {
      this.switchMats.frameMat.color.copy(BLOCK_BORDER);
    }
    this.sidebarHover = null;
  }

  private refreshProgressInfo(): void {
    const progress = loadProgress();
    if (this.progressInfo) {
      this.progressInfo.textContent = progress
        ? `当前关卡 ${progress.current.split("/").pop()}\n${new Date(progress.updatedAt).toLocaleString()}`
        : "暂无存档";
    }
  }

  /** 全屏在角色挤压开关后生效：任意方向推铡刀都会切换，刀闸滑向另一端。 */
  private async applyFullscreen(): Promise<void> {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
    this.settings.fullscreen = !!document.fullscreenElement;
    saveSettings(this.settings);
    if (this.switchMats) {
      this.stage.slide(this.switchMats.blade, {
        z: this.settings.fullscreen ? BLADE_ON_Z : BLADE_OFF_Z,
      });
      this.switchMats.bladeMat.color.copy(this.settings.fullscreen ? ACCENT : KNOB_OFF);
      this.stage.flash(this.switchMats.baseMat);
    }
  }

  // ---------- 存档选择 ----------

  private clickLoadSlot(): void {
    if (this.inputLocked() || this.screen !== "load") return;
    const progress = loadProgress();
    if (!progress || !this.loadBlocks) return;
    this.transitioning = true;
    const block = this.loadBlocks.slot;
    this.stage.startPulse(block.borderMat);
    this.stage.interact(SLOT_CELL, () => {
      this.stage.stopPulse(block.borderMat);
      block.borderMat.color.copy(BLOCK_BORDER);
      this.stage.flash(block.bgMat);
      this.later(() => this.departToLevel(progress.current), 150);
    });
  }

  private clickLoadBack(): void {
    if (this.inputLocked() || this.screen !== "load" || !this.loadBlocks) return;
    const block = this.loadBlocks.back;
    this.stage.startPulse(block.borderMat);
    this.stage.interact(LOAD_BACK_CELL, () => {
      this.stage.stopPulse(block.borderMat);
      block.borderMat.color.copy(BLOCK_BORDER);
      this.stage.flash(block.bgMat);
      this.toMenu();
    });
  }

  // ---------- 键盘 ----------

  /** 键位绑定：进入捕获状态，下一次按键成为新绑定（Escape 取消）。 */
  private captureKey(action: KeyAction): void {
    this.capturing = action;
    for (const row of this.keyRows) {
      const active = row.action === action;
      row.button.classList.toggle("capturing", active);
      row.button.disabled = !active;
      if (active) row.button.textContent = "按键…";
    }
  }

  private finishCapture(key: string | null): void {
    const action = this.capturing;
    this.capturing = null;
    if (action && key) {
      this.settings.keymap[action] = key;
      saveSettings(this.settings);
    }
    for (const row of this.keyRows) {
      row.button.classList.remove("capturing");
      row.button.disabled = false;
      row.button.textContent = keyName(this.settings.keymap[row.action]);
    }
  }

  private onKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    // 键位捕获中：下一次按键成为新绑定（Escape 取消）
    if (this.capturing) {
      event.preventDefault();
      this.finishCapture(event.key === "Escape" ? null : key);
      return;
    }
    if (this.transitioning) return;
    const km = this.settings.keymap;
    const is = (action: KeyAction): boolean => key === km[action].toLowerCase();
    // Escape 始终是返回（如同方向键始终是移动备选）
    if (this.screen === "load" && (event.key === "Escape" || is("back"))) {
      this.clickLoadBack();
      return;
    }
    if (this.screen === "settings" && (event.key === "Escape" || is("back"))) {
      this.clickSidebar("back");
      return;
    }
    const items = this.kbItems;
    if (items.length === 0) return;

    const delta =
      key === "arrowup" || is("up") ? -1 : key === "arrowdown" || is("down") ? 1 : 0;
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
    if (key === "arrowleft" || is("left")) {
      event.preventDefault();
      item.left?.();
    } else if (key === "arrowright" || is("right")) {
      event.preventDefault();
      item.right?.();
    } else if (is("confirm") || event.key === "Enter") {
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
    align: "center" | "right" | "left",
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
    handlers: { hover: () => void; click: () => void; leave?: () => void },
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
      "mouseleave",
      () => {
        handlers.leave?.();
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
    // 场景内文字随格子大小缩放（窗口过小时不溢出块）
    this.root.style.setProperty("--cell", `${this.cellPx}px`);
    for (const p of this.projected) {
      const screen = this.stage.cellToScreen(p.cell);
      p.el.style.left = `${screen.x}px`;
      p.el.style.top = `${screen.y}px`;
      if (p.w > 0) p.el.style.width = `${p.w * this.cellPx}px`;
      p.el.style.transform =
        p.align === "right"
          ? "translate(-105%, -50%)"
          : p.align === "left"
            ? "translate(5%, -50%)"
            : "translate(-50%, -50%)";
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
