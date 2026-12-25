import { describe, expect, it, vi } from "vitest";
import { Page } from "./page";
import type { KbItem } from "./page";

vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
});

function makePage(contexts: KbItem[][]) {
  const page = Object.create(Page.prototype) as Page;
  Object.assign(page, {
    kbContexts: contexts,
    kbContext: 0,
    kbIndex: 1,
    busy: () => false,
    kbStartIndex: () => 0,
    blurKb: vi.fn(),
    clearMouseHovers: vi.fn(),
    focusKb: vi.fn(),
    moveKb: vi.fn(),
  });
  const navigate = (event: Partial<KeyboardEvent>) =>
    (page as unknown as { kbNavigate(e: KeyboardEvent): boolean }).kbNavigate(
      event as KeyboardEvent,
    );
  return { navigate, internals: page as unknown as {
    kbContext: number;
    kbIndex: number | null;
    moveKb: ReturnType<typeof vi.fn>;
    focusKb: ReturnType<typeof vi.fn>;
  } };
}

function items(n: number): KbItem[] {
  return Array.from({ length: n }, () => ({ hover: () => {}, click: () => {} }));
}

describe("菜单「重置」键导航", () => {
  it("主菜单等单上下文页面按重置不移动光标、不消费按键", () => {
    const { navigate, internals } = makePage([items(6)]);
    const preventDefault = vi.fn();
    const handled = navigate({ key: "r", shiftKey: false, preventDefault } as unknown as KeyboardEvent);
    expect(handled).toBe(false);
    expect(internals.kbIndex).toBe(1);
    expect(internals.kbContext).toBe(0);
    expect(internals.moveKb).not.toHaveBeenCalled();
    expect(internals.focusKb).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("多上下文页面（设置页侧栏/内容区）按重置仍切换上下文", () => {
    const { navigate, internals } = makePage([items(4), items(5)]);
    navigate({ key: "r", shiftKey: false, preventDefault: vi.fn() });
    expect(internals.kbContext).toBe(1);
    expect(internals.kbIndex).toBe(0);
    expect(internals.focusKb).toHaveBeenCalledTimes(1);
    expect(internals.moveKb).not.toHaveBeenCalled();
  });
});
