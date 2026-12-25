import { beforeEach, describe, expect, it, vi } from "vitest";
const MANIFEST = {
  chapters: [
    { id: "1", title: "第 1 章", levels: ["1-1.json", "1-2.json"], challenges: [] },
    { id: "2", title: "第 2 章", levels: ["2-1.json", "2-2.json"], challenges: ["2-c1.json"] },
  ],
  names: { "1-1.json": "起", "1-2.json": "承", "2-1.json": "转", "2-2.json": "合", "2-c1.json": "挑" },
};

const storage = new Map<string, string>();

vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, String(value)),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
});

vi.stubGlobal(
  "fetch",
  vi.fn(async () => ({
    ok: true,
    json: async () => MANIFEST,
  })),
);

async function freshStore() {
  vi.resetModules();
  const levels = await import("./levels");
  await levels.loadLevelIndex();
  const store = await import("./store");
  return store;
}

beforeEach(() => {
  storage.clear();
});

describe("dev 调整通关进度：全槽同步与收藏品状态调和", () => {
  it("同步覆盖所有非空槽位，保留各槽 updatedAt/readCollectibles 与活动槽索引，重算一致的解锁/盖章集合", async () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({
        v: 3,
        active: 2,
        slots: [
          {
            current: "/9-9.json",
            unlocked: ["/9-9.json"],
            cleared: ["/2-2.json"],
            updatedAt: 111,
            stampedChapters: ["2"],
            readCollectibles: ["main:1"],
          },
          null,
          {
            current: "/2-2.json",
            unlocked: ["/2-2.json"],
            cleared: ["/1-1.json"],
            updatedAt: 333,
            stampedChapters: [],
            readCollectibles: ["main:2"],
          },
        ],
      }),
    );
    const store = await freshStore();
    store.devSetCleared(["/1-2.json", "/1-1.json", "/1-1.json", "/99-99.json"]);

    const saves = store.loadSaves();
    for (const idx of [0, 2]) {
      const s = saves[idx]!;
      expect(s.cleared).toEqual(["/1-1.json", "/1-2.json"]);
      expect(s.current).toBe("/2-1.json");
      expect(s.unlocked).toEqual(["/1-1.json", "/1-2.json", "/2-1.json", "/2-c1.json"]);
      // stampedChapters 按主线全通章集合调和（历史仪式元数据）
      expect(s.stampedChapters).toEqual(["1"]);
      expect(s.collectibleSeen).toEqual(["1", "2"]);
    }
    expect(saves[1]).toBeNull();
    expect(saves[0]!.updatedAt).toBe(111);
    expect(saves[2]!.updatedAt).toBe(333);
    expect(saves[0]!.readCollectibles).toEqual(["main:1"]);
    expect(saves[2]!.readCollectibles).toEqual(["main:2"]);
    expect(store.activeSlot()?.index).toBe(2);
  });

  it("撤销已盖印章章节的主线后同步清掉 stampedChapters，保证下次实玩可重新盖章", async () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({
        v: 3,
        active: null,
        slots: [
          {
            current: "/2-2.json",
            unlocked: ["/2-2.json"],
            cleared: ["/1-1.json", "/1-2.json", "/2-1.json"],
            updatedAt: 50,
            stampedChapters: ["1"],
          },
          null,
          null,
        ],
      }),
    );
    const store = await freshStore();
    expect(store.activeSlot()).toBeNull();

    // 只通 2-1 不通 1-2（第 1 章不再全通）→ 第 2 章重新锁住，第 1 章盖印章清除
    store.devSetCleared(["/2-1.json"]);
    expect(store.activeSlot()?.index).toBe(0);
    const s = store.loadSaves()[0]!;
    expect(s.cleared).toEqual(["/2-1.json"]);
    expect(s.stampedChapters).toEqual([]);
    expect(s.collectibleSeen).toEqual(["1"]);
    expect(s.unlocked).toEqual(["/1-1.json"]);
    expect(s.current).toBe("/1-1.json");
    expect(s.updatedAt).toBe(50);
  });

  it("全通关时 current 停最后一主线；无任何存档时自动建兜底槽并设为活动槽", async () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({ v: 3, active: null, slots: [null, null, null] }),
    );
    const store = await freshStore();
    store.devSetCleared(["/1-1.json", "/1-2.json", "/2-1.json", "/2-2.json", "/2-c1.json"]);
    const active = store.activeSlot();
    expect(active?.index).toBe(0);
    expect(active?.slot.current).toBe("/2-2.json");
    expect(active?.slot.stampedChapters).toEqual(["1", "2"]);
    expect(active?.slot.collectibleSeen).toEqual(["1", "2"]);
  });
});

describe("获得顺序与上次退出卡片持久化", () => {
  it("通关新关卡把新入册主线/特殊卡按顺序追加到 acquiredCollectibles；markLastCollectible 持久化", async () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({ v: 3, active: 0, slots: [{ current: "/1-1.json", unlocked: ["/1-1.json"], cleared: [], updatedAt: 10 }, null, null] }),
    );
    const store = await freshStore();
    store.recordLevelCleared("/1-1.json", "/1-2.json");
    store.recordLevelCleared("/1-2.json", "/2-1.json");
    // 1-1、1-2 全通（第 1 章主线全通解锁第 2 章）→ main:2 在第二次通关时入册
    const slot = store.loadSaves()[0]!;
    // 建档已存在的 main:1 不重复追加；两次通关新增的卡按获得先后排列
    expect(slot.acquiredCollectibles).toEqual(["special:1-1.json", "main:2"]);

    store.markLastCollectible("special:1-1.json");
    expect(store.loadSaves()[0]!.lastCollectibleId).toBe("special:1-1.json");
    store.recordLevelStarted("/1-3.json");
    expect(store.loadSaves()[0]!.lastCollectibleId).toBe("special:1-1.json");
  });
});
