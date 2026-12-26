import { GuideOverlay } from "./guide-overlay";
import type { Box, GuideContent, GuideDismissReason, GuideOverlayOptions } from "./guide-overlay";
import { kbd } from "./page";
import { keyName, loadSettings } from "./store";
import type { KeyAction, Keymap } from "./store";

/**
 * 新手引导调度与全局「只被确认一次」记录：
 * - 持久化在独立 localStorage 键 `parallel:guides-seen`（跨存档槽全局只记一次确认）；
 *   只有玩家按引导要求完成确认动作（点镂空目标/确认推进/穿透教学键，或按引导自身指定的确认键收起）
 *   才写入确认记录；按 back 绑定键跳过、未确认直接关掉弹窗、切场景静默收起都不会记入确认，
 *   下次再触发同一引导条件时仍会出现，直到被确认一次为止；
 * - 同一时刻只显示一层引导叠层。连续多个引导：第一个有淡入，中间接续直接在原叠层实例上
 *   原地换镂空与文案（遮罩常亮、不淡出不重淡入），只有链尾最后一个正常淡出；
 * - 不轻易跳过：默认吞掉普通点击/按键但不关闭，只有前进类目标动作或刻意按 skipKeys（back 绑定键）结束当前引导；
 * - 所有触发延迟到下一拍执行（SceneManager.onArrive 在 current/transitioning 复位之前调用）。
 */

export const GUIDE_IDS = [
  "new-game-save",
  "collectible-panel",
  "level-select",
  "move",
  "undo",
  "reset",
  "level-clear",
  "collectible-close",
  "collectible-toast",
  "unread-collectible",
  "next-chapter-select",
  "chapter2-challenge",
] as const;
export type GuideId = (typeof GUIDE_IDS)[number];

const STORAGE_KEY = "parallel:guides-seen";
let memoryFallback = new Set<string>();

export function loadSeenGuides(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return new Set();
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set(memoryFallback);
  }
}

/** 是否已被确认过一次（确认过的引导不再自动出现）。 */
export function hasSeenGuide(id: GuideId): boolean {
  return loadSeenGuides().has(id);
}

/** 写入一次「已确认」记录（仅在玩家完成确认动作时调用，展示/跳过时不调用）。 */
export function markGuideSeen(id: GuideId): void {
  const seen = loadSeenGuides();
  seen.add(id);
  memoryFallback = new Set(seen);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...seen]));
  } catch {
    /* 无存储权限时用内存集合兜底 */
  }
}

/** 供测试或开发调试清空全局引导确认记录，让所有引导可以重新出现。 */
export function resetAllGuides(): void {
  memoryFallback = new Set();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* 忽略存储异常 */
  }
}

interface QueuedGuide {
  /** 队列去重键（分块导览各段用独立 key，可同组共存排队） */
  key: string;
  /** 叠层展示期间标签（currentId） */
  id: string;
  /** 被确认时写入全局确认记录的引导 id（未设置则本步只是流程中中间步，不单独记确认） */
  confirmId?: GuideId;
  /** 哪些关闭原因算「确认」（默认前进类：点镂空 target / 遮罩确认 mask / 确认推进 advance / 穿透 pass） */
  confirmReasons?: readonly GuideDismissReason[];
  /** 同组链标识：用户跳过（back 键/非前进键）时同组未播项一并略过本次（不记确认，下次还会再出） */
  chainGroup?: string;
  /** chainable=false 时，确认本项是否同时清掉同组后续队列项（终局类引导如关闭面板用；选完未读不清，关闭引导接着播） */
  clearGroupOnConfirm?: boolean;
  /** 是否允许结束本项时原地接续下一个引导（默认 true）；穿透点击真实 UI 完成操作的引导设为 false，让本层正常淡出关闭 */
  chainable?: boolean;
  canShow: () => boolean;
  buildOptions: () => GuideOverlayOptions;
  /** 从未播被丢弃时的清理回调（如释放 toast pin） */
  onDrop?: () => void;
  /** 本项结束（正常关闭或被原地接续替换）时调用一次 */
  onDone?: (reason: GuideDismissReason) => void;
  /** 内部幂等标记：finishItem 只执行一次 */
  finished?: boolean;
}

const DEFAULT_CONFIRM_REASONS: readonly GuideDismissReason[] = ["target", "mask", "advance", "pass"];

