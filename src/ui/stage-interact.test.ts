import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorldRenderer } from "../renderer/world";
import { Stage } from "./stage";
import type { CharacterSpec } from "./character";

function makeWorldMock(): WorldRenderer {
  const noop = () => {};
  const frameListeners = new Set<() => void>();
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
    addFrameListener: (cb: () => void) => frameListeners.add(cb),
    removeFrameListener: (cb: () => void) => frameListeners.delete(cb),
    emitFrame: () => {
      for (const cb of [...frameListeners]) cb();
    },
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

  it("远距离点击按钮时等可达角色真正走到位才挤压并生效，不因超时凭空挤压", () => {
    const world = makeWorldMock();
    const stage = new Stage(world);
    stage.setBounds({ minX: 1, minY: 1, maxX: 15, maxY: 12 });
    // 模拟选关页：中间隔断 x=6 把 A（左）与 B（右）隔开，B 出生在右下角 (15, 12)，
    // 点击右上区域按钮 (8..10, 3) 需要走 12+ 格（按 B 的 235ms 步频超过 3 秒）
    const divider = Array.from({ length: 12 }, (_, i) => ({ x: 6, y: 1 + i }));
    const rightButton = { minX: 8, minY: 3, maxX: 10, maxY: 3 };
    stage.setStaticWalls([
      ...divider,
      { x: 8, y: 3 },
      { x: 9, y: 3 },
      { x: 10, y: 3 },
    ]);
    stage.placeCharacters([
      {
        id: "A",
        spawn: { x: 1, y: 12 },
        target: { minX: 1, minY: 12, maxX: 5, maxY: 12 },
        region: { minX: 1, minY: 1, maxX: 5, maxY: 12 },
      },
      {
        id: "B",
        spawn: { x: 15, y: 12 },
        target: { minX: 7, minY: 12, maxX: 15, maxY: 12 },
        region: { minX: 7, minY: 1, maxX: 15, maxY: 12 },
      },
    ]);
    const chars = (
      stage as unknown as {
        characters: { id: string; pos: { x: number; y: number }; path: { x: number; y: number }[] }[];
      }
    ).characters;
    const a = chars.find((c) => c.id === "A")!;
    const b = chars.find((c) => c.id === "B")!;
    // 给隔断另一侧的 A 一段旧游走路径，验证 A 立即停步不拖累 B
    a.path = [
      { x: 2, y: 12 },
      { x: 3, y: 12 },
      { x: 4, y: 12 },
    ];

    const effect = vi.fn();
    stage.interact(rightButton, effect);
    expect(a.path).toEqual([]);
    expect(b.path.length).toBeGreaterThan(8);

    // 过去 1500ms（已超过旧的 1000ms 超时）：B 还在赶路，绝不能凭空挤压或提前生效
    vi.advanceTimersByTime(1500);
    expect(b.path.length).toBeGreaterThan(0);
    expect(world.nudge).not.toHaveBeenCalled();
    expect(effect).not.toHaveBeenCalled();

    // 继续推进到 B 真正走到按钮旁边并完成挤压
    vi.advanceTimersByTime(5000);
    expect(b.path).toEqual([]);
    expect(world.nudge).toHaveBeenCalledTimes(1);
    expect(world.nudge).toHaveBeenCalledWith("B", expect.any(String));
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
