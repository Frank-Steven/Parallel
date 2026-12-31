import type { Rect } from "../renderer/geometry";
import type { Vec2 } from "../core/direction";
import { exButtonLabel, exPackUnlocked, exUrl } from "./ex-levels";
import type { ExManifest } from "./ex-levels";

/**
 * 选关大地图（主线岛 + 4 格宽砖块路 + 6×6 交叉段 T 字路口 + 两座拓展岛共用一张连续 tiles 地图）：
 * - tiles 字符：'.' = 可走地板格；'#' = 实体墙块；' ' = 星野虚空（不画几何、寻路阻挡）。
 * - 路与路口全部用 '.' 地图块铺成；断口由缺砖残端的参差地图块构成。
 * - 所有三角形路标位置固定（悬停/聚焦绝不位移），位置与方向语义一致。
 */

export const MAIN_COLS = 17;
export const MAIN_ROWS = 14;
export const ROAD_W = 4;

// 主路（竖向 4 格宽，中心 x=9.5）
export const TRUNK_COLS = [8, 9, 10, 11];
export const TRUNK_ROWS = [14, 15, 16, 17, 18, 19, 20];

// 路口交叉段（6×6 普通路面加宽段，中央即未来彩蛋位置）
export const JUNCTION_RECT: Rect = { minX: 7, minY: 21, maxX: 12, maxY: 26 };

// 右支路（去 i1）与 i1 岛
export const I1_BRANCH_ROWS = [22, 23, 24, 25];
export const I1_BRANCH_COLS = [13, 14, 15, 16, 17, 18, 19, 20, 21, 22]; // 路口右边 x=12 外到 i1 左边 x=23 之间
export const I1_ORIGIN: Vec2 = { x: 23, y: 19 };

// 下支路（去 i2）与 i2 岛（与主路同一竖直轴线 x=8..11，形成上/右/下三方向规整路口）
export const I2_BRANCH_COLS = [8, 9, 10, 11];
export const I2_BRANCH_ROWS = [27, 28, 29, 30, 31, 32, 33];
export const I2_ORIGIN: Vec2 = { x: 2, y: 34 };

export const BIG_COLS = 38; // x: 0..37
export const BIG_ROWS = 44; // y: 0..43
export const BIG_BOUNDS: Rect = { minX: 0, minY: 0, maxX: BIG_COLS - 1, maxY: BIG_ROWS - 1 };

interface LocalBuild {
  localTiles: string[];
  buttonsWorld: Rect[];
  headerWorld: Rect;
  subHeaderWorld: Rect;
  standWorld: Rect;
}

function buildIslandLocal(
  cols: number,
  rows: number,
  localRects: Rect[],
  doorLocalCells: Vec2[],
  standLocal: Rect,
  origin: Vec2,
): LocalBuild {
  const doorSet = new Set(doorLocalCells.map((c) => `${c.x},${c.y}`));
  const localTiles: string[] = [];
  for (let y = 0; y < rows; y++) {
    let row = "";
    for (let x = 0; x < cols; x++) {
      const border = x === 0 || y === 0 || x === cols - 1 || y === rows - 1;
      const isWall = border && !doorSet.has(`${x},${y}`);
      row += isWall ? "#" : ".";
    }
    localTiles.push(row);
  }
  return {
    localTiles,
    buttonsWorld: localRects.map((r) => ({
      minX: r.minX + origin.x,
      maxX: r.maxX + origin.x,
      minY: r.minY + origin.y,
      maxY: r.maxY + origin.y,
    })),
    headerWorld: { minX: origin.x + 1, maxX: origin.x + cols - 2, minY: origin.y, maxY: origin.y },
    subHeaderWorld: { minX: origin.x + 1, maxX: origin.x + cols - 2, minY: origin.y + 1, maxY: origin.y + 1 },
    standWorld: {
      minX: standLocal.minX + origin.x,
      maxX: standLocal.maxX + origin.x,
      minY: standLocal.minY + origin.y,
      maxY: standLocal.maxY + origin.y,
    },
  };
}

export interface ExIslandLayout {
  localTiles: string[];
  buttonsWorld: Rect[];
  headerWorld: Rect;
  subHeaderWorld: Rect;
  standWorld: Rect;
  viewRect: Rect;
  origin: Vec2;
  cols: number;
  rows: number;
}

