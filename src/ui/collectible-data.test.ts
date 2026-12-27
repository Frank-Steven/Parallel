import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GameState } from "../core/state";
import { parseLevel } from "../core/level";
import { litLamps, openDoors } from "../core/signals";
import { isActiveClone } from "../core/queries";
import { hasRealCycle } from "../core/turn";
import {
  CHAPTER_COLLECTIBLES,
  CHAPTER_DEMOS,
  END_POEM_COLLECTIBLE_ID,
  SPECIAL_EVENTS,
  chapterShortTitle,
  listCollectibles,
  resolvePassiveItemIndex,
  canStampCollectible,
  isStampIndicatorOn,
  hasUnreadCollectibleLamp,
  isCollectibleLampOn,
} from "./collectible-data";
import { ACHIEVEMENT_DEMOS, END_POEM_DEMO, SPECIAL_DEMOS, collectibleDemo } from "./collectible-special-demos";
import { levelUrl, type ChapterInfo } from "./levels";
import { ACHIEVEMENTS, achievementCollectibleId } from "./achievements-defs";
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

    // 主线全通后第 2 章解锁（第 2 章主线卡出现）；未解锁章节主线卡不出现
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
      stampedIds: ["main:1"],
      names: manifest.names,
    });
    // stampEarned 直接反映已盖印章集合；主线全通本身不等于已盖印
    const after2NoStamp = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: (i) => isChapterUnlocked(manifest.chapters, i, full1),
      cleared: full1,
      names: manifest.names,
    });
    expect(after2NoStamp.find((it) => it.id === "main:1")!.stampEarned).toBe(false);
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

  it("主线十章文案守住第四面墙、无旧版海港手台残留且标题简洁", () => {
    const legacy = /盐港|手台|阿澜|H-07|潮汐钟|四十万次/;
    const fourthWall = /屏幕|键盘|玩家/;
    for (const ch of manifest.chapters) {
      const m = CHAPTER_COLLECTIBLES[ch.id];
      expect(m.mainTitle.length, `ch${ch.id} 标题过长或过短`).toBeGreaterThanOrEqual(2);
      expect(m.mainTitle.length, `ch${ch.id} 标题过长或过短`).toBeLessThanOrEqual(6);
      expect(m.mainTitle, `ch${ch.id} 标题含旧设定`).not.toMatch(legacy);
      expect(m.archiveCode, `ch${ch.id} 编号含旧设定`).not.toMatch(legacy);
      for (const seg of m.segments) {
        if (seg.kind === "lore") {
          expect(seg.text, `ch${ch.id} 剧情含旧设定`).not.toMatch(legacy);
          expect(seg.text, `ch${ch.id} 剧情提前打破第四面墙`).not.toMatch(fourthWall);
        } else {
          expect(seg.text, `ch${ch.id} 注解缺少前缀`).toMatch(/^玩法注解：/);
          expect(seg.text, `ch${ch.id} 注解含调试口吻`).not.toContain("getStateJson");
        }
      }
    }
  });

  it("51 条特殊事件独立成篇、标题简短且无旧前缀与调试术语", () => {
    const legacy = /盐港|手台|阿澜|H-07|潮汐钟|四十万次|挑战特殊档案：/;
    const fourthWall = /屏幕|键盘|玩家/;
    expect(SPECIAL_EVENTS.length).toBe(51);
    for (const sp of SPECIAL_EVENTS) {
      expect(sp.title.length, `${sp.file} 标题过短`).toBeGreaterThanOrEqual(2);
      expect(sp.title.length, `${sp.file} 标题过长`).toBeLessThanOrEqual(6);
      expect(sp.title, `${sp.file} 标题含旧设定`).not.toMatch(legacy);
      for (const seg of sp.segments) {
        if (seg.kind === "lore") {
          expect(seg.text, `${sp.file} 剧情含旧设定或旧前缀`).not.toMatch(legacy);
          expect(seg.text, `${sp.file} 剧情提前打破第四面墙`).not.toMatch(fourthWall);
        } else {
          expect(seg.text, `${sp.file} 注解含调试口吻`).not.toContain("getStateJson");
        }
      }
    }
  });

  it("特殊事件与主线文案与关卡真实机关一致且无语病", () => {
    const byFile = new Map(SPECIAL_EVENTS.map((sp) => [sp.file, sp]));
    const fullText = (file: string) => byFile.get(file)!.segments.map((s) => s.text).join("\n");
    const loreText = (file: string) =>
      byFile.get(file)!.segments.filter((s) => s.kind === "lore").map((s) => s.text).join("\n");

    // 6-c1 / 9-3 关卡不含旋转或镜像属性，文案与注解不应虚构旋转/镜像机制
    expect(fullText("6-c1.json")).not.toMatch(/旋转|镜像/);
    expect(fullText("9-3.json")).not.toMatch(/旋转|镜像|逆时针/);
    // 3-c1 / 7-c1 / 7-c6 关卡不含灯（lamp）
    expect(loreText("3-c1.json")).not.toContain("灯");
    expect(byFile.get("7-c1.json")!.title + loreText("7-c1.json")).not.toContain("灯");
    expect(loreText("7-c6.json")).not.toContain("灯");
    // 9-c2 关卡不含压力板（plate）
    expect(loreText("9-c2.json")).not.toContain("压力板");
    // 数量与尺寸与实际关卡 JSON 一致
    expect(loreText("9-1.json")).not.toContain("四格一圈");
    expect(loreText("7-c5.json")).not.toContain("切掉两张图");
    expect(loreText("6-c5.json")).not.toContain("三格见方");
    // 第 7 章保持门槛视角、无“按下的方向”失配；10-2 / 7-c3 无语病
    const ch7Lore = CHAPTER_COLLECTIBLES["7"].segments
      .filter((s) => s.kind === "lore")
      .map((s) => s.text)
      .join("\n");
    expect(ch7Lore).not.toMatch(/按下的方向|在走进这一章之前/);
    expect(loreText("10-2.json")).not.toContain("忽然豁然");
    expect(loreText("7-c3.json")).not.toContain("挥了挥眼皮");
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


describe("被动弹窗初始定位：最近获得 → 上次退出 → 章节主线卡", () => {
  const items = [
    { id: "main:1", kind: "main" as const, chapterIndex: 0 },
    { id: "special:1-1.json", kind: "special" as const, chapterIndex: 0 },
    { id: "main:2", kind: "main" as const, chapterIndex: 1 },
    { id: "special:2-1.json", kind: "special" as const, chapterIndex: 1 },
  ];

  it("优先取获得顺序中最后一个仍在列表里的收藏品（最近获得）", () => {
    expect(resolvePassiveItemIndex(items, ["main:1", "special:1-1.json"], "main:2", 1)).toBe(1);
    // 后来获得的排在 acquiredIds 末尾
    expect(resolvePassiveItemIndex(items, ["special:2-1.json", "main:2"], "special:1-1.json", 0)).toBe(2);
  });

  it("最近获得记录为空或对应卡片已不在当前可见列表（如 dev 撤销进度）时退回上次退出卡", () => {
    expect(resolvePassiveItemIndex(items, [], "special:1-1.json", 0)).toBe(1);
    expect(resolvePassiveItemIndex(items, ["main:2-nonexist", "ghost"], "special:2-1.json", 0)).toBe(3);
  });

  it("两者都没有时退回指定章主线卡，找不到时退回首项", () => {
    expect(resolvePassiveItemIndex(items, [], null, 1)).toBe(2);
    expect(resolvePassiveItemIndex(items, [], "missing", 9)).toBe(0);
  });
});

describe("盖章条件与将印未印状态", () => {
  it("盖章条件按具体卡独立判定：主线须本章清通，特殊卡须其绑定关卡通关（1-4 特殊卡未通 1-4 不可盖）", () => {
    const baseCtx = { chapterMainlineCleared: false, clearedSet: new Set<string>() };
    expect(canStampCollectible({ kind: "main", id: "main:1" }, baseCtx)).toBe(false);
    expect(canStampCollectible({ kind: "main", id: "main:1" }, { ...baseCtx, chapterMainlineCleared: true })).toBe(true);
    // 章节开始自动发放了 1-4 特殊卡，但 1-4 未通关 → 不满足盖章条件
    expect(canStampCollectible({ kind: "special", id: "special:1-4.json" }, baseCtx)).toBe(false);
    expect(
      canStampCollectible(
        { kind: "special", id: "special:1-4.json" },
        { chapterMainlineCleared: false, clearedSet: new Set([levelUrl("1-4.json")]) },
      ),
    ).toBe(true);
    // 非教程特殊卡与成就的收集条件就是盖章条件
    expect(
      canStampCollectible(
        { kind: "special", id: "special:1-1.json" },
        { chapterMainlineCleared: false, clearedSet: new Set([levelUrl("1-1.json")]) },
      ),
    ).toBe(true);
  });

  it("未读白灯只看已读集合、盖印指示灯只看已盖章集合，盖章条件独立由 canStamp 表达", () => {
    expect(isCollectibleLampOn(false)).toBe(true); // 未读 → 白灯亮
    expect(isCollectibleLampOn(true)).toBe(false); // 已读 → 白灯灭（与是否盖章无关）
    expect(isStampIndicatorOn(false)).toBe(false); // 未盖章 → 盖印方块暗（即便满足可盖条件也不冒充已盖）
    expect(isStampIndicatorOn(true)).toBe(true); // 已盖章 → 盖印方块亮
    expect(canStampCollectible({ kind: "main", id: "main:1" }, { chapterMainlineCleared: false, clearedSet: new Set() })).toBe(false);
    expect(canStampCollectible({ kind: "main", id: "main:1" }, { chapterMainlineCleared: true, clearedSet: new Set() })).toBe(true);
    expect(canStampCollectible({ kind: "special", id: "special:1-4.json" }, { chapterMainlineCleared: false, clearedSet: new Set() })).toBe(false);
  });
});

describe("特殊事件收藏卡专属微缩剧本（全量覆盖与真实 GameState 校验）", () => {
  it("SPECIAL_DEMOS 与 SPECIAL_EVENTS 严格一一对应，无缺失也无多余键", () => {
    const eventFiles = SPECIAL_EVENTS.map((e) => e.file).sort();
    const demoFiles = Object.keys(SPECIAL_DEMOS).sort();
    expect(demoFiles).toEqual(eventFiles);
    expect(demoFiles.length).toBeGreaterThanOrEqual(51);
  });

  it("collectibleDemo 对主线卡和每张特殊卡返回各自独立的专属剧本", () => {
    for (const sp of SPECIAL_EVENTS) {
      const chId = sp.file.split("-")[0];
      const mainSpec = collectibleDemo({ id: `main:${chId}`, kind: "main", chapterId: chId });
      const spSpec = collectibleDemo({ id: `special:${sp.file}`, kind: "special", chapterId: chId });
      expect(mainSpec).toBe(CHAPTER_DEMOS[chId]);
      expect(spSpec).toBe(SPECIAL_DEMOS[sp.file]);
      expect(spSpec).not.toBe(mainSpec);
    }
  });

  it("全部特殊事件微缩剧本均通过 parseLevel 且逐步执行产生真实状态变化", () => {
    for (const [file, demo] of Object.entries(SPECIAL_DEMOS)) {
      const level = parseLevel(demo.data);
      let state = GameState.fromLevel(level);
      let produced = 0;
      for (const m of demo.moves) {
        const res = state.applyMovement(m);
        produced += res.states.length;
        state = res.states.at(-1) ?? state;
      }
      expect(demo.caption.trim().length, `${file} 缺少演示说明`).toBeGreaterThan(0);
      expect(demo.moves.length, `${file} 演示步数为空`).toBeGreaterThan(0);
      expect(produced, `${file} 演示无状态推进`).toBeGreaterThan(0);
    }
  });

  it("跨章关键特殊剧本确实触发对应核心机制", () => {
    const runSpecial = (file: string) => {
      const demo = SPECIAL_DEMOS[file];
      let state = GameState.fromLevel(parseLevel(demo.data));
      let lastRes: ReturnType<GameState["applyMovement"]> | undefined;
      for (const m of demo.moves) {
        lastRes = state.applyMovement(m);
        state = lastRes.states.at(-1) ?? state;
      }
      return { state, lastRes };
    };

    // 第 2 章旋转接力、第 3 章双开关 AND 门、第 4 章切割
    expect(runSpecial("2-c3.json").state.isSolved()).toBe(true);
    expect(runSpecial("3-c1.json").state.isSolved()).toBe(true);
    expect(runSpecial("4-3.json").state.entities.has("b")).toBe(false);
    // 第 5 章 90° 传送门、第 6 章出盒踩板、第 7 章切父箱退化克隆体
    expect(runSpecial("5-c1.json").state.isSolved()).toBe(true);
    expect(runSpecial("6-c1.json").state.isSolved()).toBe(true);
    expect(runSpecial("7-c2.json").state.isMapCut("t")).toBe(true);
    // 第 8 章 ε 与 ∞ 神谕、第 9 章传送带真循环、第 10 章阁楼终局收束
    expect(runSpecial("8-3.json").state.isSolved()).toBe(true);
    expect(runSpecial("9-1.json").lastRes?.loopFrom).toBeDefined();
    expect(runSpecial("10-3.json").lastRes?.loopFrom).toBeDefined();
    expect(runSpecial("10-3.json").state.isSolved(runSpecial("10-3.json").lastRes)).toBe(true);
    // 9-c2 同样在最后一次入环时完成全部条件（不再先成环再主动移动）
    expect(runSpecial("9-c2.json").lastRes?.loopFrom).toBeDefined();
    expect(runSpecial("9-c2.json").state.isSolved(runSpecial("9-c2.json").lastRes)).toBe(true);
  });

  it("全部 moves 剧本都不在构造真循环之后再执行主动移动，9-c2/10-3 末步入环且全帧满足条件", () => {
    const all: (readonly [string, { data: unknown; moves: readonly import("../core/direction").Direction[] }])[] = [
      ...Object.entries(CHAPTER_DEMOS).map(([k, v]) => [`chapter:${k}`, v] as const),
      ...Object.entries(SPECIAL_DEMOS).map(([k, v]) => [`special:${k}`, v] as const),
      ...Object.entries(ACHIEVEMENT_DEMOS).map(([k, v]) => [`ach:${k}`, v] as const),
    ];
    for (const [id, demo] of all) {
      let state = GameState.fromLevel(parseLevel(demo.data));
      for (let i = 0; i < demo.moves.length; i++) {
        const res = state.applyMovement(demo.moves[i]);
        if (hasRealCycle(res)) {
          expect(i, `${id} 在真循环之后仍有主动输入`).toBe(demo.moves.length - 1);
          if (id === "special:9-c2.json" || id === "special:10-3.json") {
            expect(res.loopFrom).toBeDefined();
            expect(
              res.states.slice(res.loopFrom!).every((st) => st.isSolved(res)),
              `${id} 末步真循环并非每帧都满足条件`,
            ).toBe(true);
          }
        }
        state = res.states.at(-1) ?? state;
      }
    }
  });

  it("7-c2 克隆退化演示：首步切父箱后克隆失去活性，第二步把它当普通箱推上板亮灯", () => {
    const demo = SPECIAL_DEMOS["7-c2.json"];
    let state = GameState.fromLevel(parseLevel(demo.data));
    expect(isActiveClone(state, state.entities.get("c")!)).toBe(true);
    state = state.applyMovement(demo.moves[0]).states.at(-1)!;
    const clone = state.entities.get("c")!;
    expect(isActiveClone(state, clone)).toBe(false);
    state = state.applyMovement(demo.moves[1]).states.at(-1)!;
    const pushed = state.entities.get("c")!;
    expect(pushed.position.x).toBe(clone.position.x + 1);
    expect(litLamps(state).has("l")).toBe(true);
    expect(state.isSolved()).toBe(true);
  });

  it("closer-look 与 idle-watcher 使用真实缩略图交互和自主游走动作", () => {
    const closer = ACHIEVEMENT_DEMOS["closer-look"];
    expect(closer.thumbnails).toBe(true);
    const mapIds = new Set(closer.data.maps.map((m) => m.id));
    for (const action of closer.actions ?? []) {
      if (action.type === "thumbOpen") expect(action.mapId && mapIds.has(action.mapId)).toBe(true);
    }
    expect(closer.actions?.at(-1)?.type).toBe("thumbClose");
    const idle = ACHIEVEMENT_DEMOS["idle-watcher"];
    expect(idle.actions).toEqual([{ type: "wander", durationMs: 12000 }]);
  });

  it("通关 10-3 后在收藏列表末尾解锁「终末之诗」藏品，附带重温入口、制作者超链接与专属演示", () => {
    const unlockedAll = () => true;
    const before = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: unlockedAll,
      cleared: [levelUrl("10-1.json"), levelUrl("10-2.json")],
      names: manifest.names,
    });
    expect(before.some((it) => it.id === END_POEM_COLLECTIBLE_ID)).toBe(false);

    const after = listCollectibles({
      chapters: manifest.chapters,
      isChapterUnlocked: unlockedAll,
      cleared: [levelUrl("10-3.json")],
      names: manifest.names,
    });
    const last = after[after.length - 1];
    expect(last?.id).toBe(END_POEM_COLLECTIBLE_ID);
    expect(last?.title).toBe("终末之诗");
    expect(last?.replayEndPoem).toBe(true);
    expect(last?.links?.map((l) => [l.label, l.url, l.icon])).toEqual([
      ["GitHub 页面", "https://github.com/Frank-Steven/parallel", "github"],
      ["Frank Steven", "https://github.com/Frank-Steven", "avatar"],
      ["Zhou Chenyu", "https://github.com/Castle-Zhou", "avatar"],
    ]);

    const demo = collectibleDemo(last!);
    expect(demo).toBe(END_POEM_DEMO);
    let state = GameState.fromLevel(parseLevel(demo.data));
    for (const m of demo.moves) state = state.applyMovement(m).states.at(-1) ?? state;
    expect(state.isSolved()).toBe(true);
  });
});

