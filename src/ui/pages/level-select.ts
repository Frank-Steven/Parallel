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
import {
  activeSlot,
  keyName,
  loadSettings,
  markChapterCollectibleSeen,
  markChapterStamped,
  markCollectiblesRead,
} from "../store";
import {
  chapterProgress,
  isChallengeUnlocked,
  isChapterUnlocked,
  isMainlineUnlocked,
} from "../progression";
import { ButtonBlock } from "../blocks/button";
import type { ButtonColorScheme } from "../blocks/button";
import { ButtonGroup } from "../blocks/group";
import { TextBlock } from "../blocks/text";
import { CollectibleModal } from "../collectible";
import { guide } from "../guide";
import type { CollectibleModalMode } from "../collectible";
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
  /** 被动/仪式自动弹窗关闭后要落脚的选关章节（仅 consumePendingAutoOpen 写入一次，手动打开不设置） */
  private postModalChapter: number | null = null;
  /** 本次盖章仪式新揭示的章节下标：关窗后触发「点新解锁章节切换」引导 */
  private stampRevealChapterIndex: number | null = null;
  /** 到达选关页时要执行的自动弹窗指令（只由显式来源写入一次；其余进入路径一律为 null） */
  private pendingAutoOpen:
    | { kind: "chapter-reveal"; chapterIndex: number }
    | { kind: "browse"; chapterIndex: number }
    | { kind: "stamp"; stampedIndex: number; revealIndex?: number }
    | null = null;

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
    if (
      i === this.chapter ||
      !levelIndex().chapters[i] ||
      !isChapterUnlocked(levelIndex().chapters, i, this.clearedList())
    )
      return;
    audio.play("chapter", { cooldown: 0.08 });
    this.chapter = i;
    this.refreshContent();
  }

  private clickMain(i: number): void {
    const url = this.mainUrl(i);
    if (!url || !this.mainSlotUnlocked(i)) return;
    this.later(() => void this.manager.startLevel(url), NAV_DELAY_MS);
  }

  private clickChallenge(i: number): void {
    const url = this.challengeUrl(i);
    if (!url || !this.challengeSlotUnlocked(i)) return;
    this.later(() => void this.manager.startLevel(url), NAV_DELAY_MS);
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
  }

  /** 只消费到达前显式登记的自动打开指令；无指令（如主菜单进选关、手动切章）不自动打开。 */
  private consumePendingAutoOpen(): void {
    const req = this.pendingAutoOpen;
    this.pendingAutoOpen = null;
    if (!req || this.collectible) return;
    const chapters = levelIndex().chapters;
    this.postModalChapter = null;
    this.stampRevealChapterIndex = null;
    if (req.kind === "chapter-reveal") {
      if (!chapters[req.chapterIndex]) return;
      markChapterCollectibleSeen(chapters[req.chapterIndex].id);
      this.chapter = req.chapterIndex;
      this.postModalChapter = req.chapterIndex;
      this.refreshContent();
      this.openCollectible(req.chapterIndex, "chapter-reveal");
      return;
    }
    if (req.kind === "stamp") {
      if (!chapters[req.stampedIndex]) return;
      if (req.revealIndex !== undefined && !chapters[req.revealIndex]) return;
      markChapterStamped(chapters[req.stampedIndex].id);
      if (req.revealIndex !== undefined) {
        markChapterCollectibleSeen(chapters[req.revealIndex].id);
      }
      // 关窗后选关页停留在刚通关的当前章；新解锁的下一章通过引导让玩家自己点切
      this.chapter = req.stampedIndex;
      this.postModalChapter = req.stampedIndex;
      this.stampRevealChapterIndex = req.revealIndex ?? null;
      this.refreshContent();
      this.openCollectible(this.chapter, "ceremony-stamp", req.stampedIndex, req.revealIndex);
      return;
    }
    if (!chapters[req.chapterIndex]) return;
    this.chapter = req.chapterIndex;
    this.postModalChapter = req.chapterIndex;
    this.refreshContent();
    this.openCollectible(req.chapterIndex, "browse");
  }

  private openCollectible(
    chapterIndex: number,
    mode: CollectibleModalMode = "browse",
    stampedChapterIndex?: number,
    revealChapterIndex?: number,
  ): void {
    if (this.collectible) return;
    const chapters = levelIndex().chapters;
    const closeTarget = this.postModalChapter;
    this.postModalChapter = null;
    const revealGuideIndex = mode === "ceremony-stamp" ? this.stampRevealChapterIndex : null;
    this.stampRevealChapterIndex = null;
    this.collectible = new CollectibleModal(this.layer, {
      chapters,
      names: levelIndex().names,
      cleared: this.clearedList(),
      isChapterUnlocked: (i) => isChapterUnlocked(chapters, i, this.clearedList()),
      initialChapterIndex: chapterIndex,
      mode,
      stampedChapterIndex,
      revealChapterIndex,
      readIds: activeSlot()?.slot.readCollectibles ?? [],
      onReadItems: (ids) => markCollectiblesRead(ids),
      onClosed: () => {
        this.collectible = null;
        // 被动弹窗关窗后选关页落在刚通关的当前章，键盘焦点也重置到该章
        const target = closeTarget;
        if (target !== null && chapters[target]) {
          this.chapter = target;
          this.kbIndex = null;
          this.kbContext = 0;
          this.syncKbdMode();
        }
        this.refreshContent();
        guide.notifyLevelSelectReady(() => this.active() && !this.collectible);
        if (revealGuideIndex !== null && chapters[revealGuideIndex]) {
          const ch = chapters[revealGuideIndex];
          guide.notifyNextChapterGuide(ch.id, ch.title, () =>
            Boolean(
              this.active() &&
                !this.collectible &&
                isChapterUnlocked(chapters, revealGuideIndex, this.clearedList()),
            ),
          );
        }
      },
    });
    guide.notifyCollectiblePanelOpen(() => this.collectible !== null);
  }

  /** 切章跳转接口（如主菜单/通关后指定选哪一章；未指定时取当前进度所在章）。 */
  selectChapter(index: number): void {
    if (index >= 0 && index < levelIndex().chapters.length) {
      this.chapter = index;
      this.refreshContent();
    }
  }

  /** 新游戏建档首次进入游戏：到达选关后自动弹出第一章主线收藏卡入册仪式 */
  requestNewGameReveal(): void {
    this.pendingAutoOpen = { kind: "chapter-reveal", chapterIndex: 0 };
  }

  /** 主动退出关卡回选关（或无需盖章仪式的被动退出）：到达后自动以普通翻阅打开 */
  requestExitBrowse(chapterIndex: number): void {
    this.pendingAutoOpen = { kind: "browse", chapterIndex };
  }

  /** 主线通关被动退出回选关：前几章盖印 → 新章入册；末章（无 revealIndex）只盖末章印章后关窗继续选关 */
  requestChapterStampCeremony(stampedIndex: number, revealIndex?: number): void {
    this.pendingAutoOpen = { kind: "stamp", stampedIndex, revealIndex };
  }

  layout(): void {
    super.layout();
    this.collectible?.layout();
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
    this.chapter = this.chapterOfCurrent();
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
    this.kbIndex = null;
    this.kbContext = 0;
    this.syncKbdMode();
    this.kbContexts = [this.kbButtonList().map((button) => button.kbItem())];
    this.consumePendingAutoOpen();
    guide.notifyLevelSelectReady(() => this.active() && !this.collectible);
  }

  onDepart(): void {
    this.pendingAutoOpen = null;
    this.postModalChapter = null;
    this.stampRevealChapterIndex = null;
    this.postModalChapter = null;
    this.collectible?.close();
    this.collectible = null;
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

  onKey(event: KeyboardEvent): void {
    if (!this.manager.isActive(this)) return;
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
