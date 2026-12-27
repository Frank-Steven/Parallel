import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import { GuideOverlay, isPointInHole, layoutGuideCard, normalizeHole } from "./guide-overlay";
import type { GuideDismissReason } from "./guide-overlay";
import {
  GUIDE_COPY,
  GUIDE_IDS,
  isGuideConfirmReason,
  hasSeenGuide,
  loadSeenGuides,
  markGuideSeen,
  resetAllGuides,
  resolveGuideTokens,
  GuideManager,
} from "./guide";
import { DEFAULT_KEYMAP, keyName } from "./store";
import type { Keymap } from "./store";

const storage = new Map<string, string>();

vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, String(value)),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
});

beforeEach(() => storage.clear());

describe("引导叠层几何", () => {
  it("矩形镂空加内扩并夹回视口；圆心/半径与包围盒正确", () => {
    const r = normalizeHole({ kind: "rect", rect: { x: 10, y: 10, width: 40, height: 30 }, padding: 8 }, 200, 200);
    expect(r.x).toBe(2);
    expect(r.y).toBe(2);
    expect(r.width).toBe(56);
    expect(r.height).toBe(46);
    expect(isPointInHole(r, 3, 3)).toBe(true);
    expect(isPointInHole(r, 1, 3)).toBe(false);

    const c = normalizeHole({ kind: "circle", cx: 100, cy: 80, r: 30 }, 200, 200);
    expect(c).toMatchObject({ x: 70, y: 50, width: 60, height: 60 });
    expect(isPointInHole(c, 100, 105)).toBe(true);
    expect(isPointInHole(c, 130, 105)).toBe(false);

    const n = normalizeHole({ kind: "none" }, 200, 200);
    expect(isPointInHole(n, 100, 100)).toBe(false);
  });

  it("文字卡 auto 放置避开镂空且落在视口内；无空间时也不压穿视口边界", () => {
    // 底部目标按钮：提示卡应放到上方或左右，不与镂空重叠
    const bottomHole = normalizeHole({ kind: "rect", rect: { x: 400, y: 620, width: 120, height: 50 } }, 1000, 760);
    const p1 = layoutGuideCard(bottomHole, 400, 120, 1000, 760, "auto");
    const bottomCard = { x: p1.left, y: p1.top, width: 400, height: 120 };
    const overlapW = Math.min(bottomCard.x + bottomCard.width, bottomHole.x + bottomHole.width) - Math.max(bottomCard.x, bottomHole.x);
    const overlapH = Math.min(bottomCard.y + bottomCard.height, bottomHole.y + bottomHole.height) - Math.max(bottomCard.y, bottomHole.y);
    expect(Math.max(0, overlapW) * Math.max(0, overlapH)).toBe(0);
    expect(p1.top).toBeGreaterThanOrEqual(20);

    // 屏幕中央镂空：任意候选都不重叠
    const midHole = normalizeHole({ kind: "circle", cx: 500, cy: 380, r: 80 }, 1000, 760);
    const p2 = layoutGuideCard(midHole, 360, 140, 1000, 760, "auto");
    const overlap = Math.max(0, Math.min(p2.left + 360, midHole.x + midHole.width) - Math.max(p2.left, midHole.x)) *
      Math.max(0, Math.min(p2.top + 140, midHole.y + midHole.height) - Math.max(p2.top, midHole.y));
    expect(overlap).toBe(0);

    // 极小视口下仍夹在边距内
    const p3 = layoutGuideCard(midHole, 300, 140, 340, 220, "auto");
    expect(p3.left).toBeGreaterThanOrEqual(20);
    expect(p3.top).toBeGreaterThanOrEqual(20);
    expect(p3.left + 300).toBeLessThanOrEqual(340 - 20);

    // none 形状居中
    const p4 = layoutGuideCard(normalizeHole({ kind: "none" }, 1000, 700), 400, 100, 1000, 700);
    expect(p4).toEqual({ left: 300, top: 300 });
  });

  it("avoidRects 避让虚拟按键带：无镂空时不压底部按键区，有镂空时也不压左右按键带", () => {
    const bottomBand = { x: 0, y: 420, width: 800, height: 180 };
    const noneHole = normalizeHole({ kind: "none" }, 800, 600);
    const pNone = layoutGuideCard(noneHole, 420, 150, 800, 600, "auto", [bottomBand]);
    expect(pNone.top + 150 <= bottomBand.y).toBe(true);

    const leftBand = { x: 0, y: 0, width: 220, height: 600 };
    const hole = normalizeHole({ kind: "rect", rect: { x: 380, y: 120, width: 100, height: 60 } }, 1000, 700);
    const pHole = layoutGuideCard(hole, 360, 140, 1000, 700, "auto", [leftBand]);
    const card = { x: pHole.left, y: pHole.top, width: 360, height: 140 };
    const overlap = Math.max(0, Math.min(card.x + card.width, leftBand.x + leftBand.width) - Math.max(card.x, leftBand.x)) *
      Math.max(0, Math.min(card.y + card.height, leftBand.y + leftBand.height) - Math.max(card.y, leftBand.y));
    expect(overlap).toBe(0);
  });
});

