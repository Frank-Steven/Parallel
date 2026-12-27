import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseLevel } from "../core/level";
import { GameState } from "../core/state";
import {
  ACHIEVEMENTS,
  ACHIEVEMENT_BY_ID,
  OPTIMAL_STEPS,
  achievementCollectibleId,
} from "./achievements-defs";
import {
  awardAchievement,
  recordFlawlessClear,
  recordOracleVisit,
  resetFlawlessStreak,
} from "./achievements";
import {
  END_POEM_COLLECTIBLE_ID,
  SPECIAL_EVENTS,
  listCollectibles,
} from "./collectible-data";
import { ACHIEVEMENT_DEMOS, collectibleDemo } from "./collectible-special-demos";
import { levelUrl, type ChapterInfo } from "./levels";
import { activeSlot, unlockAchievements } from "./store";

const ROOT = join(import.meta.dirname, "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "levels/index.json"), "utf8")) as {
  chapters: ChapterInfo[];
  names: Record<string, string>;
};

describe("31 枚成就章定义与专属微缩剧本校验", () => {
  it("共有 31 枚成就且 ID 唯一，全部配齐中文标题、2 字印章、文案与专属微缩剧本", () => {
    expect(ACHIEVEMENTS.length).toBe(31);
    const ids = ACHIEVEMENTS.map((a) => a.id);
    expect(new Set(ids).size).toBe(31);
    expect(Object.keys(ACHIEVEMENT_DEMOS).sort()).toEqual([...ids].sort());

    for (const def of ACHIEVEMENTS) {
      expect(ACHIEVEMENT_BY_ID[def.id]).toBe(def);
      expect(def.title.trim().length).toBeGreaterThan(0);
      expect(def.stampText.length).toBe(2);
      expect(def.segments.some((s) => s.kind === "lore")).toBe(true);
      expect(def.segments.some((s) => s.kind === "note")).toBe(true);
      const demo = collectibleDemo({
        id: achievementCollectibleId(def.id),
        kind: "achievement",
        chapterId: "10",
      });
      expect(demo).toBe(ACHIEVEMENT_DEMOS[def.id]);
    }
  });

  it("全部 31 套成就微缩剧本均通过 parseLevel 且逐步执行产生真实状态变化", () => {
    for (const [id, demo] of Object.entries(ACHIEVEMENT_DEMOS)) {
      const level = parseLevel(demo.data);
      let state = GameState.fromLevel(level);
      let produced = 0;
      for (const m of demo.moves) {
        const res = state.applyMovement(m);
        produced += res.states.length;
        state = res.states.at(-1) ?? state;
      }
      expect(demo.caption.trim().length, `${id} 缺少演示说明`).toBeGreaterThan(0);
      if (demo.actions) {
        expect(demo.actions.length, `${id} 缺少演示动作`).toBeGreaterThan(0);
        const gameMoves = demo.actions.filter((a) => a.type === "move").map((a) => a.direction);
        expect(demo.moves).toEqual(gameMoves);
        if (gameMoves.length > 0) expect(produced).toBeGreaterThan(0);
      } else {
        expect(demo.moves.length, `${id} 缺少演示步骤`).toBeGreaterThan(0);
        expect(produced, `${id} 演示未产生状态变化`).toBeGreaterThan(0);
      }
    }
    // 校验「无根之页」演示确实切掉来源图 t 且 B 在 oracle:t:epsilon 中安然存活并满足条件
    const orphanDemo = ACHIEVEMENT_DEMOS["orphan-oracle"];
    let orphanState = GameState.fromLevel(parseLevel(orphanDemo.data));
    for (const m of orphanDemo.moves) {
      orphanState = orphanState.applyMovement(m).states.at(-1) ?? orphanState;
    }
    expect(orphanState.isMapCut("t")).toBe(true);
    expect(orphanState.entities.get("B")?.mapId).toBe("oracle:t:epsilon");
    expect(orphanState.isSolved()).toBe(true);
  });

  it("OPTIMAL_STEPS 与 solver/tests/witnesses.txt 全部 67 关最优步数严格一致", () => {
    const lines = readFileSync(join(ROOT, "solver/tests/witnesses.txt"), "utf8")
      .trim()
      .split(/\r?\n/);
    expect(Object.keys(OPTIMAL_STEPS).length).toBe(lines.length);
    for (const line of lines) {
      const [file, moves] = line.split(":");
      expect(OPTIMAL_STEPS[file], `${file} 最优步数不匹配`).toBe(moves.length);
    }
  });
});

