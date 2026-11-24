import type { FramingRect } from "../renderer/camera";
import { uiScale, uiSpace } from "./scale";
import { SETTINGS_CHANGED, loadSettings } from "./store";
import type { Settings } from "./store";

/**
 * 虚拟按键（gameboy 模式）：移动设备上屏幕分出一部分给虚拟按键，
 * 摄像机的对焦目标被约束在剩余的取景有效区内（见 renderer/camera.ts
 * 的 framing）。按屏幕方向分两种布局：
 * - 竖屏（gameboy 式）：按键在下方，取景区在屏幕上部；
 * - 横屏（switch 式）：按键分列左右，取景区居中。
 * 开关在设置/画面的「显示虚拟按键」：auto = 移动设备且屏幕比例落在
 * 竖屏范围时默认启用；首次手动切换后转为显式开/关。同页的「按键尺寸」
 * 滑条给出整体尺寸倍率（vpadSpec 的 k，所有派生量同乘、分界保持无缝）。
 * 模式容器类（gameboy / gameboy-portrait / gameboy-landscape）由
 * main.ts 挂在 #app 上，虚拟按键的呈现与样式挂在这几个类下。
 */

export type GameboyLayout = "portrait" | "landscape";

/** 自动启用的比例范围（窄边/长边）：覆盖常见手机竖屏；横竖屏对称判定，
 *  手机横屏同样在默认启用范围内（横屏用 switch 式布局） */
const AUTO_PORTRAIT_MIN = 0.4;
const AUTO_PORTRAIT_MAX = 0.75;

/** 16:9 分界处的平滑过渡：比例 r（长边/短边，或横屏 vw/vh）落在
 *  [16/9 − δ, 16/9 + δ] 内时用 smoothstep 在「偏方屏基准」与「宽屏基准」
 *  两套公式间插值。分段函数在分界处取值相等但斜率突变（拖动窗口过分界时
 *  按键速度跳变、骤起骤停），smoothstep 使所有派生量 C1 连续 */
const BLEND_R0 = 16 / 9;
const BLEND_HALF = 0.14;

/** 过渡权重：0 = 偏方屏基准，1 = 宽屏基准，带内 smoothstep 平滑插值 */
function wideBlend(r: number): number {
  const x = Math.min(1, Math.max(0, (r - (BLEND_R0 - BLEND_HALF)) / (2 * BLEND_HALF)));
  return x * x * (3 - 2 * x);
}

/** 竖屏底部按键带高度（px）：按键堆叠顶 = 边距 + 提示条带 + 5.22 键面
 *  （小键 1 + 间隔 1.1 + 十字高 3.12），带高 = 堆叠顶 + 0.4 键面呼吸，
 *  且不低于 k×45.96% 屏高（默认倍率下与引入尺寸设置前的静态 46% 一致）。
 *  按键缩小时带高同步收缩，把空间让给画面 */
function portraitBandH(k: number, vh: number, margin: number, vbtn: number): number {
  return Math.max(k * 0.4596 * vh, margin + portraitHintLift() + 5.62 * vbtn);
}

/** 竖屏布局的取景有效区（归一化到视口，y 自顶向下）；其余区域留给虚拟
 *  按键。顶部预留 8%：超过绝大多数手机的状态栏 + 摄像头挖孔高度；底部
 *  带高随按键尺寸倍率涨缩（见 portraitBandH）。横屏取景由 gameboyFraming
 *  按按键带宽度即时求解（侧带兼作摄像头安全区） */
function portraitFraming(spec: { vbtn: number; margin: number; scale: number }): FramingRect {
  const vh = Math.max(window.innerHeight, 1);
  const band = portraitBandH(spec.scale, vh, spec.margin, spec.vbtn) / vh;
  return { x: 0.05, y: 0.08, w: 0.9, h: 0.92 - band };
}

/** 虚拟按键规格（gameboy 两种布局共用）：屏幕比例长于 16:9 时十字键组
 *  宽 = 40% 短边、边距 = 10% 短边；偏方屏以长边为基准取 22.5% / 5.625%
 *  ——分界处两式相等（0.4×9 = 0.225×16，0.1×9 = 0.05625×16），两套基准
 *  在 16:9 附近的过渡带内由 wideBlend 平滑插值（无斜率跳变）。整体再乘
 *  设置里的按键尺寸倍率 k（所有派生量同乘 k）。键面 = 十字宽 / 3.12
 *  （3 键 + 2 缝，缝 = 0.06 键面）。结果为所有消费者的单一数据源：
 *  installVpadVars 发布为 CSS 变量供 ui.css 布局，gameboyFraming 据此
 *  求取景框 */
export function vpadSpec(): { vbtn: number; margin: number; scale: number } {
  const vw = Math.max(window.innerWidth, 1);
  const vh = Math.max(window.innerHeight, 1);
  const short = Math.min(vw, vh);
  const long = Math.max(vw, vh);
  const t = wideBlend(long / short);
  const k = loadSettings().gameboyScale;
  return {
    vbtn: (k * ((1 - t) * 0.225 * long + t * 0.4 * short)) / 3.12,
    margin: k * ((1 - t) * 0.05625 * long + t * 0.1 * short),
    scale: k,
  };
}

/** 竖屏底部腾给按键提示的条带高度（px）：按键组整体上移这么多，底部
 *  空间放按键提示（见 ui.css 的 .gameboy-portrait 提示规则）。构成 =
 *  提示底缘距（43.2 间距单位，与全局提示一致）+ 提示行高（≈27 字号单位）
 *  + 提示与小键的间隙；随 --ui-space/--ui-scale 缩放（见 ui/scale.ts） */
