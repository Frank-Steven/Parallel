import { describe, expect, it, vi } from "vitest";
import { IDENTITY_ORIENTATION } from "../core/direction";
import type { Stage } from "./stage";
import { END_POEM_VIGNETTES } from "./end-poem-vignettes";
import { VignetteRunner } from "./end-poem-vignette-runner";

function createMocks() {
  const calls = {
    setTerrains: vi.fn(),
    arrangeMaps: vi.fn(),
    clearLevelObjects: vi.fn(),
    setBoxes: vi.fn(),
    setConveyors: vi.fn(),
    setFlags: vi.fn(),
    setKeys: vi.fn(),
    setParaboxes: vi.fn(),
    setDevices: vi.fn(),
    setPortals: vi.fn(),
    sync: vi.fn(),
    updateDevices: vi.fn(),
    setEntityVisible: vi.fn(),
    setOrientation: vi.fn(),
    playCut: vi.fn(),
    fadeOutMap: vi.fn(),
    teleportEntity: vi.fn(),
    mapToWorld: vi.fn((pos: { x: number; y: number }) => pos),
    hideAllMaps: vi.fn(),
    setMapPrimaryVisible: vi.fn(),
  };
  const stage = {
    world: calls,
    charColor: vi.fn(() => 0xffd75f),
    enterChar: vi.fn(),
  } as unknown as Stage;
  return { stage, calls };
}

describe("VignetteRunner 迷你演出关运行器", () => {
  it("mount 屏外装配地形、居中主图、将 parabox 隐藏内图放至 cx+80 并对齐角色起点", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "parabox")!;
    const { stage, calls } = createMocks();
    const runner = new VignetteRunner(spec, stage, ["A", "B"]);

    runner.mount({ x: 10, y: 30 });

    expect(calls.setTerrains).toHaveBeenCalledTimes(1);
    const [, opts] = calls.setTerrains.mock.calls[0];
    expect(opts).toEqual({ offscreen: true });

    expect(calls.arrangeMaps).toHaveBeenCalledTimes(1);
    const origins = calls.arrangeMaps.mock.calls[0][0] as Map<string, { x: number; y: number }>;
    // 主图 m 宽 7 高 5，居中在 (10, 30) -> origin 大约 (7, 28)
    expect(origins.get("m")!.x).toBeCloseTo(7, 1);
    expect(origins.get("m")!.y).toBeCloseTo(28, 1);
    // 隐藏内图 inner 放在屏外远端 x = cx + 80
    expect(origins.get("inner")!.x).toBe(90);

    expect(calls.setParaboxes).toHaveBeenCalledTimes(1);
    expect(calls.setMapPrimaryVisible).toHaveBeenCalledWith("inner", false);
    expect(calls.sync).toHaveBeenCalledTimes(1);
    expect(stage.enterChar).toHaveBeenCalledTimes(2);
  });

  it("parabox 跨图进入隐藏内图时直接 teleportEntity，不横穿屏幕补间；reposition 也瞬移对齐", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "parabox")!;
    const { stage, calls } = createMocks();
    const runner = new VignetteRunner(spec, stage, ["A", "B"]);
    runner.mount({ x: 10, y: 30 });
    calls.teleportEntity.mockClear();

    for (let i = 0; i < 40; i++) runner.tick(0.05, 4);
    expect(calls.teleportEntity).toHaveBeenCalled();

    calls.teleportEntity.mockClear();
    runner.reposition({ x: 12, y: 32 });
    expect(calls.teleportEntity).toHaveBeenCalled();
  });

  it("tick 按 speed 缩放步进间隔，切地图时触发 playCut 与 fadeOutMap，结束后等待 holdAfterMs 返回 true", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "map-cut")!;
    const { stage, calls } = createMocks();
    const runner = new VignetteRunner(spec, stage, ["A", "B"]);
    runner.mount({ x: 0, y: 20 });

    // 4x 加速下应更快走完所有步 + hold
    let done = false;
    for (let i = 0; i < 40 && !done; i++) {
      done = runner.tick(0.05, 4);
    }
    expect(done).toBe(true);
    expect(calls.playCut).toHaveBeenCalled();
    expect(calls.fadeOutMap).toHaveBeenCalledWith("s");
  });

  it("unmount 在角色被切后调用也能清空关卡物体并恢复双角色可见与恒等朝向（幂等）", () => {
    const spec = END_POEM_VIGNETTES.find((v) => v.id === "door-cut")!;
    const { stage, calls } = createMocks();
    const runner = new VignetteRunner(spec, stage, ["A", "B"]);
    runner.mount({ x: 0, y: 20 });
    // 跑完 door-cut（B 被切）
    for (let i = 0; i < 60; i++) runner.tick(0.05, 4);

    calls.setEntityVisible.mockClear();
    calls.setOrientation.mockClear();

    runner.unmount();
    runner.unmount();

    expect(calls.clearLevelObjects).toHaveBeenCalledTimes(1);
    expect(calls.hideAllMaps).toHaveBeenCalledWith(["A", "B"]);
    expect(calls.setEntityVisible).toHaveBeenCalledWith("A", true);
    expect(calls.setEntityVisible).toHaveBeenCalledWith("B", true);
    expect(calls.setOrientation).toHaveBeenCalledWith("A", IDENTITY_ORIENTATION);
    expect(calls.setOrientation).toHaveBeenCalledWith("B", IDENTITY_ORIENTATION);
  });
});
