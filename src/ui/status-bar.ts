import { SETTINGS_CHANGED, loadSettings } from "./store";
import { setFullscreen } from "./fullscreen";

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
let lastAppliedHidden: boolean | null = null;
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

/** 隐藏/恢复系统状态栏（Android Tauri 走原生沉浸式命令；纯 web 在用户手势下退化为全屏 API）。 */
export async function applyStatusBarVisibility(
  hidden: boolean,
  opts?: { userGesture?: boolean },
): Promise<void> {
  const invoke = tauriInvoke();
  if (invoke) {
    try {
      await invoke("set_status_bar_hidden", { hidden });
    } catch {
      /* 原生暂不可用时静默忽略，不影响界面 */
    }
    scheduleInsetRefresh();
    return;
  }
  if (opts?.userGesture) {
    await setFullscreen(hidden).catch(() => {});
    scheduleInsetRefresh();
  }
}

/** 设置页开关点击入口（带用户手势；同步内部标记避免 SETTINGS_CHANGED 重复触发一次）。 */
export async function applyStatusBarFromUi(hidden: boolean): Promise<void> {
  lastAppliedHidden = hidden;
  await applyStatusBarVisibility(hidden, { userGesture: true });
}

/** 启动初始化：按设置应用隐藏状态栏、发布安全区 CSS 变量，并监听设置/窗口尺寸/回前台恢复。 */
export function initStatusBarAndSafeArea(): void {
  if (typeof window === "undefined") return;
  writeSafeAreaVars(cssEnvInsets());
  void (async () => {
    const h = loadSettings().hideStatusBar;
    lastAppliedHidden = h;
    await applyStatusBarVisibility(h, { userGesture: false });
  })();

  window.addEventListener(SETTINGS_CHANGED, () => {
    const h = loadSettings().hideStatusBar;
    if (lastAppliedHidden !== h) {
      lastAppliedHidden = h;
      void applyStatusBarVisibility(h, { userGesture: false });
    } else {
      void refreshSafeAreaInsets();
    }
  });
  window.addEventListener("resize", () => void refreshSafeAreaInsets());
  window.addEventListener("orientationchange", () => void refreshSafeAreaInsets());
  window.visualViewport?.addEventListener("resize", () => void refreshSafeAreaInsets());
  const onResume = () => {
    if (document.visibilityState === "hidden") return;
    // Android 切后台回来/弹窗关闭后系统栏可能自动恢复：若开启隐藏则重新隐藏
    if (loadSettings().hideStatusBar && lastAppliedHidden === true) {
      void applyStatusBarVisibility(true, { userGesture: false });
    } else {
      void refreshSafeAreaInsets();
    }
  };
  window.addEventListener("focus", onResume);
  document.addEventListener("visibilitychange", onResume);
}
