import { describe, expect, it } from "vitest";
import { ViewportLayout, subsetId } from "./viewport-layout";
import type { ViewportRequest } from "./viewport-layout";

const req = (slotKey: string, w: number, h: number, order = 0): ViewportRequest => ({
  slotKey,
  mapId: slotKey,
  cells: { w, h },
  order,
});

describe("ViewportLayout.solve（静态求解）", () => {
  const area = { x: 0, y: 0, w: 800, h: 600 };

  it("所有槽统一格宽：槽矩形尺寸 = 地图格数 × s*", () => {
    const solved = ViewportLayout.solve(
      [
        { key: "a", cells: { w: 5, h: 5 }, order: 0 },
        { key: "b", cells: { w: 8, h: 3 }, order: 1 },
      ],
      area,
    )!;
    expect(solved).not.toBeNull();
    for (const [key, cells] of [
      ["a", { w: 5, h: 5 }],
      ["b", { w: 8, h: 3 }],
    ] as const) {
      const rect = solved.rects.get(key)!;
      expect(rect.w).toBeCloseTo(cells.w * solved.scale, 6);
      expect(rect.h).toBeCloseTo(cells.h * solved.scale, 6);
    }
  });

  it("槽矩形互不重叠（含间距）", () => {
    const solved = ViewportLayout.solve(
      [
        { key: "a", cells: { w: 5, h: 5 }, order: 0 },
        { key: "b", cells: { w: 5, h: 5 }, order: 1 },
        { key: "c", cells: { w: 4, h: 6 }, order: 2 },
      ],
      area,
    )!;
    const rects = [...solved.rects.values()];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(0);
      }
    }
  });

  it("布局次序小的槽优先排在左/上", () => {
    const solved = ViewportLayout.solve(
      [
        { key: "a", cells: { w: 5, h: 5 }, order: 1 },
        { key: "b", cells: { w: 5, h: 5 }, order: 0 },
      ],
      area,
    )!;
    const a = solved.rects.get("a")!;
    const b = solved.rects.get("b")!;
    // 横排时次序小的在左，竖排时次序小的在上，二者必居其一
    expect(b.x < a.x || b.y < a.y).toBe(true);
  });

  it("排列方案与请求的到达顺序无关（同一成员集同一比例恒同布局）", () => {
    // 3-6 回归：焦点随跨图移动翻转曾让悖论图换边（从左侧重新滑入）——
    // 次序锚定声明顺序后，到达顺序不同排列也相同
    const forward = ViewportLayout.solve(
      [
        { key: "m", cells: { w: 11, h: 9 }, order: 0 },
        { key: "t", cells: { w: 5, h: 5 }, order: 1 },
      ],
      area,
    )!;
    const reversed = ViewportLayout.solve(
      [
        { key: "t", cells: { w: 5, h: 5 }, order: 1 },
        { key: "m", cells: { w: 11, h: 9 }, order: 0 },
      ],
      area,
    )!;
    for (const key of ["m", "t"]) {
      expect(reversed.rects.get(key)).toEqual(forward.rects.get(key));
    }
    // 次序小的 m 恒在左，t 恒在右
    expect(forward.rects.get("t")!.x).toBeGreaterThan(forward.rects.get("m")!.x);
  });

  it("尺度不变：同一长宽比下排列方案（相对位置与相对尺寸）相同", () => {
    const entries = [
      { key: "a", cells: { w: 5, h: 5 }, order: 0 },
      { key: "b", cells: { w: 8, h: 3 }, order: 1 },
      { key: "c", cells: { w: 4, h: 6 }, order: 2 },
    ];
    const big = ViewportLayout.solve(entries, { x: 0, y: 0, w: 1200, h: 600 })!;
    const small = ViewportLayout.solve(entries, { x: 0, y: 0, w: 400, h: 200 })!;
    for (const { key } of entries) {
      const rb = big.rects.get(key)!;
      const rs = small.rects.get(key)!;
      // 归一化到各自区域后，相对位置与尺寸逐槽一致
      expect(rs.x / 400).toBeCloseTo(rb.x / 1200, 6);
      expect(rs.y / 200).toBeCloseTo(rb.y / 600, 6);
      expect(rs.w / 400).toBeCloseTo(rb.w / 1200, 6);
      expect(rs.h / 200).toBeCloseTo(rb.h / 600, 6);
    }
    // 统一格宽随区域短边等比缩放（180 / 540 = 1/3）
    expect(small.scale / big.scale).toBeCloseTo(1 / 3, 6);
  });

  it("极小区域仍给出可行布局（不静默失败）", () => {
    const solved = ViewportLayout.solve(
      [
        { key: "a", cells: { w: 5, h: 5 }, order: 0 },
        { key: "b", cells: { w: 5, h: 5 }, order: 1 },
      ],
      { x: 0, y: 0, w: 10, h: 10 },
    );
    expect(solved).not.toBeNull();
    expect(solved!.scale).toBeGreaterThan(0);
  });
});

