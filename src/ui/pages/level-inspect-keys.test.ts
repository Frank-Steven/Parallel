import { describe, expect, it, vi } from "vitest";
import { LevelPage } from "./level";
import { DEFAULT_KEYMAP } from "../store";

vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
});
vi.stubGlobal("document", {
  getElementById: () => ({ classList: { contains: () => false } }),
});

function makePage(opts: { conditions?: boolean; thumbs?: string[] } = {}) {
  const page = Object.create(LevelPage.prototype) as LevelPage;
  const exit = vi.fn();
  const move = vi.fn();
  Object.assign(page, {
    level: { conditions: opts.conditions === false ? [] : [{ type: "match" }] },
    thumbs: opts.thumbs ?? ["mapB"],
    introEl: null as HTMLElement | null,
    thumbOverlayMode: "none",
    thumbOverlayMap: null as string | null,
    thumbnailsHidden: false,
    loopLocked: false,
    clearShown: false,
    poem: null,
    leaving: false,
    queue: [],
    manager: { isActive: () => true },
    exit,
    move,
    enqueueOrRun: (fn: () => void) => fn(),
    closeThumbOverlay: function (this: any) { this.thumbOverlayMode = "none"; this.thumbOverlayMap = null; },
    openThumbOverlay: function (this: any, id: string, mode: string) { this.thumbOverlayMode = mode; this.thumbOverlayMap = id; },
    setThumbnailsHidden: function (this: any, v: boolean) { this.thumbnailsHidden = v; },
    openIntro: function (this: any) { this.closeThumbOverlay(); this.introEl = { fake: true } as unknown as HTMLElement; },
    closeIntro: function (this: any) { this.introEl = null; },
  });
  const press = (key: string) => page.onKey({ key, preventDefault: () => {}, repeat: false } as unknown as KeyboardEvent);
  const state = () => {
    const p = page as any;
    return { intro: Boolean(p.introEl), thumb: p.thumbOverlayMode, map: p.thumbOverlayMap };
  };
  return { press, state, exit, move };
}

describe("统一查看类视图（文字通关提示 + 缩略图放大视图）按键规则", () => {
  it("游戏中确认打开文字通关提示、再按确认关闭；左右在目标与缩略图放大视图间循环且不触发移动", () => {
    const { press, state, exit, move } = makePage();
    press(DEFAULT_KEYMAP.confirm);
    expect(state()).toEqual({ intro: true, thumb: "none", map: null });
    press(DEFAULT_KEYMAP.confirm);
    expect(state()).toEqual({ intro: false, thumb: "none", map: null });
    expect(exit).not.toHaveBeenCalled();

    press(DEFAULT_KEYMAP.confirm);
    press(DEFAULT_KEYMAP.right); // d 同时是 right 绑定键，打开视图时不能移动角色
    expect(state()).toEqual({ intro: false, thumb: "pin", map: "mapB" });
    expect(move).not.toHaveBeenCalled();

    press(DEFAULT_KEYMAP.right);
    expect(state()).toEqual({ intro: true, thumb: "none", map: null });
    press(DEFAULT_KEYMAP.left);
    expect(state()).toEqual({ intro: false, thumb: "pin", map: "mapB" });
    expect(move).not.toHaveBeenCalled();

    press(DEFAULT_KEYMAP.undo);
    press(DEFAULT_KEYMAP.reset);
    expect(state()).toEqual({ intro: false, thumb: "pin", map: "mapB" });
  });

  it("查看视图打开时按「退出」只关视图不退出关卡；视图已关时按「退出」才正常退出关卡", () => {
    const { press, state, exit } = makePage();
    press(DEFAULT_KEYMAP.confirm); // open goal
    press(DEFAULT_KEYMAP.back);
    expect(state().intro).toBe(false);
    expect(exit).not.toHaveBeenCalled();

    press(DEFAULT_KEYMAP.confirm);
    press(DEFAULT_KEYMAP.right); // switch to thumb pin
    press(DEFAULT_KEYMAP.back);
    expect(state()).toEqual({ intro: false, thumb: "none", map: null });
    expect(exit).not.toHaveBeenCalled();

    press(DEFAULT_KEYMAP.back);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("无通关条件关卡的确认键打开首个缩略图放大视图；自定义 confirm 键位生效", () => {
    localStorage.getItem = () => JSON.stringify({ keymap: { ...DEFAULT_KEYMAP, confirm: "p" } });
    try {
      const { press, state } = makePage({ conditions: false, thumbs: ["mX", "mY"] });
      press(" ");
      expect(state().thumb).toBe("none");
      press("p");
      expect(state()).toEqual({ intro: false, thumb: "pin", map: "mX" });
      press(DEFAULT_KEYMAP.left);
      expect(state()).toEqual({ intro: false, thumb: "pin", map: "mY" });
      press("p");
      expect(state()).toEqual({ intro: false, thumb: "none", map: null });
    } finally {
      localStorage.getItem = () => null;
    }
  });
});
