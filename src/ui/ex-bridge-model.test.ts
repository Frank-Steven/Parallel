import { describe, expect, it } from "vitest";
import {
  BIG_BOUNDS,
  BRIDGE_ASSEMBLY_MS,
  I1_ISLAND,
  I2_ISLAND,
  JUNCTION_RECT,
  TRI_BY_ID,
  junctionViewRect,
  TRI_SPECS,
  buildBigTiles,
  collectWalkObstacles,
  exSlotVisual,
  resolveIslandBtnDir,
  resolveJunctionTriKey,
  revealProgressFor,
  segmentFullFloorCells,
  triangleWorldVertices,
  visibleTrisForView,
  walkTargetsForMode,
} from "./ex-bridge-model";
import { findPath } from "./way-finder";
import { containsCell } from "../renderer/geometry";
import { islandTiles } from "./tiles";
import type { Vec2 } from "../core/direction";

function mainTiles(): string[] {
  const divider = { minX: 6, minY: 1, maxX: 6, maxY: 12 };
  const mainRects = [3, 4, 5].flatMap((y) => [8, 12].map((x) => ({ minX: x, minY: y, maxX: x + 2, maxY: y })));
  const chalRects = [7, 8, 9].flatMap((y) => [8, 12].map((x) => ({ minX: x, minY: y, maxX: x + 2, maxY: y })));
  const home = { minX: 8, minY: 11, maxX: 10, maxY: 11 };
  const coll = { minX: 12, minY: 11, maxX: 14, maxY: 11 };
  return islandTiles(17, 14, (x, y) => {
    const c = { x, y };
    if (containsCell(divider, c)) return true;
    if (containsCell(home, c) || containsCell(coll, c)) return true;
    for (let ch = 0; ch < 10; ch++) {
      if (containsCell({ minX: 2, maxX: 4, minY: 2 + ch, maxY: 2 + ch }, c)) return true;
    }
    return [...mainRects, ...chalRects].some((r) => containsCell(r, c));
  });
}

function bfsOnTiles(tiles: readonly string[], from: Vec2, to: Vec2): Vec2[] {
  const obstacles = new Set(
    collectWalkObstacles(tiles, [...I1_ISLAND.buttonsWorld, ...I2_ISLAND.buttonsWorld]).map((c) => `${c.x},${c.y}`),
  );
  const blocked = (x: number, y: number) =>
    x < BIG_BOUNDS.minX || x > BIG_BOUNDS.maxX || y < BIG_BOUNDS.minY || y > BIG_BOUNDS.maxY || obstacles.has(`${x},${y}`);
  return findPath(blocked, from, to);
}

