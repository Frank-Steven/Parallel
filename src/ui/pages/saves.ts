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
import { SAVE_SLOT_COUNT, activeSlot, deleteSaveSlot, keyName, latestSave, loadSaves, loadSettings, recordLevelStarted, setActiveSlot, startNewGame } from "../store";
import { firstLevelUrl, levelName } from "../levels";
import { ButtonBlock } from "../blocks/button";
import { guide } from "../guide";
import { audio } from "../../audio";
import type { MusicKey } from "../../audio/music";
import { ButtonGroup } from "../blocks/group";
import type { LevelSelectPage } from "./level-select";
import { TextBlock } from "../blocks/text";
import { ConfirmChainModal } from "../confirm-dialog";

/**
 * 存档岛（与主菜单同为 11×11，同址换岛）：多个存档槽位块，槽块显示
 * 槽名与进度（关卡名 · 最后更新时间），空槽显示「空存档 / 开始新游戏」。
 * 点击槽块后角色挤压、块闪一下，该槽成为活动存档——停留在存档页，
 * 变化的只是活动槽（空槽在此初始化为新游戏：解锁第一关）；
 * 底部「删除存档」（左）与「返回」（右）并列且两端对齐槽块左右边界（x2 与 x8）。
 * 点「删除存档」直接对当前点亮（活动）的槽位弹出连续三次确认，确认完才真删。
 * 主菜单「新游戏」路由过来时进入选槽模式：选槽后覆盖该槽为全新进度，
 * 改走第一章选关面板并弹收藏品窗。
 */

/** 槽块占岛内侧 2–8 列；底部删除与返回两按钮在 x2–8 内两端分散对齐 */
const SLOT_RECTS: Rect[] = Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => ({
  minX: 2,
  minY: 3 + i,
  maxX: 8,
  maxY: 3 + i,
}));
const DELETE_RECT: Rect = { minX: 2, minY: 7, maxX: 4, maxY: 7 };
const BACK_RECT: Rect = { minX: 6, minY: 7, maxX: 8, maxY: 7 };

