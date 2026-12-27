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
    // 首轮失败会在多候选地址各试一次（2 次请求）后从缓存清除，重试成功再 +1 次
    expect(fetchMock).toHaveBeenCalledTimes(3);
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

describe("loadLevel 多候选地址回退", () => {
  it("首选相对地址 404 或返回 HTML 非 JSON 时自动回退根路径加载成功，且共享同一 Promise 缓存", async () => {
    const { clearLevelCache } = await import("./level");
    clearLevelCache();
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (src: string) => {
      calls.push(String(src));
      if (String(src) === "9-9.json") return { ok: false, status: 404, json: async () => ({}) } as Response;
      return { ok: true, status: 200, json: async () => ({ ...makePayload("fb"), maps: [{ id: "m-fallback", tiles: ["WWWWW", "W...W", "WWWWW"] }] }) } as Response;
    }));
    try {
      const lv = await loadLevel("/9-9.json");
      expect(lv.maps[0].id).toBe("m-fallback");
      expect(calls).toEqual(["9-9.json", "/9-9.json"]);
      await loadLevel("/9-9.json");
      expect(calls.length).toBe(2); // 缓存命中不再请求
    } finally {
      clearLevelCache();
    }
  });
});
