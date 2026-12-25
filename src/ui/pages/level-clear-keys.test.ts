import { describe, expect, it, vi } from "vitest";
import { LevelPage } from "./level";
import { DEFAULT_KEYMAP } from "../store";

vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
});
vi.stubGlobal("document", {
  getElementById: (id: string) =>
    id === "overlay" ? { classList: { contains: () => true } } : null,
});

function makePage(clearedNext: string | null) {
  const page = Object.create(LevelPage.prototype) as LevelPage;
  const proceed = vi.fn();
  const exit = vi.fn();
  Object.assign(page, {
    clearShown: true,
    clearedNext,
    poem: null,
    introEl: null,
    thumbOverlayMode: "none",
    loopLocked: false,
    queue: [],
    manager: { isActive: () => true },
    proceedAfterClear: proceed,
    exit,
  });
  const press = (key: string) =>
    page.onKey({ key, preventDefault: () => {} } as unknown as KeyboardEvent);
  return { press, proceed, exit };
}

describe("结算浮层按键路由（绑定键）", () => {
  it("连续通关模式：confirm 继续下一关、back 返回选关、其它键（含移动键）不动作", () => {
    const { press, proceed, exit } = makePage("/8-3.json");
    press("w"); // 移动键不继续也不返回
    expect(proceed).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();

    press(DEFAULT_KEYMAP.confirm); // " "
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();

    press(DEFAULT_KEYMAP.back); // Escape
    expect(exit).toHaveBeenCalledTimes(1);
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("非连续通关模式：按任意键都返回选关（走 proceedAfterClear 的非连跳分支）", () => {
    const { press, proceed, exit } = makePage(null);
    press("w");
    press(DEFAULT_KEYMAP.back);
    press(DEFAULT_KEYMAP.confirm);
    expect(proceed).toHaveBeenCalledTimes(3);
    expect(exit).not.toHaveBeenCalled(); // exit 由 proceedAfterClear 内部按场景调用，这里已隔离 stub
  });

  it("改键后连续通关按新 confirm/back 绑定键生效", () => {
    localStorage.getItem = () => JSON.stringify({ keymap: { ...DEFAULT_KEYMAP, confirm: "p", back: "o" } });
    try {
      const { press, proceed, exit } = makePage("/8-3.json");
      press(" "); // 旧空格不再继续
      expect(proceed).not.toHaveBeenCalled();
      press("p");
      expect(proceed).toHaveBeenCalledTimes(1);
      press("o");
      expect(exit).toHaveBeenCalledTimes(1);
    } finally {
      localStorage.getItem = () => null;
    }
  });
});