const I1_LOCAL_RECTS: Rect[] = [2, 4, 6].flatMap((y) =>
  [1, 5, 9].map((x) => ({ minX: x, maxX: x + 2, minY: y, maxY: y })),
);
const I1_DOOR_LOCAL: Vec2[] = I1_BRANCH_ROWS.map((wy) => ({ x: 0, y: wy - I1_ORIGIN.y }));

// i2 按钮宽 2 格、列步长 3（列间留走道 x=3,6,9,12 纵向贯通）
const I2_LOCAL_RECTS: Rect[] = [2, 5].flatMap((y) =>
  [1, 4, 7, 10, 13].map((x) => ({ minX: x, maxX: x + 1, minY: y, maxY: y })),
);
const I2_DOOR_LOCAL: Vec2[] = I2_BRANCH_COLS.map((wx) => ({ x: wx - I2_ORIGIN.x, y: 0 }));

function toIslandLayout(cols: number, rows: number, origin: Vec2, rects: Rect[], doors: Vec2[], standLocal: Rect): ExIslandLayout {
  const b = buildIslandLocal(cols, rows, rects, doors, standLocal, origin);
  return {
    ...b,
    origin,
    cols,
    rows,
    viewRect: {
      minX: origin.x - 0.5,
      minY: origin.y - 0.5,
      maxX: origin.x + cols - 0.5,
      maxY: origin.y + rows - 0.5,
    },
  };
}

export const I1_ISLAND: ExIslandLayout = toIslandLayout(
  13,
  9,
  I1_ORIGIN,
  I1_LOCAL_RECTS,
  I1_DOOR_LOCAL,
  { minX: 3, minY: 7, maxX: 10, maxY: 7 },
);

export const I2_ISLAND: ExIslandLayout = toIslandLayout(
  17,
  8,
  I2_ORIGIN,
  I2_LOCAL_RECTS,
  I2_DOOR_LOCAL,
  { minX: 4, minY: 6, maxX: 13, maxY: 6 },
);

export type BridgeSegment = "trunk" | "i1" | "i2";

export function segmentFullFloorCells(segment: BridgeSegment): Vec2[] {
  if (segment === "trunk") return TRUNK_ROWS.flatMap((y) => TRUNK_COLS.map((x) => ({ x, y })));
  if (segment === "i1") return I1_BRANCH_COLS.flatMap((x) => I1_BRANCH_ROWS.map((y) => ({ x, y })));
  return I2_BRANCH_ROWS.flatMap((y) => I2_BRANCH_COLS.map((x) => ({ x, y })));
}

/** i2 断桥在地图块层面的参差残端（其余格为虚空 ' '，BFS 不可跨越） */
export function segmentBrokenFloorCells(segment: BridgeSegment): Vec2[] {
  if (segment !== "i2") return [];
  const set = new Set<string>();
  const put = (x: number, y: number) => set.add(`${x},${y}`);
  // 上端（靠路口）：y=27 铺 3 格缺右、y=28 缩成左 2 格、y=29 剩 1 格尖断板
  put(8, 27); put(9, 27); put(10, 27);
  put(8, 28); put(9, 28);
  put(9, 29);
  // 下端（靠 i2 岛）：y=32 残右 2 格、y=33 残右 3 格（与上端交错错位）
  put(10, 32); put(11, 32);
  put(9, 33); put(10, 33); put(11, 33);
  return segmentFullFloorCells("i2").filter((c) => set.has(`${c.x},${c.y}`));
}

