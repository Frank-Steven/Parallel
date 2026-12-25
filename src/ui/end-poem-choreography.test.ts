import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { Stage } from "./stage";
import { EndPoemChoreography } from "./end-poem-choreography";

function createChoreoMocks() {
  const matA = new THREE.MeshBasicMaterial();
  const matB = new THREE.MeshBasicMaterial();
  const world = {
    setEyeOpen: vi.fn(),
    lookToward: vi.fn(),
    entityMaterials: vi.fn((id: string) => (id === "A" ? [matA] : [matB])),
  };
  const effects = {
    flash: vi.fn(),
  };
  const stage = { world, effects } as unknown as Stage;
  return { stage, world, effects, matA, matB };
}

describe("EndPoemChoreography 边距轻演出与终幕谢幕", () => {
  it("按段落返回对应站位比例：default / embrace / curtain", () => {
    const { stage } = createChoreoMocks();
    const choreo = new EndPoemChoreography(stage, ["A", "B"]);

    expect(choreo.stationsForProgress("default")).toEqual([
      { fx: 0.1, fy: 0.42 },
      { fx: 0.9, fy: 0.58 },
    ]);
    expect(choreo.stationsForProgress("embrace")).toEqual([
      { fx: 0.15, fy: 0.46 },
      { fx: 0.85, fy: 0.54 },
    ]);
    expect(choreo.stationsForProgress("curtain")).toEqual([
      { fx: 0.22, fy: 0.5 },
      { fx: 0.78, fy: 0.5 },
    ]);
  });

  it("breath 段触发同步闭眼再睁开与相对凝望", () => {
    const { stage, world } = createChoreoMocks();
    const choreo = new EndPoemChoreography(stage, ["A", "B"]);

    choreo.tick(0, "breath", 1);
    expect(world.lookToward).toHaveBeenCalledWith("A", 1, 0);
    expect(world.lookToward).toHaveBeenCalledWith("B", -1, 0);

    // 推进到闭眼阶段
    choreo.tick(1800, "breath", 1);
    expect(world.setEyeOpen).toHaveBeenCalledWith("A", 0);
    expect(world.setEyeOpen).toHaveBeenCalledWith("B", 0);

    // 推进到重新睁开阶段
    choreo.tick(2400, "breath", 1);
    expect(world.setEyeOpen).toHaveBeenCalledWith("A", null);
    expect(world.setEyeOpen).toHaveBeenCalledWith("B", null);
  });

  it("stars 段周期性触发柔和微光闪烁，不每帧刷屏", () => {
    const { stage, effects } = createChoreoMocks();
    const choreo = new EndPoemChoreography(stage, ["A", "B"]);

    choreo.tick(0, "stars", 1);
    choreo.tick(100, "stars", 1);
    const initialCalls = effects.flash.mock.calls.length;
    expect(initialCalls).toBe(0);

    choreo.tick(2000, "stars", 1);
    expect(effects.flash.mock.calls.length).toBeGreaterThan(0);
    const afterFirst = effects.flash.mock.calls.length;

    // 紧接着下一帧不重复刷屏
    choreo.tick(2050, "stars", 1);
    expect(effects.flash.mock.calls.length).toBe(afterFirst);
  });

  it("curtain 段面向彼此轻眨致意，reset 清除眼部覆写", () => {
    const { stage, world } = createChoreoMocks();
    const choreo = new EndPoemChoreography(stage, ["A", "B"]);

    choreo.tick(0, "curtain", 1);
    expect(world.lookToward).toHaveBeenCalledWith("A", 1, 0);
    expect(world.lookToward).toHaveBeenCalledWith("B", -1, 0);

    choreo.reset();
    expect(world.setEyeOpen).toHaveBeenCalledWith("A", null, true);
    expect(world.setEyeOpen).toHaveBeenCalledWith("B", null, true);
  });
});
