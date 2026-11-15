import * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { UiScene } from "../scene";
import type { SceneManager } from "../scene";
import { perimeterWalls } from "../stage";
import type { Region, Stage } from "../stage";
import { ACCENT, BLOCK_BORDER, makeBlock, makeTerrain } from "../theme";
import type { BlockMats } from "../theme";
import { loadProgress } from "../store";
import "../menu.css";

/**
 * 存档选择岛（与主菜单同为 11×11，同址重叠）：存档块显示当前进度
 * （关卡与时间），点击后角色挤压存档块、块闪一下，然后转场进入关卡；
 * 返回块回主菜单岛。没有存档时点击存档块无反应。
 */

const BOUNDS = { minX: 5, minY: 0, maxX: 15, maxY: 10 };
const SLOT_CELL: Vec2 = { x: 10, y: 4 };
const LOAD_BACK_CELL: Vec2 = { x: 10, y: 6 };
const MENU_BLOCK_W = 4.6;

const VIEW = { center: { x: 10, y: 5 }, h: 5.5 };
const SPAWNS: [Vec2, Vec2] = [
  { x: 7, y: 8 },
  { x: 13, y: 8 },
];
const TARGETS: [Region, Region] = [
  { minX: 6, minY: 8, maxX: 9, maxY: 9 },
  { minX: 11, minY: 8, maxX: 14, maxY: 9 },
];
const REGION: Region = { minX: 6, minY: 1, maxX: 14, maxY: 9 };

export class LoadMenuScene extends UiScene {
  readonly spawns = SPAWNS;
  readonly targets = TARGETS;
  readonly regions: [Region, Region] = [REGION, REGION];
  readonly view = VIEW;

  private readonly group: THREE.Group;
  private readonly slotBlock: ReturnType<typeof makeBlock>;
  private readonly backBlock: ReturnType<typeof makeBlock>;
  private readonly slotInfo: HTMLElement;
  private readonly slotNote: HTMLElement;

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "load");
    this.group = makeTerrain(
      BOUNDS.maxX - BOUNDS.minX + 1,
      BOUNDS.maxY - BOUNDS.minY + 1,
      perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
      { x: BOUNDS.minX, y: BOUNDS.minY },
    );
    this.slotBlock = makeBlock(MENU_BLOCK_W, 0.66);
    this.slotBlock.group.position.set(SLOT_CELL.x, 0, SLOT_CELL.y);
    this.group.add(this.slotBlock.group);
    this.backBlock = makeBlock(MENU_BLOCK_W, 0.66);
    this.backBlock.group.position.set(LOAD_BACK_CELL.x, 0, LOAD_BACK_CELL.y);
    this.group.add(this.backBlock.group);

    const title = this.label("读取进度", { x: 11, y: 2 }, "center");
    title.classList.add("load-title");
    this.slotInfo = this.label("", SLOT_CELL, "center");
    this.slotInfo.classList.add("menu-option");
    this.slotNote = this.label("", { x: SLOT_CELL.x, y: SLOT_CELL.y + 0.75 }, "center");
    this.slotNote.classList.add("setting-note");
    const backLabel = this.label("返回", LOAD_BACK_CELL, "center");
    backLabel.classList.add("menu-option");

    const hoverBlock = (block: BlockMats, on: boolean) => {
      if (!this.stage.isPulsing(block.borderMat)) {
        block.borderMat.color.copy(on ? ACCENT : BLOCK_BORDER);
      }
    };
    this.catcher(SLOT_CELL, 5, {
      hover: () => {
        if (!this.manager.isActive(this)) return;
        this.kbIndex = null;
        hoverBlock(this.slotBlock, true);
        this.stage.walkAround(SLOT_CELL);
      },
      leave: () => hoverBlock(this.slotBlock, false),
      click: () => this.clickSlot(),
    });
    this.catcher(LOAD_BACK_CELL, 5, {
      hover: () => {
        if (!this.manager.isActive(this)) return;
        this.kbIndex = null;
        hoverBlock(this.backBlock, true);
        this.stage.walkAround(LOAD_BACK_CELL);
      },
      leave: () => hoverBlock(this.backBlock, false),
      click: () => this.clickBack(),
    });
  }

  solidCells(): Vec2[] {
    return [
      ...perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
      ...[SLOT_CELL.y, LOAD_BACK_CELL.y].flatMap((y) =>
        [8, 9, 10, 11, 12].map((x) => ({ x, y })),
      ),
    ];
  }

  terrain(): THREE.Group {
    return this.group;
  }

  onSwapIn(stage: Stage): void {
    stage.view.removeBoxesExcept(new Set());
    stage.view.setFlags([]);
  }

  onArrive(): void {
    const progress = loadProgress();
    this.slotInfo.textContent = progress ? `关卡 ${progress.current.split("/").pop()}` : "暂无存档";
    this.slotNote.textContent = progress ? new Date(progress.updatedAt).toLocaleString() : "";
    this.kbIndex = null;
    this.kbItems = [
      { hover: () => this.stage.walkAround(SLOT_CELL), click: () => this.clickSlot() },
      { hover: () => this.stage.walkAround(LOAD_BACK_CELL), click: () => this.clickBack() },
    ];
  }

  onDepart(): void {
    // 层隐藏时指针可能收不到 mouseleave：恢复悬停色（脉冲中的不动）
    for (const block of [this.slotBlock, this.backBlock]) {
      if (!this.stage.isPulsing(block.borderMat)) block.borderMat.color.copy(BLOCK_BORDER);
    }
  }

  private clickSlot(): void {
    if (!this.manager.isActive(this) || this.stage.isBusy()) return;
    const progress = loadProgress();
    if (!progress) return;
    const block = this.slotBlock;
    this.stage.startPulse(block.borderMat);
    this.stage.interact(SLOT_CELL, () => {
      this.stage.stopPulse(block.borderMat);
      block.borderMat.color.copy(BLOCK_BORDER);
      this.stage.flash(block.bgMat);
      this.later(() => void this.manager.startLevel(progress.current), 150);
    });
  }

  private clickBack(): void {
    if (!this.manager.isActive(this) || this.stage.isBusy()) return;
    const block = this.backBlock;
    this.stage.startPulse(block.borderMat);
    this.stage.interact(LOAD_BACK_CELL, () => {
      this.stage.stopPulse(block.borderMat);
      block.borderMat.color.copy(BLOCK_BORDER);
      this.stage.flash(block.bgMat);
      this.later(() => this.manager.goTo("menu"), 150);
    });
  }

  onKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    const km = this.settings.keymap;
    // Escape 始终是返回（如同方向键始终是移动备选）
    if (event.key === "Escape" || key === km.back.toLowerCase()) {
      this.clickBack();
      return;
    }
    this.kbNavigate(event);
  }
}
