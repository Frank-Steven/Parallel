import { describe, expect, it, vi } from "vitest";
import { ConfirmChainModal } from "./confirm-dialog";
import { DEFAULT_KEYMAP } from "./store";

const customKeymap = {
  ...DEFAULT_KEYMAP,
  up: "i",
  down: "k",
  left: "j",
  right: "l",
  confirm: "p",
  back: "o",
};

vi.stubGlobal("localStorage", {
  getItem: (k: string) =>
    k === "parallel:settings" ? JSON.stringify({ keymap: customKeymap }) : null,
  setItem: () => {},
  removeItem: () => {},
});

function makeModal() {
  const m = Object.create(ConfirmChainModal.prototype) as ConfirmChainModal;
  const cancel = vi.fn();
  const setFocus = vi.fn();
  const activateFocused = vi.fn();
  Object.assign(m, {
    closed: false,
    closing: false,
    focusIndex: 0,
    cancel,
    setFocus,
    activateFocused,
  });
  const key = (k: string, repeat = false) =>
    m.handleKey({ key: k, repeat, preventDefault: () => {}, stopPropagation: () => {} } as unknown as KeyboardEvent);
  return { m, cancel, setFocus, activateFocused, key };
}

describe("删除存档确认弹窗只认绑定键", () => {
  it("绑定键生效，改键后硬编码的 Esc/Enter/空格/方向键/Tab 不再触发动作", () => {
    const { cancel, setFocus, activateFocused, key } = makeModal();

    for (const hardcoded of ["Escape", "Enter", " ", "Tab", "ArrowLeft", "ArrowRight"]) {
      key(hardcoded);
    }
    expect(cancel).not.toHaveBeenCalled();
    expect(setFocus).not.toHaveBeenCalled();
    expect(activateFocused).not.toHaveBeenCalled();

    key("o"); // 绑定 back
    expect(cancel).toHaveBeenCalledTimes(1);
    key("j"); // 绑定 left
    expect(setFocus).toHaveBeenCalledTimes(1);
    key("l"); // 绑定 right
    expect(setFocus).toHaveBeenCalledTimes(2);
    key("p"); // 绑定 confirm
    expect(activateFocused).toHaveBeenCalledTimes(1);
  });
});
