import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Direction } from "../../core/direction";

vi.mock("../levels", () => ({
  levelIndex: () => ({ chapters: [], names: new Map() }),
  nextLevel: () => null,
  sameChapter: () => false,
  isFinalLevel: () => false,
  levelTitle: () => "",
  levelUrl: (f: string) => f,
}));

import { LevelPage } from "./level";

function makeOverlay(shown: boolean) {
  return {
    classList: {
      contains: (cls: string) => cls === "show" && shown,
      add: vi.fn(),
      remove: vi.fn(),
    },
    children: [],
  };
}

function makeLevelPage(opts: {
  clearShown?: boolean;
  playing?: boolean;
  overlayShown?: boolean;
} = {}) {
  const overlay = makeOverlay(opts.overlayShown ?? false);
  const makeHintEl = () => ({
    textContent: "",
    replaceChildren(...nodes: unknown[]) {
      this.textContent = nodes.map((n) => (typeof n === "string" ? n : String((n as { textContent?: string }).textContent ?? ""))).join("");
    },
  });
  const hintEl = makeHintEl();
  vi.stubGlobal("document", {
    getElementById: (id: string) => {
      if (id === "overlay") return overlay;
      if (id === "overlay-stats" || id === "overlay-hint") return hintEl;
      return null;
    },
    createElement: () => ({ className: "", textContent: "" }),
  });
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });

  const page = Object.create(LevelPage.prototype) as LevelPage;
  const applyMovement = vi.fn(() => ({ states: [], conflicts: [] }));
  const undo = vi.fn();
  const reset = vi.fn();

  Object.assign(page, {
    url: "levels/ch1/01.json",
    manager: { isActive: () => true, toast: vi.fn() },
    stage: {
      world: { hasActiveTransfers: () => false },
    },
    thumbOverlayMode: "none",
    poem: null,
    introEl: null,
    clearShown: opts.clearShown ?? false,
    playing: opts.playing ?? false,
    chaining: false,
    leaving: false,
    crossingDive: false,
    crossingTransfer: 0,
    loopLocked: false,
    queue: [] as { at: number; run: () => void }[],
    steps: 1,
    undos: 0,
    clearedNext: null,
    state: { applyMovement, entities: new Map() },
    stopLoopPresentation: vi.fn(),
    later: vi.fn(),
    active: () => true,
    undo,
    reset,
    exit: vi.fn(),
    proceedAfterClear: vi.fn(),
  });

  const internals = page as unknown as {
    queue: { at: number; run: () => void }[];
    clearShown: boolean;
    playing: boolean;
    move: (dir: Direction) => void;
    showClear: () => void;
    flushQueue: () => void;
    enqueueOrRun: (run: () => void) => void;
  };

  return { page, internals, applyMovement, undo, reset };
}

describe("LevelPage 通关后阻止移动队列与新移动输入", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("showClear 立即清空已排队的移动，不残留到后续帧", () => {
    const { internals } = makeLevelPage({ clearShown: false, playing: true });
    const queuedMove = vi.fn();
    internals.queue.push({ at: performance.now(), run: queuedMove });

    internals.showClear();

    expect(internals.clearShown).toBe(true);
    expect(internals.queue).toEqual([]);
    internals.flushQueue();
    expect(queuedMove).not.toHaveBeenCalled();
  });

  it("通关后浮层尚未显示（0.5s 缓冲期内），按移动键既不立即移动也不入队", () => {
    const { page, internals, applyMovement } = makeLevelPage({
      clearShown: true,
      playing: false,
      overlayShown: false,
    });

    page.onKey({
      key: "d",
      repeat: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(applyMovement).not.toHaveBeenCalled();
    expect(internals.queue).toEqual([]);

    // 播放中也绝不入队
    internals.playing = true;
    page.onKey({
      key: "d",
      repeat: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(applyMovement).not.toHaveBeenCalled();
    expect(internals.queue).toEqual([]);
  });

  it("clearShown 为 true 时直接调用 move 也是空操作（防御性兜底）", () => {
    const { internals, applyMovement } = makeLevelPage({
      clearShown: true,
      playing: false,
    });

    internals.move(Direction.East);

    expect(applyMovement).not.toHaveBeenCalled();
  });

  it("通关后 0.5s 缓冲期内仍允许按撤销键取消结算", () => {
    const { page, undo } = makeLevelPage({
      clearShown: true,
      playing: false,
      overlayShown: false,
    });

    page.onKey({
      key: "z",
      repeat: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(undo).toHaveBeenCalledTimes(1);
  });
});
