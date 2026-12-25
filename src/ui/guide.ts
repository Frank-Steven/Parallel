import { GuideOverlay } from "./guide-overlay";
import type { Box, GuideHoleSpec } from "./guide-overlay";
import { loadSettings } from "./store";

/**
 * 新手引导调度与全局「只显示一次」记录：
 * - 持久化在独立 localStorage 键 `parallel:guides-seen`（跨存档槽全局一次，不是每槽一次）；
 * - 同一时刻只显示一层引导；场景到达时若已有引导在播则排队，播完后复查前置条件再补播；
 * - 不轻易跳过：默认吞掉普通点击/按键但不关闭（点击无效区域时高亮圈轻脉冲提示），只有
 *   目标点击、指定教学按键或刻意按 Esc（skipKeys 吞掉不误触底层）才能离开；
 * - 所有触发都延迟到下一拍执行（SceneManager.onArrive 在 current/transitioning 复位之前调用，
 *   延迟执行 + canShow() 保证只挂在真正活跃可交互的页面/弹窗上）。
 */

export const GUIDE_IDS = [
  "new-game-save",
  "collectible-panel",
  "level-select",
  "move",
  "level-clear",
  "collectible-close",
  "collectible-toast",
  "unread-collectible",
  "next-chapter-select",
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

export function hasSeenGuide(id: GuideId): boolean {
  return loadSeenGuides().has(id);
}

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

/** 供测试或开发调试重新开启全部引导。 */
export function resetAllGuides(): void {
  memoryFallback = new Set();
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* 忽略存储异常 */
  }
}

interface QueuedGuide {
  id: string;
  canShow: () => boolean;
  build: () => GuideOverlay;
  checkSeen: boolean;
  /** 被丢弃未播出时的清理回调（如释放 toast pin） */
  onDrop?: () => void;
}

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

function findUnreadRow(): HTMLElement | null {
  const rows = [...document.querySelectorAll<HTMLElement>(".collectible-modal .collectible-list-item")];
  const row = rows.find(
    (r) => isShownInDom(r) && r.querySelector(".collectible-item-unread")?.classList.contains("on"),
  );
  return row ?? null;
}

/** 收藏品页分区域导览的四个镂空步骤（左侧列表 + 右侧演示/文案/印章） */
const COLLECTIBLE_TOUR_STEPS: { selector: string; text: string }[] = [
  {
    selector: ".collectible-list",
    text: "先看左侧档案列表：只列已解锁的卡。暖金方块是主线、紫方块是特殊事件；白灯是没读过的卡，右侧小方块代表印章是否已盖。点一张卡就会切到它。",
  },
  {
    selector: ".collectible-stage",
    text: "右上是实时机制演示：直接跑与关卡同一套规则与渲染，循环演示这一章的新机制，看一遍就知道这类机关怎么运转。",
  },
  {
    selector: ".collectible-text-box",
    text: "右下是档案正文与玩法注解：衬线字体写世界观记录，等宽深色块直白讲机制规则。文字较长时用鼠标滚轮或 Q / E 上下翻页。",
  },
  {
    selector: ".collectible-stamp-box",
    text: "最右是同行印章：主线卡盖朱红印章，特殊事件卡盖紫罗兰「特别」印章。每章主线全通就会盖下该章的章，没盖时显示暗色「未印」。",
  },
];

export class GuideManager {
  private current: GuideOverlay | null = null;
  private currentId: string | null = null;
  private readonly queue: QueuedGuide[] = [];
  private timer: number | null = null;
  private tourCancel: (() => void) | null = null;
  private awaitingNewGameSlot = false;

