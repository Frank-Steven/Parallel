import type { ChapterInfo } from "./levels";
import { levelUrl } from "./levels";

const challengesOf = (ch: ChapterInfo): string[] => ch.challenges ?? [];

/** 章节是否解锁：第一章始终解锁；其余章节要求上一章的全部主线通关（挑战不阻塞主线）。 */
export function isChapterUnlocked(
  chapters: readonly ChapterInfo[],
  chapterIndex: number,
  cleared: Iterable<string>,
): boolean {
  if (chapterIndex <= 0) return true;
  const prev = chapters[chapterIndex - 1];
  if (!prev) return false;
  const done = new Set(cleared);
  return prev.levels.every((file) => done.has(levelUrl(file)));
}

/** 本章是否已解锁（按章节 id 字符串）。 */
export function isChapterIdUnlocked(
  chapters: readonly ChapterInfo[],
  chapterId: string,
  cleared: Iterable<string>,
): boolean {
  const index = chapters.findIndex((ch) => ch.id === chapterId);
  return index >= 0 && isChapterUnlocked(chapters, index, cleared);
}

/** 主线顺序解锁：本章已解锁，且同章排在它前面的主线都已通关。 */
export function isMainlineUnlocked(
  chapters: readonly ChapterInfo[],
  chapterIndex: number,
  slotIndex: number,
  cleared: Iterable<string>,
): boolean {
  if (!isChapterUnlocked(chapters, chapterIndex, cleared)) return false;
  const chapter = chapters[chapterIndex];
  if (!chapter || slotIndex < 0 || slotIndex >= chapter.levels.length) return false;
  const done = new Set(cleared);
  return chapter.levels.slice(0, slotIndex).every((file) => done.has(levelUrl(file)));
}

/** 挑战关：所在章节解锁后即可游玩，不阻塞主线。 */
export function isChallengeUnlocked(
  chapters: readonly ChapterInfo[],
  chapterIndex: number,
  slotIndex: number,
  cleared: Iterable<string>,
): boolean {
  const chapter = chapters[chapterIndex];
  if (!chapter || slotIndex < 0 || slotIndex >= challengesOf(chapter).length) return false;
  return isChapterUnlocked(chapters, chapterIndex, cleared);
}

export function isLevelUrlUnlocked(
  chapters: readonly ChapterInfo[],
  url: string,
  cleared: Iterable<string>,
): boolean {
  for (let c = 0; c < chapters.length; c++) {
    const ch = chapters[c];
    const mainIdx = ch.levels.findIndex((f) => levelUrl(f) === url);
    if (mainIdx >= 0) return isMainlineUnlocked(chapters, c, mainIdx, cleared);
    const chIdx = ch.challenges.findIndex((f) => levelUrl(f) === url);
    if (chIdx >= 0) return isChallengeUnlocked(chapters, c, chIdx, cleared);
  }
  return false;
}

/** 章节主线是否全部通关（收藏品印章与下一章解锁的判定依据）。 */
export function isChapterMainlineCleared(
  chapter: ChapterInfo,
  cleared: Iterable<string>,
): boolean {
  const done = new Set(cleared);
  return chapter.levels.every((file) => done.has(levelUrl(file)));
}

export function chapterProgress(chapter: ChapterInfo, cleared: Iterable<string>) {
  const done = new Set(cleared);
  const mainCleared = chapter.levels.filter((f) => done.has(levelUrl(f))).length;
  const challengeCleared = challengesOf(chapter).filter((f) => done.has(levelUrl(f))).length;
  return {
    mainCleared,
    mainTotal: chapter.levels.length,
    challengeCleared,
    challengeTotal: challengesOf(chapter).length,
  };
}

/** 按当前规则计算的已解锁 URL 集合（写入存档的 unlocked 字段时保持一致）。 */
export function computeUnlockedUrls(
  chapters: readonly ChapterInfo[],
  cleared: Iterable<string>,
): string[] {
  const done = new Set(cleared);
  const out: string[] = [];
  chapters.forEach((ch, c) => {
    ch.levels.forEach((f, i) => {
      const url = levelUrl(f);
      if (isMainlineUnlocked(chapters, c, i, done)) out.push(url);
    });
    challengesOf(ch).forEach((f, i) => {
      const url = levelUrl(f);
      if (isChallengeUnlocked(chapters, c, i, done)) out.push(url);
    });
  });
  return out;
}
