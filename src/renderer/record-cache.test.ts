import { describe, expect, it, vi } from "vitest";
import { WorldRenderer, computeRecorderTexel } from "./world";

function setup(paraboxes: { id: string; map: string; target: string }[]) {
  const world = Object.create(WorldRenderer.prototype) as WorldRenderer;
  const recordActiveMaps = new Set<string>();
  const paraboxRigs = new Map<string, { target: string }>();
  const entityMap = new Map<string, string>();
  for (const p of paraboxes) {
    paraboxRigs.set(p.id, { target: p.target });
    entityMap.set(p.id, p.map);
  }
  Object.assign(world, {
    recordActiveMaps,
    paraboxRigs,
    entityMap,
    recordAllMaps: false,
  });
  const mark = (mapId?: string) =>
    (world as unknown as { markMapActive(id?: string): void }).markMapActive(mapId);
  return { mark, recordActiveMaps, world };
}

describe("markMapActive 观测窗依赖传播", () => {
  it("沿多级 parabox 观测窗向上标记外层地图，不波及无关地图", () => {
    const { mark, recordActiveMaps } = setup([
      { id: "Q", map: "t", target: "s" },
      { id: "R", map: "outer", target: "t" },
    ]);
    mark("s");
    expect([...recordActiveMaps].sort()).toEqual(["outer", "s", "t"]);
    expect(recordActiveMaps.has("unrelated")).toBe(false);
  });

  it("自含箱与互指窗循环引用时正常终止且标记完整", () => {
    const self = setup([
      { id: "P", map: "t", target: "t" },
      { id: "Q", map: "m", target: "t" },
    ]);
    self.mark("t");
    expect([...self.recordActiveMaps].sort()).toEqual(["m", "t"]);

    const mutual = setup([
      { id: "A", map: "a", target: "b" },
      { id: "B", map: "b", target: "a" },
    ]);
    mutual.mark("a");
    expect([...mutual.recordActiveMaps].sort()).toEqual(["a", "b"]);
  });

  it("同帧重复标记幂等；找不到 parabox 归属地图时回退全图重录", () => {
    const { mark, recordActiveMaps, world } = setup([
      { id: "Q", map: "m", target: "s" },
    ]);
    mark("s");
    mark("s");
    expect(recordActiveMaps.size).toBe(2);

    recordActiveMaps.clear();
    (world as unknown as { entityMap: Map<string, string> }).entityMap.clear();
    mark("s");
    expect((world as unknown as { recordAllMaps: boolean }).recordAllMaps).toBe(true);
  });

  it("undefined 归属保持全图重录语义", () => {
    const { mark, recordActiveMaps, world } = setup([]);
    mark(undefined);
    expect((world as unknown as { recordAllMaps: boolean }).recordAllMaps).toBe(true);
    expect(recordActiveMaps.size).toBe(0);
  });
});

describe("computeRecorderTexel 录制分辨率策略", () => {
  it("向上按 16 步长取整保证贴图不低于屏幕需求，同时尊重上限与 GPU 纹理尺寸预算", () => {
    expect(computeRecorderTexel(165, 512, 8192, 11)).toBe(176);
    expect(computeRecorderTexel(32, 512, 8192, 11)).toBe(32);
    expect(computeRecorderTexel(165, 165, 8192, 11)).toBe(165); // cap 165 优先时不超上限
    expect(computeRecorderTexel(900, 512, 8192, 11)).toBe(512);
    expect(computeRecorderTexel(200, 512, 1024, 20)).toBe(51); // 预算上限 floor(1024/20)=51 → 夹在预算内
  });
});

describe("WorldRenderer 渲染循环暂停与恢复", () => {
  it("setPaused 幂等切换 setAnimationLoop，暂停期间时钟不累积跳变，disposed 后拒绝重启", () => {
    const w = Object.create(WorldRenderer.prototype) as WorldRenderer;
    const setAnimationLoop = vi.fn();
    const clock = { getDelta: vi.fn(() => 3.5), elapsedTime: 10 };
    const loopFn = () => {};
    Object.assign(w, { renderer: { setAnimationLoop }, clock, paused: false, disposed: false, animationLoop: loopFn });
    const priv = w as unknown as { setPaused(v: boolean): void; animationLoop: unknown; isPaused: boolean };

    priv.setPaused(true);
    expect(setAnimationLoop).toHaveBeenCalledTimes(1);
    expect(setAnimationLoop).toHaveBeenLastCalledWith(null);
    priv.setPaused(true);
    expect(setAnimationLoop).toHaveBeenCalledTimes(1);

    clock.elapsedTime = 10;
    priv.setPaused(false);
    expect(clock.elapsedTime).toBe(6.5); // 扣除暂停的 3.5s，不跳时钟
    expect(setAnimationLoop).toHaveBeenCalledTimes(2);
    expect(typeof setAnimationLoop.mock.calls[1][0]).toBe("function");
    expect(priv.isPaused).toBe(false);

    (w as unknown as { disposed: boolean }).disposed = true;
    priv.setPaused(true);
    expect(setAnimationLoop).toHaveBeenCalledTimes(2);
  });
});