export function buildBigTiles(
  baseMainTiles: readonly string[],
  stage: 0 | 1 | 2,
  revealProgress?: Partial<Record<BridgeSegment, number>>,
): string[] {
  const grid: string[][] = Array.from({ length: BIG_ROWS }, () => Array.from({ length: BIG_COLS }, () => " "));

  for (let y = 0; y < MAIN_ROWS; y++) {
    for (let x = 0; x < MAIN_COLS; x++) grid[y][x] = baseMainTiles[y]?.[x] ?? "#";
  }
  // 主岛南墙门洞/桥头平台：x=5..12 一格高的宽门厅，让主岛隔墙两侧走廊都能走到 4 格宽主路
  for (let x = 5; x <= 12; x++) grid[13][x] = ".";

  const placeIsland = (isl: ExIslandLayout) => {
    for (let y = 0; y < isl.rows; y++) {
      for (let x = 0; x < isl.cols; x++) {
        grid[isl.origin.y + y][isl.origin.x + x] = isl.localTiles[y][x];
      }
    }
  };
  placeIsland(I1_ISLAND);
  placeIsland(I2_ISLAND);

  if (stage >= 1) {
    for (let y = JUNCTION_RECT.minY; y <= JUNCTION_RECT.maxY; y++) {
      for (let x = JUNCTION_RECT.minX; x <= JUNCTION_RECT.maxX; x++) grid[y][x] = ".";
    }
  }

  const laySegment = (seg: BridgeSegment, connected: boolean) => {
    const full = segmentFullFloorCells(seg);
    if (connected) {
      const p = Math.max(0, Math.min(1, revealProgress?.[seg] ?? 1));
      for (const c of full) {
        const orderT =
          seg === "i1"
            ? (c.x - I1_BRANCH_COLS[0]) / Math.max(I1_BRANCH_COLS.length - 1, 1)
            : seg === "i2"
              ? (c.y - I2_BRANCH_ROWS[0]) / Math.max(I2_BRANCH_ROWS.length - 1, 1)
              : (c.y - TRUNK_ROWS[0]) / Math.max(TRUNK_ROWS.length - 1, 1);
        if (p >= 1 || orderT < p - 1e-6) grid[c.y][c.x] = ".";
      }
    } else {
      for (const c of segmentBrokenFloorCells(seg)) {
        if (grid[c.y][c.x] === " ") grid[c.y][c.x] = ".";
      }
    }
  };

  laySegment("trunk", stage >= 1);
  laySegment("i1", stage >= 1);
  laySegment("i2", stage >= 2);

  return grid.map((row) => row.join(""));
}

export function collectWalkObstacles(tiles: readonly string[], extraSolidRects: readonly Rect[] = []): Vec2[] {
  const out = new Map<string, Vec2>();
  tiles.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== ".") out.set(`${x},${y}`, { x, y });
    }
  });
  for (const r of extraSolidRects) {
    for (let y = r.minY; y <= r.maxY; y++) {
      for (let x = r.minX; x <= r.maxX; x++) {
        out.set(`${x},${y}`, { x, y });
      }
    }
  }
  return [...out.values()];
}

// ---------------- 扁宽等腰三角路标（固定位置不随悬停移动） ----------------

export type TriId =
  | "tri:bridge"
  | "tri:to-main"
  | "tri:to-i1"
  | "tri:to-i2"
  | "tri:i1-back"
  | "tri:i2-back";

export type ViewMode = "main" | "junction" | "i1" | "i2";

export interface TriSpec {
  id: TriId;
  center: Vec2;
  dir: Vec2;
  baseWidth: number;
  length: number;
  label: string;
  labelDir: Vec2;
  targetView: ViewMode;
}

// 扁平宽等腰比例：baseWidth ≈ 2.9 / length ≈ 1.0（约 3:1 扁宽造型）
export const TRI_SPECS: readonly TriSpec[] = [
  {
    id: "tri:bridge",
    center: { x: 9.5, y: 15.3 },
    dir: { x: 0, y: 1 },
    baseWidth: 3.3,
    length: 0.9,
    label: "风从下面来",
    labelDir: { x: 0, y: -1 },
    targetView: "junction",
  },
  {
    // 北口人行横道位：主路桥面 y=20 横断过路，紧贴路口北边线（y=20.5）外侧
    id: "tri:to-main",
    center: { x: 9.5, y: 19.8 },
    dir: { x: 0, y: -1 },
    baseWidth: 3.3,
    length: 0.9,
    label: "回到灯下",
    labelDir: { x: 0, y: -1 },
    targetView: "main",
  },
  {
    // 东口人行横道位：i1 支路 x=13/14 横断过路，紧贴路口东边线（x=12.5）外侧
    id: "tri:to-i1",
    center: { x: 13.6, y: 23.5 },
    dir: { x: 1, y: 0 },
    baseWidth: 3.3,
    length: 0.9,
    label: "潮声在右",
    labelDir: { x: 1, y: 0 },
    targetView: "i1",
  },
  {
    // 南口人行横道位：i2 支路 y=27/28 横断过路，紧贴路口南边线（y=26.5）外侧
    id: "tri:to-i2",
    center: { x: 9.5, y: 27.3 },
    dir: { x: 0, y: 1 },
    baseWidth: 3.3,
    length: 0.9,
    label: "深处有回响",
    labelDir: { x: 0, y: 1 },
    targetView: "i2",
  },
  {
    id: "tri:i1-back",
    center: { x: 22.0, y: 23.5 },
    dir: { x: -1, y: 0 },
    baseWidth: 2.7,
    length: 0.95,
    label: "来时的路",
    labelDir: { x: 0, y: 1 },
    targetView: "junction",
  },
  {
    id: "tri:i2-back",
    center: { x: 9.5, y: 32.8 },
    dir: { x: 0, y: -1 },
    baseWidth: 2.7,
    length: 0.95,
    label: "来时的路",
    labelDir: { x: 0, y: -1 },
    targetView: "junction",
  },
];