describe("ex-bridge-model 宽路窄路口地图与寻路", () => {
  it("路宽为 4 格、路口是紧凑 6×6 交叉段而非巨岛；stage 0 无桥 BFS 不可达", () => {
    const trunk = segmentFullFloorCells("trunk");
    expect(new Set(trunk.map((c) => c.x)).size).toBe(4);
    expect(JUNCTION_RECT.maxX - JUNCTION_RECT.minX + 1).toBe(6);
    expect(JUNCTION_RECT.maxY - JUNCTION_RECT.minY + 1).toBe(6);

    const t0 = buildBigTiles(mainTiles(), 0);
    for (let y = 14; y <= 20; y++) {
      for (const x of [8, 9, 10, 11]) expect(t0[y][x]).toBe(" ");
    }
    expect(bfsOnTiles(t0, { x: 3, y: 12 }, { x: 9, y: 23 })).toEqual([]);
  });

  it("stage 1：主左/主右走廊均可过桥到路口并走到 i1；i2 断口参差且 BFS 不可越过", () => {
    const t1 = buildBigTiles(mainTiles(), 1);
    expect(bfsOnTiles(t1, { x: 1, y: 12 }, { x: 9, y: 23 }).length).toBeGreaterThan(8);
    expect(bfsOnTiles(t1, { x: 15, y: 12 }, { x: 9, y: 23 }).length).toBeGreaterThan(8);
    const i1T = walkTargetsForMode("i1")[0].target;
    expect(bfsOnTiles(t1, { x: 9, y: 23 }, { x: i1T.minX, y: i1T.minY }).length).toBeGreaterThan(8);

    // i2 断口缺格不规则
    const rows: string[] = [];
    for (let y = 27; y <= 33; y++) {
      let r = "";
      for (let x = 8; x <= 11; x++) r += t1[y][x];
      rows.push(r);
    }
    const fullRows = rows.filter((r) => r === "....").length;
    expect(fullRows).toBe(0); // 每一排都不是完整 4 格矩形排，断口完全非矩形
    const i2T = walkTargetsForMode("i2")[0].target;
    expect(bfsOnTiles(t1, { x: 9, y: 25 }, { x: i2T.minX, y: i2T.minY })).toEqual([]);
  });

  it("stage 2：i2 桥补齐后所有路标双向路径均可 BFS 到达", () => {
    const t2 = buildBigTiles(mainTiles(), 2);
    const i1T = walkTargetsForMode("i1")[0].target;
    const i2T = walkTargetsForMode("i2")[0].target;
    const legs: [Vec2, Vec2][] = [
      [{ x: 1, y: 12 }, { x: 9, y: 23 }],
      [{ x: 15, y: 12 }, { x: 9, y: 23 }],
      [{ x: 9, y: 23 }, { x: i1T.minX, y: i1T.minY }],
      [{ x: 9, y: 23 }, { x: i2T.minX, y: i2T.minY }],
      [{ x: i1T.minX, y: i1T.minY }, { x: 9, y: 23 }],
      [{ x: i2T.minX, y: i2T.minY }, { x: 9, y: 23 }],
      [{ x: 9, y: 23 }, { x: 3, y: 12 }],
    ];
    for (const [f, t] of legs) {
      const p = bfsOnTiles(t2, f, t);
      expect(p.length, `${f.x},${f.y}->${t.x},${t.y}`).toBeGreaterThan(0);
    }
  });

  it("桥铺设量化进度 0 时未铺、1 时满铺、单调不减", () => {
    const countRows = (t: string[]) => {
      let n = 0;
      for (let y = 14; y <= 20; y++) for (let x = 8; x <= 11; x++) if (t[y][x] === ".") n++;
      return n;
    };
    expect(countRows(buildBigTiles(mainTiles(), 1, { trunk: 0 }))).toBe(0);
    expect(countRows(buildBigTiles(mainTiles(), 1, { trunk: 1 }))).toBe(segmentFullFloorCells("trunk").length);
    expect(countRows(buildBigTiles(mainTiles(), 1, { trunk: 0.4 }))).toBeLessThan(segmentFullFloorCells("trunk").length);
    expect(revealProgressFor(100, 100)).toBe(0);
    expect(revealProgressFor(100, 100 + BRIDGE_ASSEMBLY_MS)).toBe(1);
  });

  it("扁宽等腰比例（宽/高 > 2.4），且悬停/时间与位置变化下几何完全不变（防抽搐）", () => {
    for (const spec of TRI_SPECS) {
      const v = triangleWorldVertices(spec);
      const baseW = Math.hypot(v[1].x - v[2].x, v[1].y - v[2].y);
      const h = Math.hypot(v[0].x - (v[1].x + v[2].x) / 2, v[0].y - (v[1].y + v[2].y) / 2);
      expect(baseW / h).toBeGreaterThan(2.4);
      // 模型无 hover 位移接口，多次计算完全一致
      expect(triangleWorldVertices(spec)).toEqual(v);
    }
  });

  it("路口路标落在人行横道位（路口矩形外、支路地板内），且取景框完整覆盖路标与标签锚点", () => {
    const t2 = buildBigTiles(mainTiles(), 2);
    const view = junctionViewRect();
    for (const id of ["tri:to-main", "tri:to-i1", "tri:to-i2"] as const) {
      const spec = TRI_BY_ID[id];
      const c = spec.center;
      const inJunctionCells = c.x >= JUNCTION_RECT.minX && c.x <= JUNCTION_RECT.maxX && c.y >= JUNCTION_RECT.minY && c.y <= JUNCTION_RECT.maxY;
      expect(inJunctionCells, `${id} 不应在路口内部`).toBe(false);
      expect(t2[Math.round(c.y)][Math.round(c.x)]).toBe(".");
      expect(containsCell(view, c)).toBe(true);
      expect(containsCell(view, { x: c.x + spec.labelDir.x * 1.35, y: c.y + spec.labelDir.y * 1.35 })).toBe(true);
    }
  });

  it("路标显隐规则与路口键盘方向语义直观", () => {
    expect(visibleTrisForView("main", 1)).toEqual(["tri:bridge"]);
    expect(visibleTrisForView("junction", 1)).toEqual(["tri:to-main", "tri:to-i1"]);
    expect(visibleTrisForView("junction", 2)).toEqual(["tri:to-main", "tri:to-i1", "tri:to-i2"]);
    expect(visibleTrisForView("i1", 1)).toEqual(["tri:i1-back"]);
    expect(visibleTrisForView("i2", 2)).toEqual(["tri:i2-back"]);

    const vis1 = visibleTrisForView("junction", 1);
    expect(resolveJunctionTriKey("up", "tri:to-i1", vis1)).toBe("tri:to-main");
    expect(resolveJunctionTriKey("right", "tri:to-main", vis1)).toBe("tri:to-i1");
    expect(resolveJunctionTriKey("left", "tri:to-i1", vis1)).toBe("tri:to-main");
    // stage 1 时按 down 没有 to-i2 三角可见：原地停留而非跳到不可达项
    expect(resolveJunctionTriKey("down", "tri:to-main", vis1)).toBe("tri:to-main");
    const vis2 = visibleTrisForView("junction", 2);
    expect(resolveJunctionTriKey("down", "tri:to-main", vis2)).toBe("tri:to-i2");

    const nodes = [
      { slot: 0, x: 0, y: 0, enabled: true },
      { slot: 1, x: 3, y: 0, enabled: true },
    ];
    expect(resolveIslandBtnDir(nodes, 0, "right")).toBe(1);
    expect(exSlotVisual({ chapters: [{ id: "EX-1", title: "", levels: ["a.json"] }], names: {} } as never, 0, 0, 0, []).unlocked).toBe(false);
  });
});

describe("三角路标文案保持神秘（不直白报关卡/区域机制名）", () => {
  it("路标文案为意象短句，返回路标统一称来时的路", () => {
    const byId = Object.fromEntries(TRI_SPECS.map((t) => [t.id, t.label]));
    expect(byId["tri:bridge"]).toBe("风从下面来");
    expect(byId["tri:to-main"]).toBe("回到灯下");
    expect(byId["tri:to-i1"]).toBe("潮声在右");
    expect(byId["tri:to-i2"]).toBe("深处有回响");
    expect(byId["tri:i1-back"]).toBe("来时的路");
    expect(byId["tri:i2-back"]).toBe("来时的路");
    for (const t of TRI_SPECS) expect(t.label).not.toMatch(/EX-|返回路口|下桥/);
  });
});
