import { boundsOfTiles, islandTiles, solidCellsOfTiles } from "../tiles";
import { containsCell } from "../../renderer/geometry";
import type { Rect } from "../../renderer/geometry";
import { MAIN_MAP_ID } from "../../renderer/map-view";
import type { TerrainSpec } from "../../renderer/map-view";
import { makeTerrain } from "../../renderer/theme";
import type { CharacterSpec } from "../character";
import { Page, kbd, NAV_DELAY_MS } from "../page";
import type { SceneManager } from "../scene";
import type { Stage } from "../stage";
import { levelDisplayLabel, levelIndex, levelUrl } from "../levels";
import { prefetchLevel } from "../level-prewarm";
import {
  COLLECTIBLES_CHANGED,
  activeSlot,
  clearFreshCollectibles,
  keyName,
  loadSettings,
  markCollectiblesRead,
  markCollectiblesStamped,
  markLastCollectible,
} from "../store";
import {
  chapterProgress,
  isChapterMainlineCleared,
  isChallengeUnlocked,
  isChapterUnlocked,
  isMainlineUnlocked,
} from "../progression";
import { ButtonBlock } from "../blocks/button";
import type { ButtonColorScheme } from "../blocks/button";
import { ButtonGroup } from "../blocks/group";
import { TextBlock } from "../blocks/text";
import { CollectibleModal } from "../collectible";
import { collectibleFlow } from "../collectible-flow";
import { hasUnreadCollectibleLamp, isFullCollectionStamped, isNonRequiredCollectibleId } from "../collectible-data";
import { awardAchievement } from "../achievements";
import { EndPoem } from "../end-poem";
import { guide } from "../guide";
import { audio } from "../../audio";
import type { MusicKey } from "../../audio/music";

/**
 * 新选关面板（17×14 岛，左侧章节栏 + 右侧窄版主线/挑战 2×3 槽位 + 底部两个按钮）：
 * - 左侧 x2–4、y2–11：10 个章节按钮；
 * - 右侧上方 y3–5 两列（x8–10 / x12–14）：6 个主线潜在槽；
 *   右侧下方 y7–9 两列（x8–10 / x12–14）：6 个挑战 ★ 潜在槽；
 * - 右半顶部 y1 章节名、y2 主线/挑战通关进度（居中于 x7–15）；
 * - 底部 y11：「主菜单」（x8–10）与「收藏品」（x12–14）。
 * 未解锁章节按钮禁用不可点（鼠标与键盘均跳过）；章节按钮可切换浏览已解锁章节。
 * 键盘方向键为单上下文空间网格（右侧 2×3+2×3+2×1 按行列走；跨区回章节列表落当前章按钮）。
 * 关卡按钮显示编号和名称，用颜色区分主线（暖金）与挑战（紫罗兰），用颜色
 * 亮暗区分已通关（明亮饱满）与未通关（偏暗）。主线按顺序解锁、挑战随章开放
 * 不阻塞主线；未解锁的关卡不可点击（disabled 且键盘跳过）。
 * 收藏品窗也可点「收藏品」手动打开；自动弹出仅限三种预约：新游戏进入第一章、
 * 主动退出关卡回选关、主线通关被动退出回选关（含终末之诗结束后：盖印章并揭示下一章卡，末章盖末章印章）。
 */

const ISLAND_COLS = 17;
const ISLAND_ROWS = 14;
const DIVIDER: Rect = { minX: 6, minY: 1, maxX: 6, maxY: 12 };
const LEFT_HEADER_RECT: Rect = { minX: 1, minY: 1, maxX: 5, maxY: 1 };
const CHAPTER_TITLE_RECT: Rect = { minX: 7, minY: 1, maxX: 15, maxY: 1 };
const PROGRESS_RECT: Rect = { minX: 7, minY: 2, maxX: 15, maxY: 2 };

const chapterRect = (index: number): Rect => ({
  minX: 2,
  minY: 2 + index,
  maxX: 4,
  maxY: 2 + index,
});

const MAINLINE_RECTS: Rect[] = [3, 4, 5].flatMap((y) =>
  [8, 12].map((x) => ({ minX: x, minY: y, maxX: x + 2, maxY: y })),
);
const CHALLENGE_RECTS: Rect[] = [7, 8, 9].flatMap((y) =>
  [8, 12].map((x) => ({ minX: x, minY: y, maxX: x + 2, maxY: y })),
);
const HOME_RECT: Rect = { minX: 8, minY: 11, maxX: 10, maxY: 11 };
const COLLECTIBLE_RECT: Rect = { minX: 12, minY: 11, maxX: 14, maxY: 11 };

