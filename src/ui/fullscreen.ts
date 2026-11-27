/**
 * 全屏控制：Tauri 环境走原生窗口全屏（启动即可应用，Esc 不会退出）；
 * 纯 web 退回 Fullscreen API（进入全屏需要用户手势，Esc 会退出——
 * 系统级退出由 onFullscreenChange 回同步设置）。
 */

interface TauriWindow {
  setFullscreen: (fullscreen: boolean) => Promise<void>;
  isFullscreen: () => Promise<boolean>;
}

function tauriWindow(): TauriWindow | null {
  return window.__TAURI__?.window?.getCurrentWindow?.() ?? null;
}

/** 启动时是否允许直接应用全屏（web 全屏必须由用户手势触发）。 */
export function canApplyAtStartup(): boolean {
  return tauriWindow() !== null;
}

export async function isFullscreen(): Promise<boolean> {
  const win = tauriWindow();
  if (win) return win.isFullscreen().catch(() => false);
  return !!document.fullscreenElement;
}

export async function setFullscreen(target: boolean): Promise<void> {
  const win = tauriWindow();
  if (win) {
    await win.setFullscreen(target).catch(() => {});
    return;
  }
  if (target) await document.documentElement.requestFullscreen().catch(() => {});
  else if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
}

/**
 * 全屏状态变化监听。web 用 fullscreenchange；Tauri 原生全屏没有专门事件，
 * 窗口尺寸变化时重新判定（进入/退出原生全屏必伴随 resize）。
 */
export function onFullscreenChange(cb: (fullscreen: boolean) => void, signal?: AbortSignal): void {
  const win = tauriWindow();
  if (!win) {
    document.addEventListener("fullscreenchange", () => cb(!!document.fullscreenElement), {
      signal,
    });
    return;
  }
  let last: boolean | null = null;
  const check = async () => {
    const full = await win.isFullscreen().catch(() => null);
    if (full !== null && full !== last) {
      last = full;
      cb(full);
    }
  };
  window.addEventListener("resize", () => void check(), { signal });
  void check();
}