describe("ViewportLayout（实例行为）", () => {
  it("冷启动直接落在最终布局（不做可见滑动）", () => {
    const layout = new ViewportLayout();
    layout.resize(800, 600);
    layout.setRequests([req("a", 5, 5), req("b", 5, 5)]);
    for (const plan of layout.tick(0.016)) {
      expect(plan.rect.x).toBeGreaterThanOrEqual(0);
      expect(plan.rect.y).toBeGreaterThanOrEqual(0);
      expect(plan.rect.x + plan.rect.w).toBeLessThanOrEqual(1);
      expect(plan.rect.y + plan.rect.h).toBeLessThanOrEqual(1);
    }
  });

  it("局内新增的槽从屏幕边缘外滑入", () => {
    const layout = new ViewportLayout();
    layout.resize(800, 600);
    layout.setRequests([req("a", 5, 5)]);
    layout.tick(0.016);
    layout.setRequests([req("a", 5, 5), req("b", 5, 5)]);
    // dt=0：槽矩形尚未移动，新槽应仍在画布之外
    const plans = layout.tick(0);
    const b = plans.find((p) => p.key === "b")!;
    const outside =
      b.rect.x >= 1 || b.rect.x + b.rect.w <= 0 || b.rect.y >= 1 || b.rect.y + b.rect.h <= 0;
    expect(outside).toBe(true);
  });

  it("退出槽滑出屏幕后被移除", () => {
    const layout = new ViewportLayout();
    layout.resize(800, 600);
    layout.setRequests([req("a", 5, 5), req("b", 5, 5)]);
    layout.tick(0.016);
    layout.setRequests([req("a", 5, 5)]);
    let plans = layout.tick(0.016);
    for (let i = 0; i < 600 && plans.some((p) => p.key === "b"); i++) {
      plans = layout.tick(0.016);
    }
    expect(plans.map((p) => p.key)).toEqual(["a"]);
  });

  it("clear 后再次 setRequests 按冷启动直接落位（不沿用旧槽）", () => {
    const layout = new ViewportLayout();
    layout.resize(800, 600);
    layout.setRequests([req("a", 5, 5)]);
    layout.tick(0.016);
    layout.clear();
    layout.setRequests([req("a", 5, 5)]);
    for (const plan of layout.tick(0.016)) {
      expect(plan.rect.x).toBeGreaterThanOrEqual(0);
      expect(plan.rect.x + plan.rect.w).toBeLessThanOrEqual(1);
    }
  });
});

describe("subsetId（成员集标识）", () => {
  it("含冒号的键不会把不同成员集拼成同一串", () => {
    expect(subsetId(["a:b", "c"])).not.toBe(subsetId(["a", "b:c"]));
  });

  it("与顺序无关", () => {
    expect(subsetId(["a", "b"])).toBe(subsetId(["b", "a"]));
  });
});