describe("新手引导全局只被确认一次记录", () => {
  it("确认原因判定：前进动作算确认，Esc 跳过与程序清场不算确认", () => {
    expect(isGuideConfirmReason("target")).toBe(true);
    expect(isGuideConfirmReason("mask")).toBe(true);
    expect(isGuideConfirmReason("advance")).toBe(true);
    expect(isGuideConfirmReason("pass")).toBe(true);
    expect(isGuideConfirmReason("key")).toBe(false);
    expect(isGuideConfirmReason("programmatic")).toBe(false);
    // level-clear 等自定义确认键（其 skipKeys 即文案指定收起键）可显式纳入确认
    const custom: GuideDismissReason[] = ["target", "key"];
    expect(isGuideConfirmReason("key", custom)).toBe(true);
    expect(isGuideConfirmReason("pass", custom)).toBe(false);
  });

  it("二十一个引导 id 独立记录、跨读取持久，且只用同一个全局 localStorage 键", () => {
    expect(GUIDE_IDS).toHaveLength(21);
    expect(GUIDE_COPY.levelSelect.text.join("")).not.toContain("挑战");
    for (const id of GUIDE_IDS) expect(hasSeenGuide(id)).toBe(false);
    markGuideSeen("new-game-save");
    markGuideSeen("move");
    // 模拟重新读取（不依赖内存缓存）
    expect(loadSeenGuides().size).toBe(2);
    expect(hasSeenGuide("new-game-save")).toBe(true);
    expect(hasSeenGuide("move")).toBe(true);
    expect(hasSeenGuide("level-select")).toBe(false);
    expect(storage.size).toBe(1);
    expect(storage.has("parallel:guides-seen")).toBe(true);

    markGuideSeen("new-game-save");
    expect(loadSeenGuides().size).toBe(2);

    resetAllGuides();
    expect(hasSeenGuide("new-game-save")).toBe(false);
    expect(hasSeenGuide("move")).toBe(false);
  });

  it("教程文案无旧版世界观残留、无开发术语且所有按键提示均动态读取当前键位", () => {
    const forbidden = /潮汐钟|盐港|手台|档案|toast|渲染|衬线|等宽|不仅是/i;
    const hardcodedKeys = /W\s*\/\s*A|Q\s*\/\s*E|W\s*\/\s*S|\bEsc\b|空格|自定义方向键/i;
    const allTokenLists = [
      ...GUIDE_COPY.collectibleTour,
      GUIDE_COPY.collectibleTourFootnote(1, 4),
      GUIDE_COPY.newGameMenu.text,
      GUIDE_COPY.newGameMenu.footnote,
      GUIDE_COPY.newGameSave.text,
      GUIDE_COPY.newGameSave.footnote,
      GUIDE_COPY.collectibleClose.text,
      GUIDE_COPY.collectibleClose.footnote,
      GUIDE_COPY.unreadCollectible.text,
      GUIDE_COPY.unreadCollectible.footnote,
      GUIDE_COPY.collectibleToast.text,
      GUIDE_COPY.collectibleToast.footnote,
      GUIDE_COPY.nextChapterSelect("镜面"),
      GUIDE_COPY.nextChapterFootnote,
      GUIDE_COPY.chapter2Challenge.text,
      GUIDE_COPY.chapter2Challenge.footnote,
      GUIDE_COPY.levelSelect.text,
      GUIDE_COPY.levelSelect.footnote,
      GUIDE_COPY.move.text,
      GUIDE_COPY.move.footnote,
      GUIDE_COPY.undo.text,
      GUIDE_COPY.undo.footnote,
      GUIDE_COPY.reset.text,
      GUIDE_COPY.reset.footnote,
      GUIDE_COPY.levelClear.text,
      GUIDE_COPY.levelClear.footnote,
      GUIDE_COPY.acquireStage.text,
      GUIDE_COPY.acquireStage.footnote,
      GUIDE_COPY.acquireText.text,
      GUIDE_COPY.acquireText.footnote,
      GUIDE_COPY.acquireOverview.text,
      GUIDE_COPY.acquireOverview.footnote,
      GUIDE_COPY.acquireNav.text,
      GUIDE_COPY.acquireNav.footnote,
      GUIDE_COPY.acquireRead.text,
      GUIDE_COPY.acquireRead.footnote,
      GUIDE_COPY.acquireNext.text,
      GUIDE_COPY.acquireNext.footnote,
      GUIDE_COPY.stampDrop.text,
      GUIDE_COPY.stampDrop.footnote,
      GUIDE_COPY.levelOverview.text,
      GUIDE_COPY.levelOverview.footnote,
      GUIDE_COPY.levelGoal.text,
      GUIDE_COPY.levelGoal.footnote,
      GUIDE_COPY.hudReopen.text,
      GUIDE_COPY.hudReopen.footnote,
      GUIDE_COPY.collectibleButtonLamp.text,
      GUIDE_COPY.collectibleButtonLamp.footnote,
      GUIDE_COPY.menuOverview.text,
      GUIDE_COPY.menuOverview.footnote,
      GUIDE_COPY.savesOverview.text,
      GUIDE_COPY.savesOverview.footnote,
      ...GUIDE_COPY.settingsOverview.flatMap((s) => [s.text, s.footnote]),
    ];
    for (const tokens of allTokenLists) {
      const plain = tokens.filter((t): t is string => typeof t === "string").join("");
      expect(plain.length).toBeGreaterThan(4);
      expect(plain, `教程文案含禁用词：${plain}`).not.toMatch(forbidden);
      expect(plain, `教程文案含硬编码按键名：${plain}`).not.toMatch(hardcodedKeys);
      expect(plain, `教程文案含多余破折号：${plain}`).not.toContain("——");
    }

    // 重绑键位后，解析出的按键小框标签实时跟随设置
    const customKm: Keymap = {
      ...DEFAULT_KEYMAP,
      up: "i",
      left: "j",
      down: "k",
      right: "l",
      confirm: "Enter",
      back: "Backspace",
    };
    const moveResolved = resolveGuideTokens(GUIDE_COPY.move.text, customKm);
    const moveKeys = moveResolved.filter((p) => p.kind === "kbd").map((p) => p.label);
    expect(moveKeys).toEqual(["I", "J", "K", "L"]);

    const closeResolved = resolveGuideTokens(GUIDE_COPY.collectibleClose.footnote, customKm);
    const closeKeys = closeResolved.filter((p) => p.kind === "kbd").map((p) => p.label);
    expect(closeKeys).toEqual([keyName("Enter"), keyName("Backspace")]);
  });

  it("引导叠层的 skip/advance/passThrough 键集合只含绑定键，不含额外 Esc/空格/方向键", () => {
    const customKm = {
      ...DEFAULT_KEYMAP,
      up: "I",
      down: "K",
      confirm: "Enter",
      back: "Backspace",
    };
    localStorage.setItem("parallel:settings", JSON.stringify({ keymap: customKm }));
    vi.stubGlobal("document", {
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ className: "", textContent: "" }),
    });
    try {
      const captured: { buildOptions: () => { advanceKeys?: string[]; skipKeys?: string[]; passThroughKeys?: string[] } }[] = [];
      const gm = Object.create(GuideManager.prototype) as GuideManager;
      Object.assign(gm, { current: null, enqueue: (item: (typeof captured)[number]) => captured.push(item) });
      const internals = gm as unknown as {
        notifyLevelClearGuide: (canShow: () => boolean, rect: () => { x: number; y: number; width: number; height: number }) => void;
        buildCloseGuideOptions: () => { passThroughKeys?: string[]; advanceKeys?: string[]; holeClick?: { block: boolean; dismiss?: boolean } };
      };
      internals.notifyLevelClearGuide(() => true, () => ({ x: 0, y: 0, width: 100, height: 40 }));
      const clearOpts = captured[captured.length - 1].buildOptions();
      expect(clearOpts.skipKeys?.sort()).toEqual(["backspace", "enter"]);
      expect(clearOpts.skipKeys).not.toContain(" ");

      const closeOpts = internals.buildCloseGuideOptions();
      expect(closeOpts.passThroughKeys).toBeUndefined();
      expect(closeOpts.advanceKeys?.sort()).toEqual(["backspace", "enter"]);
      expect(closeOpts.holeClick).toMatchObject({ block: true, dismiss: true });
    } finally {
      vi.stubGlobal("document", undefined);
    }
  });
});