export const TRI_BY_ID: Record<TriId, TriSpec> = Object.fromEntries(
  TRI_SPECS.map((s) => [s.id, s]),
) as Record<TriId, TriSpec>;

export function visibleTrisForView(mode: ViewMode, stage: 0 | 1 | 2): TriId[] {
  if (mode === "main") return stage >= 1 ? ["tri:bridge"] : [];
  if (mode === "junction") {
    return [
      "tri:to-main",
      ...(exPackUnlocked(0, stage) ? (["tri:to-i1"] as TriId[]) : []),
      ...(exPackUnlocked(1, stage) ? (["tri:to-i2"] as TriId[]) : []),
    ];
  }
  if (mode === "i1") return ["tri:i1-back"];
  return ["tri:i2-back"];
}

/**
 * 三角形世界顶点：完全不随悬停/聚焦位移或缩放（只由固定位置、朝向、扁宽参数决定），
 * 从几何上杜绝「悬停→位移→脱离命中→离开→复位」的抽搐循环。高亮只改颜色。
 */
export function triangleWorldVertices(spec: TriSpec): Vec2[] {
  const u = spec.dir;
  const n = { x: -u.y, y: u.x };
  const halfBase = spec.baseWidth / 2;
  const halfLen = spec.length / 2;
  return [
    { x: spec.center.x + u.x * halfLen, y: spec.center.y + u.y * halfLen },
    { x: spec.center.x - u.x * halfLen + n.x * halfBase, y: spec.center.y - u.y * halfLen + n.y * halfBase },
    { x: spec.center.x - u.x * halfLen - n.x * halfBase, y: spec.center.y - u.y * halfLen - n.y * halfBase },
  ];
}

export function mainViewRect(stage: 0 | 1 | 2): Rect {
  if (stage === 0) return { minX: 0, minY: 0, maxX: MAIN_COLS - 1, maxY: MAIN_ROWS - 1 };
  return { minX: -0.5, minY: -0.4, maxX: MAIN_COLS - 0.5, maxY: 16.4 };
}

export function junctionViewRect(): Rect {
  // 框住三方向人行横道路标（含沿道路前方的文字标签）与中间路口空地；两座拓展岛均在画面外
  return { minX: 3.7, minY: 17.6, maxX: 15.9, maxY: 29.6 };
}

export function viewRectForMode(mode: ViewMode, stage: 0 | 1 | 2): Rect {
  if (mode === "main") return mainViewRect(stage);
  if (mode === "junction") return junctionViewRect();
  if (mode === "i1") return I1_ISLAND.viewRect;
  return I2_ISLAND.viewRect;
}

export function walkFollowRect(charsRect: Rect): Rect {
  return {
    minX: charsRect.minX - 1.5,
    minY: charsRect.minY - 1.5,
    maxX: charsRect.maxX + 1.5,
    maxY: charsRect.maxY + 1.5,
  };
}

export function walkTargetsForMode(mode: ViewMode): { target: Rect; region: Rect }[] {
  if (mode === "main") {
    return [
      { target: { minX: 1, minY: 12, maxX: 5, maxY: 12 }, region: { minX: 1, minY: 1, maxX: 5, maxY: 12 } },
      { target: { minX: 12, minY: 12, maxX: 15, maxY: 12 }, region: { minX: 11, minY: 1, maxX: 15, maxY: 12 } },
    ];
  }
  if (mode === "junction") {
    // 路口路缘两侧干净路面格（各自留在 6×6 路口交叉段内、错开中央区域）
    return [
      { target: { minX: 7, minY: 22, maxX: 8, maxY: 24 }, region: { minX: 7, minY: 21, maxX: 9, maxY: 26 } },
      { target: { minX: 11, minY: 21, maxX: 12, maxY: 23 }, region: { minX: 10, minY: 21, maxX: 12, maxY: 26 } },
    ];
  }
  const isl = mode === "i1" ? I1_ISLAND : I2_ISLAND;
  const r = isl.standWorld;
  return [
    { target: { minX: r.minX, minY: r.minY, maxX: r.minX + 2, maxY: r.maxY }, region: r },
    { target: { minX: r.maxX - 2, minY: r.minY, maxX: r.maxX, maxY: r.maxY }, region: r },
  ];
}

