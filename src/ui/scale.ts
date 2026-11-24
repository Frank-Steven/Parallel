/**
 * 全局 UI 比例尺：HUD（关卡信息/通关条件）的尺寸与到屏幕顶缘的距离、
 * 底部按键提示的尺寸与底缘距离、浮动提示共用同一比例尺——跨屏幕尺寸
 * 这些量等比缩放，观感一致。（虚拟按键的尺寸与边距走另一套屏幕比例
 * 分段规格，由 gameboy.ts vpadSpec 计算并经 installVpadVars 发布为
 * :root CSS 变量：--vbtn / --gb-m / --gb-cy / --gb-band 等。）
 * r = max(min(vw, vh) / 720, 0.65)：以短边 720px（桌面 720p）为 1——
 * 小屏收缩到下限 0.65（文字可读性下限）；大屏不设上限、随短边线性放大
 * （地图格宽本就随屏幕线性变化，UI 同尺才协调）。边缘距离等纯空间量用
 * uiSpace()（同式、无 0.65 下限，随短边持续收缩）。
 * JS 侧用 uiScale() / uiSpace()，CSS 侧用 :root 的 --ui-scale / --ui-space
 * （installUiScale 维护）。
 */
export function uiScale(): number {
  return Math.max(0.65, Math.min(window.innerWidth, window.innerHeight) / 720);
}

/** 间距比例尺：边缘距离等「空间量」用——不设下限，随短边持续收缩
 *  （文字尺寸有 0.65 可读性下限，间距没有；小屏上文字/按键缩到下限后，
 *  若间距冻结会显得浮空）。 */
export function uiSpace(): number {
  return Math.min(window.innerWidth, window.innerHeight) / 720;
}

/** 把 --ui-scale / --ui-space 挂到 :root 并随窗口尺寸更新
 *  （HUD 顶距/提示底距/虚拟按键边缘距的 CSS calc 用）。 */
export function installUiScale(): void {
  const apply = () => {
    const style = document.documentElement.style;
    style.setProperty("--ui-scale", uiScale().toFixed(4));
    style.setProperty("--ui-space", uiSpace().toFixed(4));
  };
  apply();
  window.addEventListener("resize", apply);
}
