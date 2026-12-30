import { describe, expect, it } from "vitest";
import {
  exBridgeStage,
  exButtonLabel,
  exLevelTitle,
  exLevelUnlocked,
  exNextUrl,
  exPackUnlocked,
  exSameChapter,
  exUrl,
  isExUrl,
} from "./ex-levels";
import type { ExManifest } from "./ex-levels";
import type { ChapterInfo } from "./levels";
import { reconcileDevClearedProgress } from "./store";

const mainChapters: ChapterInfo[] = Array.from({ length: 10 }, (_, i) => ({
  id: String(i + 1),
  title: `第 ${i + 1} 章`,
  levels: [`${i + 1}-1.json`, `${i + 1}-2.json`],
  challenges: [],
}));

const ex: ExManifest = {
  chapters: [
    { id: "EX-1", title: "拓展章 EX-1 · 裂流", levels: ["ex1-1.json", "ex1-2.json", "ex1-3.json"] },
    { id: "EX-2", title: "拓展章 EX-2 · 重匣", levels: ["ex2-1.json", "ex2-2.json"] },
  ],
  names: { "ex1-1.json": "让权", "ex2-2.json": "凌空" },
};

const ch9Cleared = mainChapters[8].levels.map((f) => `/${f}`);
const finalCleared = ["/10-2.json"];

describe("ex-levels 拓展关解锁与主线隔离", () => {
  it("桥裂开阶段：9 章清主线前为 0，第 9 章清后 1，主线终章清后 2；EX 空清单恒为 0", () => {
    expect(exBridgeStage(mainChapters, ex, [])).toBe(0);
    expect(exBridgeStage(mainChapters, ex, ["/9-1.json"])).toBe(0);
    expect(exBridgeStage(mainChapters, ex, ch9Cleared)).toBe(1);
    expect(exBridgeStage(mainChapters, ex, [...ch9Cleared, ...finalCleared])).toBe(2);
    expect(exBridgeStage(mainChapters, { chapters: [], names: {} }, [...ch9Cleared, ...finalCleared])).toBe(0);
  });

  it("EX 分支解锁条件与篇内顺序解锁互不混淆", () => {
    expect(exPackUnlocked(0, 0)).toBe(false);
    expect(exPackUnlocked(1, 1)).toBe(false);
    expect(exPackUnlocked(1, 2)).toBe(true);

    expect(exLevelUnlocked(ex, 0, 0, 1, ch9Cleared)).toBe(true);
    expect(exLevelUnlocked(ex, 0, 1, 1, ch9Cleared)).toBe(false);
    expect(exLevelUnlocked(ex, 0, 1, 1, [...ch9Cleared, exUrl("ex1-1.json")])).toBe(true);
    // i2 篇在 stage 1 即使前序清了也不解锁
    expect(exLevelUnlocked(ex, 1, 0, 1, [exUrl("ex1-1.json")])).toBe(false);
    expect(exLevelUnlocked(ex, 1, 0, 2, [...ch9Cleared, ...finalCleared])).toBe(true);
  });

  it("EX URL、连跳/同篇判定与标题不污染主线", () => {
    expect(exUrl("ex1-1.json")).toBe("/ex/ex1-1.json");
    expect(isExUrl("/ex/ex1-1.json")).toBe(true);
    expect(isExUrl("/1-1.json")).toBe(false);
    expect(exNextUrl(ex, "/ex/ex1-1.json")).toBe("/ex/ex1-2.json");
    expect(exNextUrl(ex, "/ex/ex1-3.json")).toBeNull();
    expect(exSameChapter(ex, "/ex/ex1-1.json", "/ex/ex1-2.json")).toBe(true);
    expect(exSameChapter(ex, "/ex/ex1-1.json", "/ex/ex2-1.json")).toBe(false);
    expect(exLevelTitle(ex, "/ex/ex1-1.json")).toBe("EX1-1 · 让权");
    expect(exLevelTitle(ex, "/ex/ex2-2.json")).toBe("EX2-2 · 凌空");
    expect(exButtonLabel(ex, 1, 9, "ex2-10.json")).toBe("2-10");
  });

  it("dev 通关进度重算保留 EX 关的通关 URL", () => {
    const res = reconcileDevClearedProgress(mainChapters, ["/1-1.json", "/ex/ex1-1.json"]);
    expect(res.cleared).toContain("/1-1.json");
    expect(res.cleared).toContain("/ex/ex1-1.json");
    expect(res.cleared).not.toContain("/1-2.json");
  });
});
