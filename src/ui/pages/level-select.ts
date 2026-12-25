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
import { chapterAllFiles, isChallengeLevel, levelIndex, levelTitle, levelUrl } from "../levels";
import { activeSaveLabel, activeSlot, keyName, loadSettings } from "../store";
import { ButtonBlock } from "../blocks/button";
import { ButtonGroup } from "../blocks/group";
import { TextBlock } from "../blocks/text";
import { audio } from "../../audio";
import type { MusicKey } from "../../audio/music";

/**
 * 关卡选择岛（与设置岛同构加高，17×13）：左侧栏是章节列表（角色 A 住侧栏区），
 * 右侧内容区是当前章节的关卡网格（角色 B 住内容区），两边以实墙隔开。
 * 关卡块显示关卡名与进度（已通关点亮 / 进行中 / 未解锁）；点击已解锁的关卡，
 * 角色挤压后进入该关。解锁按章节：本章首关到达后，同章的关可直接连跳；
 * 未到章节的关挤压照常、生效时提示「先通关前面的关卡」。
 * 侧栏顶部显示当前存档（槽位 · 进行到的关卡）。
 * 返回块走回主菜单岛（关卡进度是主菜单的二级菜单）。进度随活动存档每次换入重读
 * （黑场掩护下刷新，揭示时内容已就位）。
 */

// 岛屿高度随章节数与槽位数自适应（10 章 / 最多 10 关 = 17×15）：
// 侧栏走廊 x1–5（N 个章节块 + 返回块纵排），隔墙 x=6，内容区 x7–15（按钮左右各空一格）
const chapterRect = (index: number): Rect => ({ minX: 2, minY: 2 + index, maxX: 4, maxY: 2 + index });

function buildGridRects(rows: number): Rect[] {
  const rects: Rect[] = [];
  for (let row = 0; row < rows; row++) {
    for (const x of [8, 12]) {
      rects.push({ minX: x, minY: 3 + row * 2, maxX: x + 2, maxY: 4 + row * 2 });
    }
  }
  return rects;
}

