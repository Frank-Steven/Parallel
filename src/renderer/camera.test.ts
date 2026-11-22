import { describe, expect, it } from "vitest";
import { Camera } from "./camera";
import type { Rect } from "./geometry";

const TARGET: Rect = { minX: 0, minY: 0, maxX: 4, maxY: 3 }; // 5×4 格

describe("Camera 取景数学", () => {
  it("追踪范围不足 3×3 时放大到 3×3，并含留白", () => {
    const camera = new Camera();
    camera.setTarget(() => ({ minX: 0, minY: 0, maxX: 0, maxY: 0 }), true, 1);
    const view = camera.viewRect(1);
    // 半高 = 3/2 + padding(1) = 2.5
    expect(view.maxY - view.minY).toBeCloseTo(5, 6);
  });

  it("宽屏按目标高度取景（宽度富余）", () => {
    const camera = new Camera();
    camera.setTarget(() => TARGET, true, 2);
    const view = camera.viewRect(2);
    // 半高 = max(4, 5/2)/2 + 1 = 3
    expect((view.maxY - view.minY) / 2).toBeCloseTo(3, 6);
    expect((view.minY + view.maxY) / 2).toBeCloseTo(1.5, 6);
    expect((view.minX + view.maxX) / 2).toBeCloseTo(2, 6);
  });

  it("immediate 就位后 settled 为 true", () => {
    const camera = new Camera();
    camera.setTarget(() => TARGET, true, 2);
    expect(camera.settled(2)).toBe(true);
  });

  it("previewRect 与 immediate 就位后的视野一致", () => {
    const camera = new Camera();
    const preview = camera.previewRect(TARGET, 2);
    camera.setTarget(() => TARGET, true, 2);
    const view = camera.viewRect(2);
    expect(view).toEqual(preview);
  });

  it("取景有效区缩小：视野按比例放大，镜头中心反向偏移", () => {
    const camera = new Camera();
    camera.framing = { x: 0, y: 0.5, w: 1, h: 0.5 }; // 下半屏有效
    camera.setTarget(() => TARGET, true, 2);
    const view = camera.viewRect(2);
    // 半高 = max(4/0.5, 5/2)/2 + 1 = 5
    expect((view.maxY - view.minY) / 2).toBeCloseTo(5, 6);
    // 有效区中心 NDC：ny = 1 - (0.5+0.25)*2 = -0.5 → cy = 1.5 + (-0.5)*5 = -1
    expect((view.minY + view.maxY) / 2).toBeCloseTo(-1, 6);
  });

  it("平移限速：单帧移动不超过 maxPanSpeed × dt", () => {
    const camera = new Camera();
    camera.motion = { focusSpeed: 1000, maxPanSpeed: 10, maxZoomSpeed: 1000 };
    camera.setTarget(() => TARGET, true, 1);
    const before = camera.viewRect(1);
    camera.setTarget(() => ({ minX: 100, minY: 100, maxX: 104, maxY: 103 }));
    camera.update(0.016, 1);
    const after = camera.viewRect(1);
    const dx = (after.minX + after.maxX) / 2 - (before.minX + before.maxX) / 2;
    const dy = (after.minY + after.maxY) / 2 - (before.minY + before.maxY) / 2;
    expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(10 * 0.016 + 1e-9);
  });

  it("定向取景：direct 取代追踪矩形，null 恢复追踪", () => {
    const camera = new Camera();
    camera.setTarget(() => TARGET, true, 1);
    camera.direct({ cx: 50, cy: 50, h: 10 }, true);
    const view = camera.viewRect(1);
    expect((view.minX + view.maxX) / 2).toBeCloseTo(50, 6);
    camera.direct(null);
    camera.setTarget(() => TARGET, true, 1);
    expect((camera.viewRect(1).minX + camera.viewRect(1).maxX) / 2).toBeCloseTo(2, 6);
  });
});