describe("引导接续/跳过/落库一致性回归", () => {
  type RawQ = {
    key: string;
    confirmId?: any;
    chainGroup?: string;
    chainable?: boolean;
    clearGroupOnConfirm?: boolean;
    canShow: () => boolean;
    buildOptions: () => any;
    finished?: boolean;
  };

  function makeManager(items: RawQ[]) {
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const queue = [...items];
    Object.assign(gm, { queue, current: null, currentItem: null, timer: null, scheduleDrain: () => {} });
    const internals = gm as unknown as {
      handleTryChain: (ov: unknown, item: RawQ, reason: any) => boolean;
      wrapOptions: (item: RawQ, getOv: () => unknown, raw: unknown) => { onTryDismiss: (r: any) => boolean; onDismiss: (r: any) => void };
      disposeCurrentSilently: () => void;
      notifySavesArrive: (canShow: () => boolean, isPicking: () => boolean) => void;
      queue: RawQ[];
      currentItem: RawQ | null;
    };
    return { gm, internals, queue };
  }

  it("未读引导确认保留关闭引导在队列中（不在本次静默丢掉），关闭引导确认才清同组剩余", () => {
    const closeItem: RawQ = { key: "collectible-close", confirmId: "collectible-close", chainGroup: "collectible-modal", chainable: false, clearGroupOnConfirm: true, canShow: () => true, buildOptions: () => ({}) };
    const unreadItem: RawQ = { key: "collectible-unread", confirmId: "unread-collectible", chainGroup: "collectible-modal", chainable: false, canShow: () => true, buildOptions: () => ({}) };
    const { internals, queue } = makeManager([closeItem]);
    const ov = { updateOptions: () => {} };

    // 未读确认：关闭引导仍在队列
    expect(internals.handleTryChain(ov, unreadItem, "pass")).toBe(false);
    expect(queue.map((q) => q.key)).toEqual(["collectible-close"]);

    // 关闭引导确认：清掉同组剩余项
    const leftoverTour: RawQ = { key: "collectible-tour-0", chainGroup: "collectible-modal", canShow: () => true, buildOptions: () => ({}) };
    queue.push(leftoverTour);
    expect(internals.handleTryChain(ov, closeItem, "target")).toBe(false);
    expect(queue.length).toBe(0);
  });

  it("未读引导按 back 非确认跳过：略过同组剩余关闭引导本次，且未读本身不记确认", () => {
    const closeItem: RawQ = { key: "collectible-close", confirmId: "collectible-close", chainGroup: "collectible-modal", chainable: false, clearGroupOnConfirm: true, canShow: () => true, buildOptions: () => ({}) };
    const unreadItem: RawQ = { key: "collectible-unread", confirmId: "unread-collectible", chainGroup: "collectible-modal", chainable: false, canShow: () => true, buildOptions: () => ({}) };
    const { internals, queue } = makeManager([closeItem]);
    const wrapped = internals.wrapOptions(unreadItem, () => fakeOverlay, {});
    expect(wrapped.onTryDismiss("key")).toBe(false);
    expect(queue.length).toBe(0);
    expect(hasSeenGuide("unread-collectible")).toBe(false);

    function fakeOverlay() {}
  });

  it("非接续关闭在 onTryDismiss 立即落库 seen；随后立刻静默 dispose 也不会丢失确认", () => {
    const closeItem: RawQ = { key: "collectible-close", confirmId: "collectible-close", chainGroup: "collectible-modal", chainable: false, clearGroupOnConfirm: true, canShow: () => true, buildOptions: () => ({}) };
    const { gm, internals } = makeManager([]);
    const fakeOverlay = { dispose: vi.fn() };
    internals.currentItem = closeItem;
    Object.assign(gm, { current: fakeOverlay });
    const wrapped = internals.wrapOptions(closeItem, () => fakeOverlay, {});
    // 模拟淡出开始 → 紧接弹窗 dispose / 关窗清场（在 onDismiss 前）
    expect(wrapped.onTryDismiss("target")).toBe(false);
    expect(hasSeenGuide("collectible-close")).toBe(true);
    internals.disposeCurrentSilently();
    wrapped.onDismiss("target"); // 即使晚到回调也幂等
    expect(hasSeenGuide("collectible-close")).toBe(true);
  });

  it("存档页选槽引导 canShow 实时读 picking 状态，取消选槽后不再从队列弹出", () => {
    let picking = true;
    const { internals } = makeManager([]);
    internals.notifySavesArrive(() => true, () => picking);
    expect(internals.queue.length).toBe(1);
    const slotItem = internals.queue[0];
    expect(slotItem.canShow()).toBe(true);
    picking = false; // 玩家在排程窗口内按返回取消选槽
    expect(slotItem.canShow()).toBe(false);
  });
});

