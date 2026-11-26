import { SETTINGS_CHANGED, keyName, loadSettings } from "./store";
import type { KeyAction } from "./store";
import { audio } from "../audio";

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
 * 避免接缝露底）。尖朝下绘制，四个方向由 path 的 transform 属性绕
 * 方形中心 (50,50) 旋转得到（见 button 的注释：不用 CSS transform）。
 */
const DPAD_PATH =
  "M 8 0 L 92 0 Q 100 0 100 8 L 100 92 Q 100 100 94.3 105.9 L 55.5 145.1 Q 50 151 44.5 145.1 L 5.7 105.9 Q 0 100 0 92 L 0 8 Q 0 0 8 0 Z";

/**
 * 键面文字的设计空间：按设计键面 100px（设计字号 34px = 键面 × 0.34）
 * 一次性光栅化，之后随实际键面只做 transform 缩放——与 page.ts 的文字
 * 方案同理：合成器缩放不触发重排/重光栅，移动端 WebView 上渲染稳定，
 * 且键面 ≤100px 内缩放恒为向下采样。
 */
const DESIGN_VBTN = 100;

export class VirtualPad {
  private readonly root = document.createElement("div");
  private readonly buttons: { action: KeyAction; label: HTMLElement }[] = [];
  private readonly shapes: SVGPathElement[] = [];

  constructor(container: HTMLElement) {
    this.root.className = "vpad";

    const left = this.zone("vpad-left");
    const dpad = document.createElement("div");
    dpad.className = "vpad-dpad";
    dpad.append(
      this.button("up", "vpad-btn vpad-up", 0),
      this.button("left", "vpad-btn vpad-left-btn", -90),
      this.button("right", "vpad-btn vpad-right-btn", 90),
      this.button("down", "vpad-btn vpad-down", 180),
    );
    left.append(dpad, this.button("undo", "vpad-small"));

    // SVG 描边按 viewBox 用户单位（2.5 ≈ 键面 2.5%）随键面缩放，键面极小时
    // 渲染不足一像素会发虚糊边；这里按实际键面补足到约 0.8 CSS px，
    // 键面 ≥32px 时保持 2.5 不变（正常尺寸不受影响）。键面文字同步按
    // 设计空间缩放（见 DESIGN_VBTN）：所有键共用同一 --vbtn，一次测量全覆盖
    const probe = dpad.querySelector<HTMLElement>(".vpad-btn")!;
    new ResizeObserver(() => {
      const vbtn = probe.getBoundingClientRect().width;
      const sw = Math.max(2.5, 80 / Math.max(vbtn, 1));
      for (const path of this.shapes) path.style.strokeWidth = `${sw}`;
      const s = vbtn / DESIGN_VBTN;
      for (const { label } of this.buttons) label.style.transform = `scale(${s})`;
    }).observe(probe);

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

  /** 键面文字 = 键位设置中绑定的键（特殊键按平台显示图标或文字，见 store.keyName）。 */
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
   *  rotate 非空时为方向键（五边形 SVG + 独立文字层，见 DPAD_PATH）；
   *  方向由 path 的 transform 属性绕方形中心 (50,50) 旋转给出——不用 CSS
   *  transform：Firefox 对带 CSS transform 的外层 SVG 的 viewBox 映射
   *  有渲染 bug（键形被压短、尖端消失）。 */
  private button(action: KeyAction, className: string, rotate: number | null = null): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = className;
    // 键名一律放在独立文字层（设计空间缩放，见 DESIGN_VBTN；方向键还需
    // 叠在键形 SVG 之上）
    const span = document.createElement("span");
    span.className = "vpad-label";
    if (rotate !== null) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 100 151");
      // 盒恒为 100:151（宽 100%、高 151%），禁用等比适配：任何浏览器下
      // 键形都精确撑满按钮、尖端抵达盒缘，不因宽高计算差异而缩短
      svg.setAttribute("preserveAspectRatio", "none");
      svg.classList.add("vpad-shape");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", DPAD_PATH);
      if (rotate !== 0) path.setAttribute("transform", `rotate(${rotate} 50 50)`);
      svg.appendChild(path);
      this.shapes.push(path);
      btn.append(svg, span);
    } else {
      btn.appendChild(span);
    }
    this.buttons.push({ action, label: span });
    let delay: number | null = null;
    let repeat: number | null = null;
    let heldKey: string | null = null;
    const fire = (repeated: boolean) => {
      if (heldKey === null) return;
      window.dispatchEvent(new KeyboardEvent("keydown", { key: heldKey, repeat: repeated }));
    };
    const release = () => {
      btn.classList.remove("held");
      if (delay !== null) window.clearTimeout(delay);
      if (repeat !== null) window.clearInterval(repeat);
      delay = repeat = null;
      // 与真实键盘对齐：按住期间产生 repeat 重复的 keydown，松开补 keyup
      if (heldKey !== null) window.dispatchEvent(new KeyboardEvent("keyup", { key: heldKey }));
      heldKey = null;
    };
    btn.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      audio.play("vpad", { cooldown: 0.05 });
      btn.setPointerCapture(event.pointerId);
      release();
      btn.classList.add("held");
      heldKey = loadSettings().keymap[action];
      fire(false);
      delay = window.setTimeout(() => {
        repeat = window.setInterval(() => fire(true), REPEAT_INTERVAL_MS);
      }, REPEAT_DELAY_MS);
    });
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointercancel", release);
    return btn;
  }
}
