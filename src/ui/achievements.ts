/** 成就解锁、成就 toast 提示与跨关累计进度辅助（非必须品：解锁即满足收集/盖章条件，只弹 toast 不弹窗）。 */

import { ACHIEVEMENT_BY_ID, type AchievementId } from "./achievements-defs";
import { showCollectibleToast } from "./collectible-toast";
import { unlockAchievements, updateAchievementProgress } from "./store";

export * from "./achievements-defs";

/** 批量解锁成就（幂等写入 achievements 与已收集库存，不写已读/盖章），为新解锁项错峰弹 toast（只弹 toast）。 */
export function awardAchievements(ids: readonly AchievementId[]): AchievementId[] {
  if (ids.length === 0) return [];
  const unlocked = unlockAchievements(ids) as AchievementId[];
  unlocked.forEach((id, idx) => {
    const def = ACHIEVEMENT_BY_ID[id];
    if (!def) return;
    const fire = () => showCollectibleToast(`解锁成就 · 《${def.title}》`, "achievement");
    if (idx === 0 || typeof window === "undefined") {
      fire();
    } else {
      window.setTimeout(fire, idx * 260);
    }
  });
  return unlocked;
}

/** 解锁单枚成就；若为首次解锁则写入并弹一个成就 toast，返回 true。 */
export function awardAchievement(id: AchievementId): boolean {
  return awardAchievements([id]).length > 0;
}

/** 记录踏足神谕空间（ε / ∞）；两者均踏足后自动解锁「两极巡礼」。 */
export function recordOracleVisit(kind: "epsilon" | "infinity"): void {
  const updated = updateAchievementProgress((prev) => {
    const oracles = new Set(prev.oracles ?? []);
    oracles.add(kind);
    return { ...prev, oracles: [...oracles] };
  });
  if (updated?.oracles?.includes("epsilon") && updated.oracles.includes("infinity")) {
    awardAchievement("both-oracles");
  }
}

/** 撤销或重置时清空连续无瑕通关连胜计数。 */
export function resetFlawlessStreak(): void {
  updateAchievementProgress((prev) => ({
    ...prev,
    flawlessStreak: [],
  }));
}

/**
 * 记录一次 0 撤销、0 重置的无瑕通关：
 * - 更新 flawlessLevels 与去重后的 flawlessStreak；
 * - 连胜满 3 关不同关卡解锁 `three-streak`；
 * - 全部章节每章至少有 1 关（主线或挑战）无瑕通关时解锁 `ten-chapters-flawless`。
 */
export function recordFlawlessClear(
  url: string,
  chapters: readonly { id: string; levels: readonly string[]; challenges?: readonly string[] }[],
): AchievementId[] {
  const levelUrl = toLevelUrl(url);
  const updated = updateAchievementProgress((prev) => {
    const flawlessLevels = new Set(prev.flawlessLevels ?? []);
    flawlessLevels.add(levelUrl);
    const prevStreak = prev.flawlessStreak ?? [];
    const flawlessStreak = prevStreak.includes(levelUrl)
      ? prevStreak
      : [...prevStreak, levelUrl];
    return {
      ...prev,
      flawlessLevels: [...flawlessLevels],
      flawlessStreak,
    };
  });
  if (!updated) return [];

  const toAward: AchievementId[] = [];
  if ((updated.flawlessStreak?.length ?? 0) >= 3) {
    toAward.push("three-streak");
  }
  const flawlessSet = new Set(updated.flawlessLevels ?? []);
  if (
    chapters.length > 0 &&
    chapters.every((ch) =>
      [...ch.levels, ...(ch.challenges ?? [])].some((file) => flawlessSet.has(toLevelUrl(file))),
    )
  ) {
    toAward.push("ten-chapters-flawless");
  }
  return awardAchievements(toAward);
}

function toLevelUrl(fileOrUrl: string): string {
  return fileOrUrl.startsWith("/") ? fileOrUrl : `/${fileOrUrl}`;
}
