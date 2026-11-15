import * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { UiScene, kbd } from "../scene";
import type { SceneManager } from "../scene";
import { perimeterWalls } from "../stage";
import type { Region, Stage } from "../stage";
import { ACCENT, BLOCK_BORDER, makeBlock, makeTerrain } from "../theme";
import type { BlockMats } from "../theme";
import { FIRST_LEVEL, keyName, latestSave, pickNewGameSlot, setActiveSlot } from "../store";
import "../menu.css";

/**
 * 主菜单岛（11×11 带框正方形）：标题 + 五个文字按钮块。
 * 悬停（或键盘导航）时角色走到块的两侧但不挤；点击时角色到位后往中间
 * 挤一下 → 块闪一下 → 生效（转场/进关卡/提示）。「继续」进最近更新的
 * 存档，没有存档时挤压照常、生效时提示「暂无存档」。
 */

// 岛屿边界（世界坐标）：11×11 带框正方形，按钮块位于岛内 (3,5)–(7,7)
const BOUNDS = { minX: 5, minY: 0, maxX: 15, maxY: 10 };
const OPTION_ROWS = [3, 4, 5, 6, 7];
const OPTION_CELLS: Vec2[] = OPTION_ROWS.map((y) => ({ x: 10, y }));
/** 按钮块宽 4.6（五格），两侧站位隔三格 */
const MENU_BLOCK_W = 4.6;

const VIEW = { center: { x: 10, y: 5 }, h: 6.5 };
const SPAWNS: [Vec2, Vec2] = [
  { x: 7, y: 9 },
  { x: 13, y: 9 },
];
/** 转场站位范围：角色走到范围内最近的格子即可（不必精确到点） */
const TARGETS: [Region, Region] = [
  { minX: 6, minY: 8, maxX: 9, maxY: 9 },
  { minX: 11, minY: 8, maxX: 14, maxY: 9 },
];
/** 闲置游走的活动范围 */
const REGION: Region = { minX: 6, minY: 1, maxX: 14, maxY: 9 };

/** 无操作多久后把记住的悬停位置重置为初始位置（毫秒） */
const KEYBOARD_RESET_MS = 8000;

type MenuAction = "new" | "continue" | "load" | "settings" | "exit";

interface MenuOption {
  label: string;
  action: MenuAction;
}

const OPTIONS: MenuOption[] = [
  { label: "新游戏", action: "new" },
  { label: "继续", action: "continue" },
  { label: "存档", action: "load" },
  { label: "设置", action: "settings" },
  { label: "退出游戏", action: "exit" },
];

export class MainMenuScene extends UiScene {
  readonly spawns = SPAWNS;
  readonly targets = TARGETS;
  readonly regions: [Region, Region] = [REGION, REGION];
  readonly view = VIEW;

