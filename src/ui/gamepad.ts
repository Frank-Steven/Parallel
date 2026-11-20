import { SETTINGS_CHANGED, keyName, loadSettings } from "./store";
import type { KeyAction } from "./store";

/**
 * 虚拟按键（gameboy 模式的输入层，布局/取景见 ui/gameboy.ts）：
 * 方向十字 + 确认/返回 + 撤销/重置，键面文字实时显示键位设置中
 * 绑定的键（改键后立即换新）。按下即按当前键位绑定派发合成
 * keydown——与物理键盘走完全相同的输入管线（关卡移动/菜单导航/
 * 设置操作无需分别适配）；按住自动重复（模拟键盘连发）。
 * 仅在 gameboy 模式启用时可见（容器类 gameboy-* 控制，样式
 * 与深色模糊保护区见 ui.css）。
 */
const REPEAT_DELAY_MS = 380;
const REPEAT_INTERVAL_MS = 150;

/**
 * 方向键键形：正方形 + 一个等腰直角三角形构成的五边形（箭头形），
 * 五角带圆角。正方形即按钮本身（viewBox 上部 100×100），三角形探出
 * 按钮外（高 = 边长一半、顶角恰为直角）——尖头朝十字中心时，四个
 * 按钮的三角形正好铺满十字中央的正方形区域（尖端互稍重叠 1 单位，
 * 避免接缝露底）。尖朝下绘制，四个方向由 CSS 绕正方形中心旋转得到。
 */
const DPAD_PATH =
  "M 8 0 L 92 0 Q 100 0 100 8 L 100 92 Q 100 100 94.3 105.9 L 55.5 145.1 Q 50 151 44.5 145.1 L 5.7 105.9 Q 0 100 0 92 L 0 8 Q 0 0 8 0 Z";

export class VirtualPad {
  private readonly root = document.createElement("div");
  private readonly buttons: { action: KeyAction; label: HTMLElement }[] = [];

  constructor(container: HTMLElement) {
    this.root.className = "vpad";

    const left = this.zone("vpad-left");
    const dpad = document.createElement("div");
    dpad.className = "vpad-dpad";
    dpad.append(
      this.button("up", "vpad-btn vpad-up", true),
      this.button("left", "vpad-btn vpad-left-btn", true),
      this.button("right", "vpad-btn vpad-right-btn", true),
      this.button("down", "vpad-btn vpad-down", true),
    );
    left.append(dpad, this.button("undo", "vpad-small"));

    const right = this.zone("vpad-right");
    const actions = document.createElement("div");
    actions.className = "vpad-actions";
    // 经典布局：返回在左、确认在右
    actions.append(this.button("back", "vpad-round"), this.button("confirm", "vpad-round"));
    right.append(actions, this.button("reset", "vpad-small"));

    this.root.append(left, right);
    container.appendChild(this.root);
    this.refreshLabels();
    window.addEventListener(SETTINGS_CHANGED, () => this.refreshLabels());
  }

  /** 键面文字 = 键位设置中绑定的键（特殊键用图标表示，见 store.keyName）。 */
  private refreshLabels(): void {
    const keymap = loadSettings().keymap;
    for (const { action, label } of this.buttons) label.textContent = keyName(keymap[action]);
  }

  private zone(className: string): HTMLElement {
    const zone = document.createElement("div");
    zone.className = `vpad-zone ${className}`;
    return zone;
  }

  /** 动作按钮：按下派发一次绑定键的 keydown，按住后按键盘连发节奏重复。
   *  shape 为方向键键形（五边形 SVG + 独立文字层，见 DPAD_PATH）。 */
  private button(action: KeyAction, className: string, shape = false): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = className;
    let label: HTMLElement = btn;
    if (shape) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 100 151");
      svg.classList.add("vpad-shape");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", DPAD_PATH);
      svg.appendChild(path);
      const span = document.createElement("span");
      span.className = "vpad-label";
      btn.append(svg, span);
      label = span;
    }
    this.buttons.push({ action, label });
    let delay: number | null = null;
    let repeat: number | null = null;
    const fire = () => {
      // 每次按键重读键位绑定：改键立即生效
      window.dispatchEvent(new KeyboardEvent("keydown", { key: loadSettings().keymap[action] }));
    };
    const release = () => {
      btn.classList.remove("held");
      if (delay !== null) window.clearTimeout(delay);
      if (repeat !== null) window.clearInterval(repeat);
      delay = repeat = null;
    };
    btn.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      btn.setPointerCapture(event.pointerId);
      release();
      btn.classList.add("held");
      fire();
      delay = window.setTimeout(() => {
        repeat = window.setInterval(fire, REPEAT_INTERVAL_MS);
      }, REPEAT_DELAY_MS);
    });
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointercancel", release);
    return btn;
  }
}
