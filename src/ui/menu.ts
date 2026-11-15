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
 * 主菜单与设置（见 docs/vision.md）：菜单和设置是同一张大地图里的两个区域。
 * 转场：场景变暗（角色保持常亮、作为线索）→ 角色移动到下一场景的初始位置
 * → 下一场景亮起，摄像机聚焦过去。设置的两个区域（侧栏与内容区）不连通，
 * 两个角色各住一区；菜单选项悬停时角色走到两侧但不挤，点击才挤；
 * 音量箱由角色推动；一切设置变更在角色交互完成后才生效。
 */

// 25×11 大地图：左侧菜单区（x 1–7），隔墙 x=8（缺口 y=5）；
// 右侧设置区（x 9–23）：侧栏 x 10–12 与内容区 x 14–22 之间是实墙（x=13，不连通）
const MAP_TILES = Array.from({ length: 11 }, (_, y) =>
  Array.from({ length: 25 }, (_, x) => {
    if (y === 0 || y === 10 || x === 0 || x === 24) return "W";
    if (x === 8 && y !== 5) return "W";
    if (x === 13) return "W";
    return ".";
  }).join(""),
);

// 主菜单区：选项块 x 3–5，中心 (4, y)
const OPTION_ROWS = [2, 3, 4, 5, 6];
const OPTION_CELLS: Vec2[] = OPTION_ROWS.map((y) => ({ x: 4, y }));

// 设置区
const SIDEBAR_X = 11;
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
const PLATE_XS = [16, 17, 18, 19, 20, 21]; // 0/20/40/60/80/100
const SWITCH_CELL: Vec2 = { x: 17, y: 4 };
const RESET_CELL: Vec2 = { x: 17, y: 6 };

// 寻路障碍：块是实心的；踏板可行走（压力板不影响移动，角色推箱要走上去）
const EXTRA_WALLS: Vec2[] = [
  ...OPTION_ROWS.flatMap((y) => [3, 4, 5].map((x) => ({ x, y }))), // 菜单选项块
  ...[2, 4, 6, 8].flatMap((y) => [10, 11, 12].map((x) => ({ x, y }))), // 设置侧栏块
  SWITCH_CELL,
  ...[16, 17, 18].map((x) => ({ x, y: RESET_CELL.y })), // 重置块
];

// 闲置游走不踩的格子（机关上不停留）
const NO_WANDER: Vec2[] = [
  ...OPTION_ROWS.map((y) => ({ x: 4, y })),
  ...VOLUME_ROWS.flatMap((row) => PLATE_XS.map((x) => ({ x, y: row.y }))),
  { x: SIDEBAR_X, y: SIDEBAR_BACK_Y },
  SWITCH_CELL,
  RESET_CELL,
];

// 摄像机聚焦区域（中心格子 + 视野半高）
const MENU_VIEW = { center: { x: 4, y: 5 }, h: 7 };
const SETTINGS_VIEW = { center: { x: 16, y: 5 }, h: 6.2 };
const MENU_SPAWNS: [Vec2, Vec2] = [
  { x: 1, y: 9 },
  { x: 7, y: 9 },
];
// 设置区不连通：A 住侧栏区，B 住内容区
const SETTINGS_SPAWNS: [Vec2, Vec2] = [
  { x: 11, y: 9 },
  { x: 21, y: 9 },
];

