import { describe, expect, it, vi } from "vitest";
import {
  SPECIAL_EVENTS,
  chapterRequiredItemIds,
  collectibleCatalog,
  isTutorialSpecial,
  listCollectibles,
  nonRequiredSpecialIdForFile,
  reconcileInventoryIds,
  resolveLibraryEntryIndex,
} from "./collectible-data";
import type { ChapterInfo } from "./levels";
import {
  ACQUIRE_AUTO_SCROLL_IDLE_MS,
  canAdvanceAcquire,
  isTextScrolledToBottom,
} from "./acquire-rules";
import { IDLE_WATCHER_TIMEOUT_MS, IdleWatcherTimer } from "./idle-watcher";

const CHAPTERS: ChapterInfo[] = [
  { id: "1", title: "第 1 章 · 同行", levels: ["1-1.json", "1-2.json"], challenges: [] },
  {
    id: "2",
    title: "第 2 章 · 镜面",
    levels: ["2-1.json", "2-2.json"],
    challenges: ["2-c1.json", "2-c2.json"],
  },
];
const CH1_URLS = ["/1-1.json", "/1-2.json"];

describe("必须 / 非必须收藏品分类与库存列表", () => {
  it("主线与教程性特殊卡为必须品，非教程特殊卡与成就为非必须品", () => {
    const catalog = collectibleCatalog({
      chapters: CHAPTERS,
      isChapterUnlocked: () => true,
      cleared: [],
    });
    for (const it of catalog) {
      if (it.kind === "main") expect(it.required).toBe(true);
      else if (it.kind === "achievement") expect(it.required).toBe(false);
      else {
        const file = it.id.slice("special:".length);
        expect(it.required).toBe(isTutorialSpecial(file));
      }
    }
    expect(chapterRequiredItemIds("1")).toEqual([
      "main:1",
      "special:1-4.json",
    ]);
    expect(nonRequiredSpecialIdForFile("1-1.json")).toBe("special:1-1.json");
    expect(nonRequiredSpecialIdForFile("1-4.json")).toBeNull();
    expect(SPECIAL_EVENTS.filter((s) => !s.tutorial).length).toBeGreaterThan(0);
  });

  it("listCollectibles 传入 acquiredIds 时严格按正式库存过滤（未入库必选项也不提前出现）", () => {
    const base = {
      chapters: CHAPTERS,
      isChapterUnlocked: (i: number) => i === 0,
      cleared: [],
    };
    const filtered = listCollectibles({ ...base, acquiredIds: ["main:1"] });
    expect(filtered.map((it) => it.id)).toEqual(["main:1"]);
    // 第 2 章未解锁、不在库存 → 不显示；库存里若有 special 项即使对应关未通关也能展示
    const withSpecial = listCollectibles({
      ...base,
      acquiredIds: ["main:1", "special:1-4.json"],
    });
    expect(withSpecial.map((it) => it.id)).toEqual(["main:1", "special:1-4.json"]);
  });

  it("reconcileInventoryIds 章节解锁补齐全部必须品且不重复，重新锁章剔除对应项", () => {
    const r1 = reconcileInventoryIds(CHAPTERS, [], [], []);
    expect(r1.acquired).toEqual(chapterRequiredItemIds("1"));
    expect(r1.added).toEqual(r1.acquired);

    const r2 = reconcileInventoryIds(CHAPTERS, CH1_URLS, ["wall-stubborn"], r1.acquired);
    for (const id of chapterRequiredItemIds("2")) expect(r2.acquired).toContain(id);
    // 未点收集的成就（不在旧库存里）不会被运行期调和直接塞进库存
    expect(r2.acquired).not.toContain("achievement:wall-stubborn");
    // 但已经在库里的成就会被保留
    const withAch = reconcileInventoryIds(
      CHAPTERS,
      CH1_URLS,
      ["wall-stubborn"],
      [...r2.acquired, "achievement:wall-stubborn"],
    );
    expect(withAch.acquired).toContain("achievement:wall-stubborn");
    expect(withAch.added).not.toContain("achievement:wall-stubborn");

    const r3 = reconcileInventoryIds(CHAPTERS, [], [], r2.acquired);
    for (const id of chapterRequiredItemIds("2")) expect(r3.acquired).not.toContain(id);
  });
});

