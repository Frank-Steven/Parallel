import { describe, expect, it, vi } from "vitest";
import type { Stage } from "./stage";
import { EndPoemChoreography } from "./end-poem-choreography";

function createChoreoMocks() {
  const world = {
    setEyeOpen: vi.fn(),
    lookToward: vi.fn(),
  };
  const effects = {
    flash: vi.fn(),
  };
  const stage = { world, effects } as unknown as Stage;
  return { stage, world, effects };
}

describe("EndPoemChoreography 边距轻演出与终幕谢幕", () => {
  it("按段落返回对应站位比例：default / watching / embrace / curtain", () => {
    const { stage } = createChoreoMocks();
    const choreo = new EndPoemChoreography(stage, ["A", "B"]);

    expect(choreo.stationsForProgress("default")).toEqual([
      { fx: 0.1, fy: 0.42 },
      { fx: 0.9, fy: 0.58 },
    ]);
    expect(choreo.stationsForProgress("watching")).toEqual([
      { fx: 0.09, fy: 0.5 },
      { fx: 0.91, fy: 0.5 },
    ]);
    expect(choreo.stationsForProgress("embrace")).toEqual([
      { fx: 0.14, fy: 0.46 },
      { fx: 0.86, fy: 0.54 },
    ]);
    expect(choreo.stationsForProgress("curtain")).toEqual([
      { fx: 0.22, fy: 0.5 },
      { fx: 0.78, fy: 0.5 },
    ]);
  });

  it("breath 段触发同步缓慢闭眼再睁开与相对凝望", () => {
    const { stage, world } = createChoreoMocks();
    const choreo = new EndPoemChoreography(stage, ["A", "B"]);

    let now = 0;
    choreo.tick(now, "breath", 1);
    expect(world.lookToward).toHaveBeenCalledWith("A", 1, 0);
    expect(world.lookToward).toHaveBeenCalledWith("B", -1, 0);

    // 累加推进到闭眼阶段（1800–2850ms）
    for (let i = 0; i < 20; i++) {
      now += 100;
      choreo.tick(now, "breath", 1);
    }
    expect(world.setEyeOpen).toHaveBeenCalledWith("A", 0);
    expect(world.setEyeOpen).toHaveBeenCalledWith("B", 0);

    // 继续推进到睁眼阶段
    for (let i = 0; i < 12; i++) {
      now += 100;
      choreo.tick(now, "breath", 1);
    }
    expect(world.setEyeOpen).toHaveBeenCalledWith("A", null);
    expect(world.setEyeOpen).toHaveBeenCalledWith("B", null);
  });

  it("stars 段安静陪走凝望，不再调用怪异的 effects.flash 白闪", () => {
    const { stage, world, effects } = createChoreoMocks();
    const choreo = new EndPoemChoreography(stage, ["A", "B"]);

    for (let t = 0; t <= 4000; t += 100) {
      choreo.tick(t, "stars", 1);
    }
    expect(world.lookToward).toHaveBeenCalledWith("A", 1, 0);
    expect(world.lookToward).toHaveBeenCalledWith("B", -1, 0);
    expect(effects.flash).not.toHaveBeenCalled();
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