export const BRIDGE_ASSEMBLY_MS = 1_600;

export function revealProgressFor(startMs: number | undefined, nowMs: number): number {
  if (startMs === undefined) return 1;
  const u = (nowMs - startMs) / BRIDGE_ASSEMBLY_MS;
  return Math.max(0, Math.min(1, u));
}

export interface ExSlotVisual {
  file: string;
  url: string;
  unlocked: boolean;
  cleared: boolean;
  label: string;
}

export function exSlotVisual(
  ex: ExManifest,
  pack: 0 | 1,
  slot: number,
  stage: 0 | 1 | 2,
  cleared: Iterable<string>,
): ExSlotVisual {
  const ch = ex.chapters[pack];
  const file = ch?.levels[slot] ?? "";
  const url = file ? exUrl(file) : "";
  const done = new Set(cleared);
  const unlocked =
    exPackUnlocked(pack, stage) &&
    slot < (ch?.levels.length ?? 0) &&
    (ch?.levels.slice(0, slot).every((f) => done.has(exUrl(f))) ?? false);
  return {
    file,
    url,
    unlocked,
    cleared: Boolean(url && done.has(url)),
    label: exButtonLabel(ex, pack, slot, file),
  };
}

export function defaultExLevelFocus(
  ex: ExManifest,
  pack: 0 | 1,
  stage: 0 | 1 | 2,
  cleared: Iterable<string>,
): number {
  const ch = ex.chapters[pack];
  if (!ch) return 0;
  for (let i = 0; i < ch.levels.length; i++) {
    const v = exSlotVisual(ex, pack, i, stage, cleared);
    if (v.unlocked && !v.cleared) return i;
  }
  return 0;
}

export type NavDir = "up" | "down" | "left" | "right";

export function resolveIslandBtnDir(
  nodes: readonly { slot: number; x: number; y: number; enabled: boolean }[],
  currentSlot: number,
  dir: NavDir,
): number | null {
  const cur = nodes.find((n) => n.slot === currentSlot);
  if (!cur) return nodes.find((n) => n.enabled)?.slot ?? null;
  const dx = dir === "left" ? -1 : dir === "right" ? 1 : 0;
  const dy = dir === "up" ? -1 : dir === "down" ? 1 : 0;
  let best: { slot: number } | null = null;
  let bestScore = Infinity;
  for (const n of nodes) {
    if (n.slot === currentSlot || !n.enabled) continue;
    const ox = n.x - cur.x;
    const oy = n.y - cur.y;
    const primary = ox * dx + oy * dy;
    const secondary = dx !== 0 ? Math.abs(oy) : Math.abs(ox);
    if (primary <= 0.1 || secondary > primary * 1.3) continue;
    const score = primary + secondary * 1.35;
    if (score < bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best ? best.slot : null;
}

/**
 * 路口三角键盘方向导航：方向键语义直接对应路标方向（上→朝上的回主线路标、下→朝下的去 i2 路标、
 * 右→朝右的去 i1 路标、左→从右侧支路回到朝上的主线路标），未显示的方向路标自动回退，绝不会反向横跳。
 */
export function resolveJunctionTriKey(dir: NavDir, current: TriId, visibleIds: readonly TriId[]): TriId {
  const has = (id: TriId) => visibleIds.includes(id);
  if (dir === "up") return has("tri:to-main") ? "tri:to-main" : current;
  if (dir === "down") return has("tri:to-i2") ? "tri:to-i2" : current;
  if (dir === "right") return has("tri:to-i1") ? "tri:to-i1" : current;
  // left
  if (current === "tri:to-i1" && has("tri:to-main")) return "tri:to-main";
  if (current === "tri:to-i2" && has("tri:to-i1")) return "tri:to-i1";
  return current;
}