describe("选关收藏品按钮白灯：纯未读判定（与库标题未读数一致）", () => {
  const full1 = ["1-1.json", "1-2.json", "1-3.json", "1-4.json"].map(levelUrl);

  it("有未读卡亮灯、全读后灭灯；清章后已读未盖章主线卡不亮未读灯而亮盖印指示灯", () => {
    const base = {
      chapters: manifest.chapters,
      isChapterUnlocked: (i: number) => isChapterUnlocked(manifest.chapters, i, []),
      cleared: [],
      names: manifest.names,
      stampedIds: [],
    };
    expect(hasUnreadCollectibleLamp({ ...base, readIds: [] })).toBe(true);
    expect(hasUnreadCollectibleLamp({ ...base, readIds: ["main:1"] })).toBe(false);

    const clearedBase = {
      ...base,
      cleared: full1,
      isChapterUnlocked: (i: number) => isChapterUnlocked(manifest.chapters, i, full1),
    };
    const allItems = listCollectibles({ ...clearedBase, readIds: ["main:1"] });
    const allVisibleIds = allItems.map((it) => it.id);
    // 清章后可见卡全部已读但未盖印：未读白灯灭（已读），盖印指示灯仍暗（未盖章）
    expect(hasUnreadCollectibleLamp({ ...clearedBase, readIds: allVisibleIds })).toBe(false);
    expect(isStampIndicatorOn(false)).toBe(false);
    expect(hasUnreadCollectibleLamp({ ...clearedBase, readIds: allVisibleIds })).toBe(false);
  });
});

describe("成就未读白灯与按钮白灯联动", () => {
  it("成就未读时亮灯，已读（即便尚未落印）即灭灯，盖印指示灯保持盖印色", () => {
    const def = ACHIEVEMENTS.find((d) => !["end-poem", "all-levels-cleared", "full-collection"].includes(d.id))!;
    const itemId = achievementCollectibleId(def.id);
    const base = {
      chapters: manifest.chapters,
      isChapterUnlocked: () => false,
      cleared: [],
      achievements: [def.id],
      stampedIds: [],
      names: manifest.names,
    };
    expect(hasUnreadCollectibleLamp({ ...base, readIds: [] })).toBe(true);
    expect(hasUnreadCollectibleLamp({ ...base, readIds: [itemId] })).toBe(false);
    expect(hasUnreadCollectibleLamp({ ...base, readIds: [itemId], stampedIds: [itemId] })).toBe(false);
  });
});
