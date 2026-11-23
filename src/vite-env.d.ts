/// <reference types="vite/client" />

/** Tauri 全局桥（tauri.conf.json app.withGlobalTauri=true 时注入） */
interface Window {
  __TAURI__?: {
    app?: {
      exit?: (code?: number) => Promise<void>;
    };
  };
}
