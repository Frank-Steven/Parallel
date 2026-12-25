import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GameState } from "../core/state";
import { parseLevel } from "../core/level";
import { litLamps, openDoors } from "../core/signals";
import {
  CHAPTER_COLLECTIBLES,
  CHAPTER_DEMOS,
  SPECIAL_EVENTS,
  chapterShortTitle,
  listCollectibles,
} from "./collectible-data";
import { levelUrl, type ChapterInfo } from "./levels";
import { isChapterUnlocked } from "./progression";

const LEVELS_DIR = join(import.meta.dirname, "../../levels");
const rawManifest = JSON.parse(readFileSync(join(LEVELS_DIR, "index.json"), "utf8")) as {
  chapters: ChapterInfo[];
  names: Record<string, string>;
};
const manifest = {
  names: rawManifest.names,
  chapters: rawManifest.chapters.map((c) => ({ ...c, challenges: c.challenges ?? [] })),
};

describe("章节收藏品与特殊事件列表规则", () => {
  it("主线也可挂特殊事件：只有通关了对应主线关的特殊事件才入册", () => {
    // 只通第 1 章首关主线 1-1（1-4 特殊事件与主线全通印章都未获得）
    const cleared = [levelUrl("1-1.json")];
    const items = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: (i) => isChapterUnlocked(manifest.chapters, i, cleared),
      cleared,
      names: manifest.names,
    });
    expect(items.some((it) => it.id === "special:1-1.json")).toBe(true);
    expect(items.some((it) => it.id === "special:1-4.json")).toBe(false);
    expect(items.find((it) => it.id === "main:1")!.stampEarned).toBe(false);

    // 主线全通后印章获得；未解锁章节（未主线全通第1章之前）第 2 章主线卡不出现
    const full1 = ["1-1.json", "1-2.json", "1-3.json", "1-4.json"].map(levelUrl);
    const before2 = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: (i) => i === 0,
      cleared: full1,
      names: manifest.names,
    });
    expect(before2.some((it) => it.id === "main:2")).toBe(false);

    const after2 = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: (i) => isChapterUnlocked(manifest.chapters, i, full1),
      cleared: full1,
      names: manifest.names,
    });
    expect(after2.find((it) => it.id === "main:1")!.stampEarned).toBe(true);
    expect(after2.find((it) => it.id === "main:2")!.stampEarned).toBe(false);
    expect(after2.some((it) => it.kind === "special" && it.chapterId === "2")).toBe(false);
  });

  it("所有 SPECIAL_EVENTS 都绑定真实存在关卡，特殊事件归属章节与文件名前缀一致", () => {
    const allFiles = new Set(manifest.chapters.flatMap((c) => [...c.levels, ...(c.challenges ?? [])]));
    const seen = new Set<string>();
    for (const sp of SPECIAL_EVENTS) {
      expect(allFiles.has(sp.file), `SPECIAL_EVENTS 未知文件 ${sp.file}`).toBe(true);
      expect(seen.has(sp.file), `SPECIAL_EVENTS 重复绑定 ${sp.file}`).toBe(false);
      seen.add(sp.file);
      expect(sp.segments.some((s) => s.kind === "note")).toBe(true);
      expect(sp.segments.every((seg) => !seg.text.includes("**"))).toBe(true);
      expect(sp.segments.some((s) => s.kind === "lore")).toBe(true);
    }
    // 主线关卡确实挂了特殊事件，挑战也挂了特殊事件
    const mainFiles = new Set(manifest.chapters.flatMap((c) => c.levels));
    expect(SPECIAL_EVENTS.filter((s) => mainFiles.has(s.file)).length).toBeGreaterThanOrEqual(20);
  });

  it("主线十章均有衬线剧情段 + 等宽机制注解段，挑战特殊收藏逐关对应", () => {
    for (const ch of manifest.chapters) {
      const m = CHAPTER_COLLECTIBLES[ch.id];
      expect(m).toBeDefined();
      expect(m.segments.filter((seg) => seg.kind === "lore").length).toBeGreaterThanOrEqual(3);
      expect(m.segments.filter((seg) => seg.kind === "note").length).toBeGreaterThanOrEqual(1);
      expect(m.segments[1].kind).toBe("note");
      expect(m.segments.every((seg) => !seg.text.includes("**"))).toBe(true);
      const all = listCollectibles({
        chapters: manifest.chapters,
        isChapterUnlocked: () => true,
        cleared: manifest.chapters.flatMap((c) => c.challenges.map(levelUrl)),
        names: manifest.names,
      });
      for (const f of ch.challenges) {
        expect(all.some((it) => it.id === `special:${f}`)).toBe(true);
      }
    }
    expect(chapterShortTitle(manifest.chapters[1])).toBe("镜面");
  });
});