describe("库进入焦点与标题栏未读判定规则", () => {
  const items = [
    { id: "main:1", kind: "main" as const, chapterIndex: 0 },
    { id: "special:a.json", kind: "special" as const, chapterIndex: 0 },
    { id: "main:2", kind: "main" as const, chapterIndex: 1 },
    { id: "special:b.json", kind: "special" as const, chapterIndex: 1 },
  ];

  it("有新入库卡时取在列表中最靠上的那张（即使它最晚获得），没有则回上次退出卡", () => {
    // special:a 在列表第 2 位、main:2 在第 3 位；即使 main:2 最后入库也定位更靠上的 special:a
    expect(resolveLibraryEntryIndex(items, ["main:2", "special:a.json"], "main:1", 0)).toBe(1);
    // 无新入库 → lastExitId
    expect(resolveLibraryEntryIndex(items, [], "main:2", 0)).toBe(2);
    // 都没有 → 回退指定章主线卡
    expect(resolveLibraryEntryIndex(items, [], "ghost", 1)).toBe(2);
    expect(resolveLibraryEntryIndex(items, [], null, 9)).toBe(0);
  });
});

describe("获得新收藏品页解锁条件", () => {
  it("必须品须动画播一遍且文案到底；非必须品立即解锁下一个/收集", () => {
    expect(ACQUIRE_AUTO_SCROLL_IDLE_MS).toBeGreaterThan(500);
    expect(canAdvanceAcquire({ required: true }, false, true)).toBe(false);
    expect(canAdvanceAcquire({ required: true }, true, false)).toBe(false);
    expect(canAdvanceAcquire({ required: true }, true, true)).toBe(true);
    expect(canAdvanceAcquire({ required: false }, false, false)).toBe(true);
    expect(isTextScrolledToBottom(0, 200, 180)).toBe(true); // 无需滚动即已读到底
    expect(isTextScrolledToBottom(98, 200, 300)).toBe(true);
    expect(isTextScrolledToBottom(97, 200, 300)).toBe(false);
  });
});

describe("摸鱼观察员闲置计时", () => {
  it("需连续满阈值且无弹窗无操作才触发一次；操作或弹窗打开都会清零重计", () => {
    let now = 0;
    let canCount = true;
    const onTrigger = vi.fn();
    const timer = new IdleWatcherTimer({
      canCount: () => canCount,
      onTrigger,
      now: () => now,
    });

    now = IDLE_WATCHER_TIMEOUT_MS - 1000;
    timer.tick();
    expect(onTrigger).not.toHaveBeenCalled();

    // 弹窗出现：计时清零；弹窗关闭后从头再计
    canCount = false;
    now += 500;
    timer.tick();
    canCount = true;
    now += IDLE_WATCHER_TIMEOUT_MS - 500;
    timer.tick();
    expect(onTrigger).not.toHaveBeenCalled();

    // 用户操作一次：重新清零
    timer.notifyActivity();
    now += IDLE_WATCHER_TIMEOUT_MS - 100;
    timer.tick();
    expect(onTrigger).not.toHaveBeenCalled();

    now += 100;
    timer.tick();
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // 幂等只触发一次
    now += IDLE_WATCHER_TIMEOUT_MS * 2;
    timer.tick();
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(timer.done).toBe(true);
  });
});