const SPECS: CharacterSpec[] = [
  {
    id: "A",
    spawn: { x: 2, y: 8 },
    target: { minX: 1, minY: 8, maxX: 4, maxY: 9 },
    // 闲置游走只在底部两行（避开标题与槽块上的文字）
    region: { minX: 1, minY: 8, maxX: 9, maxY: 9 },
  },
  {
    id: "B",
    spawn: { x: 8, y: 8 },
    target: { minX: 6, minY: 8, maxX: 9, maxY: 9 },
    region: { minX: 1, minY: 8, maxX: 9, maxY: 9 },
  },
];

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class SavesPage extends Page {
  readonly music: MusicKey = "p001";
  private readonly tiles: string[];
  private readonly slotButtons: ButtonBlock[];
  private readonly deleteButton: ButtonBlock;
  private readonly backButton: ButtonBlock;
  private readonly buttonGroup = new ButtonGroup(this);
  /** 新游戏选槽模式（主菜单「新游戏」进入）：选槽后覆盖该槽并进入第一章选关（自动弹首开收藏品卡） */
  private pickingNewGame = false;
  private deleteConfirm: ConfirmChainModal | null = null;

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "saves");
    this.tiles = islandTiles(11, 11, (x, y) =>
      [...SLOT_RECTS, DELETE_RECT, BACK_RECT].some((r) => containsCell(r, { x, y })),
    );

    new TextBlock(this, "title", { minX: 1, minY: 1, maxX: 9, maxY: 1 }, "存 档", "normal");

    this.slotButtons = SLOT_RECTS.map(
      (rect, i) =>
        new ButtonBlock(this, {
          id: `slot:${i}`,
          rect,
          text: "",
          group: this.buttonGroup,
          detail: () => this.slotDetail(i),
          detailSide: true,
          // 点亮 = 当前活动存档槽
          lit: () => activeSlot()?.index === i,
          action: () => this.clickSlot(i),
        }),
    );
    this.deleteButton = new ButtonBlock(this, {
      id: "delete",
      rect: DELETE_RECT,
      text: "删除存档",
      group: this.buttonGroup,
      action: () => this.clickDeleteButton(),
    });
    this.backButton = new ButtonBlock(this, {
      id: "back",
      rect: BACK_RECT,
      text: "返回",
      group: this.buttonGroup,
      action: () => this.goBack(),
    });

    this.addHint(() => {
      const km = loadSettings().keymap;
      return [
        kbd(keyName(km.up)),
        kbd(keyName(km.down)),
        " 选择 · ",
        kbd(keyName(km.confirm)),
        " 确认 · ",
        kbd(keyName(km.back)),
        " 返回",
      ];
    });
  }

  /** 槽块文字：名称行 + 进度行（每次亮起随存档刷新）。 */
  private slotText(i: number): string {
    return loadSaves()[i] ? `存档 ${i + 1}` : "空存档";
  }

  private slotDetail(i: number): string {
    const slot = loadSaves()[i];
    return slot ? `${levelName(slot.current)} · ${formatTime(slot.updatedAt)}` : "开始新游戏";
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
    for (const block of [...this.slotButtons, this.deleteButton, this.backButton]) group.add(block.object);
    return [{ mapId: MAIN_MAP_ID, group }];
  }

  /** 进入新游戏选槽模式（主菜单「新游戏」路由过来时调用）。 */
  beginNewGamePick(): void {
    this.pickingNewGame = true;
    this.manager.toast("选择一个槽位存放新游戏");
  }

  onSwapIn(stage: Stage): void {
    stage.world.removeBoxesExcept(new Set());
    stage.world.setConveyors([]);
    stage.world.setFlags([]);
    // 黑场掩护下刷新存档文字（可能刚打完一关回来）：揭示时内容已就位，
    // 不能等亮起后再刷——那会让槽位文字在揭示后空窗一拍才出现
    this.refreshSlots();
  }

  private refreshSlots(): void {
    this.slotButtons.forEach((button, i) => button.setText(this.slotText(i)));
    for (const button of [...this.slotButtons, this.deleteButton, this.backButton]) button.refresh();
  }

  onArrive(): void {
    this.kbIndex = null;
    this.syncKbdMode();
    this.kbContexts = [[...this.slotButtons, this.deleteButton, this.backButton].map((button) => button.kbItem())];
    guide.notifySavesOverview(() => this.active());
    guide.notifySavesArrive(() => this.active(), () => this.pickingNewGame);
  }

  onDepart(): void {
    guide.dismissForSceneChange();
    this.pickingNewGame = false;
    this.deleteConfirm?.disposeSilent();
    this.deleteConfirm = null;
    this.buttonGroup.clearPending();
    for (const button of [...this.slotButtons, this.deleteButton, this.backButton]) button.resetHover();
  }

  /**
   * 点击槽位：新游戏选槽模式下覆盖该槽为全新进度并进入第一章选关面板
   * （进入第一章选关并自动弹出新卡入册窗）；否则该槽成为活动存档并停留在本页
   * （空槽在此初始化为新游戏）。
   */
  private clickSlot(index: number): void {
    audio.play("saveConfirm", { cooldown: 0.1 });
    if (this.pickingNewGame) {
      this.pickingNewGame = false;
      startNewGame(index, firstLevelUrl());
      this.later(() => {
        this.manager.sceneNamed<LevelSelectPage>("levels")?.requestNewGameReveal();
        this.manager.goTo("levels");
      }, NAV_DELAY_MS);
      return;
    }
    const slot = loadSaves()[index];
    setActiveSlot(index);
    if (!slot) recordLevelStarted(firstLevelUrl());
    // 停留本页：刷新槽名/进度行与点亮态
    this.refreshSlots();
    this.manager.toast(slot ? `已选择存档 ${index + 1}` : `存档 ${index + 1}：新游戏已开始`);
  }

  private clickDeleteButton(): void {
    if (this.pickingNewGame) {
      this.manager.toast("正在新游戏选槽，先选槽或按返回退出", "denied");
      return;
    }
    if (this.deleteConfirm && !this.deleteConfirm.isClosed) return;
    if (loadSaves().every((slot) => !slot)) {
      this.manager.toast("当前没有可删除的存档", "denied");
      return;
    }
    // 沿用当前点亮（活动）槽位；活动槽未设置时退回最近更新的槽位
    const target = activeSlot()?.index ?? latestSave()?.index ?? null;
    if (target === null) {
      this.manager.toast("当前没有选中的存档槽", "denied");
      return;
    }
    if (!loadSaves()[target]) {
      this.manager.toast(`存档 ${target + 1} 是空槽，无需删除`, "denied");
      return;
    }
    this.beginDeleteConfirm(target);
  }

  private goBack(): void {
    this.later(() => this.manager.goTo("menu"), NAV_DELAY_MS);
  }

  private beginDeleteConfirm(index: number): void {
    const slot = loadSaves()[index];
    if (!slot) return;
    const slotLabel = `存档 ${index + 1}`;
    const curName = levelName(slot.current);
    this.deleteConfirm = new ConfirmChainModal({
      steps: [
        {
          title: `删除${slotLabel}？`,
          text: `你准备删除「${slotLabel}」（当前进度：${curName}）。删除后这个槽位会变回空存档。`,
          confirmLabel: "继续确认",
        },
        {
          title: "删除后无法恢复",
          text: `该槽位的关卡进度、章节印章和已读记录都会一起清空，而且不能撤销。真的还要继续吗？`,
          confirmLabel: "我知道后果，继续",
        },
        {
          title: `最后确认：永久清空${slotLabel}`,
          text: `这是最后一次确认。点击「永久删除」后，「${slotLabel}」立即被清空且无法找回。`,
          confirmLabel: "永久删除",
          danger: true,
        },
      ],
      onComplete: () => {
        this.deleteConfirm = null;
        deleteSaveSlot(index);
        this.refreshSlots();
        audio.play("saveConfirm", { cooldown: 0.1 });
        this.manager.toast(`已删除「${slotLabel}」`);
      },
      onCancel: () => {
        this.deleteConfirm = null;
        this.manager.toast("已取消删除");
      },
    });
  }

  onKey(event: KeyboardEvent): void {
    if (this.deleteConfirm && !this.deleteConfirm.isClosed) {
      this.deleteConfirm.handleKey(event);
      return;
    }
    const key = event.key.toLowerCase();
    const km = this.settings.keymap;
    // 返回只用键位定义中的绑定键（本页所有按键控制都在键位定义里）
    if (key === km.back.toLowerCase()) {
      if (this.pickingNewGame) {
        this.pickingNewGame = false;
        this.refreshSlots();
        return;
      }
      this.backButton.click();
      return;
    }
    this.kbNavigate(event);
  }
}