function portraitHintLift(): number {
  return 53.2 * uiSpace() + 27 * uiScale();
}

/** 横屏按键组的竖直定位（自顶，px）：宽屏（>16:9）锚在屏幕的 3:5 分点
 *  （0.375 屏高，中上）——十字组中心在该点、小键在其下 2.51 键面；偏方屏
 *  参照屏幕竖直中心（十字组中心 = 中心上方 1.56 键面、小键中心 = 中心下方
 *  0.95 键面），按键簇保持在中部附近，不随屏高增大而吊到顶部。两套基准在
 *  16:9 过渡带内平滑插值（见 wideBlend） */

/**
 * 把虚拟按键几何发布为 :root CSS 变量（随窗口尺寸与设置更新）：
 * --vbtn 键面、--gb-m 边距、--gb-cy / --gb-small-cy 横屏十字组/小键的
 * 中心高、--gb-band 横屏侧带宽、--gb-band-h 竖屏底部带高、--gb-lift
 * 竖屏按键组上移量（底部腾给按键提示）。ui.css 的按键布局、HUD/浮动
 * 提示/通关浮层对按键专属区的避让全部取自这组变量（仅 .gameboy-* 态下
 * 使用）。
 */
export function installVpadVars(): void {
  const apply = () => {
    const vh = Math.max(window.innerHeight, 1);
    const { vbtn, margin, scale } = vpadSpec();
    // 横屏竖直定位的两套基准在 16:9 过渡带内平滑插值（见 wideBlend）：
    // 宽屏锚 3:5 分点；偏方屏参照屏幕竖直中心
    const t = wideBlend(Math.max(window.innerWidth, 1) / vh);
    const cy = (1 - t) * (vh / 2 - 1.56 * vbtn) + t * (0.375 * vh);
    const root = document.documentElement.style;
    root.setProperty("--vbtn", `${vbtn.toFixed(2)}px`);
    root.setProperty("--gb-m", `${margin.toFixed(2)}px`);
    // 横屏竖直定位（竖屏布局底缘锚定，由 ui.css 的 calc 从 --gb-m/--vbtn 推导）
    root.setProperty("--gb-cy", `${cy.toFixed(2)}px`);
    root.setProperty(
      "--gb-small-cy",
      `${((1 - t) * (vh / 2 + 0.95 * vbtn) + t * (cy + 2.51 * vbtn)).toFixed(2)}px`,
    );
    root.setProperty("--gb-band", `${(margin + 3.52 * vbtn).toFixed(2)}px`);
    root.setProperty(
      "--gb-band-h",
      `${portraitBandH(scale, vh, margin, vbtn).toFixed(2)}px`,
    );
    root.setProperty("--gb-lift", `${portraitHintLift().toFixed(2)}px`);
  };
  apply();
  window.addEventListener("resize", apply);
  window.addEventListener(SETTINGS_CHANGED, apply);
}

/** 当前布局的取景有效区：横屏侧带宽度 = 边距 + 十字宽 + 内侧 0.4 键面呼吸
 *  （按键组始终收进侧带、不压取景区，与 ui.css 的 --gb-band 同源）；
 *  竖屏带高随按键尺寸倍率（见 portraitBandH，与 ui.css 的 --gb-band-h 同源） */
export function gameboyFraming(layout: GameboyLayout): FramingRect {
  const spec = vpadSpec();
  if (layout === "portrait") return portraitFraming(spec);
  const vw = Math.max(window.innerWidth, 1);
  const band = (spec.margin + 3.52 * spec.vbtn) / vw;
  const w = Math.max(1 - 2 * band, 0.2);
  return { x: (1 - w) / 2, y: 0.05, w, h: 0.9 };
}

function aspect(): number {
  return window.innerWidth / Math.max(window.innerHeight, 1);
}

/**
 * 暂停 gameboy 模式的页面级开关（如设置的键位子页：恢复全屏取景、
 * 隐藏虚拟按键，回到引入 gameboy 之前的呈现规格）。main.ts 监听
 * GAMEBOY_SUSPENDED 重评估取景与容器类；离开页面时必须复位。
 */
let suspended = false;
export const GAMEBOY_SUSPENDED = "parallel:gameboy-suspended";

export function gameboySuspended(): boolean {
  return suspended;
}

export function setGameboySuspended(value: boolean): void {
  if (suspended === value) return;
  suspended = value;
  window.dispatchEvent(new CustomEvent(GAMEBOY_SUSPENDED));
}

/** 移动设备 UA 判定（Tauri Android/iOS webview 里 pointer:coarse 可能缺失，
 *  UA 是更可靠的移动端信号） */
function isMobileUA(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/** 虚拟按键当前是否生效（显式设置优先；auto 时移动设备 + 手机屏幕比例范围内启用）。 */
export function virtualButtonsActive(settings: Settings): boolean {
  if (settings.virtualButtons !== "auto") return settings.virtualButtons;
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const a = aspect();
  // 横竖屏对称：取窄边/长边，横屏落在手机比例范围同样默认启用
  const narrow = Math.min(a, 1 / a);
  return (coarse || isMobileUA()) && narrow >= AUTO_PORTRAIT_MIN && narrow <= AUTO_PORTRAIT_MAX;
}

/** 当前布局（未启用为 null）：竖屏 gameboy 式 / 横屏 switch 式。 */
export function gameboyLayout(settings: Settings): GameboyLayout | null {
  if (!virtualButtonsActive(settings)) return null;
  return aspect() < 1 ? "portrait" : "landscape";
}