describe("标准进关前必须品阅读计划（startLevel / 主菜单继续共用）", () => {
  it("仅当目标章未细读过本章必须品时返回本章必须品清单，不含非必须品", async () => {
    const { planPreLevelReading } = await import("./collectible-data");
    const p1 = planPreLevelReading(CHAPTERS, [], "/1-1.json", []);
    expect(p1.chapterIdToMarkSeen).toBe("1");
    expect(p1.ids).toEqual(chapterRequiredItemIds("1"));
    expect(p1.ids.every((id) => !id.startsWith("achievement:"))).toBe(true);

    const p2 = planPreLevelReading(CHAPTERS, [], "/1-1.json", ["1"]);
    expect(p2.ids).toEqual([]);
    expect(p2.chapterIdToMarkSeen).toBeUndefined();

    const p3 = planPreLevelReading(CHAPTERS, [], "/2-1.json", []);
    expect(p3.ids).toEqual([]); // 第 2 章未解锁
  });
});

describe("选关页收藏品按钮白灯与新流程对齐", () => {
  it("章节未做初章揭示时不计入按钮白灯；揭示后已读主线未清章不亮、未读非必须品亮、清章后未盖主线亮", async () => {
    const { hasUnreadCollectibleLamp, chapterRequiredItemIds } = await import("./collectible-data");
    const inv = chapterRequiredItemIds("1"); // ["main:1", "special:1-4.json"]
    const base = {
      chapters: CHAPTERS,
      isChapterUnlocked: (i: number) => i === 0,
      cleared: [] as string[],
      acquiredIds: inv,
      readIds: [] as string[],
      stampedIds: [] as string[],
    };
    // 初章揭示前：即使库存有卡也不亮按钮白灯
    expect(hasUnreadCollectibleLamp({ ...base, chapterSeenIds: [] })).toBe(false);
    // 获得页细读完成：主线已读未盖章（未清章灯灭），特殊已读且已盖印 -> 灯灭
    expect(
      hasUnreadCollectibleLamp({
        ...base,
        chapterSeenIds: ["1"],
        readIds: [...inv],
        stampedIds: ["special:1-4.json"],
      }),
    ).toBe(false);
    // 获得非必须品入库但未读 -> 白灯亮
    expect(
      hasUnreadCollectibleLamp({
        ...base,
        acquiredIds: [...inv, "achievement:wall-stubborn"],
        chapterSeenIds: ["1"],
        readIds: [...inv],
        stampedIds: ["special:1-4.json"],
      }),
    ).toBe(true);
    // 清第 1 章主线后：已读未盖章的 main:1 白灯仍灭（已读），将印未印由盖印指示灯单独表达；另有未读卡则亮白灯
    expect(
      hasUnreadCollectibleLamp({
        ...base,
        cleared: CH1_URLS,
        chapterSeenIds: ["1"],
        readIds: [...inv],
        stampedIds: ["special:1-4.json"],
      }),
    ).toBe(false);
    const { isStampIndicatorOn } = await import("./collectible-data");
    expect(isStampIndicatorOn(false)).toBe(false);
    expect(isStampIndicatorOn(true)).toBe(true);
  });
});