export class LevelSelectPage extends Page {
  readonly music: MusicKey = "p001";
  private readonly tiles: string[];
  private readonly specs: CharacterSpec[];
  private readonly gridRects: Rect[];
  private readonly saveLabel: TextBlock;
  private readonly chapterTitle: TextBlock;
  private readonly chapterButtons: ButtonBlock[];
  private readonly levelButtons: ButtonBlock[];
  private readonly backButton: ButtonBlock;
  private readonly buttonGroup = new ButtonGroup(this);
  private chapter = 0;

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "levels");
    const index = levelIndex();
    const maxSlots = Math.max(
      8,
      ...index.chapters.map((ch) => chapterAllFiles(ch).length),
    );
    const gridRows = Math.ceil(maxSlots / 2);
    this.gridRects = buildGridRects(gridRows);
    const backY = Math.max(2 + index.chapters.length, 3 + gridRows * 2 - 1);
    const floorY = backY + 1;
    const height = floorY + 2;
    const divider: Rect = { minX: 6, minY: 1, maxX: 6, maxY: floorY };
    const backRect: Rect = { minX: 2, minY: backY, maxX: 4, maxY: backY };

    this.specs = [
      {
        id: "A",
        spawn: { x: 1, y: floorY },
        // 转场站位只在最底行：上面一行有「返回」按钮，不能站上按钮
        target: { minX: 1, minY: floorY, maxX: 5, maxY: floorY },
        region: { minX: 1, minY: 1, maxX: 5, maxY: floorY },
      },
      {
        id: "B",
        spawn: { x: 13, y: floorY },
        target: { minX: 7, minY: floorY, maxX: 15, maxY: floorY },
        region: { minX: 7, minY: 1, maxX: 15, maxY: floorY },
      },
    ];

    this.tiles = islandTiles(17, height, (x, y) => {
      if (containsCell(divider, { x, y })) return true;
      if (containsCell(backRect, { x, y })) return true;
      if (index.chapters.some((_, i) => containsCell(chapterRect(i), { x, y }))) return true;
      return this.gridRects.some((r) => containsCell(r, { x, y }));
    });

    // 侧栏顶部：当前存档（槽位 · 进行到的关卡），随进度刷新
    this.saveLabel = new TextBlock(
      this,
      "save",
      { minX: 1, minY: 1, maxX: 5, maxY: 1 },
      "",
      "secondary",
    );

    // 内容区顶部：当前章节标题
    this.chapterTitle = new TextBlock(
      this,
      "chapter-title",
      { minX: 7, minY: 1, maxX: 15, maxY: 1 },
      "",
      "normal",
    );

    // 侧栏：章节块（点亮 = 当前章；短名防溢出，完整标题在内容区顶部）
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
    this.backButton = new ButtonBlock(this, {
      id: "back",
      rect: backRect,
      text: "返回",
      group: this.buttonGroup,
      // 原路返回：关卡进度是主菜单的二级菜单
      action: () => this.later(() => this.manager.goTo("menu"), NAV_DELAY_MS),
    });

    // 内容区：关卡网格（槽位数固定，随章节换内容；空槽显示「敬请期待」）
    // 键盘按控件实际位置空间导航（见 page.kbNavigate）：区域内方向到头时
    // 该方向上若还有别的区域（侧栏 ↔ 内容区）则直接跳过去
    this.levelButtons = this.gridRects.map(
      (rect, i) =>
        new ButtonBlock(this, {
          id: `level:${i}`,
          rect,
          text: "",
          group: this.buttonGroup,
          detail: () => this.slotDetail(i),
          lit: () => this.slotCleared(i),
          action: () => this.clickLevel(i),
        }),
    );

    this.addHint(() => {
      const km = loadSettings().keymap;
      return [
        kbd(keyName(km.reset)),
        " 切换区域 · ",
        kbd(keyName(km.up)),
        kbd(keyName(km.left)),
        kbd(keyName(km.down)),
        kbd(keyName(km.right)),
        " 选择 · ",
        kbd(keyName(km.confirm)),
        " 确认 · ",
        kbd(keyName(km.back)),
        " 返回",
      ];
    });
  }

  /** 槽位对应的关卡 URL（主线在前、挑战关在后；超出当前章的关卡数为 null = 空槽）。 */
  private slotUrl(i: number): string | null {
    const chapter = levelIndex().chapters[this.chapter];
    if (!chapter) return null;
    const file = chapterAllFiles(chapter)[i];
    return file ? levelUrl(file) : null;
  }

  /**
   * 槽位是否可进入：解锁按章节——第一章始终解锁；其余章节要求上一章的
   * 全部主线关卡都已通关（挑战关不阻塞下一章解锁）。章节一旦解锁，同章的
   * 主线关与挑战关均可直接进入。
   */
  private slotUnlocked(i: number): boolean {
    const url = this.slotUrl(i);
    if (!url) return false;
    if (this.chapter === 0) return true;
    const previous = levelIndex().chapters[this.chapter - 1];
    if (!previous) return false;
    const cleared = activeSlot()?.slot.cleared ?? [];
    return previous.levels.every((file) => cleared.includes(levelUrl(file)));
  }

  private slotCleared(i: number): boolean {
    const url = this.slotUrl(i);
    return url !== null && (activeSlot()?.slot.cleared.includes(url) ?? false);
  }

  private slotDetail(i: number): string {
    const url = this.slotUrl(i);
    if (!url) return "";
    if (!this.slotUnlocked(i)) return "未解锁";
    const slot = activeSlot()?.slot;
    if (slot?.cleared.includes(url)) return isChallengeLevel(url) ? "★ 已通关" : "已通关";
    if (slot?.current === url) return isChallengeLevel(url) ? "★ 进行中" : "进行中";
    return isChallengeLevel(url) ? "★ 挑战" : "";
  }

  /** 换章节：侧栏点亮与关卡网格内容即时刷新（不涉及地形，不黑场）。 */
  private switchChapter(i: number): void {
    if (i === this.chapter) return;
    audio.play("chapter", { cooldown: 0.08 });
    this.chapter = i;
    this.refreshContent();
  }

  /** 点击关卡：已解锁则进入；未解锁挤压照常、生效时提示。 */
  private clickLevel(i: number): void {
    const url = this.slotUrl(i);
    if (!url) return; // 空槽：挤压与闪烁照常，没有后续
    if (!this.slotUnlocked(i)) {
      this.manager.toast("通关上一章的全部主线关卡后解锁", "denied");
      return;
    }
    this.later(() => void this.manager.startLevel(url), NAV_DELAY_MS);
  }

  /** 章节标题与关卡网格文字随章节/进度刷新（每次亮起与换章时调用）。 */
  private refreshContent(): void {
    const index = levelIndex();
    const chapter = index.chapters[this.chapter];
    this.saveLabel.setText(activeSaveLabel() ?? "无存档");
    this.chapterTitle.setText(chapter?.title ?? "");
    this.levelButtons.forEach((button, i) => {
      const url = this.slotUrl(i);
      button.setText(url ? levelTitle(url) : "敬请期待");
      button.setDimmed(!url);
      button.refresh();
    });
    for (const button of this.chapterButtons) button.refresh();
  }

  cameraTarget() {
    return () => boundsOfTiles(this.tiles);
  }

  characters(): CharacterSpec[] {
    return this.specs;
  }

  bounds(): Rect {
    return boundsOfTiles(this.tiles);
  }

  solidCells() {
    return solidCellsOfTiles(this.tiles);
  }

  terrains(): TerrainSpec[] {
    const group = makeTerrain(this.tiles);
    for (const block of [...this.chapterButtons, ...this.levelButtons, this.backButton]) {
      group.add(block.object);
    }
    return [{ mapId: MAIN_MAP_ID, group }];
  }

  onSwapIn(stage: Stage): void {
    stage.world.removeBoxesExcept(new Set());
    stage.world.setConveyors([]);
    stage.world.setFlags([]);
    // 黑场掩护下刷新进度文字（可能刚打完一关回来）：揭示时内容已就位，
    // 不能等亮起后再刷——那会让按钮在揭示后空窗一拍才出字
    this.chapter = this.chapterOfCurrent();
    this.refreshContent();
  }

  /** 当前进行到的关卡所在章节（无存档或无进行中关卡时保持现章节）。 */
  private chapterOfCurrent(): number {
    const current = activeSlot()?.slot.current;
    if (!current) return this.chapter;
    const i = levelIndex().chapters.findIndex((chapter) =>
      chapterAllFiles(chapter).some((file) => levelUrl(file) === current),
    );
    return i >= 0 ? i : this.chapter;
  }

  onArrive(): void {
    this.kbIndex = null;
    this.syncKbdMode();
    this.kbContexts = [
      [...this.chapterButtons, this.backButton].map((button) => button.kbItem()),
      this.levelButtons.map((button) => button.kbItem()),
    ];
  }

  onDepart(): void {
    this.buttonGroup.clearPending();
    for (const button of [...this.chapterButtons, ...this.levelButtons, this.backButton]) {
      button.resetHover();
    }
  }

  /** 键盘导航起点：忘记高亮位置后回到当前章节对应的侧栏按钮（而不是永远第一章）。 */
  protected kbStartIndex(context: number): number {
    return context === 0 ? this.chapter : 0;
  }

  onKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    const km = this.settings.keymap;
    // 返回只用键位定义中的绑定键（本页所有按键控制都在键位定义里）
    if (key === km.back.toLowerCase()) {
      this.backButton.click();
      return;
    }
    this.kbNavigate(event);
  }
}