describe("收藏品游戏内动画演示数据（真实 GameState 验证）", () => {
  it("全部 10 章关卡数据可通过 parseLevel 校验且剧本可执行", () => {
    for (const [id, demo] of Object.entries(CHAPTER_DEMOS)) {
      const level = parseLevel(demo.data);
      let state = GameState.fromLevel(level);
      let produced = 0;
      for (const m of demo.moves) {
        const res = state.applyMovement(m);
        produced += res.states.length;
        state = res.states.at(-1) ?? state;
      }
      expect(produced, `chapter ${id} 演示无状态推进`).toBeGreaterThan(0);
    }
  });

  it("各章演示确实展示对应要素（同行/镜像/信号/切割/传送/进箱/切图/神谕/循环）", () => {
    const runMoves = (id: string, n?: number) => {
      const demo = CHAPTER_DEMOS[id];
      let s = GameState.fromLevel(parseLevel(demo.data));
      const count = n ?? demo.moves.length;
      for (let i = 0; i < count; i++) s = s.applyMovement(demo.moves[i]).states.at(-1) ?? s;
      return s;
    };
    // ch1 两角色同步到旗
    expect(runMoves("1").isSolved()).toBe(true);
    // ch2 镜像角色在 East 输入下向西走
    const s2 = runMoves("2", 1);
    expect(s2.entities.get("A")!.position.x).toBe(2);
    expect(s2.entities.get("B")!.position.x).toBe(6);
    // ch3 箱上板后开门亮灯
    const s3 = runMoves("3", 1);
    expect(openDoors(s3).has("d")).toBe(true);
    expect(litLamps(s3).has("l")).toBe(true);
    // ch4 推箱离板关门切开格内箱
    const s4 = runMoves("4");
    expect(s4.entities.has("victim")).toBe(false);
    // ch5 走入传送门跨到另一端
    const s5 = runMoves("5", 2);
    expect(s5.entities.get("A")!.position.x).toBeGreaterThan(3);
    // ch6 角色进入 parabox 目标图 t
    const s6 = runMoves("6", 1);
    expect(s6.entities.get("A")!.mapId).toBe("t");
    // ch7 切父箱连带切图 t
    const s7 = runMoves("7", 2);
    expect(s7.isMapCut("t")).toBe(true);
    // ch8 自指无限进入落入神谕空间
    const s8 = runMoves("8", 1);
    expect(s8.entities.get("A")!.mapId.startsWith("oracle:")).toBe(true);
    // ch9 传送带环产生持续多帧动量循环
    const s9demo = CHAPTER_DEMOS["9"];
    const initial9 = GameState.fromLevel(parseLevel(s9demo.data));
    expect(`${initial9.entities.get("b")!.position.x},${initial9.entities.get("b")!.position.y}`).toBe("3,2");
    const r9 = initial9.applyMovement(s9demo.moves[0]);
    expect(r9.states.length).toBeGreaterThanOrEqual(3);
    expect(r9.loopFrom).toBeDefined();
    const last9 = r9.states.at(-1)!;
    const box9 = last9.entities.get("b")!.position;
    expect(["1,1", "2,1", "1,2", "2,2"]).toContain(`${box9.x},${box9.y}`);
    expect(`${last9.entities.get("A")!.position.x},${last9.entities.get("A")!.position.y}`).toBe("3,2");
    // ch10 移动可执行且生成新帧
    expect(runMoves("10", 2).entities.get("A")).toBeDefined();
  });
});
