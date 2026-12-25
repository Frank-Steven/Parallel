import { describe, expect, it } from "vitest";
import {
  buildPoemScrollTimeline,
  cameraCyForScreenY,
  poemViewHeightAt,
  screenYForWorldY,
} from "./poem-timeline";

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

  it("从当前 T 重建剩余段时原地接续且新距离下速度仍严格不超上限", () => {
    const startAt = 3000;
    const cyNow = tl.cyAt(startAt);
    const next = buildPoemScrollTimeline({
      startAtMs: startAt,
      startCy: cyNow,
      outroCy: 95,
      cruiseSpeed: 0.9,
      dwells: [
        { cy: 40, dwellMs: 3000, index: 1 },
        { cy: 80, dwellMs: 4000, index: 2 },
      ],
    });
    expect(next.cyAt(startAt)).toBeCloseTo(cyNow, 9);
    expect(next.dwells.map((d) => d.vignetteIndex)).toEqual([1, 2]);
    expect(next.cyAt(startAt)).toBe(cyNow);
    for (let t = startAt; t < next.scrollEndMs; t += 20) {
      const v = (next.cyAt(t + 20) - next.cyAt(t)) / 0.02;
      expect(v).toBeLessThanOrEqual(0.9 + 1e-6);
    }
    expect(next.cyAt(next.scrollEndMs)).toBe(95);
  });

  it("行程速度全程不超过巡航速度 0.9 格/秒，且长段存在恒定巡航平台", () => {
    const dt = 20; // ms
    let maxV = 0;
    for (let t = 0; t < tl.scrollEndMs; t += dt) {
      const v = (tl.cyAt(t + dt) - tl.cyAt(t)) / (dt / 1000);
      expect(v).toBeGreaterThanOrEqual(-1e-9);
      if (v > maxV) maxV = v;
    }
    expect(maxV).toBeLessThanOrEqual(0.9 + 1e-6);
    expect(maxV).toBeGreaterThan(0.88);

    // 第一段行程内的恒定平台段速度精确等于 0.9
    const firstTravel = tl.segments.find((s) => s.kind === "travel")!;
    expect(firstTravel.cruiseMs).toBeGreaterThan(1000);
    const midCruise = firstTravel.startMs + (firstTravel.rampMs ?? 0) + (firstTravel.cruiseMs ?? 0) / 2;
    const cruiseV = (tl.cyAt(midCruise + 50) - tl.cyAt(midCruise - 50)) / 0.1;
    expect(cruiseV).toBeCloseTo(0.9, 6);
  });

  it("cameraCyForScreenY 与 screenYForWorldY 往返精确且与起始 h 无关", () => {
    const cy = cameraCyForScreenY(-20, 300, 5.5, 0, 757);
    expect(screenYForWorldY(-20, cy, 5.5, 0, 757)).toBeCloseTo(300, 9);
    // 起始半高 19 与驻留半高 5.5 下同一 cy 在各自 h 处投影不同，但目标半高投影精确
    expect(screenYForWorldY(-20, cy, 19, 0, 757)).not.toBeCloseTo(300, 1);
  });

  it("view.h 曲线端点与单调收敛", () => {
    expect(poemViewHeightAt(0, 8, 5.5)).toBe(8);
    expect(poemViewHeightAt(2000, 8, 5.5)).toBe(5.5);
    expect(poemViewHeightAt(500, 8, 5.5)).toBeLessThan(8);
  });
});
