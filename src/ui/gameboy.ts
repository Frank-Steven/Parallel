import type { FramingRect } from "../renderer/camera";
import type { Settings } from "./store";

/**
 * 虚拟按键（gameboy 模式）：移动设备上屏幕分出一部分给虚拟按键，
 * 摄像机的对焦目标被约束在剩余的取景有效区内（见 renderer/camera.ts
 * 的 framing）。按屏幕方向分两种布局：
 * - 竖屏（gameboy 式）：按键在下方，取景区在屏幕上部；
 * - 横屏（switch 式）：按键分列左右，取景区居中。
 * 开关在设置/画面的「显示虚拟按键」：auto = 移动设备且屏幕比例落在
 * 竖屏范围时默认启用；首次手动切换后转为显式开/关。
 * 模式容器类（gameboy / gameboy-portrait / gameboy-landscape）由
 * main.ts 挂在 #app 上，虚拟按键的呈现与样式挂在这几个类下。
 */

export type GameboyLayout = "portrait" | "landscape";

/** 自动启用的比例范围（窄边/长边）：覆盖常见手机竖屏；横竖屏对称判定，
 *  手机横屏同样在默认启用范围内（横屏用 switch 式布局） */
const AUTO_PORTRAIT_MIN = 0.4;
const AUTO_PORTRAIT_MAX = 0.75;

/** 各布局的取景有效区（归一化到视口，y 自顶向下）；其余区域留给虚拟按键。
 *  竖屏顶部预留 8%：超过绝大多数手机的状态栏 + 摄像头挖孔高度；
 *  横屏侧带 20%：兼作安全区，避开各机型的摄像头挖孔/刘海 */
export const GAMEBOY_FRAMING: Record<GameboyLayout, FramingRect> = {
  portrait: { x: 0.05, y: 0.08, w: 0.9, h: 0.46 },
  landscape: { x: 0.2, y: 0.05, w: 0.6, h: 0.9 },
};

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

/** 横屏按键的竖直居中系数：屏幕比例越接近正方形，按键越靠竖直
 *  中央。返回 0（≥ 2:1 的宽屏，按键收在屏幕上方 3/5 区域）到 1
 *  （正方形，按键居中于侧带）；main.ts 下发为 CSS 变量 --gb-center。 */
export function landscapeCenterBias(): number {
  const a = aspect();
  const WIDE = 2;
  const SQUARE = 1;
  return Math.min(1, Math.max(0, (WIDE - a) / (WIDE - SQUARE)));
}