describe("结算盖印过卡窗只过必须品（主线卡与必须特殊卡；非必须品与成就不弹窗）", () => {
  it("1-1 非必须卡与未清章主线不进；1-4 通关后必须特殊卡 special:1-4 进过卡候选；清章主线卡进候选、盖过不重复", async () => {
    const { selectStampPassIds, collectibleCatalog } = await import("./collectible-data");
    const chapters = [
      { id: "1", title: "第 1 章", levels: ["1-1.json", "1-2.json", "1-3.json", "1-4.json"], challenges: [] },
    ];
    const catalog = collectibleCatalog({ chapters, isChapterUnlocked: () => true, cleared: [], names: {} });
    const acquired = ["main:1", "special:1-4.json", "special:1-1.json"];
    // 1-1 刚通：非必须 special:1-1 不进盖印过卡窗，main:1 与 special:1-4 条件未达也不进
    const after11 = selectStampPassIds(catalog, acquired, [], () => ({
      chapterMainlineCleared: false,
      clearedSet: new Set(["/1-1.json"]),
      achievementsSet: new Set(),
    }));
    expect(after11).toEqual([]);
    // 1-4 刚通：必须特殊卡 special:1-4 条件达成进盖印过卡窗，非必须 special:1-1 不进
    const after14 = selectStampPassIds(catalog, acquired, [], () => ({
      chapterMainlineCleared: false,
      clearedSet: new Set(["/1-1.json", "/1-4.json"]),
      achievementsSet: new Set(),
    }));
    expect(after14).toEqual(["special:1-4.json"]);
    // 本章主线全通：main:1 与 special:1-4 都进盖印窗
    const chDone = selectStampPassIds(catalog, acquired, [], () => ({
      chapterMainlineCleared: true,
      clearedSet: new Set(["/1-1.json", "/1-2.json", "/1-3.json", "/1-4.json"]),
      achievementsSet: new Set(),
    }));
    expect(chDone).toEqual(["main:1", "special:1-4.json"]);
    const afterStamped = selectStampPassIds(catalog, acquired, ["main:1", "special:1-4.json"], () => ({
      chapterMainlineCleared: true,
      clearedSet: new Set(["/1-1.json", "/1-2.json", "/1-4.json"]),
      achievementsSet: new Set(),
    }));
    expect(afterStamped).toEqual([]);
  });

  it("成就不进入结算盖印翻页窗候选（即使已解锁未盖章）", async () => {
    const { selectStampPassIds, collectibleCatalog } = await import("./collectible-data");
    const { achievementCollectibleId } = await import("./achievements-defs");
    const catalog = collectibleCatalog({ chapters: CHAPTERS, isChapterUnlocked: () => true, cleared: [], names: {} });
    const achId = achievementCollectibleId("wall-stubborn");
    const ids = selectStampPassIds(catalog, ["main:1", achId], [], () => ({
      chapterMainlineCleared: true,
      clearedSet: new Set(CH1_URLS),
      achievementsSet: new Set(["wall-stubborn"]),
    }));
    expect(ids).toEqual(["main:1"]);
  });

  it("reconcileInventoryIds 传 seenChapterIds 时只自动补齐已揭示章节，已扫描入库项不丢", () => {
    const req2 = chapterRequiredItemIds("2");
    // 第 2 章已解锁但未揭示：空库存不被自动塞入第 2 章必须品
    const r1 = reconcileInventoryIds(CHAPTERS, CH1_URLS, [], [], { seenChapterIds: ["1"] });
    for (const id of req2) expect(r1.acquired).not.toContain(id);
    // 已扫描入库的第 2 章卡（如阅读中途写库后章节仍解锁）不会因调和被剔除
    const r2 = reconcileInventoryIds(CHAPTERS, CH1_URLS, [], [...req2], { seenChapterIds: [] });
    for (const id of req2) expect(r2.acquired).toContain(id);
  });
});

describe("终末之诗成就卡盖章条件对齐", () => {
  it("canStampCollectible 对 achievement:end-poem 在 10-3 已通（或成就集合含它）时可盖", async () => {
    const { canStampCollectible, END_POEM_COLLECTIBLE_ID } = await import("./collectible-data");
    const item = { kind: "achievement", id: END_POEM_COLLECTIBLE_ID } as const;
    expect(canStampCollectible(item, { chapterMainlineCleared: false, clearedSet: new Set(), achievementsSet: new Set() })).toBe(false);
    expect(canStampCollectible(item, { chapterMainlineCleared: false, clearedSet: new Set(["/10-3.json"]), achievementsSet: new Set() })).toBe(true);
    expect(canStampCollectible(item, { chapterMainlineCleared: false, clearedSet: new Set(), achievementsSet: new Set(["end-poem"]) })).toBe(true);
  });
});