/** 判定某个关闭原因是否代表用户「确认/完成」了本段引导（区别于 skipKeys 跳过或程序清场）。 */
export function isGuideConfirmReason(
  reason: GuideDismissReason,
  confirmReasons?: readonly GuideDismissReason[],
): boolean {
  return (confirmReasons ?? DEFAULT_CONFIRM_REASONS).includes(reason);
}

/** 教程文案片段：纯文本或引用 `KeyAction`（仅允许设置中已定义的键位动作） */
export type GuideToken = string | { readonly key: KeyAction };

export type ResolvedGuidePart =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "kbd"; readonly action: KeyAction; readonly label: string };

const k = (key: KeyAction): GuideToken => ({ key });

/** 按当前设置键位解析文案片段（纯函数，便于单测验证自定义键位同步）。 */
export function resolveGuideTokens(
  tokens: readonly GuideToken[],
  keymap: Keymap = loadSettings().keymap,
): ResolvedGuidePart[] {
  return tokens.map((token) =>
    typeof token === "string"
      ? { kind: "text", value: token }
      : { kind: "kbd", action: token.key, label: keyName(keymap[token.key]) },
  );
}

function renderGuideTokens(
  tokens: readonly GuideToken[],
  keymap: Keymap = loadSettings().keymap,
): GuideContent {
  return resolveGuideTokens(tokens, keymap).map((part) =>
    part.kind === "text" ? part.value : kbd(part.label),
  );
}

function backKeys(km: Keymap): string[] {
  return [km.back.toLowerCase()];
}

function confirmKeys(km: Keymap): string[] {
  return [km.confirm.toLowerCase()];
}