describe("获得新收藏品流程引导与分组挂起", () => {
  it("holdGuides(allowGroup) 把非放行组当前引导放回队列且不记确认，takeNextReady 按组取项", () => {
    const itemA = { key: "menu-a", chainGroup: "menu", canShow: () => true, buildOptions: () => ({}) };
    const itemB = { key: "acq-0", chainGroup: "acquire-flow", canShow: () => true, buildOptions: () => ({}) };
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const fakeOverlay = { dispose: vi.fn() };
    Object.assign(gm, {
      queue: [],
      current: fakeOverlay,
      currentItem: itemA,
      timer: null,
      holdCount: 0,
      holdAllowGroup: null,
      scheduleDrain: () => {},
    });
    (gm as any).holdGuides("acquire-flow");
    const internals = gm as unknown as { takeNextReady: (m?: (q: unknown) => boolean) => unknown };
    const queueRef = (gm as unknown as { queue: unknown[] }).queue;
    queueRef.push(itemB);
    expect(queueRef[0]).toBe(itemA);
    expect((gm as unknown as { current: unknown }).current).toBeNull();
    expect(fakeOverlay.dispose).toHaveBeenCalledTimes(1);

    const pickedAcq = internals.takeNextReady((q: unknown) => (q as { chainGroup: string }).chainGroup === "acquire-flow");
    expect(pickedAcq).toBe(itemB);
    // 非放行组 itemA 仍留在队列中未被丢弃
    expect(queueRef).toEqual([itemA]);
    const pickedRest = internals.takeNextReady();
    expect(pickedRest).toBe(itemA);
    expect(hasSeenGuide("acquire-flow")).toBe(false);
  });

  it("notifyAcquireFlow 入队整体介绍→元素介绍→带读→「下一个」6 段链，带读结束解锁已读、末步点击直接翻页并确认", () => {
    resetAllGuides();
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const queue: any[] = [];
    const onReadDone = vi.fn();
    Object.assign(gm, {
      current: null,
      currentItem: null,
      queue,
      timer: null,
      enqueue: (item: any) => queue.push(item),
    });
    (gm as any).notifyAcquireFlow(() => true, onReadDone);
    expect(queue.map((q: any) => q.key)).toEqual([
      "acquire-flow-overview",
      "acquire-flow-stage",
      "acquire-flow-text",
      "acquire-flow-nav",
      "acquire-flow-read",
      "acquire-flow-next",
    ]);
    for (const q of queue) expect(q.chainGroup).toBe("acquire-flow");
    for (let i = 0; i < 4; i++) expect(queue[i].chainable).toBe(true);
    expect(queue[4].chainable).toBe(true);
    expect(queue[5].chainable).toBe(false);
    for (let i = 0; i < 5; i++) expect(queue[i].confirmId).toBeUndefined();
    expect(queue[5].confirmId).toBe("acquire-flow");
    expect(queue[0].canShow()).toBe(false);

    queue[4].onDone();
    expect(onReadDone).toHaveBeenCalledTimes(1);

    vi.stubGlobal("document", {
      querySelector: () => null,
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), className: "", textContent: "" }),
    });
    try {
      const km = DEFAULT_KEYMAP;
      const overview = queue[0].buildOptions();
      expect(overview.shape).toEqual({ kind: "none" });
      expect(overview.placement).toBe("center");
      expect(overview.advanceKeys).toEqual([km.confirm.toLowerCase()]);

      const nav = queue[3].buildOptions();
      expect(nav.holeClick).toMatchObject({ block: true, dismiss: true });

      const readStep = queue[4].buildOptions();
      expect(readStep.holeClick).toMatchObject({ block: true, dismiss: true });
      expect(readStep.maskClick).toMatchObject({ block: true, dismiss: true });
      expect(readStep.advanceKeys).toEqual([DEFAULT_KEYMAP.confirm.toLowerCase()]);
      expect(readStep.passThroughKeys).toBeUndefined();

      const nextStep = queue[5].buildOptions();
      expect(nextStep.holeClick).toMatchObject({ block: false, dismiss: true });
      expect(nextStep.advanceKeys).toEqual([DEFAULT_KEYMAP.confirm.toLowerCase()]);
      expect(typeof nextStep.advanceTarget).toBe("function");
      expect(GUIDE_COPY.acquireNext.text.join("")).toContain("扫描中");
      expect(GUIDE_COPY.acquireNext.text.join("")).toContain("下一个");
    } finally {
      vi.stubGlobal("document", undefined);
    }
  });

  it("阅读引导分步推进：带读步不确认整条链，末步「下一个」才确认 acquire-flow；盖章说明挂在 stamp-drop 组并支持多组挂起放行", () => {
    resetAllGuides();
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    Object.assign(gm, { current: null, currentItem: null, queue: [], timer: null, holdCount: 0, holdAllowGroup: null, holdAllowGroups: null, scheduleDrain: () => {} });
    (gm as any).enqueue = (item: any) => (gm as any).queue.push(item);
    (gm as any).notifyAcquireFlow(() => true);
    const last = (gm as any).queue.at(-1);
    const readStep = (gm as any).queue.at(-2);
    expect(last.key).toBe("acquire-flow-next");
    expect(last.confirmId).toBe("acquire-flow");
    expect(readStep.key).toBe("acquire-flow-read");
    expect(readStep.confirmId).toBeUndefined();
    expect(GUIDE_COPY.acquireNext.footnote.join("")).toContain("直接跳到下一页");

    (gm as any).queue.length = 0;
    (gm as any).current = null;
    (gm as any).currentItem = null;
    (gm as any).enqueue = (item: any) => (gm as any).queue.push(item);
    (gm as any).notifyStampDrop(() => true);
    expect((gm as any).queue.length).toBe(1);
    expect((gm as any).queue[0].id).toBe("stamp-drop");
    expect((gm as any).queue[0].confirmId).toBe("stamp-drop");
    expect((gm as any).queue[0].chainGroup).toBe("stamp-drop");
    expect((gm as any).queue[0].canShow()).toBe(false);

    (gm as any).holdGuides(["acquire-flow", "stamp-drop"]);
    const m = (gm as any).holdMatcher();
    expect(m({ chainGroup: "acquire-flow" })).toBe(true);
    expect(m({ chainGroup: "stamp-drop" })).toBe(true);
    expect(m({ chainGroup: "level-goal" })).toBe(false);
    (gm as any).releaseGuides();
    expect((gm as any).holdCount).toBe(0);
  });

  it("选关页先整体介绍再原地链到 1-1 按钮：1-1 步点击镂空穿透进关并记确认一次", () => {
    resetAllGuides();
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const queue: any[] = [];
    Object.assign(gm, { current: null, currentItem: null, queue, timer: null, enqueue: (item: any) => queue.push(item) });
    (gm as any).notifyLevelSelectReady(() => true);
    expect(queue.map((q: any) => q.key)).toEqual(["level-select", "level-select-11"]);
    expect(queue[0].chainable).toBe(true);
    expect(queue[0].confirmId).toBeUndefined();
    expect(queue[1].chainable).toBe(false);
    expect(queue[1].confirmId).toBe("level-select");
    for (const q of queue) expect(q.chainGroup).toBe("level-select");

    const fakeBtn = { disabled: false, isConnected: true, getBoundingClientRect: () => ({ x: 100, y: 100, width: 200, height: 50 }) };
    vi.stubGlobal("document", {
      querySelectorAll: (sel: string) => (sel.includes("main:0") ? [fakeBtn] : []),
      querySelector: () => null,
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), className: "", textContent: "" }),
    });
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
    try {
      expect(queue[1].canShow()).toBe(true);
      const opts = queue[1].buildOptions();
      expect(opts.holeClick).toMatchObject({ block: false, dismiss: true });
      expect(opts.maskClick).toMatchObject({ block: true, dismiss: false });
      expect(opts.advanceKeys).toEqual([DEFAULT_KEYMAP.confirm.toLowerCase()]);
    } finally {
      vi.stubGlobal("document", undefined);
      vi.stubGlobal("getComputedStyle", undefined);
    }
  });

  it("isAutoFlowSuspended：展示中引导或未挂起待弹队列时挂起自动流程，仅被挂起的他组引导不误伤阅读页自动流程", () => {
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    Object.assign(gm, { current: null, currentItem: null, queue: [], holdCount: 0, holdAllowGroup: null, holdAllowGroups: null });
    expect(gm.isAutoFlowSuspended()).toBe(false);
    (gm as any).holdGuides("acquire-flow");
    (gm as any).queue.push({ chainGroup: "level-select" });
    expect(gm.isAutoFlowSuspended()).toBe(false); // 只有被 hold 住的选关引导，阅读页自动流程照常
    (gm as any).queue.push({ chainGroup: "acquire-flow" });
    expect(gm.isAutoFlowSuspended()).toBe(true); // 有可立即弹出的阅读组引导
    (gm as any).queue.length = 0;
    (gm as any).current = { isFading: () => false };
    expect(gm.isAutoFlowSuspended()).toBe(true);
    (gm as any).current = { isFading: () => true };
    expect(gm.isAutoFlowSuspended()).toBe(false); // 淡出期间恢复自动流程
  });

  it("notifyLevelOverviewGuide 与移动教学同组（move-actions）以便进关整体介绍后原地链入移动教学", () => {
    resetAllGuides();
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const queue: any[] = [];
    Object.assign(gm, {
      current: null,
      currentItem: null,
      queue,
      timer: null,
      enqueue: (item: any) => queue.push(item),
    });
    (gm as any).notifyLevelOverviewGuide(() => true);
    expect(queue.length).toBe(1);
    expect(queue[0].id).toBe("level-overview");
    expect(queue[0].confirmId).toBe("level-overview");
    expect(queue[0].chainGroup).toBe("move-actions");
    expect(queue[0].chainable).toBe(true);
  });

  it("关卡目标页引导吞首次点击/普通键不穿透不误确认，确认键/点击收起才计入确认一次", () => {
    resetAllGuides();
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const queue: any[] = [];
    Object.assign(gm, {
      current: null,
      currentItem: null,
      queue,
      timer: null,
      enqueue: (item: any) => queue.push(item),
    });
    (gm as any).notifyLevelGoalGuide(() => true);
    expect(queue.length).toBe(1);
    expect(queue[0].confirmId).toBe("level-goal");
    expect(queue[0].canShow()).toBe(false); // 页面无目标面板时不出现

    vi.stubGlobal("document", {
      querySelector: () => null,
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), className: "", textContent: "" }),
    });
    try {
      const opts = queue[0].buildOptions();
      expect(opts.holeClick).toMatchObject({ block: true, dismiss: true });
      expect(opts.maskClick).toMatchObject({ block: true, dismiss: true });
      expect(opts.passThroughKeys).toBeUndefined();
      expect(opts.dismissOnAnyKey).toBe(false);
      expect(opts.advanceKeys).toEqual([DEFAULT_KEYMAP.confirm.toLowerCase()]);
      expect(opts.skipKeys).toContain(DEFAULT_KEYMAP.back.toLowerCase());
      expect(queue[0].confirmReasons).not.toContain("key");
      // 确认引导即直接关闭目标弹窗：统一在 onDone 内联动关闭（点击与键盘同路径，back 跳过不关目标页）
      const closeGoal = vi.fn();
      const dismissSpy = vi.fn();
      (gm as any).current = { dismiss: dismissSpy };
      (gm as any).notifyLevelGoalGuide(() => true, closeGoal);
      const item = queue[1];
      item.onDone("key");
      expect(closeGoal).not.toHaveBeenCalled();
      item.onDone("target");
      expect(closeGoal).toHaveBeenCalledTimes(1);
      item.onDone("advance");
      expect(closeGoal).toHaveBeenCalledTimes(2);
      expect(item.holeClick).toBeUndefined();

      // HUD 重开引导：镂空穿透、确认键代点、confirmId = hud-reopen
      (gm as any).notifyHudReopenGuide(() => true);
      expect(queue[2].confirmId).toBe("hud-reopen");
      // 目标页文案提到以后有新要素时先看这里，且文案简短
      const plain = GUIDE_COPY.levelGoal.text.join("");
      expect(plain).toContain("新要素");
      expect(plain.length).toBeLessThan(40);
    } finally {
      vi.stubGlobal("document", undefined);
    }
  });

  it("阅读窗与库文案连续引导用原地链式接续（onTryDismiss 返回 true 且 updateOptions 原地换配置，不淡出）", () => {
    const s0 = { key: "s0", chainGroup: "acquire-flow", confirmId: undefined, canShow: () => true, buildOptions: () => ({ text: "第一段" }) };
    const s1 = { key: "s1", chainGroup: "acquire-flow", confirmId: "acquire-flow", canShow: () => true, buildOptions: () => ({ text: "第二段" }) };
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    Object.assign(gm, {
      queue: [s1],
      current: { updateOptions: vi.fn() },
      currentItem: s0,
      holdCount: 0,
      holdAllowGroup: null,
    });
    const overlay = (gm as unknown as { current: unknown }).current as { updateOptions: ReturnType<typeof vi.fn> };
    const internals = gm as unknown as { handleTryChain: (ov: unknown, item: unknown, reason: string) => boolean };
    const chained = internals.handleTryChain(overlay, s0, "target");
    expect(chained).toBe(true); // true = GuideOverlay.updateOptions 原地接续，不走 fadeOut
    expect(overlay.updateOptions).toHaveBeenCalledTimes(1);
    expect((gm as unknown as { currentItem: unknown }).currentItem).toBe(s1);
  });

  it("选关收藏品按钮白灯引导仅在按钮与 .collectible-btn-lamp.on 同时存在时可显示", () => {
    resetAllGuides();
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const queue: any[] = [];
    Object.assign(gm, { current: null, currentItem: null, queue, timer: null, enqueue: (it: any) => queue.push(it) });
    (gm as any).notifyCollectibleButtonLamp(() => true);
    expect(queue.length).toBe(1);
    expect(queue[0].confirmId).toBe("collectible-btn-lamp");
    const lampEl = {};
    const btnWithLamp = {
      isConnected: true,
      getBoundingClientRect: () => ({ left: 10, top: 10, width: 120, height: 40, right: 130, bottom: 50 }),
      querySelector: (sel: string) => (sel === ".collectible-btn-lamp.on" ? lampEl : null),
    };
    let hasBtn = false;
    let hasLamp = false;
    vi.stubGlobal("document", {
      querySelectorAll: () => (hasBtn ? [btnWithLamp] : []),
      querySelector: () => null,
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), className: "", textContent: "" }),
    });
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
    try {
      expect(queue[0].canShow()).toBe(false); // 无按钮
      hasBtn = true;
      btnWithLamp.querySelector = () => (hasLamp ? lampEl : null);
      expect(queue[0].canShow()).toBe(false); // 有按钮但无白灯
      hasLamp = true;
      expect(queue[0].canShow()).toBe(true); // 按钮 + 白灯同时在
      const opts = queue[0].buildOptions();
      expect(opts.holeClick).toMatchObject({ block: false, dismiss: true });
    } finally {
      vi.stubGlobal("document", undefined);
      vi.stubGlobal("getComputedStyle", undefined);
    }
  });

  it("列表窗导览先整体再列表（不重复动画/文案/印章区局部介绍），印章文案说明自动盖章而非点击", () => {
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    const queue: any[] = [];
    Object.assign(gm, {
      current: null,
      currentItem: null,
      queue,
      timer: null,
      holdCount: 0,
      holdAllowGroup: null,
      enqueue: (it: any) => queue.push(it),
      disposeCurrentSilently: () => {},
    });
    vi.stubGlobal("document", {
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), className: "", textContent: "", appendChild: () => {} }),
    });
    try {
      (gm as any).notifyCollectiblePanelOpen(() => true);
      const tourItems = queue.filter((q) => q.key.startsWith("collectible-tour-"));
      expect(tourItems.length).toBe(2); // 整体介绍 + 左侧列表两段（不含动画/文案/印章区的重复局部介绍）
      // 印章文案自动盖章、无点印章引导
      expect(GUIDE_COPY.stampDrop.text.join("")).toContain("印章落下来了");
      expect(GUIDE_COPY.stampDrop.text.join("")).not.toContain("点它盖");
      expect(GUIDE_COPY.collectibleTour[0].join("")).toContain("收藏");
      expect(GUIDE_COPY.collectibleTour[1].join("")).toContain("左边");
      // 阅读窗文案先介绍动画区是什么、后邀请看内容（不命令式开头）
      expect(GUIDE_COPY.acquireStage.text[0]).toMatch(/^(上面|这块|这里)/);
    } finally {
      vi.stubGlobal("document", undefined);
    }
  });
});

