import { beforeEach, describe, expect, it, vi } from "vitest";
import { LevelPage } from "./level";
import { guide } from "../guide";
import { audio } from "../../audio";
import { Direction } from "../../core/direction";
import { GameState } from "../../core/state";

vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
});
vi.stubGlobal("document", {
  getElementById: () => ({ classList: { remove: () => {}, contains: () => false, add: () => {} } }),
});

function makeMovePage(applyMovement: (d: Direction) => { states: unknown[]; loopFrom?: number; conflicts: never[] }) {
  const page = Object.create(LevelPage.prototype) as LevelPage;
  Object.assign(page, {
    playing: false,
    crossingDive: null,
    loopLocked: false,
    clearShown: false,
    leaving: false,
    history: [] as unknown[],
    steps: 0,
    undos: 0,
    queue: [],
    solvedLoop: null,
    state: { applyMovement: vi.fn(applyMovement) },
    achTracker: { onBlocked: () => [], onMove: () => [], onFrame: () => [], onUndo: () => [], onReset: () => {} },
    stopLoopPresentation: vi.fn(),
    nudgeUnmoved: vi.fn(),
    playStates: vi.fn(),
    loopSolved: () => false,
    showClear: () => {},
    announceLoop: () => {},
    updateTiling: () => {},
    level: { id: "test" },
    stage: { world: { sync: () => {}, hasActiveTransfers: () => false }, syncCharPositions: () => {} },
    applyDeviceState: () => {},
    updateConds: () => {},
    playerPositions: () => [],
    syncConveyor: () => {},
  });
  return page;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(audio, "play").mockImplementation(() => {});
  vi.spyOn(audio, "setConveyorDucked").mockImplementation(() => {});
  vi.spyOn(GameState, "fromLevel").mockReturnValue({ tag: "fresh" } as unknown as GameState);
  vi.spyOn(guide, "notifyMoveActions").mockImplementation(() => {});
  vi.spyOn(guide, "notifyMoveActionDone").mockImplementation(() => {});
});

describe("关卡内移动/撤销/重置教学引导只在真实生效后通知", () => {
  it("撞墙（states 为空）不触发 notifyMoveActions；真实移动才触发一次", () => {
    const blocked = makeMovePage(() => ({ states: [], conflicts: [] }));
    (blocked as unknown as { move: (d: Direction) => void }).move(Direction.North);
    expect(guide.notifyMoveActions).not.toHaveBeenCalled();
    expect((blocked as unknown as { history: unknown[] }).history.length).toBe(0);

    const next = { tag: "next" };
    const moving = makeMovePage(() => ({ states: [next], conflicts: [] }));
    (moving as unknown as { move: (d: Direction) => void }).move(Direction.East);
    expect(guide.notifyMoveActions).toHaveBeenCalledTimes(1);
    expect((moving as unknown as { history: unknown[] }).history.length).toBe(1);
  });

  it("撤销栈为空时不通知 undo 完成；弹出有效历史时通知一次；reset 执行后通知 reset 完成", () => {
    const page = makeMovePage(() => ({ states: [], conflicts: [] })) as unknown as Record<string, unknown>;
    (page as { move: (d: Direction) => void; undo: () => void; reset: () => void }).undo();
    expect(guide.notifyMoveActionDone).not.toHaveBeenCalled();

    (page.history as unknown[]).push({ tag: "prev-state" });
    (page as { undo: () => void }).undo();
    expect(guide.notifyMoveActionDone).toHaveBeenCalledWith("undo");
    expect(guide.notifyMoveActionDone).toHaveBeenCalledTimes(1);

    (page as { reset: () => void }).reset();
    expect(guide.notifyMoveActionDone).toHaveBeenCalledWith("reset");
    expect(guide.notifyMoveActionDone).toHaveBeenCalledTimes(2);
  });
});