const MAIN_PALETTE = {
  cleared: { bg: 0x5a4419, border: 0xe8be5a, text: "#ffe6a8" },
  open: { bg: 0x252436, border: 0x8a703c, text: "#cfc19c" },
  locked: { bg: 0x1c1f30, border: 0x38405c, text: "#8a91ab" },
} as const;
const CHALLENGE_PALETTE = {
  cleared: { bg: 0x3b2f73, border: 0xb095ff, text: "#e6dcff" },
  open: { bg: 0x22203c, border: 0x62568f, text: "#bfb5e6" },
  locked: { bg: 0x1c1f30, border: 0x38405c, text: "#8a91ab" },
} as const;

const SPECS: CharacterSpec[] = [
  {
    id: "A",
    spawn: { x: 1, y: 12 },
    target: { minX: 1, minY: 12, maxX: 5, maxY: 12 },
    region: { minX: 1, minY: 1, maxX: 5, maxY: 12 },
  },
  {
    id: "B",
    spawn: { x: 15, y: 12 },
    target: { minX: 7, minY: 12, maxX: 15, maxY: 12 },
    region: { minX: 7, minY: 1, maxX: 15, maxY: 12 },
  },
];

export class LevelSelectPage extends Page {
  readonly music: MusicKey = "p001";
  private readonly tiles: string[];
  private readonly leftHeader: TextBlock;
  private readonly chapterTitle: TextBlock;
  private readonly progressText: TextBlock;
  private readonly chapterButtons: ButtonBlock[];
  private readonly mainButtons: ButtonBlock[];
  private readonly challengeButtons: ButtonBlock[];
  private readonly homeButton: ButtonBlock;
  private readonly collectibleButton: ButtonBlock;
  private readonly buttonGroup = new ButtonGroup(this);
  private chapter = 0;
  private collectible: CollectibleModal | null = null;
  private poem: EndPoem | null = null;
  private hiddenForPoem: HTMLElement[] = [];
  /** 被动/仪式自动弹窗关闭后要落脚的选关章节（仅 consumePendingAutoOpen 写入一次，手动打开不设置） */
  private postModalChapter: number | null = null;
  /** 被动自动弹窗关窗后用于「点新解锁章节切换」引导的下一章下标 */
  private nextGuideIndex: number | null = null;
  /** 到达选关页时要执行的被动自动弹窗指令（只由显式来源写入一次；手动点「收藏品」不入队） */
  private pendingAutoOpen: {
    chapterIndex: number;
    nextGuideIndex?: number;
    mode?: "chapter" | "library";
  } | null = null;
  /** 不自动弹窗的回选关请求落点章节（仅落选关章节不弹收藏窗） */
  private returnChapterIndex: number | null = null;
  private returnNextGuideIndex: number | null = null;

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "levels");
    const index = levelIndex();

    this.tiles = islandTiles(ISLAND_COLS, ISLAND_ROWS, (x, y) => {
      if (containsCell(DIVIDER, { x, y })) return true;
      if (containsCell(HOME_RECT, { x, y }) || containsCell(COLLECTIBLE_RECT, { x, y })) return true;
      if (index.chapters.some((_, i) => containsCell(chapterRect(i), { x, y }))) return true;
      return [...MAINLINE_RECTS, ...CHALLENGE_RECTS].some((r) => containsCell(r, { x, y }));
    });

    this.leftHeader = new TextBlock(this, "left-header", LEFT_HEADER_RECT, "章节", "secondary");
    this.chapterTitle = new TextBlock(this, "chapter-title", CHAPTER_TITLE_RECT, "", "normal");
    this.progressText = new TextBlock(this, "chapter-progress", PROGRESS_RECT, "", "secondary");

    this.chapterButtons = index.chapters.map(
      (chapter, i) =>
        new ButtonBlock(this, {
          id: `chapter:${chapter.id}`,
          rect: chapterRect(i),
          text: `第 ${chapter.id} 章`,
          group: this.buttonGroup,
          lit: () => i === this.chapter,
          action: () => this.switchChapter(i),
        }),
    );

    this.chapterButtons.forEach((button, i) => {
      button.setDisabled(!isChapterUnlocked(index.chapters, i, this.clearedList()));
    });

    this.mainButtons = MAINLINE_RECTS.map(
      (rect, i) =>
        new ButtonBlock(this, {
          id: `main:${i}`,
          rect,
          text: "",
          group: this.buttonGroup,
          color: () => this.mainSlotColor(i),
          action: () => this.clickMain(i),
          onIntent: () => this.prefetchMainSlot(i),
          onHoverPrefetch: () => this.prefetchMainSlot(i),
        }),
    );

    this.challengeButtons = CHALLENGE_RECTS.map(
      (rect, i) =>
        new ButtonBlock(this, {
          id: `challenge:${i}`,
          rect,
          text: "",
          group: this.buttonGroup,
          color: () => this.challengeSlotColor(i),
          action: () => this.clickChallenge(i),
          onIntent: () => this.prefetchChallengeSlot(i),
          onHoverPrefetch: () => this.prefetchChallengeSlot(i),
        }),
    );

    this.homeButton = new ButtonBlock(this, {
      id: "home",
      rect: HOME_RECT,
      text: "主菜单",
      group: this.buttonGroup,
      action: () => {
        this.collectible?.close();
        this.later(() => this.manager.goTo("menu"), NAV_DELAY_MS);
      },
    });
    this.collectibleButton = new ButtonBlock(this, {
      id: "open-collectible",
      rect: COLLECTIBLE_RECT,
      text: "收藏品",
      group: this.buttonGroup,
      action: () => this.openCollectible(this.chapter),
    });
    // 库存/已读变化即同步按钮未读白灯（如页面停留不动时解锁「摸鱼观察员」等新卡直接入库的场景）
    window.addEventListener(
      COLLECTIBLES_CHANGED,
      () => {
        this.collectibleButton.setUnreadLamp(this.hasUnreadLamp());
        if (this.active() && !this.collectible && !collectibleFlow.isOpen()) {
          this.maybeNotifyButtonLampGuide();
        }
      },
      { signal: this.abort.signal },
    );

    this.addHint(() => {
      const km = loadSettings().keymap;
      return [
        kbd(keyName(km.up)),
        kbd(keyName(km.left)),
        kbd(keyName(km.down)),
        kbd(keyName(km.right)),
        " 选择 · ",
        kbd(keyName(km.confirm)),
        " 确认 · ",
        kbd(keyName(km.back)),
        " 主菜单",
      ];
    });
  }

  private clearedList(): string[] {
    return activeSlot()?.slot.cleared ?? [];
  }

  private mainUrl(i: number): string | null {
    const chapter = levelIndex().chapters[this.chapter];
    const file = chapter?.levels[i];
    return file ? levelUrl(file) : null;
  }

  private challengeUrl(i: number): string | null {
    const chapter = levelIndex().chapters[this.chapter];
    const file = (chapter?.challenges ?? [])[i];
    return file ? levelUrl(file) : null;
  }

  private mainSlotUnlocked(i: number): boolean {
    return isMainlineUnlocked(levelIndex().chapters, this.chapter, i, this.clearedList());
  }

  private challengeSlotUnlocked(i: number): boolean {
    return isChallengeUnlocked(levelIndex().chapters, this.chapter, i, this.clearedList());
  }

  private mainSlotCleared(i: number): boolean {
    const url = this.mainUrl(i);
    return url !== null && this.clearedList().includes(url);
  }

  private challengeSlotCleared(i: number): boolean {
    const url = this.challengeUrl(i);
    return url !== null && this.clearedList().includes(url);
  }

  private mainSlotColor(i: number): ButtonColorScheme {
    if (this.mainUrl(i) === null || !this.mainSlotUnlocked(i)) return MAIN_PALETTE.locked;
    return this.mainSlotCleared(i) ? MAIN_PALETTE.cleared : MAIN_PALETTE.open;
  }

  private challengeSlotColor(i: number): ButtonColorScheme {
    if (this.challengeUrl(i) === null || !this.challengeSlotUnlocked(i)) return CHALLENGE_PALETTE.locked;
    return this.challengeSlotCleared(i) ? CHALLENGE_PALETTE.cleared : CHALLENGE_PALETTE.open;
  }

  private switchChapter(i: number): void {
    if (!levelIndex().chapters[i] || !isChapterUnlocked(levelIndex().chapters, i, this.clearedList())) {
      return;
    }
    if (i !== this.chapter) {
      audio.play("chapter", { cooldown: 0.08 });
      this.chapter = i;
      this.refreshContent();
      this.prefetchCurrentChapterLow();
    }
    // 首次点击章节按钮进入章节：触发本章必须收藏品页（收集完成后留选关）
    if (this.maybeOpenChapterReveal(i)) return;
    this.maybeNotifyChapter2ChallengeGuide();
  }

  /** 首次入章揭示：有未展示过的本章必须收藏品且当前无弹窗时弹出获得新收藏品流程。 */
  private maybeOpenChapterReveal(chapterIndex: number, onDone?: () => void): boolean {
    if (this.collectible || collectibleFlow.isOpen()) return false;
    const ch = levelIndex().chapters[chapterIndex];
    const slot = activeSlot()?.slot;
    if (!ch || !slot || (slot.collectibleSeen ?? []).includes(ch.id)) return false;
    return collectibleFlow.openChapterReveal(chapterIndex, () => {
      this.refreshContent();
      onDone?.();
      if (this.active() && !this.collectible && !collectibleFlow.isOpen()) {
        guide.notifyLevelSelectReady(() =>
          Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen()),
        );
        this.maybeNotifyChapter2ChallengeGuide();
      }
    });
  }

  private prefetchMainSlot(i: number, priority = 9): void {
    const url = this.mainUrl(i);
    if (url && this.mainSlotUnlocked(i)) prefetchLevel(url, priority);
  }

  private prefetchChallengeSlot(i: number, priority = 9): void {
    const url = this.challengeUrl(i);
    if (url && this.challengeSlotUnlocked(i)) prefetchLevel(url, priority);
  }

  private prefetchCurrentChapterLow(): void {
    for (let i = 0; i < this.mainButtons.length; i++) this.prefetchMainSlot(i, 2);
    for (let i = 0; i < this.challengeButtons.length; i++) this.prefetchChallengeSlot(i, 2);
  }

  private clickMain(i: number): void {
    const url = this.mainUrl(i);
    if (!url || !this.mainSlotUnlocked(i)) return;
    prefetchLevel(url, 14);
    // 本章必须品未初章细读时由 SceneManager.startLevel 先弹读卡，读完留选关页本章不代跳进关
    void this.manager.startLevel(url);
  }

  private clickChallenge(i: number): void {
    const url = this.challengeUrl(i);
    if (!url || !this.challengeSlotUnlocked(i)) return;
    prefetchLevel(url, 14);
    void this.manager.startLevel(url);
  }

  /** 刷新章节标题、进度文字与各槽按钮（空槽或未解锁槽禁用不可点）。 */
  private refreshContent(): void {
    const index = levelIndex();
    const chapter = index.chapters[this.chapter];
    this.leftHeader.setText("章节");
    this.chapterTitle.setText(chapter?.title ?? "");
    const prog = chapter
      ? chapterProgress(chapter, this.clearedList())
      : { mainCleared: 0, mainTotal: 0, challengeCleared: 0, challengeTotal: 0 };
    this.progressText.setText(
      `主线 ${prog.mainCleared}/${prog.mainTotal} · 挑战 ${prog.challengeCleared}/${prog.challengeTotal}`,
    );

    this.mainButtons.forEach((button, i) => {
      const url = this.mainUrl(i);
      const unlocked = this.mainSlotUnlocked(i);
      button.setText(url ? levelDisplayLabel(url) : "—");
      button.setDisabled(!url || !unlocked);
      button.refresh();
    });
    this.challengeButtons.forEach((button, i) => {
      const url = this.challengeUrl(i);
      const unlocked = this.challengeSlotUnlocked(i);
      button.setText(url ? levelDisplayLabel(url) : "—");
      button.setDisabled(!url || !unlocked);
      button.refresh();
    });
    this.chapterButtons.forEach((button, i) => {
      button.setDisabled(!isChapterUnlocked(index.chapters, i, this.clearedList()));
      button.refresh();
    });
    this.collectibleButton.setUnreadLamp(this.hasUnreadLamp());
    this.maybeNotifyButtonLampGuide();
  }

  /** 选关页「收藏品」按钮冒未读白灯时挂一次引导（库窗或阅读/盖印窗开着时不弹）。 */
  private maybeNotifyButtonLampGuide(): void {
    if (this.collectible || collectibleFlow.isOpen()) return;
    guide.notifyCollectibleButtonLamp(() =>
      Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen() && this.hasUnreadLamp()),
    );
  }

  private hasUnreadLamp(): boolean {
    const slot = activeSlot()?.slot;
    const chapters = levelIndex().chapters;
    return hasUnreadCollectibleLamp({
      chapters,
      isChapterUnlocked: (i) => isChapterUnlocked(chapters, i, this.clearedList()),
      cleared: this.clearedList(),
      readIds: slot?.readCollectibles ?? [],
      stampedIds: slot?.stampedCollectibles ?? [],
      achievements: slot?.achievements ?? [],
      acquiredIds: slot?.acquiredCollectibles ?? [],
      chapterSeenIds: slot?.collectibleSeen ?? [],
      names: levelIndex().names,
    });
  }

  /** 第二章主线清章后提示挑战关已开放（不强制进入）：只在当前正在看第二章且弹窗未开时挂出 */
  private maybeNotifyChapter2ChallengeGuide(): void {
    if (this.collectible || collectibleFlow.isOpen()) return;
    const chapters = levelIndex().chapters;
    const found = chapters.findIndex((c) => c.id === "2");
    const ch2Idx = found >= 0 ? found : Math.min(1, chapters.length - 1);
    if (ch2Idx < 0 || !chapters[ch2Idx]) return;
    if (!isChapterMainlineCleared(chapters[ch2Idx], this.clearedList())) return;
    guide.notifyChapter2Challenge(() =>
      Boolean(
        this.active() &&
          !this.collectible &&
          !collectibleFlow.isOpen() &&
          this.chapter === ch2Idx &&
          isChapterMainlineCleared(chapters[ch2Idx], this.clearedList()),
      ),
    );
  }

  /** 只消费到达前显式登记的被动自动打开指令；无指令（如手动点「收藏品」）按本章主线卡浏览。 */
  private consumePendingAutoOpen(): void {
    const req = this.pendingAutoOpen;
    this.pendingAutoOpen = null;
    if (!req || this.collectible || collectibleFlow.isOpen()) return;
    const chapters = levelIndex().chapters;
    this.postModalChapter = null;
    this.nextGuideIndex = null;
    if (!chapters[req.chapterIndex]) return;
    if (req.mode === "chapter") {
      this.chapter = req.chapterIndex;
      this.refreshContent();
      this.maybeOpenChapterReveal(req.chapterIndex);
      return;
    }
    this.chapter = req.chapterIndex;
    this.postModalChapter = req.chapterIndex;
    this.nextGuideIndex = req.nextGuideIndex ?? null;
    this.refreshContent();
    this.openCollectible(req.chapterIndex, true);
  }

  private openCollectible(chapterIndex: number, passive = false): void {
    if (this.collectible || collectibleFlow.isOpen()) return;
    const chapters = levelIndex().chapters;
    const closeTarget = this.postModalChapter;
    this.postModalChapter = null;
    const nextGuideIdx = passive ? this.nextGuideIndex : null;
    this.nextGuideIndex = null;
    const slot = activeSlot()?.slot;
    this.collectible = new CollectibleModal(this.layer, {
      chapters,
      names: levelIndex().names,
      cleared: this.clearedList(),
      isChapterUnlocked: (i) => isChapterUnlocked(chapters, i, this.clearedList()),
      initialChapterIndex: chapterIndex,
      passive,
      acquiredIds: slot?.acquiredCollectibles ?? [],
      freshIds: passive
        ? (slot?.freshCollectibleIds ?? []).filter(isNonRequiredCollectibleId)
        : (slot?.freshCollectibleIds ?? []),
      onConsumeFresh: () => clearFreshCollectibles(),
      lastExitId: slot?.lastCollectibleId ?? null,
      readIds: slot?.readCollectibles ?? [],
      stampedIds: slot?.stampedCollectibles ?? [],
      achievements: slot?.achievements ?? [],
      onReadItems: (ids) => markCollectiblesRead(ids),
      onStampItems: (ids) => {
        markCollectiblesStamped(ids);
        const stamped = new Set(activeSlot()?.slot.stampedCollectibles ?? []);
        if (isFullCollectionStamped(chapters, stamped)) {
          awardAchievement("full-collection");
        }
      },
      onReplayEndPoem: () => this.startEndPoemReplay(),
      onClosed: (lastItemId) => {
        this.collectible = null;
        if (lastItemId) markLastCollectible(lastItemId);
        const target = closeTarget;
        if (target !== null && chapters[target]) {
          this.chapter = target;
          this.kbIndex = null;
          this.kbContext = 0;
          this.syncKbdMode();
        }
        this.refreshContent();
        guide.notifyLevelSelectReady(() =>
          this.active() && !this.collectible && !collectibleFlow.isOpen(),
        );
        this.maybeNotifyChapter2ChallengeGuide();
        if (nextGuideIdx !== null && chapters[nextGuideIdx]) {
          const ch = chapters[nextGuideIdx];
          guide.notifyNextChapterGuide(ch.id, ch.title, () =>
            Boolean(
              this.active() &&
                !this.collectible &&
                !collectibleFlow.isOpen() &&
                isChapterUnlocked(chapters, nextGuideIdx, this.clearedList()),
            ),
          );
        }
      },
    });
    // 弹窗背板下的原选关页仍可见（非离屏）：主世界渲染与舞台游走逻辑都保持实时运行、同步更新
    guide.notifyCollectiblePanelOpen(() => this.collectible !== null && !collectibleFlow.isOpen());
  }

  selectChapter(index: number): void {
    if (index >= 0 && index < levelIndex().chapters.length) {
      this.chapter = index;
      this.refreshContent();
    }
  }

  /** 新游戏建档首次进入游戏：到达选关后弹出第 1 章必须收藏品「获得新收藏品」页组 */
  requestNewGameReveal(): void {
    this.pendingAutoOpen = { chapterIndex: 0, mode: "chapter" };
  }

  /** 退出关卡回选关的被动自动弹窗（本次有新入库时）：按库进入焦点规则打开库 */
  requestPassiveExit(chapterIndex: number, nextGuideIndex?: number): void {
    this.pendingAutoOpen = { chapterIndex, nextGuideIndex, mode: "library" };
  }

  /** 退出关卡回选关但本次无新收藏品：只把选关页落到指定章，不弹收藏品窗 */
  requestReturnChapter(chapterIndex: number, nextGuideIndex?: number): void {
    this.returnChapterIndex = chapterIndex;
    this.returnNextGuideIndex = nextGuideIndex ?? null;
  }

  layout(): void {
    super.layout();
    this.collectible?.layout();
    this.poem?.tick(performance.now());
  }

  cameraTarget() {
    return () => boundsOfTiles(this.tiles);
  }

  characters(): CharacterSpec[] {
    return SPECS;
  }

  bounds(): Rect {
    return boundsOfTiles(this.tiles);
  }

  solidCells() {
    return solidCellsOfTiles(this.tiles);
  }

  terrains(): TerrainSpec[] {
    const group = makeTerrain(this.tiles);
    for (const block of [
      ...this.chapterButtons,
      ...this.mainButtons,
      ...this.challengeButtons,
      this.homeButton,
      this.collectibleButton,
    ]) {
      group.add(block.object);
    }
    return [{ mapId: MAIN_MAP_ID, group }];
  }

  onSwapIn(stage: Stage): void {
    stage.world.removeBoxesExcept(new Set());
    stage.world.setConveyors([]);
    stage.world.setFlags([]);
    // 从终末之诗重播返回时，在黑场盖满后再恢复被隐藏的页面元素与键位提示，避免淡出期闪现
    for (const el of this.hiddenForPoem) {
      el.style.visibility = "";
      el.style.pointerEvents = "";
    }
    this.hiddenForPoem = [];
    this.setHintsVisible(true);
    // 带被动弹窗指令回选关时直接落在请求章节：slot.current 可能已被 recordLevelCleared 推到下一章，
    // 先用它会导致清章后选关页短暂跳到下一章、关窗又恢复
    const reqChapter = this.pendingAutoOpen?.chapterIndex ?? this.returnChapterIndex;
    this.chapter =
      reqChapter != null && levelIndex().chapters[reqChapter]
        ? reqChapter
        : this.chapterOfCurrent();
    this.refreshContent();
  }

  /** 当前进度所在章节（当前关可以是挑战关：经全量文件名匹配）。 */
  private chapterOfCurrent(): number {
    const current = activeSlot()?.slot.current;
    if (!current) return Math.min(this.chapter, Math.max(0, levelIndex().chapters.length - 1));
    const i = levelIndex().chapters.findIndex((chapter) =>
      [...chapter.levels, ...(chapter.challenges ?? [])].some((file) => levelUrl(file) === current),
    );
    return i >= 0 ? i : 0;
  }

  onArrive(): void {
    this.collectibleButton.setUnreadLamp(this.hasUnreadLamp());
    this.kbIndex = null;
    this.kbContext = 0;
    this.syncKbdMode();
    this.kbContexts = [this.kbButtonList().map((button) => button.kbItem())];
    this.finishArrivalFlows();
  }

  private finishArrivalFlows(): void {
    this.consumePendingAutoOpen();
    this.returnChapterIndex = null;
    const nextIdx = this.returnNextGuideIndex;
    this.returnNextGuideIndex = null;
    if (!this.collectible && !collectibleFlow.isOpen()) {
      if (nextIdx !== null && levelIndex().chapters[nextIdx]) {
        const ch = levelIndex().chapters[nextIdx];
        guide.notifyNextChapterGuide(ch.id, ch.title, () =>
          Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen() && isChapterUnlocked(levelIndex().chapters, nextIdx, this.clearedList())),
        );
      }
      guide.notifyLevelSelectReady(() =>
        Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen()),
      );
      this.maybeNotifyChapter2ChallengeGuide();
      this.maybeNotifyButtonLampGuide();
    }
    this.prefetchCurrentChapterLow();
  }

  onDepart(): void {
    this.pendingAutoOpen = null;
    this.returnChapterIndex = null;
    this.returnNextGuideIndex = null;
    this.postModalChapter = null;
    this.nextGuideIndex = null;
    this.collectible?.dispose();
    this.collectible = null;
    this.poem?.dispose();
    this.poem = null;
    this.buttonGroup.clearPending();
    for (const button of [
      ...this.chapterButtons,
      ...this.mainButtons,
      ...this.challengeButtons,
      this.homeButton,
      this.collectibleButton,
    ]) {
      button.resetHover();
    }
    guide.dismissForSceneChange();
  }

  /** 键盘焦点列表（单上下文）：左列 10 章节按钮，右列 6 主线 + 6 挑战 + 主菜单/收藏品。 */
  private kbButtonList(): ButtonBlock[] {
    return [
      ...this.chapterButtons,
      ...this.mainButtons,
      ...this.challengeButtons,
      this.homeButton,
      this.collectibleButton,
    ];
  }

  /**
   * 选关页方向导航：单上下文空间网格。
   * - 右侧 2×3 主线 + 2×3 挑战 + 2×1 底部按钮按所在列（左列/右列）与行位置上下左右；
   *   左右列同一行互换，列间跨区从右区左列向左回到章节列表。
   * - 从右侧任何区域跨区返回章节列表时，焦点一律落在当前页面章节（this.chapter）
   *   对应的章节按钮上，而不是几何位置碰巧同排的按钮。
   */
  protected kbNavigate(event: KeyboardEvent): boolean {
    if (this.busy()) return false;
    const km = loadSettings().keymap;
    const key = event.key.toLowerCase();
    const is = (action: "up" | "down" | "left" | "right" | "confirm") =>
      key === km[action].toLowerCase();

    const items = this.kbContexts[0] ?? [];
    if (items.length === 0) return false;

    if (is("confirm")) {
      const item = this.kbIndex !== null ? items[this.kbIndex] : undefined;
      if (item && !item.disabled?.()) {
        event.preventDefault();
        item.click();
        return true;
      }
      return false;
    }

    const dir = is("up")
      ? { x: 0, y: -1 }
      : is("down")
        ? { x: 0, y: 1 }
        : is("left")
          ? { x: -1, y: 0 }
          : is("right")
            ? { x: 1, y: 0 }
            : null;
    if (!dir) return false;
    event.preventDefault();

    const chapterCount = this.chapterButtons.length;
    const enabled = (i: number) => i >= 0 && i < items.length && !items[i].disabled?.();
    const posOf = (i: number) => items[i].pos ?? { x: 0, y: 0 };
    // 右区列号：左列（x=9）为 0，右列（x=13）为 1；左区章节为 -1
    const colOf = (i: number) => (i < chapterCount ? -1 : posOf(i).x < 11 ? 0 : 1);
    const fallbackChapter = () =>
      enabled(this.chapter) ? this.chapter : Math.max(0, items.findIndex((_, i) => i < chapterCount && enabled(i)));

    let from = this.kbIndex;
    if (from === null || !enabled(from)) {
      from = fallbackChapter();
      if (from >= 0 && enabled(from)) this.applyKbFocus(from);
      return true;
    }

    const fromPos = posOf(from);
    const fromChapter = from < chapterCount;
    const fromCol = colOf(from);
    let target: number | null = null;

    if (dir.x < 0) {
      if (!fromChapter) {
        if (fromCol === 1) {
          const leftPeer = items.findIndex(
            (_, i) => i >= chapterCount && colOf(i) === 0 && posOf(i).y === fromPos.y && enabled(i),
          );
          target = leftPeer >= 0 ? leftPeer : from;
        } else {
          target = fallbackChapter();
        }
      }
    } else if (dir.x > 0) {
      if (fromChapter) {
        // 进入右区左列中纵向离当前行最近的可点按钮
        let best = -1;
        let bestDy = Infinity;
        items.forEach((_, i) => {
          if (i < chapterCount || colOf(i) !== 0 || !enabled(i)) return;
          const dy = Math.abs(posOf(i).y - fromPos.y);
          if (dy < bestDy) {
            bestDy = dy;
            best = i;
          }
        });
        target = best >= 0 ? best : from;
      } else if (fromCol === 0) {
        const rightPeer = items.findIndex(
          (_, i) => i >= chapterCount && colOf(i) === 1 && posOf(i).y === fromPos.y && enabled(i),
        );
        target = rightPeer >= 0 ? rightPeer : from;
      }
    } else {
      // 上下：同列内最近的下一个可用按钮（章节列只走章节列，右区列只走右区同列）
      let best = -1;
      let bestDy = Infinity;
      items.forEach((_, i) => {
        if (!enabled(i)) return;
        const sameLane = fromChapter ? i < chapterCount : i >= chapterCount && colOf(i) === fromCol;
        if (!sameLane) return;
        const oy = posOf(i).y - fromPos.y;
        if (dir.y * oy <= 0) return;
        if (Math.abs(oy) < bestDy) {
          bestDy = Math.abs(oy);
          best = i;
        }
      });
      target = best >= 0 ? best : from;
    }

    if (target !== null && target !== from && enabled(target)) this.applyKbFocus(target);
    return true;
  }

  private applyKbFocus(index: number): void {
    const items = this.kbContexts[0] ?? [];
    this.blurKb();
    for (const item of items) item.leave?.();
    this.kbContext = 0;
    this.kbIndex = index;
    const item = items[index];
    if (!item || item.disabled?.()) {
      this.syncKbdMode();
      return;
    }
    item.el?.classList.add("kb-focus");
    item.hover();
    this.syncKbdMode();
  }

  /** 从「终末之诗」藏品卡重温完整的终末之诗演出；播完或跳过后走标准黑场转场回到选关页。 */
  private startEndPoemReplay(): void {
    if (this.poem || !this.active()) return;
    this.stage.cancelInteraction();
    this.stage.clearJobs();
    this.blurKb();
    guide.dismissForSceneChange();
    this.setHintsVisible(false);
    this.hiddenForPoem = Array.from(this.layer.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement,
    );
    // 滚出前保留按钮文字投影，仅禁点击，避免点击变速时误点选关按钮
    for (const el of this.hiddenForPoem) el.style.pointerEvents = "none";
    audio.playMusic("p003");
    const poem = new EndPoem(
      this.stage,
      this.layer,
      [MAIN_MAP_ID],
      (info) => {
        if (this.poem !== poem) return;
        this.poem = null;
        if (info?.untouched) awardAchievement("read-every-word");
        // 诗滚到哪里，选关岛就在哪里出现：把角色与镜头平移到选关岛旁，转场走位只剩短程
        const bounds = this.bounds();
        const charsRect = this.stage.charactersRect();
        this.stage.shiftChars({
          x: Math.round((bounds.minX + bounds.maxX) / 2 - (charsRect.minX + charsRect.maxX) / 2),
          y: Math.round((bounds.minY + bounds.maxY) / 2 - (charsRect.minY + charsRect.maxY) / 2),
        });
        // 角色已平移到选关岛旁，而原选关岛地形还在场上：对直渲隐藏全部地图（角色保持可见），
        // 否则黑场淡入期间会闪回放大的选关岛；DOM 与键位提示延后到 onSwapIn 黑场盖满后恢复
        this.stage.world.hideAllMaps(this.stage.charIds());
        poem.dispose();
        this.manager.reenter(this);
      },
      () => {
        // 选关岛完全滚出顶缘后再隐藏其 DOM，避免中途文字突然消失留空壳
        for (const el of this.hiddenForPoem) el.style.visibility = "hidden";
      },
    );
    this.poem = poem;
    poem.begin();
  }

  onKey(event: KeyboardEvent): void {
    if (!this.manager.isActive(this)) return;
    if (this.poem) {
      event.preventDefault();
      if (event.repeat) return;
      const back = loadSettings().keymap.back;
      if (event.key.toLowerCase() === back.toLowerCase()) this.poem.skip();
      else this.poem.toggleSpeed();
      return;
    }
    if (collectibleFlow.isOpen()) {
      event.preventDefault();
      return;
    }
    if (this.collectible) {
      this.collectible.handleKey(event);
      return;
    }
    const key = event.key.toLowerCase();
    const km = loadSettings().keymap;
    if (key === km.back.toLowerCase()) {
      event.preventDefault();
      this.homeButton.click();
      return;
    }
    this.kbNavigate(event);
  }
}