  /** 1. 引导创建新游戏存档（主菜单新游戏按钮 → 存档页空槽位两步；无旧档时触发；不可随手点空白跳过） */
  notifyMenuArrive(canShow: () => boolean, hasAnySave: boolean): void {
    if (!hasAnySave) this.awaitingNewGameSlot = false;
    if (hasAnySave || hasSeenGuide("new-game-save")) return;
    this.enqueue({
      id: "new-game-save",
      canShow: () => canShow() && !this.awaitingNewGameSlot,
      checkSeen: true,
      build: () => {
        const btn = findByDataBtnId("menu:new");
        const shape: GuideHoleSpec = btn
          ? { kind: "rect", rect: rectOf(btn), padding: 6 }
          : { kind: "none" };
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape,
          text: "先从这里开始：点「新游戏」建立你的第一份进度。两个角色共用一条口令，一路走到潮汐钟的尽头。",
          footnote: "请点击高亮的「新游戏」继续；确需跳过可按 Esc",
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: ["escape"],
          placement: "auto",
          onDismiss: (reason) => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.awaitingNewGameSlot = reason === "target" && btn !== null;
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  notifySavesArrive(canShow: () => boolean, pickingNewGame: boolean): void {
    if (!pickingNewGame) {
      this.awaitingNewGameSlot = false;
      return;
    }
    const chained = this.awaitingNewGameSlot;
    this.enqueue({
      id: "new-game-save",
      canShow: () => canShow() && pickingNewGame && (chained || !hasSeenGuide("new-game-save")),
      checkSeen: !chained,
      build: () => {
        this.awaitingNewGameSlot = false;
        const slots = [...document.querySelectorAll<HTMLButtonElement>('[data-btn-id^="slot:"]')].filter(
          (el) => isShownInDom(el) && !el.disabled,
        );
        const target =
          slots.find((b) => b.textContent.includes("空存档")) ?? findByDataBtnId("slot:0") ?? slots[0] ?? null;
        const shape: GuideHoleSpec =
          target && isShownInDom(target)
            ? { kind: "rect", rect: rectOf(target), padding: 6 }
            : { kind: "none" };
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape,
          text: "选一个槽位存放这份新游戏。三个槽位的进度与收藏品各自独立，存档随时自动写入。",
          footnote: "请点击高亮的槽位建档；确需跳过可按 Esc",
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: ["escape"],
          placement: "auto",
          onDismiss: () => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  /** 2. 介绍收藏品面板：四块镂空分段导览（只能点镂空内或空格推进）+ 关闭流程引导 */
  notifyCollectiblePanelOpen(canShow: () => boolean): void {
    if (
      this.current &&
      this.currentId !== "collectible-panel" &&
      this.currentId !== "collectible-close" &&
      this.currentId !== "unread-collectible"
    ) {
      this.disposeCurrentSilently();
    }
    if (hasSeenGuide("collectible-panel")) {
      this.enqueueUnreadGuide(canShow);
      if (!hasSeenGuide("collectible-close")) this.enqueueCloseGuide(canShow);
      return;
    }
    this.enqueue({
      id: "collectible-panel",
      canShow,
      checkSeen: true,
      build: () => this.startCollectibleTour(canShow),
    });
  }

  private startCollectibleTour(canShow: () => boolean): GuideOverlay {
    this.cancelTour();
    let cancelled = false;
    const runStep = (index: number): void => {
      if (cancelled) return;
      if (index >= COLLECTIBLE_TOUR_STEPS.length) {
        this.tourCancel = null;
        this.enqueueUnreadGuide(canShow);
        this.enqueueCloseGuide(canShow);
        this.scheduleDrain(120);
        return;
      }
      const step = COLLECTIBLE_TOUR_STEPS[index];
      const next = () => {
        window.setTimeout(() => {
          if (cancelled || this.current !== overlay) return;
          overlay.dispose();
          this.current = null;
          runStep(index + 1);
        }, 0);
      };
      const targetEl = findInModal(step.selector);
      const overlay: GuideOverlay = new GuideOverlay({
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
        text: step.text,
        footnote: `请点击高亮框内区域，或按空格继续（${index + 1}/${COLLECTIBLE_TOUR_STEPS.length}）`,
        // 导览段：只有点镂空区域才推进；点遮罩无效（不跳过不推进）；空格/回车推进；Esc 刻意跳过整段
        holeClick: { block: true, dismiss: false, onClick: next },
        maskClick: { block: true, dismiss: false },
        advanceKeys: [" ", "enter"],
        onAdvance: next,
        dismissOnAnyKey: false,
        skipKeys: ["escape"],
        placement: "auto",
        onDismiss: () => {
          if (this.current !== overlay) return;
          this.current = null;
          this.currentId = null;
          cancelled = true;
          this.tourCancel = null;
          this.scheduleDrain(300);
        },
      });
      this.current = overlay;
      this.currentId = "collectible-panel";
      this.tourCancel = () => {
        cancelled = true;
      };
    };
    runStep(0);
    return this.current!;
  }

  /** 关闭收藏品框流程引导：镂空右上角 ✕ 按钮；只能点 ✕ 或按 Esc/空格（均穿透真关弹窗）。 */
  private buildCloseGuideOverlay(): GuideOverlay {
    const km = loadSettings().keymap;
    const passKeys = [...new Set([km.back.toLowerCase(), km.confirm.toLowerCase(), "escape", " "])];
    const closeEl = findInModal(".collectible-close-btn");
    const shape: GuideHoleSpec =
      closeEl
        ? { kind: "rect", rect: rectOf(closeEl), padding: 8 }
        : { kind: "none" };
    let overlay: GuideOverlay;
    overlay = new GuideOverlay({
      shape,
      getShape: () => {
        const el = findInModal(".collectible-close-btn");
        return el ? { kind: "rect", rect: rectOf(el), padding: 8 } : { kind: "none" };
      },
      text: "看完想收起档案？点右上角这枚 ✕ 图标，或直接按 Esc / 空格，就能关闭收藏室回到选关页。",
      footnote: "请点高亮的 ✕，或按 Esc / 空格完成关闭",
      holeClick: { block: false, dismiss: true },
      maskClick: { block: true, dismiss: false },
      passThroughKeys: passKeys,
      dismissOnAnyKey: false,
      placement: "auto",
      onDismiss: () => {
        if (this.current === overlay) {
          this.current = null;
          this.currentId = null;
        }
        this.scheduleDrain(300);
      },
    });
    return overlay;
  }

  private enqueueCloseGuide(canShow: () => boolean): void {
    this.enqueue({
      id: "collectible-close",
      canShow: () => canShow() && !hasSeenGuide("collectible-close"),
      checkSeen: true,
      build: () => this.buildCloseGuideOverlay(),
    });
  }

  /** 未读收藏品引导：镂空首个带未读白灯的列表卡，引导点它或按 W/S 选中阅读使白灯熄灭 */
  private enqueueUnreadGuide(canShow: () => boolean): void {
    if (hasSeenGuide("unread-collectible")) return;
    this.enqueue({
      id: "unread-collectible",
      canShow: () => canShow() && !hasSeenGuide("unread-collectible") && findUnreadRow() !== null,
      checkSeen: true,
      build: () => {
        const km = loadSettings().keymap;
        const selKeys = [...new Set([km.up.toLowerCase(), km.down.toLowerCase(), "w", "s", "arrowup", "arrowdown"])];
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape: {
            kind: "rect",
            rect: findUnreadRow()
              ? rectOf(findUnreadRow()!)
              : { x: 60, y: 200, width: 240, height: 52 },
            padding: 6,
          },
          getShape: () => {
            const row = findUnreadRow();
            return row ? { kind: "rect", rect: rectOf(row), padding: 6 } : { kind: "none" };
          },
          text: "列表里亮着白色小灯的是还没读过的收藏品卡。点一下这张带白灯的卡（或按 W / S 选中它）阅读后，白灯就会熄灭并记为已读。",
          footnote: "请点一下高亮的未读卡（或按 W / S 选中），或按 Esc 跳过这条提示",
          // 点镂空内卡片：穿透真点列表行让白灯熄灭并记已读，同时收起引导；遮罩不乱跳过
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          passThroughKeys: selKeys,
          dismissOnAnyKey: false,
          skipKeys: ["escape"],
          placement: "right",
          onDismiss: () => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  notifyCollectiblePanelClosed(): void {
    this.cancelTour();
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const id = this.queue[i].id;
      if (id === "collectible-panel" || id === "collectible-close" || id === "unread-collectible") {
        this.queue[i].onDrop?.();
        this.queue.splice(i, 1);
      }
    }
    if (
      this.current &&
      (this.currentId === "collectible-panel" ||
        this.currentId === "collectible-close" ||
        this.currentId === "unread-collectible")
    ) {
      this.disposeCurrentSilently();
      this.scheduleDrain();
    }
  }

  /** 收藏 toast 引导：镂空 toast 位置；引导排队/显示期间钉住 toast 不淡出，解除后多留 2.5s 再消失 */
  notifyCollectibleToast(acquirePin: () => () => void): void {
    if (hasSeenGuide("collectible-toast")) return;
    const releasePin = acquirePin();
    let pinDone = false;
    const releaseOnce = () => {
      if (pinDone) return;
      pinDone = true;
      releasePin();
    };
    this.enqueue({
      id: "collectible-toast",
      canShow: () => !hasSeenGuide("collectible-toast") && toastUnionRect() !== null,
      checkSeen: true,
      onDrop: releaseOnce,
      build: () => {
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape: {
            kind: "rect",
            rect: toastUnionRect() ?? { x: window.innerWidth * 0.3, y: 24, width: 320, height: 48 },
            padding: 10,
          },
          getShape: () => {
            const r = toastUnionRect();
            return r ? { kind: "rect", rect: r, padding: 10 } : { kind: "none" };
          },
          text: "屏幕上方弹出的是收藏提醒（toast）：解锁新收藏卡或盖下印章时会在这里出现，平时几秒后自动消失。想细看收藏内容，随时去选关页点「收藏品」。",
          footnote: "toast 已为你多留一会儿 · 点提示或按空格继续（Esc 也可收起）",
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          advanceKeys: [" ", "enter"],
          onAdvance: () => {
            overlay.dismiss("key");
          },
          skipKeys: ["escape"],
          dismissOnAnyKey: false,
          onDispose: releaseOnce,
          placement: "bottom",
          onDismiss: () => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  /** 点新解锁章节切换引导：盖章入册仪式关窗后，镂空左侧刚解锁的新章按钮，引导玩家自己点切 */
  notifyNextChapterGuide(chapterId: string, chapterTitle: string, canShow: () => boolean): void {
    if (hasSeenGuide("next-chapter-select")) return;
    this.enqueue({
      id: "next-chapter-select",
      canShow: () => canShow() && !hasSeenGuide("next-chapter-select") && findByDataBtnId(`chapter:${chapterId}`) !== null,
      checkSeen: true,
      build: () => {
        const btn = findByDataBtnId(`chapter:${chapterId}`);
        const shape: GuideHoleSpec = btn
          ? { kind: "rect", rect: rectOf(btn), padding: 6 }
          : { kind: "none" };
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape,
          getShape: () => {
            const b = findByDataBtnId(`chapter:${chapterId}`);
            return b ? { kind: "rect", rect: rectOf(b), padding: 6 } : { kind: "none" };
          },
          text: `新章节「${chapterTitle}」已经解锁！刚才的通关卡留在了当前章，想往前走就点左侧这枚新亮的章节按钮切过去。`,
          footnote: "请点击高亮的新章节按钮切换过去（确需跳过可按 Esc）",
          // 点镂空内按钮：穿透真点章节按钮切换章节并收起引导；点遮罩不跳过
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: ["escape"],
          placement: "right",
          onDismiss: () => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  /** 3. 引导选关（点高亮关卡格进入，或 Esc 刻意跳过） */
  notifyLevelSelectReady(canShow: () => boolean): void {
    if (hasSeenGuide("level-select")) return;
    this.enqueue({
      id: "level-select",
      canShow: () => canShow() && !hasSeenGuide("level-select"),
      checkSeen: true,
      build: () => {
        const candidates = [
          ...document.querySelectorAll<HTMLButtonElement>('[data-btn-id^="main:"]'),
        ].filter((b) => isShownInDom(b) && !b.disabled);
        const target = candidates[0] ?? findByDataBtnId("open-collectible");
        const shape: GuideHoleSpec =
          target && isShownInDom(target)
            ? { kind: "rect", rect: rectOf(target), padding: 8 }
            : { kind: "none" };
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape,
          text: "从这里挑一关出发：右侧暖金格是主线，紫色 ★ 格是挑战；左侧数字列切换章节。点亮的关卡都可以直接点进去。",
          footnote: "请点击高亮关卡进入；确需跳过可按 Esc",
          holeClick: { block: false, dismiss: true },
          maskClick: { block: true, dismiss: false },
          dismissOnAnyKey: false,
          skipKeys: ["escape"],
          placement: "auto",
          onDismiss: () => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  /** 4. 引导控制角色移动（必须真按一次移动键穿透走出一步，或 Esc 略过提示） */
  notifyMoveGuide(
    canShow: () => boolean,
    targetRect: () => Box | null,
    moveKeys: readonly string[],
  ): void {
    if (hasSeenGuide("move")) return;
    this.enqueue({
      id: "move",
      canShow: () => canShow() && !hasSeenGuide("move"),
      checkSeen: true,
      build: () => {
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape: { kind: "rect", rect: targetRect() ?? { x: 100, y: 100, width: 60, height: 60 }, padding: 14 },
          getShape: () => {
            const r = targetRect();
            return r ? { kind: "rect", rect: r, padding: 14 } : { kind: "none" };
          },
          text: "轮到你动手了：按 W / A / S / D（或设置里绑定的方向键）移动。每按一次，场上所有角色都会同时朝该方向走一格——撞墙或被顶住就停在原地，配合机关走到目标。",
          footnote: "现在按一个方向键走出第一步（提示随之收起）；按 Esc 可略过提示",
          holeClick: { block: true, dismiss: false },
          maskClick: { block: true, dismiss: false },
          passThroughKeys: moveKeys,
          dismissOnAnyKey: false,
          skipKeys: ["escape"],
          placement: "auto",
          onDismiss: () => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  /** 5. 结算页面鼓励 + 介绍（点提示或按空格/Esc 吞掉收起，再按一次才继续结算） */
  notifyLevelClearGuide(canShow: () => boolean, targetRect: () => Box | null): void {
    if (hasSeenGuide("level-clear")) return;
    const km = loadSettings().keymap;
    this.enqueue({
      id: "level-clear",
      canShow: () => canShow() && !hasSeenGuide("level-clear"),
      checkSeen: true,
      build: () => {
        let overlay: GuideOverlay;
        overlay = new GuideOverlay({
          shape: {
            kind: "rect",
            rect: targetRect() ?? { x: 200, y: 200, width: 400, height: 160 },
            padding: 18,
          },
          text: "干得漂亮，这一关通了！这不仅是通关，也是你们之间又多了一次同频的默契。按提示继续：同章会直接连跳下一关，跨章或最后一关会回选关；想补挑战 ★ 或找特殊收藏，随时回选关补玩。",
          footnote: "点击提示或按空格 / Esc 收起这条鼓励（收起后再按一次继续结算）",
          holeClick: { block: true, dismiss: true },
          maskClick: { block: true, dismiss: true },
          skipKeys: [km.confirm.toLowerCase(), km.back.toLowerCase(), " ", "enter"],
          dismissOnAnyKey: false,
          placement: "auto",
          onDismiss: () => {
            if (this.current === overlay) {
              this.current = null;
              this.currentId = null;
            }
            this.scheduleDrain(320);
          },
        });
        return overlay;
      },
    });
  }

  /** 页面换出/转场离开时立即收起当前叠层（已显示的已记 seen，不再重复）。 */
  dismissForSceneChange(): void {
    this.cancelTour();
    this.disposeCurrentSilently();
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    for (const item of this.queue) item.onDrop?.();
    this.queue.length = 0;
  }

  /** 测试辅助：当前是否有引导叠层在显示。 */
  isActive(): boolean {
    return this.current !== null;
  }

  private cancelTour(): void {
    this.tourCancel?.();
    this.tourCancel = null;
  }

  private disposeCurrentSilently(): void {
    if (this.current) {
      const cur = this.current;
      this.current = null;
      this.currentId = null;
      cur.dispose();
    }
  }

  private enqueue(item: QueuedGuide): void {
    const idx = this.queue.findIndex((q) => q.id === item.id);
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
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      if (item.checkSeen && hasSeenGuide(item.id as GuideId)) {
        item.onDrop?.();
        continue;
      }
      if (!item.canShow()) {
        item.onDrop?.();
        continue;
      }
      if (item.checkSeen) markGuideSeen(item.id as GuideId);
      this.currentId = item.id;
      this.current = item.build();
      return;
    }
  }
}

/** 全局共享单例：跨场景只保留一层引导叠层。 */
export const guide = new GuideManager();
