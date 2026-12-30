/**
 * 翻页阅读/盖印窗调度（单例）——只负责两类窗口，绝不弹非必须品窗或自动轮询：
 * 1. 必须收藏品初章阅读（mode="read"，有扫描中，必读后才放行「下一个/完成」）；
 * 2. 关卡结束库中既有收藏品的盖印过卡（mode="stamp"，一张张点过去播落印动画）。
 * 不同模式串行排队，相同模式且正在展示时原地追加卡片（跳过中间开关动画）；期间挂起非本组引导。
 */

import { levelIndex } from "./levels";
import { isChapterUnlocked } from "./progression";
import {
  chapterRequiredItemIds,
  collectibleCatalog,
  isFullCollectionStamped,
  planPreLevelReading,
  type CollectibleItem,
} from "./collectible-data";
import {
  activeSlot,
  addCollectiblesToInventory,
  loadSettings,
  markChapterCollectibleSeen,
  markCollectiblesRead,
  markCollectiblesStamped,
} from "./store";
import { awardAchievement } from "./achievements";
import { CollectibleAcquireModal } from "./collectible-acquire";
import { showCollectibleToast } from "./collectible-toast";
import type { ReaderPagerMode } from "./collectible-acquire";
import { guide, hasSeenGuide } from "./guide";

export interface ReaderOpenOptions {
  chapterIdToMarkSeen?: string;
  lastLabel?: string;
  onDone?: () => void;
}

interface FlowJob {
  items: CollectibleItem[];
  mode: ReaderPagerMode;
  lastLabel: string;
  chapterIds: string[];
  onDones: (() => void)[];
}

export class CollectibleFlow {
  private modal: CollectibleAcquireModal | null = null;
  private modalMode: ReaderPagerMode | null = null;
  private readonly jobs: FlowJob[] = [];
  private activeJob: FlowJob | null = null;
  private guideHeld = false;

  isOpen(): boolean {
    return this.modal !== null || this.jobs.length > 0;
  }

  /** 必须收藏品初章阅读窗（非必须品与成就自动过滤不入内）。 */
  openRequiredRead(ids: readonly string[], options: ReaderOpenOptions = {}): boolean {
    const items = this.resolveItems(ids).filter((it) => it.required && it.kind !== "achievement");
    if (items.length === 0) return false;
    this.openOrEnqueue(items, "read", options);
    return true;
  }

  /** 章节首次阅读：展示本章全部必须收藏品，完成后记入 collectibleSeen。 */
  openChapterReveal(chapterIndex: number, onDone?: () => void): boolean {
    const chapter = levelIndex().chapters[chapterIndex];
    const slot = activeSlot()?.slot;
    if (!chapter || !slot) return false;
    const cleared = slot.cleared ?? [];
    if (!isChapterUnlocked(levelIndex().chapters, chapterIndex, cleared)) return false;
    if ((slot.collectibleSeen ?? []).includes(chapter.id)) return false;
    return this.openRequiredRead(chapterRequiredItemIds(chapter.id), {
      chapterIdToMarkSeen: chapter.id,
      onDone,
    });
  }

  /** 进关前必须品阅读流程（含主菜单「继续」）；本章已细读过或无必须品时返回 false 不弹窗。读完去向由调用方 onDone 决定（当前统一回选关页）。 */
  openBeforeLevelEntry(targetUrl: string, proceed: () => void): boolean {
    const slot = activeSlot()?.slot;
    if (!slot || typeof document === "undefined") return false;
    const idx = levelIndex();
    const plan = planPreLevelReading(
      idx.chapters,
      slot.cleared ?? [],
      targetUrl,
      slot.collectibleSeen,
    );
    if (plan.ids.length === 0) return false;
    return this.openRequiredRead(plan.ids, {
      ...(plan.chapterIdToMarkSeen ? { chapterIdToMarkSeen: plan.chapterIdToMarkSeen } : {}),
      onDone: proceed,
    });
  }

  /** 必须收藏品（主线 + 必须特殊卡）盖印过卡窗（mode="stamp"，无扫描中，一张张点过并播落印动画；非必须卡与成就不进翻页窗）。 */
  openStampPass(ids: readonly string[], options: ReaderOpenOptions = {}): boolean {
    const items = this.resolveItems(ids).filter((it) => it.required);
    if (items.length === 0) return false;
    this.openOrEnqueue(items, "stamp", options);
    return true;
  }

  private openOrEnqueue(items: CollectibleItem[], mode: ReaderPagerMode, options: ReaderOpenOptions): void {
    const incoming: FlowJob = {
      items,
      mode,
      lastLabel: options.lastLabel ?? (mode === "read" ? "收集" : "完成"),
      chapterIds: options.chapterIdToMarkSeen ? [options.chapterIdToMarkSeen] : [],
      onDones: options.onDone ? [options.onDone] : [],
    };
    if (this.modal && this.activeJob) {
      if (this.modalMode === mode) {
        this.modal.appendItems(items);
        for (const c of incoming.chapterIds) if (!this.activeJob.chapterIds.includes(c)) this.activeJob.chapterIds.push(c);
        this.activeJob.onDones.push(...incoming.onDones);
        return;
      }
      this.jobs.push(incoming);
      return;
    }
    if (typeof document === "undefined" || !document.body) {
      for (const cid of incoming.chapterIds) markChapterCollectibleSeen(cid);
      for (const cb of incoming.onDones) cb();
      return;
    }
    this.launch(incoming);
  }

