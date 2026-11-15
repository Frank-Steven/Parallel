import * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { UiScene } from "../scene";
import type { SceneManager } from "../scene";
import { perimeterWalls } from "../stage";
import type { Region, Stage } from "../stage";
import { ACCENT, BLOCK_BORDER, makeBlock, makeTerrain } from "../theme";
import type { BlockMats } from "../theme";
import { FIRST_LEVEL, SAVE_SLOT_COUNT, loadSaves, setActiveSlot } from "../store";
import "../menu.css";

/**
 * 存档岛（与主菜单同为 11×11，同址重叠）：多个存档槽位块，槽块显示
 * 关卡与时间（空槽显示「空存档 / 开始新游戏」）。点击后角色挤压槽块、
 * 块闪一下，然后该槽成为活动存档并进入关卡；返回块回主菜单岛。
 */

const BOUNDS = { minX: 5, minY: 0, maxX: 15, maxY: 10 };
const SLOT_ROWS = Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => 3 + i);
const SLOT_CELLS: Vec2[] = SLOT_ROWS.map((y) => ({ x: 10, y }));
const BACK_CELL: Vec2 = { x: 10, y: 7 };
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
// 闲置游走只在底部两行（避开标题与槽块上的文字）
const REGION: Region = { minX: 6, minY: 8, maxX: 14, maxY: 9 };

function levelName(url: string): string {
  return decodeURIComponent(url.split("/").pop() ?? url).replace(/\.json$/, "");
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class LoadMenuScene extends UiScene {
  readonly spawns = SPAWNS;
  readonly targets = TARGETS;
  readonly regions: [Region, Region] = [REGION, REGION];
  readonly view = VIEW;

  private readonly group: THREE.Group;
  private readonly slotBlocks: ReturnType<typeof makeBlock>[] = [];
  private readonly backBlock: ReturnType<typeof makeBlock>;
  private readonly slotLabels: HTMLElement[] = [];
  private readonly slotNames: HTMLElement[] = [];
  private readonly slotInfos: HTMLElement[] = [];

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "load");
    this.group = makeTerrain(
      BOUNDS.maxX - BOUNDS.minX + 1,
      BOUNDS.maxY - BOUNDS.minY + 1,
      perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
      { x: BOUNDS.minX, y: BOUNDS.minY },
    );
    for (const cell of SLOT_CELLS) {
      const block = makeBlock(MENU_BLOCK_W, 0.8);
      block.group.position.set(cell.x, 0, cell.y);
      this.group.add(block.group);
      this.slotBlocks.push(block);
    }
    this.backBlock = makeBlock(MENU_BLOCK_W, 0.66);
    this.backBlock.group.position.set(BACK_CELL.x, 0, BACK_CELL.y);
    this.group.add(this.backBlock.group);

    const title = this.label("存 档", { x: 10, y: 2 }, "center");
    title.classList.add("load-title");
    for (const cell of SLOT_CELLS) {
      const label = document.createElement("div");
      label.className = "slot-label";
      const name = document.createElement("div");
      name.className = "slot-name";
      const info = document.createElement("div");
      info.className = "slot-info";
      label.append(name, info);
      this.layer.appendChild(label);
      this.projected.push({ el: label, cell, w: 0, align: "center" });
      this.slotLabels.push(label);
      this.slotNames.push(name);
      this.slotInfos.push(info);
    }
    const backLabel = this.label("返回", BACK_CELL, "center");
    backLabel.classList.add("menu-option");

    const hoverBlock = (block: BlockMats, on: boolean) => {
      if (!this.stage.isPulsing(block.borderMat)) {
        block.borderMat.color.copy(on ? ACCENT : BLOCK_BORDER);
      }
    };
    SLOT_CELLS.forEach((cell, i) => {
      this.catcher(cell, 5, {
        hover: () => {
          if (!this.manager.isActive(this)) return;
          this.kbIndex = null;
          this.hoverSlot(i, true);
        },
        leave: () => this.hoverSlot(i, false),
        click: () => this.clickSlot(i),
      });
    });
    this.catcher(BACK_CELL, 5, {
      hover: () => {
        if (!this.manager.isActive(this)) return;
        this.kbIndex = null;
        hoverBlock(this.backBlock, true);
        this.stage.walkAround(BACK_CELL);
      },
      leave: () => hoverBlock(this.backBlock, false),
      click: () => this.clickBack(),
    });
  }

  solidCells(): Vec2[] {
    return [
      ...perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
      ...[...SLOT_ROWS, BACK_CELL.y].flatMap((y) =>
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
    // 每次亮起都重新读取存档（可能刚打完一关回来）
    const saves = loadSaves();
    saves.forEach((slot, i) => {
      this.slotNames[i].textContent = slot ? `存档 ${i + 1}` : "空存档";
      this.slotInfos[i].textContent = slot
        ? `${levelName(slot.current)} · ${formatTime(slot.updatedAt)}`
        : "开始新游戏";
    });
    this.kbIndex = null;
    this.kbItems = [
      ...SLOT_CELLS.map((_, i) => ({
        hover: () => this.hoverSlot(i, true),
        click: () => this.clickSlot(i),
        el: this.slotLabels[i],
      })),
      {
        hover: () => this.stage.walkAround(BACK_CELL),
        click: () => this.clickBack(),
      },
    ];
  }

  onDepart(): void {
    // 层隐藏时指针可能收不到 mouseleave：恢复悬停色（脉冲中的不动）
    for (const block of [...this.slotBlocks, this.backBlock]) {
      if (!this.stage.isPulsing(block.borderMat)) block.borderMat.color.copy(BLOCK_BORDER);
    }
    for (const label of this.slotLabels) label.classList.remove("kb-focus");
  }

  private hoverSlot(index: number, on: boolean): void {
    if (!this.stage.isPulsing(this.slotBlocks[index].borderMat)) {
      this.slotBlocks[index].borderMat.color.copy(on ? ACCENT : BLOCK_BORDER);
    }
    this.slotLabels[index].classList.toggle("kb-focus", on);
    if (on) this.stage.walkAround(SLOT_CELLS[index]);
  }

  /** 点击槽位：该槽成为活动存档；空槽在此开始新游戏。 */
  private clickSlot(index: number): void {
    if (!this.manager.isActive(this) || this.stage.isBusy()) return;
    const slot = loadSaves()[index];
    const block = this.slotBlocks[index];
    this.stage.startPulse(block.borderMat);
    this.stage.interact(SLOT_CELLS[index], () => {
      this.stage.stopPulse(block.borderMat);
      block.borderMat.color.copy(BLOCK_BORDER);
      this.stage.flash(block.bgMat);
      this.later(() => {
        setActiveSlot(index);
        void this.manager.startLevel(slot?.current ?? FIRST_LEVEL);
      }, 150);
    });
  }

  private clickBack(): void {
    if (!this.manager.isActive(this) || this.stage.isBusy()) return;
    const block = this.backBlock;
    this.stage.startPulse(block.borderMat);
    this.stage.interact(BACK_CELL, () => {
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