/** 闲置游走的活动范围：随场景切换，角色不会游荡进不属于当前场景的区域 */
interface Region {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
const MENU_REGION: Region = { minX: 1, minY: 1, maxX: 7, maxY: 9 };
const SIDEBAR_REGION: Region = { minX: 9, minY: 1, maxX: 12, maxY: 9 };
const CONTENT_REGION: Region = { minX: 14, minY: 1, maxX: 23, maxY: 9 };

const BLOCK_BORDER = new THREE.Color(0x2a3052);
const BLOCK_BG = new THREE.Color(0x161a2e);
const PLATE_BG = new THREE.Color(0x12162a);
const ACCENT = new THREE.Color(0xffd166);
const FLASH_COLOR = new THREE.Color(0xe8ecff);
const LEVER_OFF = new THREE.Color(0x8b93b8);
const DARK = new THREE.Color(0x0b0e1a);

/** 转场时场景变暗的遮罩不透明度（角色在遮罩之上，保持常亮） */
const DIM_LEVEL = 0.85;
/** 无操作多久后把记住的悬停位置重置为初始位置（毫秒） */
const KEYBOARD_RESET_MS = 8000;
/** 角色挤压后操作生效的延迟（毫秒） */
const EFFECT_DELAY = 400;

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
    // 三格宽的块（菜单选项、侧栏）：两侧隔两格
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
  /** 进行中的推箱：要推的箱子与后续每一步（角色格 + 箱子格） */
  pushBoxId: string | null;
  pushSteps: { char: Vec2; box: Vec2 }[];
  onPushDone: (() => void) | null;
  /** 闲置游走的活动范围 */
  region: Region;
}

/** 区域调暗遮罩（场景黑、角色不黑）。 */
interface RegionOverlay {
  mat: THREE.MeshBasicMaterial;
  opacity: number;
  target: number;
}

/**
 * 舞台：一个 LevelRenderer 场景 + 两个游走的角色。
 * 提供寻路、推箱、挤压、闪烁、区域变暗能力，主菜单与设置共用。
 */
class Stage {
  readonly view: LevelRenderer;
  private readonly characters: Character[];
  private readonly walls = new Set<string>();
  private readonly noWander = new Set<string>();
  private readonly boxCells = new Map<string, Vec2>();
  private readonly overlays = new Map<string, RegionOverlay>();
  private readonly flashes: { mat: THREE.MeshBasicMaterial; base: THREE.Color; t: number }[] = [];
  private readonly timeouts = new Set<number>();
  private readonly idleCallbacks: (() => void)[] = [];
  private pendingInteraction: { cell: Vec2; effect: () => void } | null = null;
  private readonly timer: number;
  private readonly cols: number;
  private readonly rows: number;
  private dim = 1;
  private dimTarget = 1;