describe("盖章引导在读卡页与藏品册全局只出现一次", () => {
  const setupDom = () => {
    const fakeBox = { isConnected: true, getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 80 }), classList: { contains: () => true } };
    vi.stubGlobal("document", {
      querySelectorAll: () => [fakeBox],
      querySelector: () => fakeBox,
      createElement: () => ({ tagName: "DIV", className: "", textContent: "", style: {}, classList: { add: () => {}, toggle: () => {} }, setAttribute: () => {} }),
    });
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
  };
  const makeGm = () => {
    const gm = Object.create(GuideManager.prototype) as GuideManager;
    Object.assign(gm, { current: null, currentItem: null, queue: [], timer: null, holdCount: 0, holdAllowGroup: null, scheduleDrain: () => {}, enqueue: (item: any) => {
      // 与 GuideManager.enqueue 一致的按 key 替换语义
      const idx = (gm as any).queue.findIndex((q: any) => q.key === item.key);
      if (idx >= 0) (gm as any).queue.splice(idx, 1);
      (gm as any).queue.push(item);
    } });
    return gm;
  };
  afterEach(() => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("getComputedStyle", undefined);
    resetAllGuides();
  });

  it("读卡页先展示后，藏品册不再触发；读卡页自身 id/confirmId 统一为 stamp-drop，chainGroup 保留 reader-stamp", () => {
    resetAllGuides();
    setupDom();
    const gmReader = makeGm();
    (gmReader as any).notifyStampDrop(() => true, "reader");
    const item = (gmReader as any).queue[0];
    expect(item.id).toBe("stamp-drop");
    expect(item.confirmId).toBe("stamp-drop");
    expect(item.chainGroup).toBe("reader-stamp");
    expect(item.canShow()).toBe(true);
    item.onShow();

    // 同一实例与另一实例后续都不再入队
    (gmReader as any).notifyStampDrop(() => true, "library");
    expect((gmReader as any).queue.length).toBe(1);
    const gmLib = makeGm();
    (gmLib as any).notifyStampDrop(() => true, "library");
    expect((gmLib as any).queue.length).toBe(0);
  });

  it("藏品册先展示后（即使未点确认），读卡页不再触发；清空教程后可再出现", () => {
    resetAllGuides();
    setupDom();
    const gmLib = makeGm();
    (gmLib as any).notifyStampDrop(() => true, "library");
    const libItem = (gmLib as any).queue[0];
    expect(libItem.id).toBe("stamp-drop");
    libItem.onShow();

    const gmReader = makeGm();
    (gmReader as any).notifyStampDrop(() => true, "reader");
    expect((gmReader as any).queue.length).toBe(0);

    resetAllGuides();
    (gmReader as any).notifyStampDrop(() => true, "reader");
    expect((gmReader as any).queue.length).toBe(1);
  });

  it("两来源使用同一队列 key 去重；旧版已确认 reader-stamp 存档也视为已出现", () => {
    resetAllGuides();
    setupDom();
    const gm = makeGm();
    (gm as any).notifyStampDrop(() => true, "reader");
    (gm as any).notifyStampDrop(() => true, "library");
    expect((gm as any).queue.length).toBe(1);
    expect((gm as any).queue[0].id).toBe("stamp-drop");

    // 模拟老存档已确认过旧独立 reader-stamp ID
    localStorage.setItem("parallel:guides-seen", JSON.stringify(["reader-stamp"]));
    const gmLegacy = makeGm();
    (gmLegacy as any).notifyStampDrop(() => true, "library");
    (gmLegacy as any).notifyStampDrop(() => true, "reader");
    expect((gmLegacy as any).queue.length).toBe(0);
    localStorage.removeItem("parallel:guides-seen");
  });
});

