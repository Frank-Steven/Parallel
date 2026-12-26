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

describe("recordMaps 自指箱双缓冲防 WebGL 反馈环", () => {
  it("自指箱所在图录制时绝不把当前 windowMat.map 绑作渲染目标，且新/重建纹理先预热消除黑块", () => {
    const { w } = makeWorldForRecorder();
    const windowMat = new THREE.MeshBasicMaterial();
    const windowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), windowMat);
    windowMesh.visible = true;

    const paraboxRigs = new Map([
      ["p2", { rig: { windowMat, windowMesh }, target: "m" }],
    ]);
    const entityMap = new Map([["p2", "m"]]);

    let activeTarget: THREE.WebGLRenderTarget | null = null;
    const renderEvents: Array<{
      target: THREE.WebGLRenderTarget | null;
      sampledMap: THREE.Texture | null;
      visible: boolean;
    }> = [];

    Object.assign(w, {
      paraboxRigs,
      entityMap,
      lastPlans: [{ mapId: "m" }],
      thumbnailPlans: [],
      recordAllMaps: true,
      recordActiveMaps: new Set(["m"]),
      recordIdle: new Map(),
      renderer: {
        capabilities: { maxTextureSize: 8192, getMaxAnisotropy: () => 4 },
        getPixelRatio: () => 2,
        setScissorTest: vi.fn(),
        setRenderTarget: vi.fn((rt: THREE.WebGLRenderTarget | null) => {
          activeTarget = rt;
        }),
        render: vi.fn(() => {
          renderEvents.push({
            target: activeTarget,
            sampledMap: windowMat.map,
            visible: windowMesh.visible,
          });
        }),
      },
    });

    const priv = w as unknown as {
      recordMaps(needed: ReadonlySet<string>, texelOf: (mapId: string) => number): void;
      recorders: Map<string, { target: THREE.WebGLRenderTarget; backTarget?: THREE.WebGLRenderTarget }>;
    };

    // 首帧（fresh）：应做多趟 ping-pong 预热，首趟隐藏自指窗避免采样未初始化黑纹理，
    // 任意一趟渲染时当前写入的 RenderTarget 都绝不能等于 windowMat.map（避免 WebGL 反馈环）
    priv.recordMaps(new Set(["m"]), () => 128);

    expect(renderEvents.length).toBeGreaterThanOrEqual(2);
    expect(renderEvents[0].visible).toBe(false);
    for (const ev of renderEvents) {
      expect(ev.target).not.toBeNull();
      if (ev.visible) {
        expect(ev.sampledMap).not.toBe(ev.target!.texture);
      }
    }
    const rec = priv.recorders.get("m")!;
    expect(windowMesh.visible).toBe(true);
    expect(windowMat.map).toBe(rec.target.texture);

    // 稳态帧（非 fresh）：单趟 ping-pong，渲染写入另一张缓冲，绝不触发反馈环
    renderEvents.length = 0;
    const prevFront = rec.target;
    priv.recordMaps(new Set(["m"]), () => 128);

    expect(renderEvents.length).toBe(1);
    expect(renderEvents[0].visible).toBe(true);
    expect(renderEvents[0].sampledMap).toBe(prevFront.texture);
    expect(renderEvents[0].target).not.toBe(prevFront);
    expect(renderEvents[0].sampledMap).not.toBe(renderEvents[0].target!.texture);
    expect(rec.target).toBe(renderEvents[0].target);
    expect(windowMat.map).toBe(rec.target.texture);

    rec.target.dispose();
    rec.backTarget?.dispose();
    windowMat.dispose();
    windowMesh.geometry.dispose();
  });
});
