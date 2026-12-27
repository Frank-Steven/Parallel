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

describe("章节必须品经阅读器揭示后入库与非必须品达成即收集", () => {
  it("已揭示章必须品补齐且不盖章不记已读；未揭示新章必须品不提前进库存；非教程特殊卡通关即收集", async () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({ v: 3, active: 0, slots: [{ current: "/1-1.json", unlocked: ["/1-1.json"], cleared: [], updatedAt: 10 }, null, null] }),
    );
    const store = await freshStore();
    const dataMod = await import("./collectible-data");
    const req1 = dataMod.chapterRequiredItemIds("1");
    const req2 = dataMod.chapterRequiredItemIds("2");

    // 旧档无 collectibleSeen：尚未初章揭示的必须品不自动塞进库存
    const s0 = store.loadSaves()[0]!;
    for (const id of req1) expect(s0.acquiredCollectibles).not.toContain(id);

    // 初章阅读器完成（记 collectibleSeen）后，必须品补齐入库且不盖章不记已读
    store.markChapterCollectibleSeen("1");
    const s1 = store.loadSaves()[0]!;
    for (const id of req1) expect(s1.acquiredCollectibles).toContain(id);
    expect(s1.stampedCollectibles ?? []).toEqual([]);
    expect(s1.readCollectibles ?? []).toEqual([]);

    const r1 = store.recordLevelCleared("/1-1.json", "/1-2.json");
    expect(r1.newIds).toContain("special:1-1.json"); // 1-1 非教程特殊卡通关即收集
    let slot = store.loadSaves()[0]!;
    expect(slot.acquiredCollectibles).toContain("special:1-1.json");
    expect(slot.readCollectibles ?? []).not.toContain("special:1-1.json"); // 入库时未读，白灯提示；库中查看时才已读
    expect(slot.stampedCollectibles ?? []).not.toContain("special:1-1.json"); // 非必须卡入库时未盖章，进库查看播落印动画时才盖

    store.recordLevelCleared("/1-2.json", "/2-1.json");
    slot = store.loadSaves()[0]!;
    // 第 2 章虽已解锁，但未跑过阅读器前必须品不提前出现在库列表库存里
    for (const id of req2) expect(slot.acquiredCollectibles).not.toContain(id);

    // 阅读器扫描完成逐张入库 + 记章揭示后，第 2 章必须品全部在库存中
    store.addCollectiblesToInventory(req2);
    store.markChapterCollectibleSeen("2");
    slot = store.loadSaves()[0]!;
    for (const id of req2) expect(slot.acquiredCollectibles).toContain(id);
    expect(slot.stampedCollectibles ?? []).toEqual([]); // 清 1-4 非必须特殊卡不自动盖章；主线卡仍等盖印窗
    expect(slot.stampedCollectibles ?? []).not.toContain("main:1");

    store.markLastCollectible("main:2");
    expect(store.loadSaves()[0]!.lastCollectibleId).toBe("main:2");
  });

  it("dev 进度回退会同步剔除已重新锁住章节的必须品，避免库中错位残留", async () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({ v: 3, active: 0, slots: [{ current: "/1-1.json", unlocked: ["/1-1.json"], cleared: [], updatedAt: 10 }, null, null] }),
    );
    const store = await freshStore();
    store.devSetCleared(["/1-1.json", "/1-2.json"]);
    expect(store.loadSaves()[0]!.acquiredCollectibles).toContain("main:2");
    store.devSetCleared(["/1-1.json"]);
    expect(store.loadSaves()[0]!.acquiredCollectibles).not.toContain("main:2");
    expect(store.loadSaves()[0]!.acquiredCollectibles).toContain("main:1");
  });
});

describe("收集、已读、盖章三轴持久化互不写入", () => {
  it("新档初始库存为空；addCollectiblesToInventory 只写 acquired/fresh；markRead/markStamped 各写各轴", async () => {
    const store = await freshStore();
    store.startNewGame(0, "/1-1.json");
    expect(store.activeSlot()!.slot.acquiredCollectibles).toEqual([]);
    store.addCollectiblesToInventory(["main:1", "special:1-4.json"]);
    store.addCollectiblesToInventory(["main:1"]); // 幂等去重
    const s0 = store.activeSlot()!.slot;
    const req1Len = s0.acquiredCollectibles!.length;
    expect(req1Len).toBe(2);
    expect(s0.freshCollectibleIds).toEqual(["main:1", "special:1-4.json"]);
    expect(s0.readCollectibles).toEqual([]);
    expect(s0.stampedCollectibles).toEqual([]);

    store.markCollectiblesRead(["main:1"]);
    let s = store.activeSlot()!.slot;
    expect(s.readCollectibles).toEqual(["main:1"]);
    expect(s.acquiredCollectibles!.length).toBe(req1Len);
    expect(s.stampedCollectibles).toEqual([]);

    // 给未读的 special:2-c2 直接写盖章也不反向补已读
    store.markCollectiblesStamped(["special:2-c2.json"]);
    s = store.activeSlot()!.slot;
    expect(s.stampedCollectibles).toEqual(["special:2-c2.json"]);
    expect(s.readCollectibles).toEqual(["main:1"]);
    expect(s.acquiredCollectibles!.length).toBe(req1Len);

    store.recordLevelCleared("/1-1.json", "/1-2.json");
    s = store.activeSlot()!.slot;
    expect(s.acquiredCollectibles).toContain("special:1-1.json");
    expect(s.readCollectibles).toEqual(["main:1"]); // 非必须品通关入库仍未读，不被盖章反向补已读
    expect(s.stampedCollectibles).toEqual(["special:2-c2.json"]);
  });
});

describe("10-3 通关旧档终末之诗成就归一化", () => {
  it("cleared 含 /10-3.json 但 achievements 缺 end-poem 的旧档读取时补齐成就、库存与可盖章状态", async () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({ v: 3, active: 0, slots: [{ current: "/10-3.json", unlocked: ["/10-3.json"], cleared: ["/10-3.json"], achievements: [], updatedAt: 10 }, null, null] }),
    );
    const store = await freshStore();
    const slot = store.loadSaves()[0]!;
    expect(slot.achievements).toContain("end-poem");
    expect(slot.acquiredCollectibles).toContain("achievement:end-poem");
    const dataMod = await import("./collectible-data");
    expect(dataMod.canStampCollectible({ kind: "achievement", id: "achievement:end-poem" }, {
      chapterMainlineCleared: true,
      clearedSet: new Set(slot.cleared),
      achievementsSet: new Set(slot.achievements),
    })).toBe(true);
  });
});
