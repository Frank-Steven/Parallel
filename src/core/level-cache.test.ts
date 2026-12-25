import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLevelCache, loadLevel } from "./level";

const makePayload = (tag: string) => ({
  maps: [{ id: "m", tiles: ["WWWWW", "W...W", "WWWWW"] }],
  objects: [{ type: "player", id: `p-${tag}`, position: { x: 1, y: 1 } }],
  conditions: [],
});

beforeEach(() => {
  clearLevelCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadLevel LRU Promise 缓存", () => {
  it("同 URL 并发与后续调用共享缓存只 fetch 一次；斜杠与不带斜杠归一", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => makePayload("a") }));
    vi.stubGlobal("fetch", fetchMock);
    const [a, b] = await Promise.all([loadLevel("/1-1.json"), loadLevel("1-1.json")]);
    expect(a).toBe(b);
    const c = await loadLevel("/1-1.json");
    expect(c).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("失败请求从缓存清除，下次调用重新请求而非永久缓存拒绝", async () => {
    let ok = false;
    const fetchMock = vi.fn(async () => ({
      ok,
      status: ok ? 200 : 500,
      json: async () => makePayload("r"),
    }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadLevel("/1-1.json")).rejects.toThrow();
    ok = true;
    const lvl = await loadLevel("/1-1.json");
    expect(lvl.maps[0].id).toBe("m");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("超过 12 条后按 LRU 淘汰最久未访问项", async () => {
    const fetchMock = vi.fn(async (u: string) => ({
      ok: true,
      json: async () => makePayload(String(u)),
    }));
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < 12; i++) await loadLevel(`/${i}.json`);
    // 触碰 0 号使其最新，再插第 13 个应淘汰 1 号
    await loadLevel("/0.json");
    await loadLevel("/12.json");
    await loadLevel("/1.json"); // 1 被驱逐需重拉
    await loadLevel("/0.json"); // 0 仍在缓存
    expect(fetchMock).toHaveBeenCalledTimes(14);
  });
});
