/// <reference types="vite/client" />

/** Tauri 全局桥（tauri.conf.json app.withGlobalTauri=true 时注入） */
interface Window {
  __TAURI__?: {
    app?: {
      exit?: (code?: number) => Promise<void>;
    };
    window?: {
      getCurrentWindow?: () => {
        setFullscreen: (fullscreen: boolean) => Promise<void>;
        isFullscreen: () => Promise<boolean>;
      };
    };
    event?: {
      listen?: (
        event: string,
        handler: () => void,
      ) => Promise<unknown>;
    };
  };
  /** dev 模式下调试函数：返回当前游戏状态的序列化关卡 JSON */
  getStateJson?: () => string;
}