describe("引导规范修复回归：键盘路由、代点保护、真实生效确认", () => {
  afterEach(() => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("getComputedStyle", undefined);
    resetAllGuides();
  });

  function fakeKey(key: string): KeyboardEvent {
    const ev = {
      key,
      isTrusted: false,
      metaKey: false,
      ctrlKey: false,
      repeat: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation: vi.fn(),
    };
    return ev as unknown as KeyboardEvent;
  }

  function bareOverlay(opts: any) {
    const o: any = {
      disposed: false,
      fadingOut: false,
      opts,
      hole: { kind: "rect", x: 0, y: 0, width: 10, height: 10 },
      ring: { animate: vi.fn() },
      card: { animate: vi.fn() },
      dismiss: vi.fn(),
      pulseHint: undefined,
    };
    // 绑定原型上的真实方法
    o.handleKey = GuideOverlay.prototype["handleKey"].bind(o);
    o.pulseHint = () => GuideOverlay.prototype["pulseHint"].call(o);
    return o;
  }

  it("handleKey 对 isTrusted=false 的合成键同样裁决；passThrough 配置不立即关闭；禁用目标不代点不收起", () => {
    const clickSpy = vi.fn();
    const btn = { isConnected: true, disabled: true, click: clickSpy } as unknown as HTMLButtonElement;
    const advanceTarget = vi.fn(() => btn);
    const o = bareOverlay({
      advanceKeys: ["enter"],
      advanceTarget,
      skipKeys: ["escape"],
      passThroughKeys: ["w"],
      dismissOnPassThrough: false,
      dismissOnAnyKey: false,
    });
    // 合成键 confirm 在目标禁用时：吞键（返回 true）但不 dismiss 不 click
    const evDisabled = fakeKey("Enter");
    expect(evDisabled.isTrusted).toBe(false);
    expect(o.handleKey(evDisabled)).toBe(true);
    expect(o.dismiss).not.toHaveBeenCalled();
    expect(clickSpy).not.toHaveBeenCalled();

    // 目标可用后：先 dismiss("target") 再 click 一次
    btn.disabled = false;
    const evOk = fakeKey("Enter");
    expect(o.handleKey(evOk)).toBe(true);
    expect(o.dismiss).toHaveBeenCalledWith("target");
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // passThrough 配 dismissOnPassThrough=false：不 dismiss 且返回 false 放行
    expect(o.handleKey(fakeKey("W"))).toBe(false);
    expect(o.dismiss).toHaveBeenCalledTimes(1);

    // 普通未指定键：吞掉但不关闭（不轻易跳过）
    expect(o.handleKey(fakeKey("q"))).toBe(true);
    expect(o.dismiss).toHaveBeenCalledTimes(1);
  });

  it("GuideManager 路由对同一 KeyboardEvent 只裁决一次（window 监听与 scene.ts 双入口不重复代点）", () => {
    const clickSpy = vi.fn();
    const target = { isConnected: true, disabled: false, click: clickSpy } as unknown as HTMLButtonElement;
    const gm: any = Object.create(GuideManager.prototype);
    gm.current = bareOverlay({ advanceKeys: ["enter"], advanceTarget: () => target });
    gm.current.isFading = () => false;
    gm.current.dismiss = () => {};
    const ev = fakeKey("Enter");
    expect(gm.handleSceneKeydown(ev)).toBe(true); // scene.ts 先调
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // passThrough 事件：两次入口都返回 false 且不重复执行 dismiss
    gm.current = bareOverlay({ passThroughKeys: ["w"], dismissOnPassThrough: false });
    gm.current.isFading = () => false;
    const evPass = fakeKey("w");
    expect(gm.handleSceneKeydown(evPass)).toBe(false);
    expect(gm.handleSceneKeydown(evPass)).toBe(false);
  });

  it("间隙护盾在排程空窗期同样拦截合成键", () => {
    const gm: any = Object.create(GuideManager.prototype);
    gm.current = null;
    gm.queue = [{ key: "q1", confirmId: "move", canShow: () => true }];
    gm.holdCount = 0;
    const ev = fakeKey("Enter");
    expect(gm.handleSceneKeydown(ev)).toBe(true);
    expect(ev.defaultPrevented).toBe(true);
  });

  it("handleTryChain 先结算当前项 onDone 再检查下一项 canShow（阅读步解锁按钮后能接上）", () => {
    resetAllGuides();
    let unlocked = false;
    const nextItem: any = {
      key: "acquire-flow-next",
      confirmId: "acquire-flow",
      chainGroup: "acquire-flow",
      chainable: false,
      canShow: () => unlocked,
      buildOptions: () => ({}),
    };
    const readItem: any = {
      key: "acquire-flow-read",
      chainGroup: "acquire-flow",
      chainable: true,
      canShow: () => true,
      buildOptions: () => ({}),
      onDone: () => { unlocked = true; },
    };
    const gm: any = Object.create(GuideManager.prototype);
    Object.assign(gm, { queue: [nextItem], currentItem: readItem, holdCount: 0, timer: null, scheduleDrain: () => {} });
    const overlay = { updateOptions: vi.fn() };
    expect(gm.handleTryChain(overlay, readItem, "advance")).toBe(true);
    expect(unlocked).toBe(true);
    expect(overlay.updateOptions).toHaveBeenCalledTimes(1);
  });

  it("move 由真实移动 notifyMoveActions 确认推进；undo/reset 仅在当前步由 notifyMoveActionDone 确认", () => {
    resetAllGuides();
    const gm: any = Object.create(GuideManager.prototype);
    const dismiss = vi.fn();
    gm.current = { dismiss, isFading: () => false };
    gm.currentItem = { key: "move" };
    (gm as any).notifyMoveActionDone("undo"); // 当前不是 undo 步 → 不动
    expect(dismiss).not.toHaveBeenCalled();
    (gm as any).notifyMoveActions(() => true, () => null);
    expect(dismiss).toHaveBeenCalledWith("pass");

    dismiss.mockClear();
    gm.currentItem = { key: "reset" };
    (gm as any).notifyMoveActionDone("reset");
    expect(dismiss).toHaveBeenCalledWith("pass");
  });

  it("level-goal 点击确认时即使 closeIntro 同步触发 notifyLevelGoalClosed 静默清场，也先落库确认并关目标页", () => {
    resetAllGuides();
    vi.stubGlobal("document", { createElement: () => ({ className: "", textContent: "" }), querySelector: () => null, querySelectorAll: () => [] });
    const gm: any = Object.create(GuideManager.prototype);
    let panelOpen = true;
    Object.assign(gm, { current: null, currentItem: null, queue: [], timer: null, scheduleDrain: () => {}, holdCount: 0 });
    gm.notifyLevelGoalGuide(() => true, () => {
      panelOpen = false;
      gm.notifyLevelGoalClosed(); // 模拟 closeIntro 内同步清引导
    });
    const item = gm.queue[0];
    const fakeOverlay: any = {
      disposed: false,
      opts: null,
      isFading() { return this.disposed; },
      dispose() { this.disposed = true; },
      dismiss(r: string) {
        if (this.disposed) return;
        this.opts.onTryDismiss?.(r);
        if (!this.disposed) { this.disposed = true; }
      },
    };
    const wrapped = gm.wrapOptions(item, () => fakeOverlay, item.buildOptions());
    fakeOverlay.opts = wrapped;
    gm.current = fakeOverlay;
    gm.currentItem = item;

    // 模拟鼠标点击镂空（overlay dismiss("target")）
    fakeOverlay.dismiss("target");
    expect(panelOpen).toBe(false);
    expect(hasSeenGuide("level-goal")).toBe(true);
    expect(gm.current).toBeNull();

    // back 跳过路径不关闭目标页也不记确认
    resetAllGuides();
    let panelOpen2 = true;
    gm.notifyLevelGoalGuide(() => true, () => { panelOpen2 = false; });
    const item2 = gm.queue[0];
    gm.finishItem(item2, "key");
    expect(panelOpen2).toBe(true);
    expect(hasSeenGuide("level-goal")).toBe(false);
  });

  it("next-chapter-select 具备确认键代点；chapter2-challenge 按 back 不记确认", () => {
    resetAllGuides();
    const fakeBtn = { isConnected: true, disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 30 }), classList: { contains: () => false } };
    vi.stubGlobal("document", { querySelectorAll: () => [fakeBtn], querySelector: () => null, createElement: () => ({ className: "", textContent: "" }) });
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
    try {
      const gm: any = Object.create(GuideManager.prototype);
      Object.assign(gm, { current: null, queue: [], timer: null, scheduleDrain: () => {}, enqueue: (it: any) => gm.queue.push(it) });
      gm.notifyNextChapterGuide("2", "测试章", () => true);
      const chItem = gm.queue[0];
      const chOpts = chItem.buildOptions();
      expect(chOpts.advanceKeys).toEqual([DEFAULT_KEYMAP.confirm.toLowerCase()]);
      expect(chOpts.advanceTarget()).toBe(fakeBtn);

      gm.notifyChapter2Challenge(() => true);
      const c2 = gm.queue[1];
      expect(isGuideConfirmReason("key", c2.confirmReasons)).toBe(false);
      expect(isGuideConfirmReason("mask", c2.confirmReasons)).toBe(true);
    } finally {
      vi.stubGlobal("document", undefined);
    }
  });
});
