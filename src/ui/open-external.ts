interface TauriInvokeApi {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function tauriInvoke(): ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __TAURI__?: { core?: TauriInvokeApi };
    __TAURI_INTERNALS__?: TauriInvokeApi;
  };
  const coreInvoke = w.__TAURI__?.core?.invoke;
  if (coreInvoke) return coreInvoke.bind(w.__TAURI__!.core);
  const internalInvoke = w.__TAURI_INTERNALS__?.invoke;
  if (internalInvoke) return internalInvoke.bind(w.__TAURI_INTERNALS__);
  return null;
}

export function isTauriRuntime(): boolean {
  return tauriInvoke() !== null;
}

/**
 * 在外部系统浏览器打开链接：Tauri（桌面/Android）内走 opener 插件避免在 WebView 内打开；
 * 非 Tauri 环境或插件调用失败时回退 window.open(_blank)，绝不跳转当前游戏 WebView。
 * 仅放行 http/https 链接，返回是否成功发起打开。
 */
export async function openExternalUrl(url: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  const invoke = tauriInvoke();
  if (invoke) {
    try {
      await invoke("plugin:opener|open_url", { url });
      return true;
    } catch {
      /* 原生 opener 暂不可用时回退 window.open */
    }
  }
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(url, "_blank", "noopener,noreferrer");
    return true;
  }
  return false;
}
