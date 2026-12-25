import { afterEach, describe, expect, it, vi } from "vitest";
import { isTauriRuntime, openExternalUrl } from "./open-external";

describe("openExternalUrl", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Tauri 内调用 opener 插件而非 window.open / WebView 跳转", async () => {
    const invoke = vi.fn(async () => undefined);
    const open = vi.fn();
    vi.stubGlobal("window", {
      __TAURI__: { core: { invoke } },
      open,
    });
    expect(isTauriRuntime()).toBe(true);
    const ok = await openExternalUrl("https://github.com/Frank-Steven/parallel");
    expect(ok).toBe(true);
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", {
      url: "https://github.com/Frank-Steven/parallel",
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("Tauri opener 调用失败时回退 window.open，绝不修改 location", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("forbidden");
    });
    const open = vi.fn();
    vi.stubGlobal("window", {
      __TAURI__: { core: { invoke } },
      open,
    });
    await openExternalUrl("https://github.com/Castle-Zhou");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("https://github.com/Castle-Zhou", "_blank", "noopener,noreferrer");
  });

  it("纯浏览器环境直接用外部标签页打开，非 http(s) 链接拒绝", async () => {
    const invoke = vi.fn();
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    expect(isTauriRuntime()).toBe(false);
    await openExternalUrl("https://github.com/Frank-Steven/parallel");
    expect(open).toHaveBeenCalledTimes(1);
    expect(await openExternalUrl("javascript:alert(1)")).toBe(false);
    expect(await openExternalUrl("not a url")).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  });
});
