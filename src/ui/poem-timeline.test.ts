import { describe, expect, it } from "vitest";
import { buildPoemScrollTimeline, poemViewHeightAt, withTimelineAnchors } from "./poem-timeline";

describe("buildPoemScrollTimeline", () => {
  const tl = buildPoemScrollTimeline({
    startCy: 0,
    outroCy: 60,
    cruiseSpeed: 0.9,
    dwells: [
      { cy: 12, dwellMs: 5000 },
      { cy: 28, dwellMs: 4000 },
      { cy: 43, dwellMs: 6000 },
    ],
  });

  it("cy(T) 端点精确且全程单调不减", () => {
    expect(tl.cyAt(-100)).toBe(0);
    expect(tl.cyAt(0)).toBe(0);
    expect(tl.cyAt(tl.scrollEndMs)).toBe(60);
    expect(tl.cyAt(tl.scrollEndMs + 9999)).toBe(60);
    let prev = -Infinity;
    for (let t = 0; t <= tl.scrollEndMs + 500; t += 25) {
      const v = tl.cyAt(t);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it("驻留区间严格停住（速度为 0），区间互不重叠且预挂载早于开播", () => {
    expect(tl.dwells.length).toBe(3);
    const expectedCy = [12, 28, 43];
    tl.dwells.forEach((seg, i) => {
      expect(tl.cyAt(seg.startMs)).toBeCloseTo(expectedCy[i], 9);
      expect(tl.cyAt(seg.endMs)).toBeCloseTo(expectedCy[i], 9);
      expect(tl.cyAt((seg.startMs + seg.endMs) / 2)).toBeCloseTo(expectedCy[i], 9);
      expect(seg.endMs - seg.startMs).toBeCloseTo([5000, 4000, 6000][i], 6);
      expect(seg.mountAtMs).toBeLessThan(seg.startMs);
    });
    for (let i = 1; i < tl.dwells.length; i++) {
      expect(tl.dwells[i].startMs).toBeGreaterThan(tl.dwells[i - 1].endMs);
    }
  });

  it("锚点顺序退化时仍保持单调并限制最终终点", () => {
    const messy = buildPoemScrollTimeline({
      startCy: 10,
      outroCy: 5,
      dwells: [
        { cy: 2, dwellMs: 1000 },
        { cy: 30, dwellMs: 1000 },
      ],
    });
    expect(messy.outroCy).toBeGreaterThanOrEqual(30);
    expect(messy.cyAt(0)).toBe(10);
    let prev = -Infinity;
    for (let t = 0; t <= messy.scrollEndMs; t += 10) {
      const v = messy.cyAt(t);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it("withTimelineAnchors 保留时间窗口不变并替换 cy 锚点", () => {
    const next = withTimelineAnchors(tl, [5, 15, 30, 50, 80]);
    expect(next.scrollEndMs).toBe(tl.scrollEndMs);
    next.dwells.forEach((seg, i) => {
      expect(seg.startMs).toBe(tl.dwells[i].startMs);
      expect(seg.endMs).toBe(tl.dwells[i].endMs);
      expect(next.cyAt(seg.startMs)).toBe([15, 30, 50][i]);
    });
    expect(next.cyAt(next.scrollEndMs)).toBe(80);
  });

  it("view.h 曲线端点与单调收敛", () => {
    expect(poemViewHeightAt(0, 8, 5.5)).toBe(8);
    expect(poemViewHeightAt(2000, 8, 5.5)).toBe(5.5);
    expect(poemViewHeightAt(500, 8, 5.5)).toBeLessThan(8);
  });
});