/** 新手引导文案表（所有按键提示统一引用 KeyAction，实时跟随设置键位并用 `.kbd` 小框呈现） */
export const GUIDE_COPY = {
  collectibleTour: [
    ["左侧是已解锁的收藏列表。暖金格为主线，紫格为特殊事件；亮着小白灯的是未读卡片，右侧小格标示印章是否已盖。点击任意一张即可切换。"],
    ["上方是本章的实时演示，循环展示这一章的新机关如何运转，看一眼便能摸清门道。"],
    ["下方记录着这一章的同行札记与玩法注解。内容较长时，用鼠标滚轮上下翻阅。"],
    ["右侧是同行印章。通关本章全部主线，便会落下一枚朱红章印；特殊事件则对应紫罗兰「特别」印。"],
  ] as readonly (readonly GuideToken[])[],
  collectibleTourFootnote: (step: number, total: number): readonly GuideToken[] => [
    "点击高亮区域或按",
    k("confirm"),
    `继续（${step}/${total}）· 按`,
    k("back"),
    "暂时跳过",
  ],
  newGameMenu: {
    text: ["从这里出发。点击「新游戏」建立第一份进度，按下一个方向，让两道微光同行。"] as readonly GuideToken[],
    footnote: ["点击高亮的「新游戏」继续 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  newGameSave: {
    text: ["选一个槽位安放这份新旅程。三个槽位的进度与收藏互不干扰，每一步都会自动保存。"] as readonly GuideToken[],
    footnote: ["点击高亮槽位建档 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  collectibleClose: {
    text: ["读完之后，点击右上角的 ✕，或按", k("back"), "/", k("confirm"), "，就能合上收藏回到选关。"] as readonly GuideToken[],
    footnote: ["点击高亮的 ✕，或按", k("back"), "/", k("confirm"), "关闭"] as readonly GuideToken[],
  },
  unreadCollectible: {
    text: ["亮着小白灯的是新解锁的未读卡片。点击它，或按", k("up"), k("down"), "选中读上一眼，小灯便会安静熄灭。"] as readonly GuideToken[],
    footnote: ["点击高亮的未读卡片，或按", k("up"), k("down"), "选中 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  collectibleToast: {
    text: ["解锁新收藏或盖下印章时，上方会浮出一条轻提示，片刻后自动隐去。随时可以在选关页点「收藏品」细看。"] as readonly GuideToken[],
    footnote: ["提示已为你暂留片刻 · 点击或按", k("confirm"), "继续 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  nextChapterSelect: (chapterTitle: string): readonly GuideToken[] => [
    `新章节「${chapterTitle}」已经开启。选关页仍停在上一章，点击左侧亮起的章节格即可切过去。`,
  ],
  nextChapterFootnote: ["点击高亮的新章节继续 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  chapter2Challenge: {
    text: [
      "本章的挑战关 ★ 已经全部开启。它们不阻塞主线，也不用现在就去打。想试试可以稍后点进任意挑战关，现在点击或按确认键就能继续逛选关。",
    ] as readonly GuideToken[],
    footnote: [
      "点击任意处或按",
      k("confirm"),
      "知道了 · 不会强制进入挑战（按",
      k("back"),
      "同样关闭）",
    ] as readonly GuideToken[],
  },
  levelSelect: {
    text: ["挑一关出发吧。暖金格是主线，紫色 ★ 是挑战，左侧可切换章节，亮起的格子都能直接进入。"] as readonly GuideToken[],
    footnote: ["点击高亮关卡进入 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  move: {
    text: [
      "按",
      k("up"),
      k("left"),
      k("down"),
      k("right"),
      "迈出第一步。一次输入会让场上所有角色同时移动，被墙或同伴挡住便留在原地，试着让彼此借力抵达目标。",
    ] as readonly GuideToken[],
    footnote: ["按", k("up"), k("left"), k("down"), k("right"), "走出第一步 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  undo: {
    text: [
      "走错一步不用慌。按",
      k("undo"),
      "撤销，刚才的移动会原路退回，场面恢复到这一步之前。",
    ] as readonly GuideToken[],
    footnote: ["按", k("undo"), "撤回刚才这一步 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  reset: {
    text: [
      "想把这一关彻底重来时，按",
      k("reset"),
      "重置。角色们回到本关最初的站位，从起点重新尝试。",
    ] as readonly GuideToken[],
    footnote: ["按", k("reset"), "重置本关 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  levelClear: {
    text: ["漂亮，这一步走成了。同章主线会直接续往下一关，跨章或终关会回到选关页；想补挑战 ★ 或回看收藏，随时可以折返。"] as readonly GuideToken[],
    footnote: ["点击或按", k("confirm"), "/", k("back"), "收起提示，再按一次继续"] as readonly GuideToken[],
  },
} as const;

/** 收藏品页分区域导览的四个镂空步骤（左侧列表 + 右侧演示/文案/印章） */
const COLLECTIBLE_TOUR_STEPS: { selector: string; tokens: readonly GuideToken[] }[] = [
  { selector: ".collectible-list", tokens: GUIDE_COPY.collectibleTour[0] },
  { selector: ".collectible-stage", tokens: GUIDE_COPY.collectibleTour[1] },
  { selector: ".collectible-text-box", tokens: GUIDE_COPY.collectibleTour[2] },
  { selector: ".collectible-stamp-box", tokens: GUIDE_COPY.collectibleTour[3] },
];

function isShownInDom(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  return getComputedStyle(el).visibility !== "hidden";
}

function rectOf(el: HTMLElement): Box {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function findByDataBtnId(id: string): HTMLButtonElement | null {
  const all = [...document.querySelectorAll<HTMLButtonElement>(`[data-btn-id="${id}"]`)];
  return all.find((el) => isShownInDom(el)) ?? null;
}

function findInModal(selector: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`.collectible-modal ${selector}`);
  return isShownInDom(el) ? el : null;
}

function toastUnionRect(): Box | null {
  const els = [...document.querySelectorAll<HTMLElement>(".collectible-toast")].filter(isShownInDom);
  if (els.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    minX = Math.min(minX, r.left);
    minY = Math.min(minY, r.top);
    maxX = Math.max(maxX, r.right);
    maxY = Math.max(maxY, r.bottom);
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function chapterChallengesUnionRect(): Box | null {
  const els = [...document.querySelectorAll<HTMLButtonElement>('[data-btn-id^="challenge:"]')].filter(
    (el) => isShownInDom(el) && !el.disabled,
  );
  if (els.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    minX = Math.min(minX, r.left);
    minY = Math.min(minY, r.top);
    maxX = Math.max(maxX, r.right);
    maxY = Math.max(maxY, r.bottom);
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function findUnreadRow(): HTMLElement | null {
  const rows = [...document.querySelectorAll<HTMLElement>(".collectible-modal .collectible-list-item")];
  const row = rows.find(
    (r) => isShownInDom(r) && r.querySelector(".collectible-item-unread")?.classList.contains("on"),
  );
  return row ?? null;
}

export class GuideManager {
  private current: GuideOverlay | null = null;
  private currentItem: QueuedGuide | null = null;
  private readonly queue: QueuedGuide[] = [];
  private timer: number | null = null;
  private awaitingNewGameSlot = false;

  /** 1. 引导创建新游戏存档（主菜单新游戏按钮 → 存档页空槽位；点击槽位建档才算确认一次） */
  notifyMenuArrive(canShow: () => boolean, hasAnySave: boolean): void {
    if (!hasAnySave) this.awaitingNewGameSlot = false;
    if (hasAnySave || hasSeenGuide("new-game-save")) return;
    this.enqueue({
      key: "new-game-menu",
      id: "new-game-save",
      canShow: () => canShow() && !hasSeenGuide("new-game-save") && !this.awaitingNewGameSlot,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const btn = findByDataBtnId("menu:new");
        return {
          shape: btn ? { kind: "rect", rect: rectOf(btn), padding: 6 } : { kind: "none" },
          getShape: () => {
            const b = findByDataBtnId("menu:new");
            return b && isShownInDom(b) ? { kind: "rect", rect: rectOf(b), padding: 6 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.newGameMenu.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.newGameMenu.footnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "auto",
        };
      },
      onDone: (reason) => {
        this.awaitingNewGameSlot = reason === "target";
      },
    });
  }

  notifySavesArrive(canShow: () => boolean, isPickingNewGame: () => boolean): void {
    if (!isPickingNewGame()) {
      this.awaitingNewGameSlot = false;
      return;
    }
    this.enqueue({
      key: "new-game-slot",
      id: "new-game-save",
      confirmId: "new-game-save",
      canShow: () => canShow() && isPickingNewGame() && !hasSeenGuide("new-game-save"),
      buildOptions: () => {
        this.awaitingNewGameSlot = false;
        const km = loadSettings().keymap;
        const findSlotTarget = (): HTMLButtonElement | null => {
          const slots = [...document.querySelectorAll<HTMLButtonElement>('[data-btn-id^="slot:"]')].filter(
            (el) => isShownInDom(el) && !el.disabled,
          );
          return (
            slots.find((b) => b.textContent.includes("空存档")) ?? findByDataBtnId("slot:0") ?? slots[0] ?? null
          );
        };
        const target = findSlotTarget();
        return {
          shape:
            target && isShownInDom(target)
              ? { kind: "rect", rect: rectOf(target), padding: 6 }
              : { kind: "none" },
          getShape: () => {
            const t = findSlotTarget();
            return t && isShownInDom(t) ? { kind: "rect", rect: rectOf(t), padding: 6 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.newGameSave.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.newGameSave.footnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "auto",
        };
      },
    });
  }

  /** 2. 收藏品引导链：分块导览四段 + 未读引导 + 关闭流程引导，整链只首淡入一次、尾淡入淡出各一次 */
  notifyCollectiblePanelOpen(canShow: () => boolean): void {
    if (this.current && this.currentItem?.chainGroup !== "collectible-modal") {
      this.disposeCurrentSilently();
    }
    if (!hasSeenGuide("collectible-panel")) {
      const tailCount =
        (hasSeenGuide("unread-collectible") || findUnreadRow() === null ? 0 : 1) +
        (hasSeenGuide("collectible-close") ? 0 : 1);
      const totalSteps = COLLECTIBLE_TOUR_STEPS.length + tailCount;
      COLLECTIBLE_TOUR_STEPS.forEach((step, i) => {
        this.enqueue({
          key: `collectible-tour-${i}`,
          id: "collectible-panel",
          // 四段导览全部点完最后一段才算确认 collectible-panel；中途按 back 跳过不记确认
          confirmId: i === COLLECTIBLE_TOUR_STEPS.length - 1 ? "collectible-panel" : undefined,
          chainGroup: "collectible-modal",
          canShow: () => canShow() && !hasSeenGuide("collectible-panel"),
          buildOptions: () => {
            const km = loadSettings().keymap;
            const targetEl = findInModal(step.selector);
            return {
              shape: {
                kind: "rect",
                rect: targetEl
                  ? rectOf(targetEl)
                  : { x: window.innerWidth * 0.2, y: window.innerHeight * 0.2, width: 200, height: 120 },
                padding: 6,
              },
              getShape: () => {
                const el = findInModal(step.selector);
                return el ? { kind: "rect", rect: rectOf(el), padding: 6 } : { kind: "none" };
              },
              text: renderGuideTokens(step.tokens, km),
              footnote: renderGuideTokens(
                GUIDE_COPY.collectibleTourFootnote(i + 1, totalSteps),
                km,
              ),
              // 点镂空或确认键推进：走 dismiss 由 onTryDismiss 原地接续下一段（不淡出）
              holeClick: { block: true, dismiss: true },
              maskClick: { block: true, dismiss: false },
              advanceKeys: confirmKeys(km),
              dismissOnAnyKey: false,
              skipKeys: backKeys(km),
              placement: "auto",
            };
          },
        });
      });
    }
    this.enqueueUnreadGuide(canShow);
    this.enqueueCloseGuide(canShow);
  }

  private buildCloseGuideOptions(): GuideOverlayOptions {
    const km = loadSettings().keymap;
    const passKeys = confirmKeys(km).concat(backKeys(km));
    const closeEl = findInModal(".collectible-close-btn");
    return {
      shape: closeEl
        ? { kind: "rect", rect: rectOf(closeEl), padding: 8 }
        : { kind: "none" },
      getShape: () => {
        const el = findInModal(".collectible-close-btn");
        return el ? { kind: "rect", rect: rectOf(el), padding: 8 } : { kind: "none" };
      },
      text: renderGuideTokens(GUIDE_COPY.collectibleClose.text, km),
      footnote: renderGuideTokens(GUIDE_COPY.collectibleClose.footnote, km),
      holeClick: { block: false, dismiss: true },
      maskClick: { block: true, dismiss: false },
      passThroughKeys: [...new Set(passKeys)],
      dismissOnAnyKey: false,
      placement: "auto",
    };
  }

  private enqueueCloseGuide(canShow: () => boolean): void {
    if (hasSeenGuide("collectible-close")) return;
    this.enqueue({
      key: "collectible-close",
      id: "collectible-close",
      confirmId: "collectible-close",
      chainGroup: "collectible-modal",
      chainable: false,
      clearGroupOnConfirm: true,
      canShow: () => canShow() && !hasSeenGuide("collectible-close") && findInModal(".collectible-close-btn") !== null,
      buildOptions: () => this.buildCloseGuideOptions(),
    });
  }

  private enqueueUnreadGuide(canShow: () => boolean): void {
    if (hasSeenGuide("unread-collectible")) return;
    this.enqueue({
      key: "collectible-unread",
      id: "unread-collectible",
      confirmId: "unread-collectible",
      chainGroup: "collectible-modal",
      chainable: false,
      canShow: () => canShow() && !hasSeenGuide("unread-collectible") && findUnreadRow() !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const selKeys = [...new Set([km.up.toLowerCase(), km.down.toLowerCase()])];
        return {
          shape: {
            kind: "rect",
            rect: findUnreadRow() ? rectOf(findUnreadRow()!) : { x: 60, y: 200, width: 240, height: 52 },
            padding: 6,
          },
          getShape: () => {
            const row = findUnreadRow();
            return row ? { kind: "rect", rect: rectOf(row), padding: 6 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.unreadCollectible.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.unreadCollectible.footnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          passThroughKeys: selKeys,
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "right",
        };
      },
    });
  }

  notifyCollectiblePanelClosed(): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i].chainGroup === "collectible-modal") {
        this.queue[i].onDrop?.();
        this.queue.splice(i, 1);
      }
    }
    if (this.current && this.currentItem?.chainGroup === "collectible-modal") {
      this.disposeCurrentSilently();
      this.scheduleDrain();
    }
  }

  /** 收藏 toast 引导：引导排队/显示期间钉住 toast，原实例接续其他引导时 onDispose 自动释放 pin */
  notifyCollectibleToast(acquirePin: () => () => void): void {
    if (hasSeenGuide("collectible-toast")) return;
    // 收藏品弹窗内落印/解锁的 toast 不再触发 toast 引导（避免刚关掉弹窗内引导又弹 toast 引导）；弹窗外关卡 toast 照常
    if (document.querySelector(".collectible-modal")) return;
    const releasePin = acquirePin();
    let pinDone = false;
    const releaseOnce = () => {
      if (pinDone) return;
      pinDone = true;
      releasePin();
    };
    this.enqueue({
      key: "collectible-toast",
      id: "collectible-toast",
      confirmId: "collectible-toast",
      canShow: () =>
        !hasSeenGuide("collectible-toast") && !document.querySelector(".collectible-modal") && toastUnionRect() !== null,
      onDrop: releaseOnce,
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: {
            kind: "rect",
            rect: toastUnionRect() ?? { x: window.innerWidth * 0.3, y: 24, width: 320, height: 48 },
            padding: 10,
          },
          getShape: () => {
            const r = toastUnionRect();
            return r ? { kind: "rect", rect: r, padding: 10 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.collectibleToast.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.collectibleToast.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          onDispose: releaseOnce,
          placement: "bottom",
        };
      },
    });
  }

  /** 点新解锁章节切换引导 */
  notifyNextChapterGuide(chapterId: string, chapterTitle: string, canShow: () => boolean): void {
    if (hasSeenGuide("next-chapter-select")) return;
    this.enqueue({
      key: "next-chapter-select",
      id: "next-chapter-select",
      confirmId: "next-chapter-select",
      canShow: () =>
        canShow() &&
        !hasSeenGuide("next-chapter-select") &&
        findByDataBtnId(`chapter:${chapterId}`) !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const btn = findByDataBtnId(`chapter:${chapterId}`);
        return {
          shape: btn ? { kind: "rect", rect: rectOf(btn), padding: 6 } : { kind: "none" },
          getShape: () => {
            const b = findByDataBtnId(`chapter:${chapterId}`);
            return b ? { kind: "rect", rect: rectOf(b), padding: 6 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.nextChapterSelect(chapterTitle), km),
          footnote: renderGuideTokens(GUIDE_COPY.nextChapterFootnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "right",
        };
      },
    });
  }

  /** 第二章清章后提示挑战关开放：高亮本章挑战按钮区，点击任意处只关提示不进入挑战 */
  notifyChapter2Challenge(canShow: () => boolean): void {
    if (hasSeenGuide("chapter2-challenge")) return;
    this.enqueue({
      key: "chapter2-challenge",
      id: "chapter2-challenge",
      confirmId: "chapter2-challenge",
      chainable: false,
      canShow: () => canShow() && !hasSeenGuide("chapter2-challenge") && chapterChallengesUnionRect() !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: {
            kind: "rect",
            rect: chapterChallengesUnionRect() ?? { x: window.innerWidth * 0.55, y: window.innerHeight * 0.5, width: 360, height: 120 },
            padding: 8,
          },
          getShape: () => {
            const r = chapterChallengesUnionRect();
            return r ? { kind: "rect", rect: r, padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.chapter2Challenge.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.chapter2Challenge.footnote, km),
          // 屏蔽所有点击直接关掉提示：点击镂空也不会穿透去进挑战关，绝不强制进入
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          confirmReasons: ["target", "mask", "advance", "pass", "key"],
          dismissOnAnyKey: false,
          placement: "bottom",
        };
      },
    });
  }

  /** 3. 引导选关 */
  notifyLevelSelectReady(canShow: () => boolean): void {
    if (hasSeenGuide("level-select")) return;
    this.enqueue({
      key: "level-select",
      id: "level-select",
      confirmId: "level-select",
      canShow: () => canShow() && !hasSeenGuide("level-select"),
      buildOptions: () => {
        const km = loadSettings().keymap;
        const findLevelTarget = (): HTMLButtonElement | null => {
          const candidates = [
            ...document.querySelectorAll<HTMLButtonElement>('[data-btn-id^="main:"]'),
          ].filter((b) => isShownInDom(b) && !b.disabled);
          return candidates[0] ?? findByDataBtnId("open-collectible");
        };
        const target = findLevelTarget();
        return {
          shape: target && isShownInDom(target) ? { kind: "rect", rect: rectOf(target), padding: 8 } : { kind: "none" },
          getShape: () => {
            const t = findLevelTarget();
            return t && isShownInDom(t) ? { kind: "rect", rect: rectOf(t), padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.levelSelect.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.levelSelect.footnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "auto",
        };
      },
    });
  }

  /** 4. 引导控制角色移动 */
  notifyMoveGuide(
    canShow: () => boolean,
    targetRect: () => Box | null,
    moveKeys: readonly string[],
  ): void {
    if (hasSeenGuide("move")) return;
    this.enqueue({
      key: "move",
      id: "move",
      confirmId: "move",
      chainGroup: "move-actions",
      canShow: () => canShow() && !hasSeenGuide("move"),
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: { kind: "rect", rect: targetRect() ?? { x: 100, y: 100, width: 60, height: 60 }, padding: 14 },
          getShape: () => {
            const r = targetRect();
            return r ? { kind: "rect", rect: r, padding: 14 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.move.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.move.footnote, km),
          holeClick: { block: true, dismiss: false },
          maskClick: { block: true, dismiss: false },
          passThroughKeys: moveKeys,
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "auto",
        };
      },
    });
    // 预排撤销/重置：移动确认后原地接续（首淡入、尾淡出），玩家做出真实移动后历史栈非空，撤销有实际意义
    this.enqueueUndoResetChain(canShow, targetRect);
  }

  /** 玩家完成一次真实移动后触发：补排尚未确认的撤销/重置教学（只被确认一次；已确认则不重复）。 */
  notifyMoveActions(canShow: () => boolean, targetRect: () => Box | null): void {
    if (hasSeenGuide("undo") && hasSeenGuide("reset")) return;
    this.enqueueUndoResetChain(canShow, targetRect);
  }

  private enqueueUndoResetChain(canShow: () => boolean, targetRect: () => Box | null): void {
    const steps: {
      key: "undo" | "reset";
      tokens: { text: readonly GuideToken[]; footnote: readonly GuideToken[] };
    }[] = [
      { key: "undo", tokens: GUIDE_COPY.undo },
      { key: "reset", tokens: GUIDE_COPY.reset },
    ];
    for (const step of steps) {
      if (hasSeenGuide(step.key)) continue;
      const confirmId: GuideId = step.key;
      this.enqueue({
        key: step.key,
        id: confirmId,
        confirmId,
        chainGroup: "move-actions",
        canShow: () => canShow() && !hasSeenGuide(confirmId),
        buildOptions: () => {
          const km = loadSettings().keymap;
          return {
            shape: { kind: "rect", rect: targetRect() ?? { x: 100, y: 100, width: 60, height: 60 }, padding: 14 },
            getShape: () => {
              const r = targetRect();
              return r ? { kind: "rect", rect: r, padding: 14 } : { kind: "none" };
            },
            text: renderGuideTokens(step.tokens.text, km),
            footnote: renderGuideTokens(step.tokens.footnote, km),
            holeClick: { block: true, dismiss: false },
            maskClick: { block: true, dismiss: false },
            passThroughKeys: [km[step.key].toLowerCase()],
            skipKeys: backKeys(km),
            dismissOnAnyKey: false,
            placement: "auto",
          };
        },
      });
    }
  }

  /** 5. 结算页面鼓励 + 介绍 */
  notifyLevelClearGuide(canShow: () => boolean, targetRect: () => Box | null): void {
    if (hasSeenGuide("level-clear")) return;
    this.enqueue({
      key: "level-clear",
      id: "level-clear",
      confirmId: "level-clear",
      // level-clear 的 skipKeys 本身就是文案里指定的收起键（confirm/back），按它们收起即视为确认
      confirmReasons: ["target", "mask", "advance", "pass", "key"],
      canShow: () => canShow() && !hasSeenGuide("level-clear"),
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: {
            kind: "rect",
            rect: targetRect() ?? { x: 200, y: 200, width: 400, height: 160 },
            padding: 18,
          },
          getShape: () => {
            const r = targetRect();
            return r ? { kind: "rect", rect: r, padding: 18 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.levelClear.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.levelClear.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          skipKeys: [...new Set([...confirmKeys(km), ...backKeys(km)])],
          dismissOnAnyKey: false,
          placement: "auto",
        };
      },
    });
  }

  /** 页面换出/转场离开时立即收起当前叠层（已显示的已记 seen，不再重复）。 */
  dismissForSceneChange(): void {
    this.disposeCurrentSilently();
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    for (const item of this.queue) item.onDrop?.();
    this.queue.length = 0;
  }

  isActive(): boolean {
    return this.current !== null;
  }

  private disposeCurrentSilently(): void {
    if (this.current) {
      const cur = this.current;
      this.current = null;
      this.currentItem = null;
      cur.dispose();
    }
  }

  /** 取出下一个立即可播且尚未确认的队列项（前置条件失效或已确认的项触发其 onDrop 并丢弃）。 */
  private takeNextReady(): QueuedGuide | null {
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      if (item.confirmId && hasSeenGuide(item.confirmId)) {
        item.onDrop?.();
        continue;
      }
      if (!item.canShow()) {
        item.onDrop?.();
        continue;
      }
      return item;
    }
    return null;
  }

  /** 结束一项引导：仅在 confirmReasons 命中的原因下才写入全局确认记录；onDone 幂等执行一次。 */
  private finishItem(item: QueuedGuide, reason: GuideDismissReason): void {
    if (item.finished) return;
    item.finished = true;
    if (item.confirmId && isGuideConfirmReason(reason, item.confirmReasons)) {
      markGuideSeen(item.confirmId);
    }
    item.onDone?.(reason);
  }

  private wrapOptions(item: QueuedGuide, getOverlay: () => GuideOverlay, raw: GuideOverlayOptions): GuideOverlayOptions {
    return {
      ...raw,
      onTryDismiss: (reason) => {
        const chained = this.handleTryChain(getOverlay(), item, reason);
        // 不原地接续、进入淡出关闭时立即落库确认状态（finishItem 幂等），不等 190ms 淡出结束：
        // 否则淡出中弹窗立即 dispose / 场景切换清掉 fadeOutTimer 会丢失已确认标记导致下次重弹
        if (!chained) this.finishItem(item, reason);
        return chained;
      },
      onDismiss: (reason) => {
        if (this.current !== getOverlay()) return;
        this.current = null;
        this.currentItem = null;
        this.finishItem(item, reason);
        this.scheduleDrain(240);
      },
    };
  }

  /** 链式接续判定：仅确认/前进类原因接下一个立即可播项；back 键等跳过不记确认并略过同组本次剩余项。 */
  private handleTryChain(overlay: GuideOverlay, item: QueuedGuide, reason: GuideDismissReason): boolean {
    // 穿透点击真实 UI 的引导（chainable=false）：不原地变形接续，本层淡出关闭后由 drain 按队列自然接续。
    // 确认时仅在 clearGroupOnConfirm（如关闭面板终局引导）下清掉同组剩余项（如未读选完要保留关闭引导）；
    // 非确认跳过（如 back）必须略过同组本次剩余项，避免玩家刚跳过一段又立刻弹出下一段。
    if (item.chainable === false) {
      const confirmed = isGuideConfirmReason(reason, item.confirmReasons);
      if (item.chainGroup && (!confirmed || item.clearGroupOnConfirm)) {
        for (let i = this.queue.length - 1; i >= 0; i--) {
          const q = this.queue[i];
          if (q.chainGroup !== item.chainGroup) continue;
          q.onDrop?.();
          this.queue.splice(i, 1);
        }
      }
      return false;
    }
    if (isGuideConfirmReason(reason, item.confirmReasons)) {
      const next = this.takeNextReady();
      if (!next) return false;
      this.finishItem(item, reason);
      this.currentItem = next;
      overlay.updateOptions(this.wrapOptions(next, () => overlay, next.buildOptions()));
      return true;
    }
    // 非确认跳过（如 back 键 skipKeys）：同 chainGroup 的后续本次一并略过，但不写确认记录，下次触发还会出现
    if (item.chainGroup) {
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const q = this.queue[i];
        if (q.chainGroup !== item.chainGroup) continue;
        q.onDrop?.();
        this.queue.splice(i, 1);
      }
    }
    return false;
  }

  private enqueue(item: QueuedGuide): void {
    // 正在展示的同一引导不重复入队（释放本次已获取的资源如 toast pin）
    if (this.currentItem?.key === item.key) {
      item.onDrop?.();
      return;
    }
    const idx = this.queue.findIndex((q) => q.key === item.key);
    if (idx >= 0) {
      this.queue[idx].onDrop?.();
      this.queue.splice(idx, 1);
    }
    this.queue.push(item);
    this.scheduleDrain(380);
  }

  private scheduleDrain(delayMs = 320): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.drain();
    }, delayMs);
  }

  private drain(): void {
    if (this.current) return;
    const item = this.takeNextReady();
    if (!item) return;
    let overlay: GuideOverlay;
    overlay = new GuideOverlay(this.wrapOptions(item, () => overlay, item.buildOptions()));
    this.current = overlay;
    this.currentItem = item;
  }
}

/** 全局共享单例：跨场景只保留一层引导叠层。 */
export const guide = new GuideManager();
