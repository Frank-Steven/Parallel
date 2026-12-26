import { beforeEach, describe, expect, it, vi } from "vitest";
import { isPointInHole, layoutGuideCard, normalizeHole } from "./guide-overlay";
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

  it("十二个引导 id 独立记录、跨读取持久，且只用同一个全局 localStorage 键", () => {
    expect(GUIDE_IDS).toHaveLength(12);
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
    expect(closeKeys).toEqual([keyName("Backspace"), keyName("Enter")]);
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
        buildCloseGuideOptions: () => { passThroughKeys?: string[] };
      };
      internals.notifyLevelClearGuide(() => true, () => ({ x: 0, y: 0, width: 100, height: 40 }));
      const clearOpts = captured[captured.length - 1].buildOptions();
      expect(clearOpts.skipKeys?.sort()).toEqual(["backspace", "enter"]);
      expect(clearOpts.skipKeys).not.toContain(" ");

      const closeOpts = internals.buildCloseGuideOptions();
      expect(closeOpts.passThroughKeys?.sort()).toEqual(["backspace", "enter"]);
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