  private launch(job: FlowJob): void {
    this.activeJob = job;
    this.modalMode = job.mode;
    guide.holdGuides(job.mode === "read" ? ["acquire-flow", "reader-stamp"] : ["reader-stamp"]);
    this.guideHeld = true;
    try {
      let instance: CollectibleAcquireModal | null = null;
      instance = new CollectibleAcquireModal(document.body, {
        mode: job.mode,
        items: job.items,
        lastLabel: job.lastLabel,
        chapters: levelIndex().chapters,
        cleared: activeSlot()?.slot.cleared ?? [],
        achievements: activeSlot()?.slot.achievements ?? [],
        stampedIds: activeSlot()?.slot.stampedCollectibles ?? [],
        // 扫描完成只记已读；最后一页点「收集」才把本组全部卡片一起入库，弹新收藏 toast 并允许触发 toast 引导
        onReadItems: (readIds) => markCollectiblesRead(readIds),
        onCollectItems: (collectIds) => {
          const added = addCollectiblesToInventory(collectIds);
          if (added.length > 0) {
            this.resolveItems(added).forEach((item, idx) => {
              const fire = () =>
                showCollectibleToast(`新收藏已入库 · 《${item.title}》`, "collectible", {
                  forceToastGuide: true,
                });
              if (idx === 0 || typeof window === "undefined") fire();
              else window.setTimeout(fire, idx * 260);
            });
          }
        },
        onStampItems: (stampIds) => {
          markCollectiblesStamped(stampIds);
          const chapters = levelIndex().chapters;
          const stamped = new Set(activeSlot()?.slot.stampedCollectibles ?? []);
          if (isFullCollectionStamped(chapters, stamped)) awardAchievement("full-collection");
        },
        onClosed: () => this.handleModalClosed(instance),
      });
      this.modal = instance;
      const runIntroGuides = job.mode === "read" && !hasSeenGuide("acquire-flow");
      instance.setIntroReadingHold(runIntroGuides);
      if (runIntroGuides) {
        guide.notifyAcquireFlow(
          () =>
            Boolean(this.modal && typeof document !== "undefined" && document.querySelector(".acquisition-modal:not(.closing)")),
          () => instance?.finishIntroReading(),
        );
      }
    } catch (error) {
      this.modal = null;
      this.modalMode = null;
      if (this.guideHeld) {
        guide.releaseGuides();
        this.guideHeld = false;
      }
      console.error("[collectible-flow] 翻页阅读/盖印窗打开失败", error);
      this.completeActiveJob();
      const next = this.jobs.shift();
      if (next) this.launch(next);
    }
  }

  private resolveItems(ids: readonly string[]): CollectibleItem[] {
    if (ids.length === 0) return [];
    const slot = activeSlot()?.slot;
    const idx = levelIndex();
    const catalog = collectibleCatalog({
      chapters: idx.chapters,
      isChapterUnlocked: () => true,
      cleared: slot?.cleared ?? [],
      names: idx.names,
      stampedIds: slot?.stampedCollectibles ?? [],
      achievements: slot?.achievements ?? [],
      keymap: loadSettings().keymap,
    });
    const byId = new Map(catalog.map((it) => [it.id, it]));
    const out: CollectibleItem[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const item = byId.get(id);
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  }

  private handleModalClosed(closedModal: CollectibleAcquireModal | null): void {
    if (!closedModal || this.modal !== closedModal) return;
    this.modal = null;
    this.modalMode = null;
    guide.notifyAcquireFlowClosed();
    if (this.guideHeld) {
      guide.releaseGuides();
      this.guideHeld = false;
    }
    this.completeActiveJob();
    const next = this.jobs.shift();
    if (!next) return;
    if (typeof document === "undefined" || !document.body) {
      for (const cid of next.chapterIds) markChapterCollectibleSeen(cid);
      for (const cb of next.onDones) cb();
      return;
    }
    this.launch(next);
  }

  private completeActiveJob(): void {
    const cur = this.activeJob;
    this.activeJob = null;
    if (!cur) return;
    for (const id of cur.chapterIds) markChapterCollectibleSeen(id);
    for (const cb of cur.onDones) cb();
  }

  /** 健康快照：开态但根 DOM 已不在文档 / 关态但文档残留 modal / 无 modal 却有排队任务均为失配。 */
  healthSnapshot(): { open: boolean; modalAttached: boolean; domModalCount: number; desync: boolean } {
    if (typeof document === "undefined") return { open: false, modalAttached: false, domModalCount: 0, desync: false };
    const modalAttached = this.modal ? this.modal.isAttached() : false;
    const domModalCount = document.querySelectorAll(".acquisition-modal").length;
    const desync =
      (this.modal !== null && !modalAttached) ||
      (this.modal === null && domModalCount > 0) ||
      (this.modal === null && this.jobs.length > 0);
    return { open: this.isOpen(), modalAttached, domModalCount, desync };
  }

  /** 状态↔DOM 对账修复：清理僵尸 modal DOM 与失配内部状态（释放挂起引导），不触发旧任务的完成回调。 */
  reconcile(): boolean {
    const before = this.healthSnapshot();
    if (!before.desync) return false;
    if (this.modal && !before.modalAttached) {
      this.dispose();
    }
    if (typeof document !== "undefined" && !this.modal) {
      for (const el of document.querySelectorAll(".acquisition-modal")) el.remove();
      if (this.jobs.length > 0) {
        const next = this.jobs.shift()!;
        try {
          this.launch(next);
        } catch (error) {
          console.error("[collectible-flow] 对账恢复排队任务失败，已清理", error);
          this.dispose();
        }
      }
    }
    return true;
  }

  dispose(): void {
    this.jobs.length = 0;
    this.activeJob = null;
    const m = this.modal;
    this.modal = null;
    this.modalMode = null;
    m?.dispose();
    guide.notifyAcquireFlowClosed();
    if (this.guideHeld) {
      guide.releaseGuides();
      this.guideHeld = false;
    }
  }
}

export const collectibleFlow = new CollectibleFlow();