  private readonly group: THREE.Group;
  private readonly menuBlocks: BlockMats[] = [];
  private readonly optionButtons: HTMLButtonElement[] = [];
  private hoverIndex: number | null = null;
  private rememberedIndex: number | null = null;
  private lastHoverTime = 0;

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "menu");
    // 地形 + 选项块
    this.group = makeTerrain(
      BOUNDS.maxX - BOUNDS.minX + 1,
      BOUNDS.maxY - BOUNDS.minY + 1,
      perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
      { x: BOUNDS.minX, y: BOUNDS.minY },
    );
    for (const y of OPTION_ROWS) {
      const block = makeBlock(MENU_BLOCK_W, 0.66);
      block.group.position.set(10, 0, y);
      this.group.add(block.group);
      this.menuBlocks.push(block);
    }

    // DOM：标题 + 选项文字 + 操作提示
    const title = document.createElement("div");
    title.className = "menu-title";
    title.textContent = "PARALLEL";
    const subtitle = document.createElement("span");
    subtitle.className = "menu-subtitle";
    subtitle.textContent = "同 行";
    title.appendChild(subtitle);
    this.layer.appendChild(title);

    const { signal } = this.abort;
    // 所有按钮同一套逻辑：悬停高亮 + 角色走到两侧，点击挤压后生效
    for (const [i, option] of OPTIONS.entries()) {
      const button = document.createElement("button");
      button.className = "menu-option";
      button.textContent = option.label;
      button.addEventListener(
        "mouseenter",
        () => {
          if (!this.manager.isActive(this)) return;
          this.kbIndex = null; // 鼠标接管
          this.hover(i);
        },
        { signal },
      );
      button.addEventListener(
        "mouseleave",
        () => {
          // 没有使用键盘时，鼠标移走相当于没有任何悬停
          if (this.kbIndex === null && this.manager.isActive(this)) this.hover(null);
        },
        { signal },
      );
      button.addEventListener("click", () => this.activate(option, i), { signal });
      this.layer.appendChild(button);
      // 点击区覆盖整个块（与其他页面按钮同一套逻辑：块有多大，点哪里都行）
      this.projected.push({ el: button, cell: OPTION_CELLS[i], w: MENU_BLOCK_W, align: "center" });
      this.optionButtons.push(button);
    }

    const hint = document.createElement("div");
    hint.className = "menu-hint";
    const km = this.settings.keymap;
    hint.append(
      "鼠标选择 · ",
      kbd(keyName(km.up)),
      kbd(keyName(km.down)),
      " 移动 · ",
      kbd(keyName(km.confirm)),
      " 确认 · ",
      kbd(keyName(km.back)),
      " 返回",
    );
    this.layer.appendChild(hint);
  }

  /** 实心格 = 周界 + 选项块（每行占世界 x8–12） */
  solidCells(): Vec2[] {
    return [
      ...perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
      ...OPTION_ROWS.flatMap((y) => [8, 9, 10, 11, 12].map((x) => ({ x, y }))),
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
    this.hoverIndex = null;
    this.kbIndex = null;
    this.kbItems = OPTIONS.map((option, i) => ({
      hover: () => this.hover(i),
      click: () => this.activate(option, i),
      el: this.optionButtons[i],
    }));
  }

  onDepart(): void {
    this.hover(null);
  }

  /** 悬停：角色走到两侧，不挤。 */
  private hover(index: number | null): void {
    if (this.hoverIndex === index) return;
    this.hoverIndex = index;
    this.optionButtons.forEach((button, i) =>
      button.classList.toggle("kb-focus", i === index),
    );
    this.menuBlocks.forEach((block, i) =>
      block.borderMat.color.copy(i === index ? ACCENT : BLOCK_BORDER),
    );
    if (index !== null) {
      this.rememberedIndex = index;
      this.lastHoverTime = performance.now();
      this.stage.walkAround(OPTION_CELLS[index]);
    }
  }

  /** 点击选项：角色到位后往中间挤一下（未到位时目标处有指示器）→ 块闪一下 → 生效。 */
  private activate(option: MenuOption, index: number): void {
    if (!this.manager.isActive(this) || this.stage.isBusy()) return;
    this.hover(null);
    this.menuBlocks.forEach((block, i) => {
      this.stage.stopPulse(block.borderMat);
      block.borderMat.color.copy(BLOCK_BORDER);
      if (i === index) this.stage.startPulse(block.borderMat);
    });
    this.stage.interact(OPTION_CELLS[index], () => {
      this.stage.stopPulse(this.menuBlocks[index].borderMat);
      this.menuBlocks[index].borderMat.color.copy(BLOCK_BORDER);
      this.stage.flash(this.menuBlocks[index].bgMat);
      switch (option.action) {
        case "settings":
          this.later(() => this.manager.goTo("settings"), 150);
          break;
        case "load":
          // 存档页总是可用：空槽位可以直接开始新游戏
          this.later(() => this.manager.goTo("load"), 150);
          break;
        case "new":
          this.later(() => {
            setActiveSlot(pickNewGameSlot());
            void this.manager.startLevel(FIRST_LEVEL);
          }, 150);
          break;
        case "continue": {
          // 进最近更新的存档；无存档时挤压照常，生效时提示
          const latest = latestSave();
          if (latest) {
            this.later(() => {
              setActiveSlot(latest.index);
              void this.manager.startLevel(latest.slot.current);
            }, 150);
          } else {
            this.manager.toast("暂无存档");
          }
          break;
        }
        case "exit":
          this.later(() => {
            window.close();
            this.manager.toast("如果窗口未关闭，请直接关闭游戏窗口");
          }, 400);
          break;
      }
    });
  }

  /** 键盘导航起点：记住的最后悬停位置。 */
  protected kbStartIndex(): number {
    return this.rememberedIndex ?? 0;
  }

  onKey(event: KeyboardEvent): void {
    // 一段时间无操作后，记住的悬停位置重置为初始位置
    const key = event.key.toLowerCase();
    const km = this.settings.keymap;
    const isMove =
      key === "arrowup" ||
      key === "arrowdown" ||
      key === km.up.toLowerCase() ||
      key === km.down.toLowerCase();
    if (isMove && performance.now() - this.lastHoverTime > KEYBOARD_RESET_MS) {
      this.rememberedIndex = null;
    }
    this.kbNavigate(event);
  }
}