describe("成就持久化、旧档迁移与触发逻辑", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    });
    vi.stubGlobal("window", globalThis);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const seedSlot = () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({
        v: 3,
        active: 0,
        slots: [
          {
            current: "/1-1.json",
            unlocked: ["/1-1.json"],
            cleared: [],
            updatedAt: 1,
            achievements: [],
            achievementProgress: {},
          },
          null,
          null,
        ],
      }),
    );
  };

  it("unlockAchievements 幂等写入 achievements 并直接收集入库存，保持未读未盖章（库中查看时再直接已读盖章）", () => {
    seedSlot();
    expect(awardAchievement("wall-stubborn")).toBe(true);
    expect(awardAchievement("wall-stubborn")).toBe(false);
    expect(unlockAchievements(["wall-stubborn", "total-silence"])).toEqual(["total-silence"]);

    const slot = activeSlot()!.slot;
    expect(slot.achievements).toEqual(["wall-stubborn", "total-silence"]);
    expect(slot.acquiredCollectibles).toContain("achievement:wall-stubborn");
    expect(slot.acquiredCollectibles).toContain("achievement:total-silence");
    expect(slot.readCollectibles).not.toContain("achievement:wall-stubborn");
    expect(slot.stampedCollectibles).not.toContain("achievement:wall-stubborn");
  });

  it("recordOracleVisit 在集齐 ε 与 ∞ 后解锁 both-oracles", () => {
    seedSlot();
    recordOracleVisit("epsilon");
    expect(activeSlot()!.slot.achievements).not.toContain("both-oracles");
    recordOracleVisit("infinity");
    expect(activeSlot()!.slot.achievements).toContain("both-oracles");
  });

  it("recordFlawlessClear 追踪连续 3 关无悔（一气呵成）与十章无瑕，撤销重置会清连胜", () => {
    seedSlot();
    expect(recordFlawlessClear("/1-1.json", manifest.chapters)).toEqual([]);
    expect(recordFlawlessClear("/1-2.json", manifest.chapters)).toEqual([]);
    resetFlawlessStreak();
    expect(recordFlawlessClear("/2-1.json", manifest.chapters)).toEqual([]);
    expect(recordFlawlessClear("/3-1.json", manifest.chapters)).toEqual([]);
    expect(recordFlawlessClear("/4-1.json", manifest.chapters)).toEqual(["three-streak"]);

    // 补齐 5–10 章每章一关无悔
    for (const url of [
      "/5-1.json",
      "/6-1.json",
      "/7-1.json",
      "/8-1.json",
      "/9-1.json",
    ]) {
      recordFlawlessClear(url, manifest.chapters);
    }
    expect(activeSlot()!.slot.achievements).not.toContain("ten-chapters-flawless");
    expect(recordFlawlessClear("/10-1.json", manifest.chapters)).toContain("ten-chapters-flawless");
  });

  it("旧档里的 special:end-poem 自动迁移为 achievement:end-poem", () => {
    storage.set(
      "parallel:saves",
      JSON.stringify({
        v: 3,
        active: 0,
        slots: [
          {
            current: "/10-3.json",
            unlocked: ["/10-3.json"],
            cleared: ["/10-3.json"],
            updatedAt: 1,
            readCollectibles: ["special:end-poem"],
            stampedCollectibles: ["special:end-poem"],
            acquiredCollectibles: ["special:end-poem"],
            lastCollectibleId: "special:end-poem",
          },
          null,
          null,
        ],
      }),
    );

    const slot = activeSlot()!.slot;
    expect(slot.readCollectibles).toContain(END_POEM_COLLECTIBLE_ID);
    expect(slot.stampedCollectibles).toContain(END_POEM_COLLECTIBLE_ID);
    expect(slot.acquiredCollectibles).toContain(END_POEM_COLLECTIBLE_ID);
    expect(slot.lastCollectibleId).toBe(END_POEM_COLLECTIBLE_ID);
    expect(slot.achievements).toContain("end-poem");
  });

  it("listCollectibles 将终末之诗归为 achievement 类，并严格要求全部主线+特殊+其余成就章盖齐才解锁藏册圆满", () => {
    const allLevels = manifest.chapters.flatMap((c) => [
      ...c.levels.map(levelUrl),
      ...(c.challenges ?? []).map(levelUrl),
    ]);
    const allMainAndSpecial = [
      ...manifest.chapters.map((c) => `main:${c.id}`),
      ...SPECIAL_EVENTS.map((sp) => `special:${sp.file}`),
    ];

    // 仅盖齐主线 + 特殊事件、其余成就未齐时，即使存档里残留 full-collection 也不得展示
    const partial = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: () => true,
      cleared: allLevels,
      stampedIds: allMainAndSpecial,
      achievements: ["wall-stubborn", "full-collection"],
      names: manifest.names,
    });
    expect(partial.filter((it) => it.kind === "achievement").map((it) => it.id)).toEqual([
      "achievement:wall-stubborn",
      "achievement:end-poem",
      "achievement:all-levels-cleared",
    ]);

    // 全部主线 + 全部特殊事件 + 其余全部 30 枚成就章均盖印后才派生藏册圆满
    const allOtherAchievements = ACHIEVEMENTS.filter((a) => a.id !== "full-collection").map((a) =>
      achievementCollectibleId(a.id),
    );
    const full = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: () => true,
      cleared: allLevels,
      stampedIds: [...allMainAndSpecial, ...allOtherAchievements],
      achievements: ACHIEVEMENTS.filter((a) => a.id !== "full-collection").map((a) => a.id),
      names: manifest.names,
    });
    const achievementItems = full.filter((it) => it.kind === "achievement");
    expect(achievementItems.some((it) => it.id === "achievement:full-collection")).toBe(true);
    const endPoem = achievementItems.find((it) => it.id === END_POEM_COLLECTIBLE_ID)!;
    expect(endPoem.replayEndPoem).toBe(true);
    expect(endPoem.links?.length).toBe(3);
  });
});
