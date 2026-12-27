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
  "acquire-flow",
  "level-goal",
  "collectible-btn-lamp",
  "menu-overview",
  "saves-overview",
  "settings-overview",
  "level-overview",
  "stamp-drop",
  "hud-reopen",
] as const;
export type GuideId = (typeof GUIDE_IDS)[number];

const STORAGE_KEY = "parallel:guides-seen";
const STAMP_GUIDE_TRIGGERED_KEY = "parallel:stamp-list-guide-triggered";
let stampGuideTriggeredFallback = false;
let memoryFallback = new Set<string>();

/** 盖章说明引导是否已出现过：读卡页与藏品册共用，全局只出现一次（旧版独立 reader-stamp 记录兼容视为已出现）。 */
function isStampGuideTriggered(): boolean {
  if (stampGuideTriggeredFallback) return true;
  const seen = loadSeenGuides();
  if (seen.has("stamp-drop") || seen.has("reader-stamp")) return true;
  try {
    return localStorage.getItem(STAMP_GUIDE_TRIGGERED_KEY) === "1";
  } catch {
    return false;
  }
}

function markStampGuideTriggered(): void {
  stampGuideTriggeredFallback = true;
  try {
    localStorage.setItem(STAMP_GUIDE_TRIGGERED_KEY, "1");
  } catch {
    /* 无存储权限时用内存兜底 */
  }
}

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
  stampGuideTriggeredFallback = false;
  try {
    localStorage.removeItem(STAMP_GUIDE_TRIGGERED_KEY);
  } catch {
    /* 忽略存储异常 */
  }
  activeGuideManager?.resetRuntime();
}

