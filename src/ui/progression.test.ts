import { describe, expect, it } from "vitest";
import type { ChapterInfo } from "./levels";
import {
  chapterProgress,
  computeUnlockedUrls,
  isChapterMainlineCleared,
  isChallengeUnlocked,
  isLevelUrlUnlocked,
  isMainlineUnlocked,
} from "./progression";
import { levelUrl } from "./levels";

const chapters: ChapterInfo[] = [
  { id: "1", title: "第 1 章 · 同行", levels: ["1-1.json", "1-2.json"], challenges: [] },
  { id: "2", title: "第 2 章 · 镜面", levels: ["2-1.json", "2-2.json", "2-3.json"], challenges: ["2-c1.json", "2-c2.json"] },
  { id: "3", title: "第 3 章 · 信号", levels: ["3-1.json"], challenges: [] },
];

const u = (name: string) => `/${name}.json`;

describe("主线/挑战解锁与章节推进", () => {
  it("主线顺序解锁；挑战在章节解锁后开放且不阻塞主线", () => {
    const cleared = [u("1-1"), u("1-2")];
    // 第 1 章主线全通 → 第 2 章解锁
    expect(isMainlineUnlocked(chapters, 1, 0, cleared)).toBe(true);
    expect(isMainlineUnlocked(chapters, 1, 1, cleared)).toBe(false);
    expect(isChallengeUnlocked(chapters, 1, 0, cleared)).toBe(true);
    expect(isChallengeUnlocked(chapters, 1, 1, cleared)).toBe(true);

    // 只通第 2 章首主线（2-1）→ 解锁 2-2，但挑战没通也不影响 2-2 解锁与 2-1→下一主线顺序
    const c2 = [u("1-1"), u("1-2"), u("2-1")];
    expect(isMainlineUnlocked(chapters, 1, 1, c2)).toBe(true);
    expect(isMainlineUnlocked(chapters, 1, 2, c2)).toBe(false);
    expect(isMainlineUnlocked(chapters, 2, 0, c2)).toBe(false);
  });

  it("挑战全未通，只要主线全通就解锁下一章并计算印章进度", () => {
    const ch2AllMain = [u("1-1"), u("1-2"), u("2-1"), u("2-2"), u("2-3")];
    expect(isMainlineUnlocked(chapters, 2, 0, ch2AllMain)).toBe(true);
    expect(isChapterMainlineCleared(chapters[1], ch2AllMain)).toBe(true);
    expect(isChallengeUnlocked(chapters, 1, 0, ch2AllMain)).toBe(true);
    expect(chapterProgress(chapters[1], ch2AllMain)).toEqual({
      mainCleared: 3,
      mainTotal: 3,
      challengeCleared: 0,
      challengeTotal: 2,
    });
    const unlocked = computeUnlockedUrls(chapters, ch2AllMain);
    expect(unlocked).toContain("/2-c1.json");
    expect(unlocked).toContain("/3-1.json");
  });

  it("未解锁章节的主线和挑战都不可进入（isLevelUrlUnlocked）", () => {
    const cleared = [u("1-1"), u("1-2")];
    expect(isLevelUrlUnlocked(chapters, levelUrl("2-c1.json"), cleared)).toBe(true);
    expect(isLevelUrlUnlocked(chapters, levelUrl("3-1.json"), cleared)).toBe(false);
  });
});