  constructor(
    container: HTMLElement,
    level: LevelData,
    spawns: [Vec2, Vec2],
    extraWalls: Vec2[],
    noWander: Vec2[],
  ) {
    this.view = new LevelRenderer(container, level, GameState.fromLevel(level));
    this.cols = level.maps[0].tiles[0].length;
    this.rows = level.maps[0].tiles.length;
    level.maps[0].tiles.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === "W") this.walls.add(`${x},${y}`);
      }
    });
    for (const cell of extraWalls) this.walls.add(cellKey(cell));
    for (const cell of noWander) this.noWander.add(cellKey(cell));
    const now = performance.now();
    const fullMap: Region = { minX: 1, minY: 1, maxX: this.cols - 2, maxY: this.rows - 2 };
    this.characters = [
      { id: "A", pos: spawns[0], path: [], lastStep: 0, stepInterval: 180, idleSince: now, pushBoxId: null, pushSteps: [], onPushDone: null, region: fullMap },
      { id: "B", pos: spawns[1], path: [], lastStep: 0, stepInterval: 235, idleSince: now, pushBoxId: null, pushSteps: [], onPushDone: null, region: fullMap },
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

  /** 登记可推的箱子（其格子成为动态障碍）。 */
  trackBox(id: string, cell: Vec2): void {
    this.boxCells.set(id, cell);
  }

  /** 添加区域调暗遮罩：origin 为区域左上角格子，w/h 为格数。 */
  addRegionOverlay(name: string, origin: Vec2, w: number, h: number, initial: number): void {
    const mat = new THREE.MeshBasicMaterial({ color: DARK, transparent: true, opacity: initial });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.rotation.x = -Math.PI / 2;
    // 高于场景与机关（≤0.03），低于角色（0.05）
    mesh.position.set(origin.x + w / 2 - 0.5, 0.04, origin.y + h / 2 - 0.5);
    this.view.scene.add(mesh);
    this.overlays.set(name, { mat, opacity: initial, target: initial });
  }

  /** 让某个区域变暗/亮起（角色不受影响）。 */
  setRegionDim(name: string, target: number): void {
    this.overlays.get(name)!.target = target;
  }

  /** 全局调暗（读取进度面板用），角色不受影响。 */
  setDim(target: number): void {
    this.dimTarget = target;
  }

  /** 让材质闪一下。 */
  flash(mat: THREE.MeshBasicMaterial): void {
    this.flashes.push({ mat, base: mat.color.clone(), t: 0 });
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

  /** 所有角色都空闲后回调一次（转场走位完成检测）。 */
  whenIdle(callback: () => void): void {
    this.idleCallbacks.push(callback);
  }

  private wallsWithBoxes(): Set<string> {
    const walls = new Set(this.walls);
    for (const cell of this.boxCells.values()) walls.add(cellKey(cell));
    return walls;
  }

  /** 两个角色各自寻路到指定位置；走不通（区域不连通）就瞬移。 */
  walkToTargets(targets: [Vec2, Vec2], regions?: [Region, Region]): void {
    const now = performance.now();
    const walls = this.wallsWithBoxes();
    this.characters.forEach((char, i) => {
      if (regions) char.region = regions[i];
      const path = findPath(walls, char.pos, targets[i]);
      if (path.length > 0 || sameCell(char.pos, targets[i])) {
        char.path = path;
      } else {
        char.path = [];
        char.pos = targets[i];
        this.view.teleportEntity(char.id, targets[i]);
      }
      char.idleSince = now;
    });
  }

  /**
   * 两个角色走到 cell 两侧。按总路径最短分配站位（含 A/B 互换），
   * 都不可达时回退为任一角色走到任一侧。
   */
  walkAround(cell: Vec2): void {
    const now = performance.now();
    const walls = this.wallsWithBoxes();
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
   * 点击机关：角色先走到两侧（若未到位），到位后挤压，
   * 挤压完成后 effect 才生效——一切操作在角色交互之后生效。
   */
  interact(cell: Vec2, effect: () => void): void {
    if (this.isBusy()) return;
    this.pendingInteraction = { cell, effect };
    this.walkAround(cell);
  }

  /** 找到能到达 target 的角色中路径最短的一个，返回其下标与路径。 */
  pathForNearest(target: Vec2): { index: number; path: Vec2[] } | null {
    const walls = this.wallsWithBoxes();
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

  private tick(): void {
    const now = performance.now();
    this.characters.forEach((char, i) => {
      const other = this.characters[1 - i];
      if (char.path.length > 0) {
        if (now - char.lastStep < char.stepInterval) return;
        // 不与另一个角色重叠：对方正站在下一格就等它走开
        if (sameCell(char.path[0], other.pos)) {
          char.lastStep = now;
          return;
        }
        const next = char.path.shift()!;
        char.pos = next;
        char.lastStep = now;
        char.idleSince = now;
        this.view.moveEntity(char.id, next);
      } else if (char.pushSteps.length > 0) {
        if (now - char.lastStep < char.stepInterval) return;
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
        char.path = findPath(this.wallsWithBoxes(), char.pos, this.randomFreeCell(char, other));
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
      this.squeezeTowards(cell);
      this.later(effect, EFFECT_DELAY);
    }

    // 转场走位完成检测
    if (
      this.idleCallbacks.length > 0 &&
      this.characters.every((c) => c.path.length === 0 && c.pushSteps.length === 0)
    ) {
      const callbacks = this.idleCallbacks.splice(0);
      for (const callback of callbacks) callback();
    }

    // 画面变暗/恢复
    const ease = 1 - Math.exp(-6 * 0.05);
    this.dim += (this.dimTarget - this.dim) * ease;
    if (Math.abs(this.dim - this.dimTarget) < 0.005) this.dim = this.dimTarget;
    this.view.setEnvironmentOpacity(this.dim);
    for (const overlay of this.overlays.values()) {
      overlay.opacity += (overlay.target - overlay.opacity) * ease;
      if (Math.abs(overlay.opacity - overlay.target) < 0.005) overlay.opacity = overlay.target;
      overlay.mat.opacity = overlay.opacity;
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
      if (this.walls.has(cellKey(cell)) || this.noWander.has(cellKey(cell))) continue;
      if (sameCell(cell, other.pos)) continue;
      if (other.path.length > 0 && sameCell(cell, other.path[other.path.length - 1])) continue;
      return cell;
    }
  }
}

/** 场景中块/开关的一组材质。 */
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
    roundedRectGeometry(width + 0.18, height + 0.18, 0.18),
    borderMat,
  );
  border.rotation.x = -Math.PI / 2;
  border.position.y = 0.015;
  const bgMat = new THREE.MeshBasicMaterial({
    color: BLOCK_BG.clone(),
    transparent: true,
    side: THREE.DoubleSide,
  });
  const bg = new THREE.Mesh(roundedRectGeometry(width, height, 0.13), bgMat);
  bg.rotation.x = -Math.PI / 2;
  bg.position.y = 0.02;
  const group = new THREE.Group();
  group.add(border, bg);
  return { borderMat, bgMat, group };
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

type Screen = "main" | "settings" | "load";
type SettingsPage = "volume" | "display" | "progress";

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
  private cellPx = 48;
  private readonly layoutBound = (): void => this.layoutAll();

  // DOM 层
  private readonly menuLayer = document.createElement("div");
  private readonly settingsLayer = document.createElement("div");
  private pageRoots: Partial<Record<SettingsPage, HTMLElement>> = {};

  // 主菜单
  private menuBlocks: BlockMats[] = [];
  private optionButtons: HTMLButtonElement[] = [];
  private hoverIndex: number | null = null;
  private rememberedIndex: number | null = null;
  private lastHoverTime = 0;

  // 键盘导航（主菜单与设置共用）
  private kbItems: KbItem[] = [];
  private kbIndex: number | null = null;

  // 设置场景
  private sidebarBlocks: { mats: BlockMats; page: SettingsPage | "back" }[] = [];
  private pageObjects: Partial<Record<SettingsPage, THREE.Object3D[]>> = {};
  private pageKb: Partial<Record<SettingsPage, KbItem[]>> = {};
  private volumeIndex: Record<keyof Settings["volumes"], number>;
  private volumePlates: Partial<Record<keyof Settings["volumes"], BlockMats[]>> = {};
  private switchLever: THREE.Mesh | null = null;
  private switchBgMat: THREE.MeshBasicMaterial | null = null;
  private progressInfo: HTMLElement | null = null;

  private projected: Projected[] = [];

  constructor(
    container: HTMLElement,
    private readonly callbacks: { onStartLevel: (url: string) => void },
  ) {
    this.volumeIndex = {
      music: Math.round(this.settings.volumes.music / 20),
      sfx: Math.round(this.settings.volumes.sfx / 20),
      ui: Math.round(this.settings.volumes.ui / 20),
    };

    const level: LevelData = {
      maps: [{ id: "menu", tiles: MAP_TILES }],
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
    this.stage = new Stage(container, level, MENU_SPAWNS, EXTRA_WALLS, NO_WANDER);
    this.stage.walkToTargets(MENU_SPAWNS, [MENU_REGION, MENU_REGION]);
    this.stage.view.focus(MENU_VIEW.center, MENU_VIEW.h, true);
    // 区域调暗遮罩：设置区初始是暗的，菜单区亮
    this.stage.addRegionOverlay("menu", { x: 0, y: 0 }, 9, 11, 0);
    this.stage.addRegionOverlay("settings", { x: 9, y: 0 }, 16, 11, DIM_LEVEL);
    for (const row of VOLUME_ROWS) {
      this.stage.trackBox(row.boxId, { x: PLATE_XS[this.volumeIndex[row.key]], y: row.y });
    }

    this.root.className = "menu-ui";
    this.blackout.className = "menu-blackout";
    container.appendChild(this.root);
    this.menuLayer.className = "page-layer";
    this.settingsLayer.className = "page-layer hidden";
    this.root.append(this.menuLayer, this.settingsLayer, this.blackout);

    this.buildMenuArea();
    this.buildSettingsArea();
    this.showMainScreen();

    const { signal } = this.abort;
    window.addEventListener("keydown", (event) => this.onKey(event), { signal });
    // DOM 逐帧跟随摄像机投影
    this.stage.view.addFrameListener(this.layoutBound);

    // 开发深链：#settings 直接进入设置界面
    if (location.hash === "#settings") {
      this.stage.setRegionDim("menu", DIM_LEVEL);
      this.stage.setRegionDim("settings", 0);
      this.stage.view.focus(SETTINGS_VIEW.center, SETTINGS_VIEW.h, true);
      this.stage.walkToTargets(SETTINGS_SPAWNS, [SIDEBAR_REGION, CONTENT_REGION]);
      this.showSettingsScreen("volume");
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

  // ---------- 场景搭建 ----------

  private buildMenuArea(): void {
    this.menuBlocks = OPTION_ROWS.map((y) => {
      const block = makeBlock(2.88, 0.92);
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
          if (button.disabled || this.stage.isBusy() || this.screen !== "main") return;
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
    // 侧栏与内容区之间是实墙（x=13），不连通
    this.sidebarBlocks = [];
    const sidebarEntries = [
      ...SIDEBAR_ITEMS,
      { page: "back" as const, label: "返回", y: SIDEBAR_BACK_Y },
    ];
    for (const entry of sidebarEntries) {
      const block = makeBlock(2.88, 0.92);
      block.group.position.set(SIDEBAR_X, 0, entry.y);
      this.stage.scene.add(block.group);
      this.sidebarBlocks.push({ mats: block, page: entry.page });

      this.catcher({ x: SIDEBAR_X, y: entry.y }, 3.2, {
        hover: () => {
          if (this.screen !== "settings" || this.stage.isBusy()) return;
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
      this.label(row.label, { x: 15, y: row.y }, "right", volumeDom);
      const plateMats: BlockMats[] = [];
      this.volumePlates[row.key] = plateMats;
      PLATE_XS.forEach((x, i) => {
        const plate = makeBlock(0.8, 0.8);
        plate.bgMat.color.copy(PLATE_BG);
        plate.group.position.set(x, 0, row.y);
        this.stage.scene.add(plate.group);
        volumeObjects.push(plate.group);
        plateMats.push(plate);
        this.catcher(
          { x, y: row.y },
          1.1,
          {
            hover: () => {
              if (this.screen !== "settings" || this.stage.isBusy()) return;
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

    // 画面页：全屏开关块
    const displayDom = this.pageDiv("display");
    this.label("全屏", { x: 15, y: SWITCH_CELL.y }, "right", displayDom);
    const switchBlock = makeBlock(0.92, 0.92);
    switchBlock.group.position.set(SWITCH_CELL.x, 0, SWITCH_CELL.y);
    const leverMat = new THREE.MeshBasicMaterial({
      color: (this.settings.fullscreen ? ACCENT : LEVER_OFF).clone(),
      transparent: true,
      side: THREE.DoubleSide,
    });
    const lever = new THREE.Mesh(roundedRectGeometry(0.4, 0.4, 0.08), leverMat);
    lever.rotation.x = -Math.PI / 2;
    lever.position.set(this.settings.fullscreen ? 0.2 : -0.2, 0.03, 0);
    switchBlock.group.add(lever);
    this.stage.scene.add(switchBlock.group);
    this.switchLever = lever;
    this.switchBgMat = switchBlock.bgMat;
    this.pageObjects.display = [switchBlock.group];
    const toggleFullscreen = () => this.stage.interact(SWITCH_CELL, () => void this.applyFullscreen());
    this.catcher(
      SWITCH_CELL,
      1.2,
      {
        hover: () => {
          if (this.screen !== "settings" || this.stage.isBusy()) return;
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
    this.progressInfo = this.label("", { x: 17, y: 3 }, "center", progressDom);
    this.progressInfo.classList.add("setting-note");
    const resetBlock = makeBlock(2.88, 0.92);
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
      3.2,
      {
        hover: () => {
          if (this.screen !== "settings" || this.stage.isBusy()) return;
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
  }

  // ---------- 界面切换（场景黑、角色不黑，角色走到下一场景的初始位置） ----------

  private showMainScreen(): void {
    this.screen = "main";
    this.menuLayer.classList.remove("hidden");
    this.settingsLayer.classList.add("hidden");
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
    this.kbIndex = null;
    this.rememberedIndex = null;
    this.switchSettingsPage(page);
    this.layoutAll();
  }

  private toSettings(): void {
    this.stage.setRegionDim("menu", DIM_LEVEL);
    this.stage.walkToTargets(SETTINGS_SPAWNS, [SIDEBAR_REGION, CONTENT_REGION]);
    this.stage.whenIdle(() => {
      this.stage.setRegionDim("settings", 0);
      this.stage.view.focus(SETTINGS_VIEW.center, SETTINGS_VIEW.h);
      this.showSettingsScreen("volume");
      this.transitioning = false;
    });
  }

  private toMenu(): void {
    this.stage.setRegionDim("settings", DIM_LEVEL);
    this.stage.walkToTargets(MENU_SPAWNS, [MENU_REGION, MENU_REGION]);
    this.stage.whenIdle(() => {
      this.stage.setRegionDim("menu", 0);
      this.stage.view.focus(MENU_VIEW.center, MENU_VIEW.h);
      this.showMainScreen();
      this.transitioning = false;
    });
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

  /** 点击选项：两侧角色往中间挤一下 → 块闪一下 → 走位过渡。 */
  private activate(option: MenuOption, index: number): void {
    if (this.transitioning || this.stage.isBusy()) return;
    if (option.needsSave && !loadProgress()) return;
    this.transitioning = true;
    this.hover(null);
    this.stage.squeezeTowards(OPTION_CELLS[index]);
    this.stage.flash(this.menuBlocks[index].bgMat);

    switch (option.action) {
      case "settings":
        this.later(() => this.toSettings(), EFFECT_DELAY + 150);
        break;
      case "load":
        this.later(() => {
          this.transitioning = false;
          this.showLoad();
        }, EFFECT_DELAY + 150);
        break;
      case "new":
        this.later(
          () =>
            this.fadeToBlack(() => {
              clearProgress();
              this.callbacks.onStartLevel(FIRST_LEVEL);
            }),
          EFFECT_DELAY + 150,
        );
        break;
      case "continue":
        this.later(
          () =>
            this.fadeToBlack(() => {
              const p = loadProgress();
              if (p) this.callbacks.onStartLevel(p.current);
            }),
          EFFECT_DELAY + 150,
        );
        break;
      case "exit":
        this.later(() => {
          window.close();
          this.toast("如果窗口未关闭，请直接关闭游戏窗口");
          this.transitioning = false;
        }, 500);
        break;
    }
  }

  private fadeToBlack(then: () => void): void {
    this.blackout.classList.add("on");
    this.later(then, 500);
  }

  // ---------- 设置 ----------

  private switchSettingsPage(page: SettingsPage): void {
    this.settingsPage = page;
    for (const p of ["volume", "display", "progress"] as const) {
      const visible = p === page;
      this.pageRoots[p]?.classList.toggle("hidden", !visible);
      for (const obj of this.pageObjects[p] ?? []) obj.visible = visible;
    }
    for (const entry of this.sidebarBlocks) {
      entry.mats.borderMat.color.copy(entry.page === page ? ACCENT : BLOCK_BORDER);
    }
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
      ...(this.pageKb[page] ?? []),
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
    if (this.transitioning || this.stage.isBusy()) return;
    const y =
      page === "back" ? SIDEBAR_BACK_Y : (SIDEBAR_ITEMS.find((i) => i.page === page)?.y ?? 2);
    const cell = { x: SIDEBAR_X, y };
    const entry = this.sidebarBlocks.find((e) => e.page === page);
    // 页面切换/返回在角色挤压侧栏块之后生效
    this.stage.interact(cell, () => {
      if (entry) this.stage.flash(entry.mats.bgMat);
      if (page === "back") {
        this.transitioning = true;
        this.toMenu();
      } else if (page !== this.settingsPage) {
        this.switchSettingsPage(page);
      }
    });
  }

  /** 点击踏板：由角色走过去把箱子推到目标踏板，推到位后设置才生效。 */
  private clickVolumePlate(key: keyof Settings["volumes"], index: number): void {
    if (this.stage.isBusy()) return;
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
    const plateMats = this.volumePlates[key]![index];
    this.stage.startPush(found.index, row.boxId, found.path, steps, () => {
      // 推到位后设置才生效
      this.volumeIndex[key] = index;
      this.settings.volumes[key] = index * 20;
      saveSettings(this.settings);
      this.stage.flash(plateMats.bgMat);
    });
  }

  private refreshProgressInfo(): void {
    const progress = loadProgress();
    if (this.progressInfo) {
      this.progressInfo.textContent = progress
        ? `当前关卡 ${progress.current} · ${new Date(progress.updatedAt).toLocaleString()}`
        : "暂无存档";
    }
  }

  /** 全屏在角色挤压开关后生效。 */
  private async applyFullscreen(): Promise<void> {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
    this.settings.fullscreen = !!document.fullscreenElement;
    saveSettings(this.settings);
    if (this.switchLever && this.switchBgMat) {
      this.switchLever.position.x = this.settings.fullscreen ? 0.2 : -0.2;
      (this.switchLever.material as THREE.MeshBasicMaterial).color.copy(
        this.settings.fullscreen ? ACCENT : LEVER_OFF,
      );
      this.stage.flash(this.switchBgMat);
    }
  }

  // ---------- 读取进度（DOM 面板） ----------

  private showLoad(): void {
    this.screen = "load";
    this.stage.setDim(1 - DIM_LEVEL);
    this.stage.walkAround({ x: 4, y: 4 });
    const progress = loadProgress();
    const panel = this.panel("读取进度");
    if (progress) {
      const info = document.createElement("div");
      info.className = "setting-note";
      info.textContent = `关卡 ${progress.current} · ${new Date(progress.updatedAt).toLocaleString()}`;
      const load = this.button("读取", () =>
        this.fadeToBlack(() => this.callbacks.onStartLevel(progress.current)),
      );
      const back = this.button("返回", () => this.dismissLoad());
      panel.append(info, this.row(load, back));
    } else {
      const info = document.createElement("div");
      info.className = "setting-note";
      info.textContent = "暂无存档";
      panel.append(info, this.row(this.button("返回", () => this.dismissLoad())));
    }
    const wrap = document.createElement("div");
    wrap.className = "settings";
    wrap.id = "load-panel";
    wrap.appendChild(panel);
    this.root.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add("visible"));
    this.kbItems = [...panel.querySelectorAll<HTMLElement>("button")].map((el) => ({
      hover: () => {},
      click: () => el.click(),
      el,
    }));
    this.kbIndex = null;
  }

  private dismissLoad(): void {
    this.root.querySelector("#load-panel")?.remove();
    this.stage.setDim(1);
    this.showMainScreen();
  }

  // ---------- 键盘 ----------

  private onKey(event: KeyboardEvent): void {
    if (this.transitioning) return;
    if (this.screen === "load" && event.key === "Escape") {
      this.dismissLoad();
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
        if (!this.transitioning) handlers.hover();
      },
      { signal },
    );
    button.addEventListener(
      "click",
      () => {
        if (!this.transitioning) handlers.click();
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

  private panel(title: string): HTMLElement {
    const panel = document.createElement("div");
    panel.className = "settings-page";
    const heading = document.createElement("h2");
    heading.textContent = title;
    panel.appendChild(heading);
    return panel;
  }

  private button(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.textContent = label;
    button.addEventListener("click", onClick, { signal: this.abort.signal });
    return button;
  }

  private row(...children: HTMLElement[]): HTMLElement {
    const row = document.createElement("div");
    row.className = "setting-row";
    row.append(...children);
    return row;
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
