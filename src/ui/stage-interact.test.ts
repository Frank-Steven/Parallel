import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorldRenderer } from "../renderer/world";
import { Stage } from "./stage";
import type { CharacterSpec } from "./character";

function makeWorldMock(): WorldRenderer {
  const noop = () => {};
  return {
    effects: { showIndicator: noop, hideIndicator: noop },
    addPlayer: noop,
    removePlayer: noop,
    removePlayersExcept: noop,
    teleportEntity: noop,
    moveEntity: noop,
    setOrientation: noop,
    playerColor: () => 0xffcc55,
    nudge: vi.fn(),
  } as unknown as WorldRenderer;
}

const SPECS: CharacterSpec[] = [
  {
    id: "A",
    spawn: { x: 1, y: 8 },
    target: { minX: 1, minY: 8, maxX: 4, maxY: 9 },
    region: { minX: 1, minY: 1, maxX: 5, maxY: 9 },
  },
  {
    id: "B",
    spawn: { x: 12, y: 8 },
    target: { minX: 10, minY: 8, maxX: 13, maxY: 9 },
    region: { minX: 8, minY: 1, maxX: 14, maxY: 9 },
  },
];

const BUTTON = { minX: 6, minY: 3, maxX: 7, maxY: 3 };

describe("Stage 点击交互不被随机游走拖住", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
    vi.stubGlobal("window", globalThis);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("角色未分配到站位时清掉旧游走路径，不继续游走", () => {
    const stage = new Stage(makeWorldMock());
    stage.setBounds({ minX: 0, minY: 0, maxX: 15, maxY: 10 });
    stage.placeCharacters(SPECS);
    const chars = (stage as unknown as { characters: { id: string; pos: { x: number; y: number }; path: { x: number; y: number }[] }[] }).characters;
    const b = chars.find((c) => c.id === "B")!;
    // 把 B 围在只有一格可站的孤格里（周边全是墙，无法到任何站位）
    stage.setStaticWalls([{ x: 12, y: 7 }, { x: 12, y: 9 }, { x: 11, y: 8 }, { x: 13, y: 8 }]);
    // 给 B 一段绕不出去的旧路径（长度 1，但目标是孤岛墙内另一格——直接给非空 path）
    b.path = [{ x: 12, y: 7 }];
    stage.walkAround(BUTTON);
    expect(b.path).toEqual([]);
    stage.dispose();
  });

  it("即使另一角色一直 busy（长路径未走完），点击交互也在接近超时后照常生效", () => {
    const stage = new Stage(makeWorldMock());
    stage.setBounds({ minX: 0, minY: 0, maxX: 15, maxY: 10 });
    stage.placeCharacters(SPECS);
    const chars = (stage as unknown as { characters: { id: string; path: { x: number; y: number }[] }[] }).characters;
    const b = chars.find((c) => c.id === "B")!;
    const effect = vi.fn();
    stage.interact(BUTTON, effect);
    // 模拟 B 持续处于长路径 busy（远超接近超时），而全员空闲条件永远不满足
    b.path = Array.from({ length: 300 }, (_, i) => ({ x: 9 + (i % 4), y: 8 }));
    vi.advanceTimersByTime(600);
    expect(b.path.length).toBeGreaterThan(0);
    expect(effect).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(2000);
    expect(effect).toHaveBeenCalledTimes(1);
    stage.dispose();
  });

  it("正常可达时角色就近到位后自然挤压生效（无需等超时）", () => {
    const world = makeWorldMock();
    const stage = new Stage(world);
    stage.setBounds({ minX: 0, minY: 0, maxX: 15, maxY: 10 });
    stage.placeCharacters([
      { ...SPECS[0], spawn: { x: 5, y: 4 }, region: { minX: 1, minY: 1, maxX: 5, maxY: 9 } },
      { ...SPECS[1], spawn: { x: 8, y: 4 }, region: { minX: 8, minY: 1, maxX: 14, maxY: 9 } },
    ]);
    const effect = vi.fn();
    stage.interact(BUTTON, effect);
    vi.advanceTimersByTime(1000);
    expect(effect).toHaveBeenCalledTimes(1);
    expect(world.nudge).toHaveBeenCalled();
    stage.dispose();
  });
});