let activeGuideManager: GuideManager | null = null;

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
  /** 真正弹出到屏幕（或原地链入）展示时调用（如记录某类引导已触发过） */
  onShow?: () => void;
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
    ["这是一册慢慢攒起来的收藏。去过的地方、撞见的巧思，都收在这里面。"],
    ["左边这一列排着收进来的卡片，之后在册子里点哪张就能看哪张。"],
  ] as readonly (readonly GuideToken[])[],
  collectibleTourFootnote: (step: number, total: number): readonly GuideToken[] => [
    "点高亮处或按",
    k("confirm"),
    `继续（${step}/${total}）· 按`,
    k("back"),
    "跳过",
  ],
  newGameMenu: {
    text: ["从这里出发。点击「新游戏」建立第一份进度，按下一个方向，让两道微光同行。"] as readonly GuideToken[],
    footnote: ["点「新游戏」或按", k("confirm"), "直接进去 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  newGameSave: {
    text: ["选一个槽位安放这份新旅程。三个槽位的进度与收藏互不干扰，每一步都会自动保存。"] as readonly GuideToken[],
    footnote: ["点高亮槽位或按", k("confirm"), "建档 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  collectibleClose: {
    text: ["想合上册子时点右上角的叉。现在先点一下，把这段小提示收起来就好。"] as readonly GuideToken[],
    footnote: ["点击或按", k("confirm"), "/", k("back"), "只收起这段提示"] as readonly GuideToken[],
  },
  unreadCollectible: {
    text: ["带小白点的是还没读完的卡，慢慢读完它，白点就熄了。"] as readonly GuideToken[],
    footnote: ["点高亮卡或按", k("confirm"), "选中它 · 按", k("back"), "跳过"] as readonly GuideToken[],
  },
  collectibleToast: {
    text: ["解锁新收藏或盖下印章时，上方会浮出一条轻提示，片刻后自动隐去。随时可以在选关页点「收藏品」细看。"] as readonly GuideToken[],
    footnote: ["提示已为你暂留片刻 · 点击或按", k("confirm"), "继续 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  },
  nextChapterSelect: (chapterTitle: string): readonly GuideToken[] => [
    `新章节「${chapterTitle}」已经开启。选关页仍停在上一章，点击左侧亮起的章节格即可切过去。`,
  ],
  nextChapterFootnote: ["点击高亮的新章节或按", k("confirm"), "切换 · 按", k("back"), "暂时跳过"] as readonly GuideToken[],
  chapter2Challenge: {
    text: [
      "本章的挑战关 ★ 已经全部开启。它们不阻塞主线，也不用现在就去打。想试试可以稍后点进任意挑战关，现在点击或按确认键就能继续逛选关。",
    ] as readonly GuideToken[],
    footnote: [
      "点击任意处或按",
      k("confirm"),
      "知道了 · 按",
      k("back"),
      "暂时跳过（不会进入挑战关）",
    ] as readonly GuideToken[],
  },
  levelSelect: {
    text: ["每一章要走到哪里，都先在这座岛上挑。亮起来的格子是现在能去的地方，左边那列用来换章节看看。"] as readonly GuideToken[],
    footnote: ["点一下或按", k("confirm"), "继续 · 按", k("back"), "跳过"] as readonly GuideToken[],
  },
  levelSelectStart: {
    text: ["先从这里出发：点一下「1-1」，走进第一间屋子。"] as readonly GuideToken[],
    footnote: ["点击高亮的 1-1 或按", k("confirm"), "继续 · 按", k("back"), "跳过"] as readonly GuideToken[],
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
  acquireOverview: {
    text: ["新收进来的重要记录会先在这里一页页打开，带你慢慢看完。"] as readonly GuideToken[],
    footnote: ["点一下或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  acquireStage: {
    text: ["上面这小方窗会动：这一页记下的事，在里面重新演一遍。"] as readonly GuideToken[],
    footnote: ["点高亮处或按", k("confirm"), "接着往下看"] as readonly GuideToken[],
  },
  acquireText: {
    text: ["这里写着旅途里的故事，还有几行把玩法说透的注解。"] as readonly GuideToken[],
    footnote: ["文字长了可用滚轮翻看 · 点一下或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  acquireNav: {
    text: ["右上角用来前后翻页。没读完时按钮写着「扫描中」，读完了就能点「下一个」。"] as readonly GuideToken[],
    footnote: ["先不用急着点它 · 点高亮处或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  acquireRead: {
    text: ["现在把这一页读了吧：上面演一遍，这里也读到底。"] as readonly GuideToken[],
    footnote: ["读完后点一下或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  acquireNext: {
    text: ["读完了！「扫描中」已经变成「下一个」。"] as readonly GuideToken[],
    footnote: ["点它或按", k("confirm"), "直接跳到下一页"] as readonly GuideToken[],
  },
  stampDrop: {
    text: ["印章落下来了，这张卡正式盖印。以后翻到这一页，都能看到它。"] as readonly GuideToken[],
    footnote: ["点一下或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  collectibleButtonLamp: {
    text: ["这里的白点亮着，说明收藏里有没读完的卡。点它去看看。"] as readonly GuideToken[],
    footnote: ["点高亮按钮或按", k("confirm"), "打开收藏页 · 按", k("back"), "跳过"] as readonly GuideToken[],
  },
  menuOverview: {
    text: ["这里是整段旅程的起点。想接着上次的脚印往前走，就点「继续」；想从头来，就去开一份新游戏。"] as readonly GuideToken[],
    footnote: ["点一下任意处或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  savesOverview: {
    text: ["三段旅程各住一个格子，谁也不打扰谁。想接着哪一段，就点亮哪一个。"] as readonly GuideToken[],
    footnote: ["点一下这里或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  settingsOverview: [
    {
      text: ["这里调的是声音、画面和按键的习惯。想换哪一类，点左边那排标签。"],
      footnote: ["点一下或按", k("confirm"), "继续看看这里的控件"],
    },
    {
      text: ["这里的滑条是一排小踏板加一只箱子：点想要的那一格，角色会把箱子推过去。"],
      footnote: ["滑条聚焦时左右键也能一格一格推 · 点一下或按", k("confirm"), "继续"],
    },
    {
      text: ["开关是一只小铡刀，角色挤它一下就会翻转，不是随手打勾的小方框。"],
      footnote: ["侧栏和按钮也是交给小角色走过去按的 · 点一下或按", k("confirm"), "继续"],
    },
    {
      text: ["改键位时先点那一行，等它说「按键…」后按下新键；不想改了就再点它一下。"],
      footnote: ["这些改动会自己记住 · 点一下或按", k("confirm"), "完成介绍"],
    },
  ] as readonly { text: readonly GuideToken[]; footnote: readonly GuideToken[] }[],
  levelGoal: {
    text: ["这里是关卡目标。以后有新要素加进来时，先看这里确认条件。"] as readonly GuideToken[],
    footnote: ["点击或按", k("confirm"), "直接关闭目标页"] as readonly GuideToken[],
  },
  hudReopen: {
    text: ["忘了目标也没关系：点上方关卡名和条件这一带，随时能重新打开。"] as readonly GuideToken[],
    footnote: ["点高亮处直接打开目标页，或按", k("confirm"), "代点"] as readonly GuideToken[],
  },
  levelOverview: {
    text: ["这就是关卡里的画面了。接下来靠你指挥角色走动，把目标一个一个达成。"] as readonly GuideToken[],
    footnote: ["点一下或按", k("confirm"), "继续"] as readonly GuideToken[],
  },
  levelClear: {
    text: ["漂亮，这一步走成了。同章主线会直接续往下一关，跨章或终关会回到选关页；想补挑战 ★ 或回看收藏，随时可以折返。"] as readonly GuideToken[],
    footnote: ["点击或按", k("confirm"), "/", k("back"), "收起提示，再按一次继续"] as readonly GuideToken[],
  },
} as const;

/** 库列表窗只介绍列表窗专属元素（左侧列表）；动画/文案/印章等共通元素由阅读窗引导介绍过，这里不重复 */
const COLLECTIBLE_TOUR_STEPS: { selector: string; tokens: readonly GuideToken[] }[] = [
  { selector: ".collectible-panel", tokens: GUIDE_COPY.collectibleTour[0] },
  { selector: ".collectible-list", tokens: GUIDE_COPY.collectibleTour[1] },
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

function findCollectibleButtonWithLamp(): HTMLButtonElement | null {
  if (typeof document === "undefined") return null;
  const btn = findByDataBtnId("open-collectible");
  if (!btn || !isShownInDom(btn)) return null;
  return btn.querySelector(".collectible-btn-lamp.on") !== null ? btn : null;
}

function hudInfoUnionRect(): Box | null {
  if (typeof document === "undefined") return null;
  const els = [...document.querySelectorAll<HTMLElement>(".level-hud .level-name, .level-hud .level-conds")].filter(isShownInDom);
  if (els.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    minX = Math.min(minX, r.left); minY = Math.min(minY, r.top);
    maxX = Math.max(maxX, r.right); maxY = Math.max(maxY, r.bottom);
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function findHudNameEl(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector<HTMLElement>(".level-hud .level-name") ?? document.querySelector<HTMLElement>(".level-hud .level-conds");
  return el && isShownInDom(el) ? el : null;
}

function findLevelGoalPanel(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector<HTMLElement>(".level-intro.visible .level-intro-panel");
  return el && el.isConnected ? el : null;
}

function findAcquireNextBtn(): HTMLButtonElement | null {
  if (typeof document === "undefined") return null;
  const btn = document.querySelector<HTMLButtonElement>(".acquisition-modal:not(.closing) .acquire-next-btn");
  return btn && btn.isConnected ? btn : null;
}

function findOpenStampBox(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const boxes = [...document.querySelectorAll<HTMLElement>(".collectible-modal:not(.closing) .collectible-stamp-box")];
  return boxes.find((el) => isShownInDom(el)) ?? null;
}

function findAcquireSelector(selector: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector<HTMLElement>(`.acquisition-modal:not(.closing) ${selector}`);
  return el && el.isConnected ? el : null;
}

function findAcquireTextBox(): HTMLElement | null {
  return findAcquireSelector(".collectible-text-box");
}

function toastUnionRect(): Box | null {
  // 只把已亮起且未在淡出（.show 且无 .hide）的 toast 算入镂空范围，避免镂空框住透明残影或停在旧位置
  const els = [...document.querySelectorAll<HTMLElement>(".collectible-toast")].filter(
    (el) => isShownInDom(el) && el.classList.contains("show") && !el.classList.contains("hide"),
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
  private holdCount = 0;
  private holdAllowGroup: string | null = null;
  private holdAllowGroups: readonly string[] | null = null;
  private keyDecisions?: WeakMap<KeyboardEvent, boolean>;

  constructor() {
    activeGuideManager = this;
    // 常驻键盘路由（捕获阶段、先于场景与弹窗注册）+「引导弹出间隙」输入护盾：
    // 物理键与虚拟按键派发的合成键统一在这里裁决一次（吞键 / passThrough 放行 / 间隙拦截），
    // scene.ts 的全局按键入口也会调 handleSceneKeydown，借 WeakMap 保证同一事件绝不重复裁决。
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("keydown", this.onWindowKeyRoute, true);
      for (const type of ["pointerdown", "mousedown", "mouseup", "click", "dblclick", "contextmenu"]) {
        window.addEventListener(type, this.onPendingPointer, true);
      }
    }
  }

  private shouldBlockPendingInput(): boolean {
    if (this.current && !this.current.isFading()) return false; // 叠层本身正接管输入
    const m = this.holdMatcher();
    if (m === null) return false;
    for (const it of this.queue) {
      if (m && !m(it)) continue;
      if (it.confirmId && hasSeenGuide(it.confirmId)) continue;
      try {
        if (it.canShow()) return true;
      } catch {
        /* canShow 读取 DOM 异常时忽略该项 */
      }
    }
    return false;
  }

  /** 供 SceneManager 全局 keydown 入口调用：返回 true 表示引导已消费该键，场景不要再处理。 */
  handleSceneKeydown(event: KeyboardEvent): boolean {
    return this.routeKeyEvent(event);
  }

  private onWindowKeyRoute = (event: KeyboardEvent): void => {
    this.routeKeyEvent(event);
  };

  private routeKeyEvent(event: KeyboardEvent): boolean {
    if (typeof document !== "undefined" && document.body?.dataset.lifeboatActive === "1") return false; // 救生面板独占键盘
    if (event.metaKey || event.ctrlKey) return false; // 放行浏览器/系统快捷键
    if (!this.keyDecisions) this.keyDecisions = new WeakMap();
    const prev = this.keyDecisions.get(event);
    if (prev !== undefined) {
      if (prev) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return prev;
    }
    let decision = false;
    if (this.current && !this.current.isFading()) {
      decision = this.current.handleKey(event);
    } else if (this.shouldBlockPendingInput()) {
      decision = true;
    }
    this.keyDecisions.set(event, decision);
    if (decision) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    return decision;
  }

  private onPendingPointer = (event: Event): void => {
    if (typeof document !== "undefined" && document.body?.dataset.lifeboatActive === "1") return;
    if (typeof Element !== "undefined" && event.target instanceof Element && event.target.closest(".vpad")) return;
    // 叠层刚在 pointerdown 收起进入淡出时，放行该手势的 mousedown/mouseup/click 尾段，避免吃掉刚触发的穿透点击
    if (event.type !== "pointerdown" && this.current !== null) return;
    if (!this.shouldBlockPendingInput()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  /** 清空内存中尚未播的队列与当前叠层（开发「清空教程」同步调用；不动弹窗挂起计数）。 */
  resetRuntime(): void {
    this.disposeCurrentSilently();
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const item of this.queue) item.onDrop?.();
    this.queue.length = 0;
  }

  /** 挂起新引导弹出（引用计数）：allowGroup 指定的 chainGroup（单个或多个）放行，其余排队暂存。 */
  holdGuides(allowGroup: string | readonly string[] | null = null): void {
    this.holdCount = (this.holdCount ?? 0) + 1;
    const list =
      allowGroup === null ? null : typeof allowGroup === "string" ? [allowGroup] : [...allowGroup];
    this.holdAllowGroups = list;
    this.holdAllowGroup = list && list.length > 0 ? list[0] : null;
    // 若当前正展示非放行组的引导：放回队列首部稍后继续，不记确认、不丢队列项
    if (this.current && this.currentItem && !this.isChainGroupHeld(this.currentItem.chainGroup)) {
      const item = this.currentItem;
      const cur = this.current;
      this.current = null;
      this.currentItem = null;
      this.queue.unshift(item);
      cur.dispose();
    }
  }

  /** 解除一次挂起，归零后清空放行组并重新调度队列。 */
  releaseGuides(): void {
    this.holdCount = Math.max(0, (this.holdCount ?? 0) - 1);
    if (this.holdCount === 0) {
      this.holdAllowGroup = null;
      this.holdAllowGroups = null;
      this.scheduleDrain(160);
    }
  }

  private allowedChainGroups(): readonly string[] | null {
    if (this.holdAllowGroups !== undefined && this.holdAllowGroups !== null) return this.holdAllowGroups;
    return this.holdAllowGroup ? [this.holdAllowGroup] : null;
  }

  private isChainGroupHeld(chainGroup: string | undefined): boolean {
    if ((this.holdCount ?? 0) === 0) return true;
    const list = this.allowedChainGroups();
    if (!list) return false;
    return chainGroup !== undefined && list.includes(chainGroup);
  }

  /** 主菜单整体介绍（新界面先整体后局部：排在「新游戏」局部引导之前，原地链式接续） */
  notifyMenuOverview(canShow: () => boolean): void {
    if (hasSeenGuide("menu-overview")) return;
    this.enqueue({
      key: "menu-overview",
      id: "menu-overview",
      confirmId: "menu-overview",
      chainGroup: "menu-overview",
      chainable: true,
      canShow: () => canShow() && !hasSeenGuide("menu-overview"),
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: { kind: "none" },
          text: renderGuideTokens(GUIDE_COPY.menuOverview.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.menuOverview.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "center",
        };
      },
    });
  }

  /** 存档槽页整体介绍（可与随后的选槽引导原地链式接续） */
  notifySavesOverview(canShow: () => boolean): void {
    if (hasSeenGuide("saves-overview")) return;
    this.enqueue({
      key: "saves-overview",
      id: "saves-overview",
      confirmId: "saves-overview",
      chainGroup: "saves-overview",
      chainable: true,
      canShow: () => canShow() && !hasSeenGuide("saves-overview"),
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: { kind: "none" },
          text: renderGuideTokens(GUIDE_COPY.savesOverview.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.savesOverview.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "center",
        };
      },
    });
  }

  /** 设置页整体介绍 + 特别介绍非典型控件（踏板箱滑条 / 铡刀开关 / 键位捕获），四段原地链式接续 */
  notifySettingsOverview(canShow: () => boolean): void {
    if (hasSeenGuide("settings-overview")) return;
    GUIDE_COPY.settingsOverview.forEach((copy, i, arr) => {
      this.enqueue({
        key: `settings-overview-${i}`,
        id: "settings-overview",
        chainGroup: "settings-overview",
        chainable: true,
        confirmId: i === arr.length - 1 ? "settings-overview" : undefined,
        canShow: () => canShow() && !hasSeenGuide("settings-overview"),
        buildOptions: () => {
          const km = loadSettings().keymap;
          return {
            shape: { kind: "none" },
            text: renderGuideTokens(copy.text, km),
            footnote: renderGuideTokens(copy.footnote, km),
            holeClick: { block: true, dismiss: true },
            maskClick: { block: true, dismiss: true },
            advanceKeys: confirmKeys(km),
            skipKeys: backKeys(km),
            dismissOnAnyKey: false,
            placement: "center",
          };
        },
      });
    });
  }

  /** 1. 引导创建新游戏存档（主菜单新游戏按钮 → 存档页空槽位；点击槽位建档才算确认一次） */
  notifyMenuArrive(canShow: () => boolean, hasAnySave: boolean): void {
    if (!hasAnySave) this.awaitingNewGameSlot = false;
    if (hasAnySave || hasSeenGuide("new-game-save")) return;
    this.enqueue({
      key: "new-game-menu",
      id: "new-game-save",
      chainable: false,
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
          advanceKeys: confirmKeys(km),
          advanceTarget: () => (canShow() ? findByDataBtnId("menu:new") : null),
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
    const findSlotTarget = (): HTMLButtonElement | null => {
      const slots = [...document.querySelectorAll<HTMLButtonElement>('[data-btn-id^="slot:"]')].filter(
        (el) => isShownInDom(el) && !el.disabled,
      );
      return (
        slots.find((b) => b.textContent.includes("空存档")) ?? findByDataBtnId("slot:0") ?? slots[0] ?? null
      );
    };
    this.enqueue({
      key: "new-game-slot",
      id: "new-game-save",
      confirmId: "new-game-save",
      chainable: false,
      canShow: () => canShow() && isPickingNewGame() && !hasSeenGuide("new-game-save"),
      buildOptions: () => {
        this.awaitingNewGameSlot = false;
        const km = loadSettings().keymap;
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
          advanceKeys: confirmKeys(km),
          advanceTarget: () => (canShow() && isPickingNewGame() ? findSlotTarget() : null),
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "auto",
        };
      },
    });
  }

  /** 2. 收藏品引导链：列表窗导览 + 未读引导 + 关闭流程引导，同组链原地接续不反复淡入淡出 */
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
          chainable: true,
          // 四段导览全部点完最后一段才算确认 collectible-panel；中途按 back 跳过不记确认
          confirmId: i === COLLECTIBLE_TOUR_STEPS.length - 1 ? "collectible-panel" : undefined,
          chainGroup: "collectible-modal",
          canShow: () => canShow() && !hasSeenGuide("collectible-panel") && findInModal(step.selector) !== null,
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
    const closeKeys = [...new Set(confirmKeys(km).concat(backKeys(km)))];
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
      // 破坏性引导：点击与按键都不穿透，只关闭引导本身（不会顺手把收藏页关掉）
      holeClick: { block: true, dismiss: true },
      maskClick: { block: true, dismiss: false },
      advanceKeys: closeKeys,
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
          advanceKeys: confirmKeys(km),
          advanceTarget: () => (canShow() ? findUnreadRow() : null),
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

  /** 收藏 toast 引导：引导排队/显示期间钉住 toast，原实例接续其他引导时 onDispose 自动释放 pin；force 用于整批收集关窗场景放行。 */
  notifyCollectibleToast(acquirePin: () => () => void, force = false): void {
    if (hasSeenGuide("collectible-toast")) return;
    // 一般收藏品弹窗内落印/解锁的 toast 不触发 toast 引导；force（如阅读页点「收集」整批入库）放行
    if (!force && document.querySelector(".collectible-modal")) return;
    // 同批后续错峰 toast：已有引导在播或在队时直接复用其 pin（pins>0 已钉住新 toast），不重复入队挪位导致被后续入队引导插队
    if (this.currentItem?.key === "collectible-toast" || this.queue.some((q) => q.key === "collectible-toast")) {
      return;
    }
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
        !hasSeenGuide("collectible-toast") &&
        (force
          ? !document.querySelector(".collectible-modal:not(.closing)")
          : !document.querySelector(".collectible-modal")) &&
        toastUnionRect() !== null,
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
    }, true); // 置顶入队：优先于关窗后入队的选关页整体介绍，随后可原地链入选关引导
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
          advanceKeys: confirmKeys(km),
          advanceTarget: () => {
            if (!canShow()) return null;
            const b = findByDataBtnId(`chapter:${chapterId}`);
            return b && !b.disabled ? b : null;
          },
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
          // back（key）仅跳过本次不记确认；点击任意处或按 confirm 关闭才算确认
          confirmReasons: ["target", "mask", "advance"],
          dismissOnAnyKey: false,
          placement: "bottom",
        };
      },
    });
  }

  /** 3. 引导选关：先整体介绍选关页，再原地链到 1-1 按钮引导玩家点击进入（点击镂空穿透触发真实按钮）。 */
  notifyLevelSelectReady(canShow: () => boolean): void {
    if (hasSeenGuide("level-select")) return;
    const find11 = (): HTMLButtonElement | null => {
      const btn = findByDataBtnId("main:0");
      return btn && !btn.disabled ? btn : null;
    };
    this.enqueue({
      key: "level-select",
      id: "level-select",
      chainGroup: "level-select",
      chainable: true,
      canShow: () => canShow() && !hasSeenGuide("level-select"),
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: { kind: "none" },
          text: renderGuideTokens(GUIDE_COPY.levelSelect.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.levelSelect.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "center",
        };
      },
    });
    this.enqueue({
      key: "level-select-11",
      id: "level-select",
      chainGroup: "level-select",
      chainable: false,
      confirmId: "level-select",
      canShow: () => canShow() && !hasSeenGuide("level-select") && find11() !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const btn = find11();
        return {
          shape: btn ? { kind: "rect", rect: rectOf(btn), padding: 8 } : { kind: "none" },
          getShape: () => {
            const b = find11();
            return b && isShownInDom(b) ? { kind: "rect", rect: rectOf(b), padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.levelSelectStart.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.levelSelectStart.footnote, km),
          // 点镂空穿透点击 1-1 按钮并确认引导；点遮罩只轻脉冲提示不关闭，Esc 可跳过
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          advanceKeys: confirmKeys(km),
          advanceTarget: () => (canShow() ? find11() : null),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "auto",
        };
      },
    });
  }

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
          dismissOnPassThrough: false,
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "auto",
        };
      },
    });
    // 预排撤销/重置：移动确认后原地接续（首淡入、尾淡出），玩家做出真实移动后历史栈非空，撤销有实际意义
    this.enqueueUndoResetChain(canShow, targetRect);
  }

  /** 玩家完成一次真实移动后触发：若正停在 move 教学步则按 pass 确认并原地链入下一步；
   *  否则补排尚未确认的撤销/重置教学（只被确认一次；已确认则不重复）。 */
  notifyMoveActions(canShow: () => boolean, targetRect: () => Box | null): void {
    if (this.currentItem?.key === "move" && this.current && !this.current.isFading()) {
      this.current.dismiss("pass");
      return;
    }
    if (hasSeenGuide("undo") && hasSeenGuide("reset")) return;
    this.enqueueUndoResetChain(canShow, targetRect);
  }

  /** 撤销/重置在关卡内真正生效后回调：仅在对应教学步展示中时确认推进（空栈撤销/未执行不提前确认）。 */
  notifyMoveActionDone(kind: "undo" | "reset"): void {
    if (this.currentItem?.key !== kind || !this.current || this.current.isFading()) return;
    this.current.dismiss("pass");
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
            dismissOnPassThrough: false,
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

  /** 选关页「收藏品」按钮冒未读白灯时的引导：点按钮穿透打开收藏页并确认一次；其他按键只收起不确认。 */
  notifyCollectibleButtonLamp(canShow: () => boolean): void {
    if (hasSeenGuide("collectible-btn-lamp")) return;
    this.enqueue({
      key: "collectible-btn-lamp",
      id: "collectible-btn-lamp",
      confirmId: "collectible-btn-lamp",
      chainGroup: "collectible-btn-lamp",
      chainable: false,
      canShow: () => canShow() && !hasSeenGuide("collectible-btn-lamp") && findCollectibleButtonWithLamp() !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const btn = findCollectibleButtonWithLamp();
        return {
          shape: btn && isShownInDom(btn) ? { kind: "rect", rect: rectOf(btn), padding: 8 } : { kind: "none" },
          getShape: () => {
            const b = findCollectibleButtonWithLamp();
            return b && isShownInDom(b) ? { kind: "rect", rect: rectOf(b), padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.collectibleButtonLamp.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.collectibleButtonLamp.footnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          advanceKeys: confirmKeys(km),
          advanceTarget: () => (canShow() ? findCollectibleButtonWithLamp() : null),
          dismissOnAnyKey: false,
          skipKeys: backKeys(km),
          placement: "auto",
        };
      },
    });
  }

  /** 进关后的关卡画面整体介绍：排在 move 链首（同 chainGroup "move-actions"），确认后原地接续移动/撤销/重置教学。 */
  notifyLevelOverviewGuide(canShow: () => boolean): void {
    if (hasSeenGuide("level-overview")) return;
    this.enqueue({
      key: "level-overview",
      id: "level-overview",
      confirmId: "level-overview",
      chainGroup: "move-actions",
      chainable: true,
      canShow: () => canShow() && !hasSeenGuide("level-overview"),
      buildOptions: () => {
        const km = loadSettings().keymap;
        return {
          shape: { kind: "none" },
          text: renderGuideTokens(GUIDE_COPY.levelOverview.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.levelOverview.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "center",
        };
      },
    });
  }

  /** 关卡目标弹窗引导：短文案强调新要素先看这里；点击或按确认键确认引导的同时直接关闭目标弹窗，其余键吞掉不误关。 */
  notifyLevelGoalGuide(canShow: () => boolean, onCloseGoal?: () => void): void {
    if (hasSeenGuide("level-goal")) return;
    this.enqueue({
      key: "level-goal-guide",
      id: "level-goal",
      confirmId: "level-goal",
      chainGroup: "level-goal",
      chainable: false,
      confirmReasons: ["target", "mask", "advance"],
      // 只在确认关闭时连带关掉目标页；统一放在 onDone（finishItem 内先于弹窗清理执行），
      // 避免点击路径 onClick 先关弹窗触发静默 dispose 导致漏记确认
      onDone: (reason) => {
        if (isGuideConfirmReason(reason, ["target", "mask", "advance"])) onCloseGoal?.();
      },
      canShow: () => canShow() && !hasSeenGuide("level-goal") && findLevelGoalPanel() !== null,
      buildOptions: () => {
        const el = findLevelGoalPanel();
        const km = loadSettings().keymap;
        return {
          shape: el ? { kind: "rect", rect: rectOf(el), padding: 8 } : { kind: "none" },
          getShape: () => {
            const cur = findLevelGoalPanel();
            return cur ? { kind: "rect", rect: rectOf(cur), padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.levelGoal.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.levelGoal.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "bottom",
        };
      },
    });
  }

  /** 首次关闭通关提示后的「点击 HUD 重新打开目标页」引导：点镂空穿透点击 HUD（或按确认键代点）直接重新弹出目标页。 */
  notifyHudReopenGuide(canShow: () => boolean): void {
    if (hasSeenGuide("hud-reopen")) return;
    this.enqueue({
      key: "hud-reopen",
      id: "hud-reopen",
      confirmId: "hud-reopen",
      chainGroup: "hud-reopen",
      chainable: false,
      canShow: () => canShow() && !hasSeenGuide("hud-reopen") && hudInfoUnionRect() !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const r = hudInfoUnionRect();
        return {
          shape: r ? { kind: "rect", rect: r, padding: 8 } : { kind: "none" },
          getShape: () => {
            const cur = hudInfoUnionRect();
            return cur ? { kind: "rect", rect: cur, padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.hudReopen.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.hudReopen.footnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          advanceKeys: confirmKeys(km),
          advanceTarget: () => (canShow() ? findHudNameEl() : null),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "bottom",
        };
      },
    });
  }

  /** 目标弹窗提前关闭时静默收掉本组未播/正在播的引导（不记确认）。 */
  notifyLevelGoalClosed(): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i].chainGroup !== "level-goal") continue;
      this.queue[i].onDrop?.();
      this.queue.splice(i, 1);
    }
    if (this.currentItem?.chainGroup === "level-goal") {
      this.disposeCurrentSilently();
    }
    this.scheduleDrain(180);
  }

  /** 「获得新收藏品」阅读页引导：整体介绍→元素介绍（动画/文案/翻页区）→带读（期间卡锁为未读/扫描中，
   *  带读步结束才记已读并让按钮变「下一个」）→点「下一个」直接翻页并确认一次；与弹窗同生命周期。 */
  notifyAcquireFlow(canShow: () => boolean, onReadStepDone?: () => void): void {
    if (hasSeenGuide("acquire-flow")) return;
    const chainGroup = "acquire-flow";
    const steps: {
      key: string;
      copy: { text: readonly GuideToken[]; footnote: readonly GuideToken[] };
      findEl: () => HTMLElement | null;
      overview?: boolean;
    }[] = [
      { key: "acquire-flow-overview", copy: GUIDE_COPY.acquireOverview, findEl: () => findAcquireSelector(".collectible-panel"), overview: true },
      { key: "acquire-flow-stage", copy: GUIDE_COPY.acquireStage, findEl: () => findAcquireSelector(".collectible-stage") },
      { key: "acquire-flow-text", copy: GUIDE_COPY.acquireText, findEl: findAcquireTextBox },
      { key: "acquire-flow-nav", copy: GUIDE_COPY.acquireNav, findEl: findAcquireNextBtn },
    ];
    steps.forEach((step) => {
      this.enqueue({
        key: step.key,
        id: "acquire-flow",
        chainGroup,
        chainable: true,
        canShow: () => canShow() && !hasSeenGuide("acquire-flow") && step.findEl() !== null,
        buildOptions: () => {
          const km = loadSettings().keymap;
          const el = step.findEl();
          return {
            shape: step.overview || !el ? { kind: "none" } : { kind: "rect", rect: rectOf(el), padding: 6 },
            getShape: step.overview
              ? undefined
              : () => {
                  const cur = step.findEl();
                  return cur ? { kind: "rect", rect: rectOf(cur), padding: 6 } : { kind: "none" };
                },
            text: renderGuideTokens(step.copy.text, km),
            footnote: renderGuideTokens(step.copy.footnote, km),
            holeClick: { block: true, dismiss: true },
            maskClick: { block: true, dismiss: true },
            advanceKeys: confirmKeys(km),
            skipKeys: backKeys(km),
            dismissOnAnyKey: false,
            placement: step.overview ? "center" : "bottom",
          };
        },
      });
    });

    // 阅读关键内容步：文案区高亮提示玩家读这一页；此步结束时回调 onReadStepDone 才把卡标为已读并解锁「下一个」
    this.enqueue({
      key: "acquire-flow-read",
      id: "acquire-flow",
      chainGroup,
      chainable: true,
      onDone: () => onReadStepDone?.(),
      onDrop: () => onReadStepDone?.(),
      canShow: () => canShow() && !hasSeenGuide("acquire-flow") && findAcquireTextBox() !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const el = findAcquireTextBox();
        return {
          shape: el ? { kind: "rect", rect: rectOf(el), padding: 6 } : { kind: "none" },
          getShape: () => {
            const cur = findAcquireTextBox();
            return cur ? { kind: "rect", rect: rectOf(cur), padding: 6 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.acquireRead.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.acquireRead.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "bottom",
        };
      },
    });

    // 翻页引导步：指向刚由「扫描中」变为「下一个」且可点的按钮；点镂空穿透点击真实按钮（或按确认键代点）直接跳下一页并确认一次
    const findEnabledNextBtn = (): HTMLButtonElement | null => {
      const b = findAcquireNextBtn();
      return b && !b.disabled ? b : null;
    };
    this.enqueue({
      key: "acquire-flow-next",
      id: "acquire-flow",
      chainGroup,
      chainable: false,
      confirmId: "acquire-flow",
      canShow: () => canShow() && !hasSeenGuide("acquire-flow") && findEnabledNextBtn() !== null,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const el = findEnabledNextBtn();
        return {
          shape: el ? { kind: "rect", rect: rectOf(el), padding: 8 } : { kind: "none" },
          getShape: () => {
            const cur = findAcquireNextBtn();
            return cur ? { kind: "rect", rect: rectOf(cur), padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.acquireNext.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.acquireNext.footnote, km),
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          advanceKeys: confirmKeys(km),
          advanceTarget: findEnabledNextBtn,
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "bottom",
        };
      },
    });
  }

  /** 盖章落印砸下那一刻弹出的盖章说明引导：读卡页与藏品册共用同一引导 ID（stamp-drop）与「已展示」标记，
   *  全局总共只出现一次（任何一处展示过或确认过后，另一处都不再触发）；
   *  各自保留原 chainGroup 以兼容读卡链挂起放行与关闭弹窗时的清理。 */
  notifyStampDrop(canShow: () => boolean, source: "library" | "reader" = "library"): void {
    if (isStampGuideTriggered()) return;
    const isReader = source === "reader";
    const findBox = (): HTMLElement | null =>
      isReader ? findAcquireSelector(".collectible-stamp-box") : findOpenStampBox();
    this.enqueue({
      key: "stamp-drop-guide",
      id: "stamp-drop",
      confirmId: "stamp-drop",
      chainGroup: isReader ? "reader-stamp" : "stamp-drop",
      chainable: false,
      confirmReasons: ["target", "mask", "advance"],
      canShow: () => canShow() && !isStampGuideTriggered() && findBox() !== null,
      onShow: markStampGuideTriggered,
      buildOptions: () => {
        const km = loadSettings().keymap;
        const el = findBox();
        return {
          shape: el ? { kind: "rect", rect: rectOf(el), padding: 8 } : { kind: "none" },
          getShape: () => {
            const cur = findBox();
            return cur ? { kind: "rect", rect: rectOf(cur), padding: 8 } : { kind: "none" };
          },
          text: renderGuideTokens(GUIDE_COPY.stampDrop.text, km),
          footnote: renderGuideTokens(GUIDE_COPY.stampDrop.footnote, km),
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: confirmKeys(km),
          skipKeys: backKeys(km),
          dismissOnAnyKey: false,
          placement: "auto",
        };
      },
    });
  }

  /** 获得新收藏品弹窗关闭时清掉本组未播/正在播的引导（不把静默收起记为确认）。 */
  notifyAcquireFlowClosed(): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const cg = this.queue[i].chainGroup;
      if (cg !== "acquire-flow" && cg !== "reader-stamp") continue;
      this.queue[i].onDrop?.();
      this.queue.splice(i, 1);
    }
    if (this.currentItem?.chainGroup === "acquire-flow" || this.currentItem?.chainGroup === "reader-stamp") {
      this.disposeCurrentSilently();
    }
    this.scheduleDrain(180);
  }

  /** 页面换出/转场离开时收起当前叠层；若正有弹窗挂起引导，保留该放行组自己的引导不被误清。 */
  dismissForSceneChange(): void {
    const held =
      (this.holdCount ?? 0) > 0 ? (this.allowedChainGroups() ?? []).slice() : [];
    if (!(this.currentItem?.chainGroup && held.includes(this.currentItem.chainGroup))) {
      this.disposeCurrentSilently();
    }
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const cg = this.queue[i].chainGroup;
      if (cg && held.includes(cg)) continue;
      this.queue[i].onDrop?.();
      this.queue.splice(i, 1);
    }
    if (held.length > 0) this.scheduleDrain(160);
  }

  isActive(): boolean {
    return this.current !== null && !this.current.isFading();
  }

  /** 引导健康快照：文档中不属于当前叠层实例的 .guide-overlay 视为孤儿残留。 */
  healthSnapshot(): { active: boolean; currentKey: string | null; domOverlayCount: number; orphanOverlayCount: number } {
    if (typeof document === "undefined") return { active: false, currentKey: null, domOverlayCount: 0, orphanOverlayCount: 0 };
    const orphans = this.findOrphanOverlays();
    return {
      active: this.isActive(),
      currentKey: this.currentItem?.key ?? null,
      domOverlayCount: document.querySelectorAll(".guide-overlay").length,
      orphanOverlayCount: orphans.length,
    };
  }

  /** 状态↔DOM 对账：清除孤儿/重复引导叠层节点，修复 current 引用了已脱离文档叠层的悬挂状态。
   *  返回清理的异常项数。 */
  reconcile(): number {
    if (typeof document === "undefined") return 0;
    let fixed = 0;
    if (this.current && !this.current.rootElement.isConnected) {
      this.current = null;
      this.currentItem = null;
      fixed++;
      this.scheduleDrain(160);
    }
    for (const el of this.findOrphanOverlays()) {
      el.remove();
      fixed++;
    }
    return fixed;
  }

  private findOrphanOverlays(): HTMLElement[] {
    const valid = this.current ? this.current.rootElement : null;
    return [...document.querySelectorAll<HTMLElement>(".guide-overlay")].filter((el) => el !== valid);
  }

  /** 引导系统对自动流程（库内自动已读/盖章、阅读页自动滚动等）的挂起判定：正显示引导，或有立即可弹引导在队。 */
  isAutoFlowSuspended(): boolean {
    if (this.current && !this.current.isFading()) return true;
    if (this.queue.length === 0) return false;
    const m = this.holdMatcher();
    if (m === null) return false;
    return this.queue.some((it) => (m ? m(it) : true));
  }

  /** 主动以指定原因关闭当前正在展示的引导（会走 onTryDismiss / 确认判定，供穿透型引导按需收起）。 */
  dismissActive(reason: GuideDismissReason = "target"): void {
    this.current?.dismiss(reason);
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
  private takeNextReady(match?: (item: QueuedGuide) => boolean): QueuedGuide | null {
    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      if (match && !match(item)) continue;
      this.queue.splice(i, 1);
      if (item.confirmId && hasSeenGuide(item.confirmId)) {
        item.onDrop?.();
        i--;
        continue;
      }
      if (!item.canShow()) {
        item.onDrop?.();
        i--;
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
      // 先结算当前项（写确认 + 触发 onDone 解锁下一步前置，如阅读步结束解锁「下一个」），再挑下一项；
      // 若下一项不存在返回 false，wrapOptions 会再次调 finishItem（幂等）不会重复写确认
      this.finishItem(item, reason);
      const m = this.holdMatcher();
      const next = m === null ? null : this.takeNextReady(m);
      if (!next) return false;
      this.currentItem = next;
      overlay.updateOptions(this.wrapOptions(next, () => overlay, next.buildOptions()));
      next.onShow?.();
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

  private enqueue(item: QueuedGuide, toFront = false): void {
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
    if (toFront) this.queue.unshift(item);
    else this.queue.push(item);
    this.scheduleDrain(toFront ? 180 : 380);
  }

  private scheduleDrain(delayMs = 320): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.drain();
    }, delayMs);
  }

  /** 当前挂起状态下允许取出的队列项过滤条件：undefined = 不限制；null = 全部挂起不可取；函数 = 仅放行组可播。 */
  private holdMatcher(): ((item: QueuedGuide) => boolean) | null | undefined {
    const holds = this.holdCount ?? 0;
    if (holds === 0) return undefined;
    const list = this.allowedChainGroups();
    if (!list || list.length === 0) return null;
    return (it) => it.chainGroup !== undefined && list.includes(it.chainGroup);
  }

  private drain(): void {
    if (this.current) return;
    const m = this.holdMatcher();
    if (m === null) return;
    const item = this.takeNextReady(m);
    if (!item) return;
    let overlay: GuideOverlay;
    overlay = new GuideOverlay(this.wrapOptions(item, () => overlay, item.buildOptions()));
    this.current = overlay;
    this.currentItem = item;
    item.onShow?.();
  }
}

/** 全局共享单例：跨场景只保留一层引导叠层。 */
export const guide = new GuideManager();
