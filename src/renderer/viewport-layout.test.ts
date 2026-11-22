import { describe, expect, it, vi } from "vitest";
import { ViewportLayout, subsetId } from "./viewport-layout";
import type { ViewportRequest } from "./viewport-layout";

const req = (slotKey: string, w: number, h: number, focus = false): ViewportRequest => ({
  slotKey,
  mapId: slotKey,
  cells: { w, h },
  focus,
});

describe("ViewportLayout.solve（静态求解）", () => {
  const area = { x: 0, y: 0, w: 800, h: 600 };

  it("所有槽统一格宽：槽矩形尺寸 = 地图格数 × s*", () => {
    const solved = ViewportLayout.solve(
      [
        { key: "a", cells: { w: 5, h: 5 } },
        { key: "b", cells: { w: 8, h: 3 } },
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
        { key: "a", cells: { w: 5, h: 5 } },
        { key: "b", cells: { w: 5, h: 5 } },
        { key: "c", cells: { w: 4, h: 6 } },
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

  it("焦点槽优先排在左/上", () => {
    const solved = ViewportLayout.solve(
      [
        { key: "a", cells: { w: 5, h: 5 } },
        { key: "b", cells: { w: 5, h: 5 }, focus: true },
      ],
      area,
    )!;
    const a = solved.rects.get("a")!;
    const b = solved.rects.get("b")!;
    // 横排时焦点在左，竖排时焦点在上，二者必居其一
    expect(b.x < a.x || b.y < a.y).toBe(true);
  });

  it("极小区域：标准间距无解时间距让位，仍给出可行布局（不静默失败）", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const solved = ViewportLayout.solve(
        [
          { key: "a", cells: { w: 5, h: 5 } },
          { key: "b", cells: { w: 5, h: 5 } },
        ],
        { x: 0, y: 0, w: 10, h: 10 },
      );
      expect(solved).not.toBeNull();
      expect(solved!.scale).toBeGreaterThan(0);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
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
