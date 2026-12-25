import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { WorldRenderer } from "./world";

function makeWorldForRecorder() {
  const w = Object.create(WorldRenderer.prototype) as WorldRenderer;
  const scene = new THREE.Scene();
  const view = { mapId: "m", origin: { x: 0, y: 0 }, scale: 1 };
  Object.assign(w, {
    scene,
    mapViews: new Map([["m", view]]),
    mapCells: new Map([["m", { w: 5, h: 5 }]]),
    mapLayers: { get: (id: string) => (id === "m" ? 2 : undefined) },
    mapColors: new Map([["m", new THREE.Color(0x223344)]]),
    recorders: new Map(),
    mapBlackouts: new Map(),
    paraboxRigs: new Map(),
    diveZooms: new Map(),
    tiling: false,
    blackout: { value: () => 0 },
    worldOpts: { recorderMaxTexel: 512 },
    renderer: {
      capabilities: { maxTextureSize: 8192, getMaxAnisotropy: () => 4 },
      getPixelRatio: () => 2,
    },
    recorderResizeHoldUntil: 0,
    frameMsWindow: [],
    frameSeq: 0,
    recordThrottled: false,
  });
  const internals = w as unknown as {
    ensureRecorder(id: string, texel: number): { target: THREE.WebGLRenderTarget; texel: number } | undefined;
    trackFrameBudget(rawDt: number): void;
    recordThrottled: boolean;
  };
  return { w, internals };
}

describe("ensureRecorder 就地 setSize 复用", () => {
  it("texel 变化复用同一 RenderTarget/Texture 且不换 texture 引用，resize 拖动窗口内延后重录", () => {
    const { internals } = makeWorldForRecorder();
    const rec1 = internals.ensureRecorder("m", 100)!;
    expect(rec1).toBeDefined();
    const target = rec1.target;
    const texture = target.texture;
    const setSizeSpy = vi.spyOn(target, "setSize");

    // 分辨率需求明显增大 → 复用同一 RenderTarget 与 Texture 实例（引用不变免换绑）
    const rec2 = internals.ensureRecorder("m", 180)!;
    expect(rec2.target).toBe(target);
    expect(rec2.target.texture).toBe(texture);
    expect(setSizeSpy).toHaveBeenCalled();

    // 模拟 resize 拖动未停稳：hold 窗口内即使 texel 需求回落也保持当前录制 texel
    const afterGrowTexel = rec2.texel;
    (internals as unknown as { recorderResizeHoldUntil: number }).recorderResizeHoldUntil =
      performance.now() + 120;
    const rec3 = internals.ensureRecorder("m", 40)!;
    expect(rec3.texel).toBe(afterGrowTexel);
    expect(rec3.target).toBe(target);

    target.dispose();
  });
});

describe("trackFrameBudget p95 负载检测", () => {
  it("p95 超 22ms 触发次级节流，恢复稳定 60fps 后解除", () => {
    const { internals } = makeWorldForRecorder();
    for (let i = 0; i < 60; i++) internals.trackFrameBudget(0.03); // 33ms
    expect(internals.recordThrottled).toBe(true);
    for (let i = 0; i < 60; i++) internals.trackFrameBudget(1 / 60); // 16.7ms
    expect(internals.recordThrottled).toBe(false);
  });
});
