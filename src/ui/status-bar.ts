export interface SafeAreaInsets {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

interface TauriCoreInvoke {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function tauriInvoke(): TauriCoreInvoke["invoke"] | null {
  const tauri = (window as unknown as { __TAURI__?: { core?: TauriCoreInvoke } }).__TAURI__;
  const invoke = tauri?.core?.invoke;
  return invoke ? invoke.bind(tauri.core) : null;
}

let probeEl: HTMLDivElement | null = null;
let insetTimers: number[] = [];

function cssEnvInsets(): SafeAreaInsets {
  if (typeof document === "undefined" || !document.body) {
    return { top: 0, left: 0, right: 0, bottom: 0 };
  }
  if (!probeEl || !probeEl.isConnected) {
    probeEl = document.createElement("div");
    probeEl.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
      "padding-top:env(safe-area-inset-top,0px);padding-left:env(safe-area-inset-left,0px);" +
      "padding-right:env(safe-area-inset-right,0px);padding-bottom:env(safe-area-inset-bottom,0px);";
    document.body.appendChild(probeEl);
  }
  const cs = getComputedStyle(probeEl);
  return {
    top: parseFloat(cs.paddingTop) || 0,
    left: parseFloat(cs.paddingLeft) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
  };
}

function writeSafeAreaVars(insets: SafeAreaInsets): void {
  const s = document.documentElement.style;
  const px = (n: number) => `${Math.round(Math.max(0, n) * 10) / 10}px`;
  s.setProperty("--safe-top", px(insets.top));
  s.setProperty("--safe-left", px(insets.left));
  s.setProperty("--safe-right", px(insets.right));
  s.setProperty("--safe-bottom", px(insets.bottom));
}

/** 读取安全区（原生 Android cutout/状态栏测量与 CSS env 取大合并）并写入 --safe-* CSS 变量。 */
export async function refreshSafeAreaInsets(): Promise<SafeAreaInsets> {
  const env = cssEnvInsets();
  let native: SafeAreaInsets | null = null;
  const invoke = tauriInvoke();
  if (invoke) {
    try {
      native = (await invoke("get_safe_area_insets")) as SafeAreaInsets;
    } catch {
      native = null;
    }
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const merged: SafeAreaInsets = {
    top: Math.max(env.top, num(native?.top)),
    left: Math.max(env.left, num(native?.left)),
    right: Math.max(env.right, num(native?.right)),
    bottom: Math.max(env.bottom, num(native?.bottom)),
  };
  writeSafeAreaVars(merged);
  return merged;
}

function scheduleInsetRefresh(): void {
  for (const t of insetTimers) window.clearTimeout(t);
  insetTimers = [0, 150, 450].map((ms) =>
    window.setTimeout(() => void refreshSafeAreaInsets(), ms),
  );
}

/** 原生移动端自动沉浸式隐藏系统状态栏（无开关，恒默认隐藏）并刷新安全区。 */
async function hideNativeStatusBar(): Promise<void> {
  const invoke = tauriInvoke();
  if (!invoke) return;
  try {
    await invoke("set_status_bar_hidden", { hidden: true });
  } catch {
    /* 非 Android 平台或未就绪时静默忽略 */
  }
  scheduleInsetRefresh();
}

/** 启动初始化：自动隐藏原生状态栏、发布安全区 CSS 变量，并在回前台/尺寸变化时恢复与刷新。 */
export function initStatusBarAndSafeArea(): void {
  if (typeof window === "undefined") return;
  writeSafeAreaVars(cssEnvInsets());
  void hideNativeStatusBar();

  window.addEventListener("resize", () => void refreshSafeAreaInsets());
  window.addEventListener("orientationchange", () => void refreshSafeAreaInsets());
  window.visualViewport?.addEventListener("resize", () => void refreshSafeAreaInsets());
  const onResume = () => {
    if (document.visibilityState === "hidden") return;
    // Android 切后台回来/弹窗关闭后系统栏可能自动恢复：重新隐藏
    void hideNativeStatusBar();
  };
  window.addEventListener("focus", onResume);
  document.addEventListener("visibilitychange", onResume);
}
