import * as THREE from "three";
import { boundsOfTiles, islandTiles, solidCellsOfTiles } from "../tiles";
import { containsCell } from "../../renderer/geometry";
import type { Rect } from "../../renderer/geometry";
import { makeTerrain } from "../../renderer/theme";
import type { CharacterSpec } from "../character";
import { Page, kbd } from "../page";
import type { SceneManager } from "../scene";
import type { Stage } from "../stage";
import { FIRST_LEVEL, SAVE_SLOT_COUNT, keyName, loadSaves, setActiveSlot } from "../store";
import { ButtonBlock } from "../blocks/button";
import { ButtonGroup } from "../blocks/group";
import { TextBlock } from "../blocks/text";

/**
 * 存档岛（与主菜单同为 11×11，同址换岛）：多个存档槽位块，槽块显示
 * 槽名与进度（关卡名 · 最后更新时间），空槽显示「空存档 / 开始新游戏」。
 * 点击槽块后角色挤压、块闪一下，该槽成为活动存档并进入关卡
 * （空槽从第一关开始新游戏）；返回块走回主菜单岛。
 */

/** 槽块与返回块：居中占岛内侧 4–6 列 */
const SLOT_RECTS: Rect[] = Array.from({ length: SAVE_SLOT_COUNT }, (_, i) => ({
  minX: 4,
  minY: 3 + i,
  maxX: 6,
  maxY: 3 + i,
}));
const BACK_RECT: Rect = { minX: 4, minY: 7, maxX: 6, maxY: 7 };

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

function levelName(url: string): string {
  return decodeURIComponent(url.split("/").pop() ?? url).replace(/\.json$/, "");
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class SavesPage extends Page {
  private readonly tiles: string[];
  private readonly slotButtons: ButtonBlock[];
  private readonly backButton: ButtonBlock;
  private readonly buttonGroup = new ButtonGroup(this);

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "saves");
    this.tiles = islandTiles(11, 11, (x, y) =>
      [...SLOT_RECTS, BACK_RECT].some((r) => containsCell(r, { x, y })),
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
          action: () => this.clickSlot(i),
        }),
    );
    this.backButton = new ButtonBlock(this, {
      id: "back",
      rect: BACK_RECT,
      text: "返回",
      group: this.buttonGroup,
      action: () => this.later(() => this.manager.goTo("menu"), 150),
    });

    const km = this.settings.keymap;
    this.addHint([
      kbd(keyName(km.up)),
      kbd(keyName(km.down)),
      " 选择 · ",
      kbd(keyName(km.confirm)),
      " 确认 · ",
      kbd(keyName(km.back)),
      " 返回",
    ]);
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

  terrain(): THREE.Group {
    const group = makeTerrain(this.tiles);
    for (const block of [...this.slotButtons, this.backButton]) group.add(block.object);
    return group;
  }

  onSwapIn(stage: Stage): void {
    stage.world.removeBoxesExcept(new Set());
    stage.world.setFlags([]);
  }

  onArrive(): void {
    // 每次亮起都重新读取存档（可能刚打完一关回来）
    this.slotButtons.forEach((button, i) => button.setText(this.slotText(i)));
    for (const button of [...this.slotButtons, this.backButton]) button.refresh();
    this.kbIndex = null;
    this.syncKbdMode();
    this.kbContexts = [[...this.slotButtons, this.backButton].map((button) => button.kbItem())];
  }

  onDepart(): void {
    this.buttonGroup.clearPending();
    for (const button of [...this.slotButtons, this.backButton]) button.resetHover();
  }

  /** 点击槽位：该槽成为活动存档；空槽在此开始新游戏。 */
  private clickSlot(index: number): void {
    const slot = loadSaves()[index];
    this.later(() => {
      setActiveSlot(index);
      void this.manager.startLevel(slot?.current ?? FIRST_LEVEL);
    }, 150);
  }

  onKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    const km = this.settings.keymap;
    // Escape 始终是返回（如同方向键始终是移动备选）
    if (event.key === "Escape" || key === km.back.toLowerCase()) {
      this.backButton.click();
      return;
    }
    this.kbNavigate(event);
  }
}
