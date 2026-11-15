import * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { UiScene } from "../scene";
import type { KbItem, SceneManager } from "../scene";
import { cellKey, perimeterWalls } from "../stage";
import type { Region, Stage } from "../stage";
import {
  ACCENT,
  BLADE_OFF_Z,
  BLADE_ON_Z,
  BLOCK_BG,
  BLOCK_BORDER,
  KNOB_OFF,
  LIT_BG,
  PLATE_BORDER,
  PLATE_PAD,
  makeBlock,
  makePlate,
  makeSwitch,
  makeTerrain,
} from "../theme";
import type { BlockMats, PlateMats, SwitchMats } from "../theme";
import {
  KEY_ACTION_LABELS,
  clearProgress,
  keyName,
  loadProgress,
  saveSettings,
} from "../store";
import type { KeyAction, Settings } from "../store";
import "../menu.css";

/**
 * 设置岛：左侧栏走廊（宽 5）与右侧内容区之间是实墙，互不连通——
 * 角色 A 住侧栏区、B 住内容区，各自区域内的机关由本区角色过去交互。
 * 设置项用游戏机关呈现：音量是箱子+踏板（角色推箱到档位），开关是
 * 1×1 铡刀（任意方向推动都切换）。页内内容变化不涉及地形，不黑场：
 * 旧元素淡出 → 站位冲突的角色让位 → 新元素淡入。
 */

type SettingsPage = "volume" | "display" | "keys" | "progress";

// 岛屿边界（世界坐标）：侧栏走廊 x5–9，隔墙 x=10，内容区 x11–18（x19 周界）
const BOUNDS = { minX: 4, minY: 0, maxX: 19, maxY: 10 };
const DIVIDER_WALLS: Vec2[] = Array.from({ length: 9 }, (_, i) => ({ x: 10, y: 1 + i }));

// 侧栏：按钮居中于宽 5 的走廊（x5–9），按钮之间没有间隔（y3–7）
const SIDEBAR_X = 7;
const SIDEBAR_ITEMS = [
  { page: "volume" as const, label: "音量", y: 3 },
  { page: "display" as const, label: "画面", y: 4 },
  { page: "keys" as const, label: "键位", y: 5 },
  { page: "progress" as const, label: "进度", y: 6 },
];
const SIDEBAR_BACK_Y = 7;
// 内容区：设置项文字左对齐于同一列，控件右对齐于同一列（右缘 x17；
// x18 整列留作推箱通道——箱子在右缘时角色要站到它右侧才能往左推）
const CONTENT_LABEL_X = 11.4;
const VOLUME_ROWS = [
  { key: "music" as const, label: "音乐", y: 2, boxId: "vol-music" },
  { key: "sfx" as const, label: "音效", y: 5, boxId: "vol-sfx" },
  { key: "ui" as const, label: "界面", y: 8, boxId: "vol-ui" },
];
const PLATE_XS = [12, 13, 14, 15, 16, 17]; // 0/20/40/60/80/100，右对齐
const SWITCH_CELL: Vec2 = { x: 17, y: 5 };
const RESET_CELL: Vec2 = { x: 16, y: 5 };
const RESET_BLOCK_CELLS: Vec2[] = [15, 16, 17].map((x) => ({ x, y: RESET_CELL.y }));

const VIEW = { center: { x: 11.5, y: 5 }, h: 6.2 };
// 设置岛两区不连通：A 住侧栏区，B 住内容区
const SPAWNS: [Vec2, Vec2] = [
  { x: 5, y: 9 },
  { x: 16, y: 9 },
];
const TARGETS: [Region, Region] = [
  { minX: 5, minY: 8, maxX: 9, maxY: 9 },
  { minX: 11, minY: 9, maxX: 18, maxY: 9 },
];
const SIDEBAR_REGION: Region = { minX: 5, minY: 1, maxX: 9, maxY: 9 };
const CONTENT_REGION: Region = { minX: 11, minY: 1, maxX: 18, maxY: 9 };

export class SettingsMenuScene extends UiScene {
  readonly spawns = SPAWNS;
  readonly targets = TARGETS;
  readonly regions: [Region, Region] = [SIDEBAR_REGION, CONTENT_REGION];
  readonly view = VIEW;

  private readonly group: THREE.Group;
  private settingsPage: SettingsPage = "volume";
  private pageBusy = false;

  private readonly sidebarBlocks: { mats: BlockMats; page: SettingsPage | "back" }[] = [];
  private readonly pageObjects: Partial<Record<SettingsPage, THREE.Object3D[]>> = {};
  private readonly pageKb: Partial<Record<SettingsPage, KbItem[]>> = {};
  private readonly pageRoots: Partial<Record<SettingsPage, HTMLElement>> = {};
  private readonly volumeIndex: Record<keyof Settings["volumes"], number>;
  private readonly volumePlates: Partial<Record<keyof Settings["volumes"], PlateMats[]>> = {};
  private switchMats: SwitchMats | null = null;
  private progressInfo: HTMLElement | null = null;
  private keyRows: { action: KeyAction; button: HTMLButtonElement }[] = [];
  private capturing: KeyAction | null = null;
  private sidebarHover: SettingsPage | "back" | null = null;
  /** 各行已排队/进行中的目标档位（快速连点时同行最后一次点击生效，不同行依次调整） */
  private volumePending: Partial<Record<keyof Settings["volumes"], number>> = {};

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "settings");
    this.volumeIndex = {
      music: Math.round(this.settings.volumes.music / 20),
      sfx: Math.round(this.settings.volumes.sfx / 20),
      ui: Math.round(this.settings.volumes.ui / 20),
    };

    // 地形：地板 + 周界 + 隔墙
    this.group = makeTerrain(
      BOUNDS.maxX - BOUNDS.minX + 1,
      BOUNDS.maxY - BOUNDS.minY + 1,
      [
        ...perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
        ...DIVIDER_WALLS,
      ],
      { x: BOUNDS.minX, y: BOUNDS.minY },
    );

    this.buildSidebar();
    this.buildVolumePage();
    this.buildDisplayPage();
    this.buildKeysPage();
    this.buildProgressPage();
  }

  protected busy(): boolean {
    return this.pageBusy;
  }

  /** 实心格 = 周界 + 隔墙 + 侧栏块（x6–8, y3–7） */
  solidCells(): Vec2[] {
    return [
      ...perimeterWalls(BOUNDS.minX, BOUNDS.minY, BOUNDS.maxX, BOUNDS.maxY),
      ...DIVIDER_WALLS,
      ...[3, 4, 5, 6, 7].flatMap((y) => [6, 7, 8].map((x) => ({ x, y }))),
    ];
  }

  terrain(): THREE.Group {
    return this.group;
  }

  /** 黑场盖满后换入本岛：音量箱就位（位置即当前值），应用当前页面状态。 */
  onSwapIn(stage: Stage): void {
    stage.view.setFlags([]);
    const keep = new Set<string>();
    for (const row of VOLUME_ROWS) {
      const pos = stage.boxCell(row.boxId) ?? {
        x: PLATE_XS[this.volumeIndex[row.key]],
        y: row.y,
      };
      stage.trackBox(row.boxId, pos);
      stage.view.ensureBox(row.boxId, pos);
      keep.add(row.boxId);
    }
    stage.view.removeBoxesExcept(keep);
    stage.setNoWander(VOLUME_ROWS.flatMap((row) => PLATE_XS.map((x) => ({ x, y: row.y }))));
    this.applyPage(this.settingsPage, true);
  }

  onArrive(): void {
    this.kbIndex = null;
    this.refreshProgressInfo();
    this.refreshKb();
  }

  onDepart(): void {
    this.clearVolumePending();
    this.resetControlHovers();
  }

  // ---------- 场景搭建 ----------

  private buildSidebar(): void {
    const sidebarEntries = [
      ...SIDEBAR_ITEMS,
      { page: "back" as const, label: "返回", y: SIDEBAR_BACK_Y },
    ];
    for (const entry of sidebarEntries) {
      const block = makeBlock(2.6, 0.66);
      block.group.position.set(SIDEBAR_X, 0, entry.y);
      this.group.add(block.group);
      this.sidebarBlocks.push({ mats: block, page: entry.page });
      this.catcher({ x: SIDEBAR_X, y: entry.y }, 3, {
        hover: () => {
          if (!this.manager.isActive(this)) return;
          this.kbIndex = null;
          this.hoverSidebar(entry.page);
        },
        leave: () => {
          // 没有使用键盘时，鼠标移走相当于没有任何悬停
          if (this.kbIndex === null) {
            this.sidebarHover = null;
            this.refreshSidebarStyles();
          }
        },
        click: () => this.clickSidebar(entry.page),
      });
      const label = this.label(entry.label, { x: SIDEBAR_X, y: entry.y }, "center");
      label.classList.add("menu-option");
    }
  }

  private pageDiv(page: SettingsPage): HTMLElement {
    const div = document.createElement("div");
    div.className = "page-layer hidden";
    this.layer.appendChild(div);
    this.pageRoots[page] = div;
    return div;
  }

  /** 音量页：标签 + 踏板 + 点击区（箱子由角色推动）。 */
  private buildVolumePage(): void {
    const volumeDom = this.pageDiv("volume");
    const volumeObjects: THREE.Object3D[] = [];
    const volumeKb: KbItem[] = [];
    for (const row of VOLUME_ROWS) {
      this.label(row.label, { x: CONTENT_LABEL_X, y: row.y }, "left", volumeDom);
      const plateMats: PlateMats[] = [];
      this.volumePlates[row.key] = plateMats;
      PLATE_XS.forEach((x, i) => {
        const plate = makePlate();
        if (i === this.volumeIndex[row.key]) plate.padMat.color.copy(ACCENT);
        plate.group.position.set(x, 0, row.y);
        this.group.add(plate.group);
        volumeObjects.push(plate.group);
        plateMats.push(plate);
        this.catcher(
          { x, y: row.y },
          1.1,
          {
            hover: () => {
              if (!this.manager.isActive(this)) return;
              this.kbIndex = null;
              plate.ringMat.color.copy(ACCENT);
              this.stage.walkAround({ x, y: row.y });
            },
            leave: () => {
              if (!this.stage.isPulsing(plate.ringMat)) plate.ringMat.color.copy(PLATE_BORDER);
            },
            click: () => this.clickVolumePlate(row.key, i),
          },
          volumeDom,
        );
      });
      volumeKb.push({
        hover: () => this.stage.walkAround({ x: PLATE_XS[this.volumeIndex[row.key]], y: row.y }),
        click: () => {},
        left: () => this.clickVolumePlate(row.key, this.volumeIndex[row.key] - 1),
        right: () => this.clickVolumePlate(row.key, this.volumeIndex[row.key] + 1),
      });
    }
    this.pageKb.volume = volumeKb;
    this.pageObjects.volume = volumeObjects;
  }

  /** 画面页：全屏开关（1×1 铡刀，任意方向推动都切换）。 */
  private buildDisplayPage(): void {
    const displayDom = this.pageDiv("display");
    this.label("全屏", { x: CONTENT_LABEL_X, y: SWITCH_CELL.y }, "left", displayDom);
    const switchMats = makeSwitch(this.settings.fullscreen);
    switchMats.group.position.set(SWITCH_CELL.x, 0, SWITCH_CELL.y);
    this.group.add(switchMats.group);
    this.switchMats = switchMats;
    this.pageObjects.display = [switchMats.group];
    const toggleFullscreen = () => {
      this.stage.startPulse(switchMats.frameMat);
      this.stage.interact(SWITCH_CELL, () => {
        this.stage.stopPulse(switchMats.frameMat);
        switchMats.frameMat.color.copy(BLOCK_BORDER);
        void this.applyFullscreen();
      });
    };
    this.catcher(
      SWITCH_CELL,
      1.2,
      {
        hover: () => {
          if (!this.manager.isActive(this)) return;
          this.kbIndex = null;
          switchMats.frameMat.color.copy(ACCENT);
          this.stage.walkAround(SWITCH_CELL);
        },
        leave: () => {
          if (!this.stage.isPulsing(switchMats.frameMat)) {
            switchMats.frameMat.color.copy(BLOCK_BORDER);
          }
        },
        click: toggleFullscreen,
      },
      displayDom,
    );
    this.pageKb.display = [
      {
        hover: () => this.stage.walkAround(SWITCH_CELL),
        click: toggleFullscreen,
        left: toggleFullscreen,
        right: toggleFullscreen,
      },
    ];
  }

  /** 键位页：动作与绑定的列表（点击或确认后按新键绑定，方向键是移动的备选）。 */
  private buildKeysPage(): void {
    const keysDom = this.pageDiv("keys");
    this.label("点击后按新键绑定 · 方向键始终是移动备选", { x: 14.5, y: 1 }, "center", keysDom).classList.add(
      "setting-note",
    );
    this.pageObjects.keys = [];
    const keyActions = Object.keys(KEY_ACTION_LABELS) as KeyAction[];
    const { signal } = this.abort;
    this.keyRows = keyActions.map((action, i) => {
      const y = 2 + i * 0.85;
      this.label(KEY_ACTION_LABELS[action], { x: CONTENT_LABEL_X, y }, "left", keysDom);
      const button = document.createElement("button");
      button.className = "key-binding";
      button.textContent = keyName(this.settings.keymap[action]);
      button.addEventListener(
        "click",
        () => {
          if (this.manager.isActive(this)) this.captureKey(action);
        },
        { signal },
      );
      keysDom.appendChild(button);
      this.projected.push({ el: button, cell: { x: 17.2, y }, w: 1.8, align: "center" });
      return { action, button };
    });
    this.pageKb.keys = keyActions.map((action, i) => ({
      hover: () => {
        this.keyRows.forEach((row) =>
          row.button.classList.toggle("kb-focus", row.action === action),
        );
        this.stage.walkAround({ x: 17, y: Math.round(2 + i * 0.85) });
      },
      click: () => this.captureKey(action),
    }));
  }

  /** 进度页：存档信息 + 重置块。 */
  private buildProgressPage(): void {
    const progressDom = this.pageDiv("progress");
    this.progressInfo = this.label("", { x: 14.5, y: 2.5 }, "center", progressDom);
    this.progressInfo.classList.add("setting-note", "multiline");
    const resetBlock = makeBlock(2.6, 0.66);
    resetBlock.group.position.set(RESET_CELL.x, 0, RESET_CELL.y);
    this.group.add(resetBlock.group);
    this.pageObjects.progress = [resetBlock.group];
    const resetLabel = this.label("重置进度", RESET_CELL, "center", progressDom);
    resetLabel.classList.add("menu-option");
    const doReset = () => {
      this.stage.startPulse(resetBlock.borderMat);
      this.stage.interact(RESET_CELL, () => {
        this.stage.stopPulse(resetBlock.borderMat);
        resetBlock.borderMat.color.copy(BLOCK_BORDER);
        clearProgress();
        this.refreshProgressInfo();
        this.stage.flash(resetBlock.bgMat);
      });
    };
    this.catcher(
      RESET_CELL,
      3,
      {
        hover: () => {
          if (!this.manager.isActive(this)) return;
          this.kbIndex = null;
          resetBlock.borderMat.color.copy(ACCENT);
          this.stage.walkAround(RESET_CELL);
        },
        leave: () => {
          if (!this.stage.isPulsing(resetBlock.borderMat)) {
            resetBlock.borderMat.color.copy(BLOCK_BORDER);
          }
        },
        click: doReset,
      },
      progressDom,
    );
    this.pageKb.progress = [{ hover: () => this.stage.walkAround(RESET_CELL), click: doReset }];
  }

  // ---------- 页面切换（岛内容变化，不黑场） ----------

  /** 各页面的实心机关格（内容变化时角色需要让位的格子）。 */
  private pageSolidCells(page: SettingsPage): Vec2[] {
    if (page === "display") return [SWITCH_CELL];
    if (page === "progress") return RESET_BLOCK_CELLS;
    if (page === "volume") {
      return VOLUME_ROWS.map(
        (row) =>
          this.stage.boxCell(row.boxId) ?? { x: PLATE_XS[this.volumeIndex[row.key]], y: row.y },
      );
    }
    return [];
  }

  /** 页面的淡入淡出目标：音量页包含指示箱子。 */
  private pageFadeTargets(page: SettingsPage): { objects: THREE.Object3D[]; entityIds: string[] } {
    return {
      objects: this.pageObjects[page] ?? [],
      entityIds: page === "volume" ? VOLUME_ROWS.map((row) => row.boxId) : [],
    };
  }

  /** 应用页面障碍（实心机关 + 箱子是否为障碍）。 */
  private applyPageObstacles(page: SettingsPage): void {
    this.stage.setPageWalls(
      page === "display" ? [SWITCH_CELL] : page === "progress" ? RESET_BLOCK_CELLS : [],
    );
    this.stage.setBoxesActive(page === "volume");
  }

  /** 立即切到某页（转场到达用，岛屿刚亮起，不做内容动画）。 */
  private applyPage(page: SettingsPage, instant: boolean): void {
    this.settingsPage = page;
    this.applyPageObstacles(page);
    for (const p of ["volume", "display", "keys", "progress"] as const) {
      const visible = p === page;
      this.pageRoots[p]?.classList.toggle("hidden", !visible);
      if (instant) {
        this.stage.setFadeNow(this.pageObjects[p] ?? [], visible ? 1 : 0);
        for (const row of VOLUME_ROWS) {
          this.stage.view.setEntityVisible(row.boxId, page === "volume");
        }
      }
    }
    this.refreshSidebarStyles();
  }

  /**
   * 页内内容变化（不涉及地形，不黑场）：旧元素淡出 → 站位冲突的角色
   * 移动到安全位置让位 → 应用新障碍 → 新元素淡入。
   */
  private changeSettingsPage(page: SettingsPage): void {
    if (page === this.settingsPage || this.pageBusy) return;
    this.pageBusy = true;
    this.clearVolumePending();
    this.resetControlHovers();
    const oldPage = this.settingsPage;
    this.settingsPage = page;
    this.refreshSidebarStyles();
    this.pageRoots[oldPage]?.classList.add("hidden");
    // 淡出与让位同时开始，都完成后新元素淡入
    const ready = this.afterAll(2, () => {
      this.applyPageObstacles(page);
      this.pageRoots[page]?.classList.remove("hidden");
      this.refreshKb();
      this.stage.fade(this.pageFadeTargets(page), 1, () => {
        this.pageBusy = false;
      });
    });
    this.stage.fade(this.pageFadeTargets(oldPage), 0, ready);
    this.stage.evacuate(new Set(this.pageSolidCells(page).map(cellKey)));
    this.stage.whenIdle(ready);
  }

  /** 侧栏三态：点亮 = 当前页（底色点亮），悬停 = 边框强调，待交互 = 边框脉冲。 */
  private refreshSidebarStyles(): void {
    for (const entry of this.sidebarBlocks) {
      const lit = entry.page === this.settingsPage;
      const hovered = entry.page === this.sidebarHover;
      entry.mats.bgMat.color.copy(lit ? LIT_BG : BLOCK_BG);
      if (!this.stage.isPulsing(entry.mats.borderMat)) {
        entry.mats.borderMat.color.copy(hovered ? ACCENT : BLOCK_BORDER);
      }
    }
  }

  private refreshKb(): void {
    this.kbIndex = null;
    this.kbItems = [
      ...SIDEBAR_ITEMS.map((item) => ({
        hover: () => this.hoverSidebar(item.page),
        click: () => this.clickSidebar(item.page),
      })),
      {
        hover: () => this.hoverSidebar("back"),
        click: () => this.clickSidebar("back"),
      },
      ...(this.pageKb[this.settingsPage] ?? []),
    ];
  }

  private hoverSidebar(page: SettingsPage | "back"): void {
    this.sidebarHover = page;
    this.refreshSidebarStyles();
    const y =
      page === "back" ? SIDEBAR_BACK_Y : (SIDEBAR_ITEMS.find((i) => i.page === page)?.y ?? 2);
    this.stage.walkAround({ x: SIDEBAR_X, y });
  }

  private clickSidebar(page: SettingsPage | "back"): void {
    if (this.manager.locked() || this.pageBusy) return;
    const y =
      page === "back" ? SIDEBAR_BACK_Y : (SIDEBAR_ITEMS.find((i) => i.page === page)?.y ?? 2);
    const cell = { x: SIDEBAR_X, y };
    const entry = this.sidebarBlocks.find((e) => e.page === page);
    if (entry) this.stage.startPulse(entry.mats.borderMat);
    // 页面切换/返回在角色挤压侧栏块之后生效
    this.stage.interact(cell, () => {
      if (entry) {
        this.stage.stopPulse(entry.mats.borderMat);
        this.stage.flash(entry.mats.bgMat);
      }
      this.refreshSidebarStyles();
      if (page === "back") {
        this.manager.goTo("menu");
      } else if (page !== this.settingsPage) {
        this.changeSettingsPage(page);
      }
    });
  }

  /**
   * 点击踏板：目标档位脉冲提示，推箱请求排队——快速调整多个滑块时
   * 先点的不会被遗忘，当前推箱完成后依次执行；执行时角色走过去把
   * 箱子推到位，推到位后设置才生效。
   */
  private clickVolumePlate(key: keyof Settings["volumes"], index: number): void {
    if (this.manager.locked() || this.pageBusy) return;
    if (index < 0 || index >= PLATE_XS.length) return;
    const effective = this.volumePending[key] ?? this.volumeIndex[key];
    if (index === effective) return;
    // 同一行只保留最后一个目标：替换旧目标并恢复其踏板样式
    const old = this.volumePending[key];
    if (old !== undefined) {
      const oldPlate = this.volumePlates[key]![old];
      this.stage.stopPulse(oldPlate.ringMat);
      oldPlate.ringMat.color.copy(PLATE_BORDER);
    }
    this.volumePending[key] = index;
    this.stage.startPulse(this.volumePlates[key]![index].ringMat);
    this.stage.enqueuePush(() => this.runVolumePush(key));
  }

  /** 执行一行的推箱（从队列取出时才计算路径，位置是最新的）。 */
  private runVolumePush(key: keyof Settings["volumes"]): void {
    const index = this.volumePending[key];
    if (index === undefined) return;
    delete this.volumePending[key];
    const row = VOLUME_ROWS.find((r) => r.key === key)!;
    const plate = this.volumePlates[key]![index];
    const current = this.volumeIndex[key];
    if (index === current) {
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
      return;
    }
    const dir = index > current ? 1 : -1;
    const boxCell = this.stage.boxCell(row.boxId) ?? { x: PLATE_XS[current], y: row.y };
    // 推箱侧（箱子的来向一侧）
    const pushSide = { x: boxCell.x - dir, y: row.y };
    const found = this.stage.pathForNearest(pushSide);
    if (!found) {
      // 站位不可达（布局错误防护）：恢复踏板样式，不留下卡住的脉冲
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
      return;
    }
    const steps: { char: Vec2; box: Vec2 }[] = [];
    for (let k = 1; k <= Math.abs(index - current); k++) {
      steps.push({
        char: { x: PLATE_XS[current] + (k - 1) * dir, y: row.y },
        box: { x: PLATE_XS[current] + k * dir, y: row.y },
      });
    }
    this.stage.showIndicator({ x: PLATE_XS[index], y: row.y });
    this.stage.startPush(found.index, row.boxId, found.path, steps, () => {
      // 推到位后设置才生效
      this.stage.hideIndicator();
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
      this.volumeIndex[key] = index;
      this.settings.volumes[key] = index * 20;
      saveSettings(this.settings);
      // 圆垫指示当前档位
      this.volumePlates[key]!.forEach((p, i) =>
        p.padMat.color.copy(i === index ? ACCENT : PLATE_PAD),
      );
      this.stage.flash(plate.padMat);
    });
  }

  /** 离开音量页/转场时丢弃排队的推箱，并恢复待执行踏板的样式。 */
  private clearVolumePending(): void {
    this.stage.clearPushes();
    for (const key of Object.keys(this.volumePending) as (keyof Settings["volumes"])[]) {
      const plate = this.volumePlates[key]![this.volumePending[key]!];
      this.stage.stopPulse(plate.ringMat);
      plate.ringMat.color.copy(PLATE_BORDER);
    }
    this.volumePending = {};
  }

  /**
   * 页面切换/转场时层被隐藏，指针可能收不到 mouseleave，悬停色会卡住：
   * 统一恢复所有控件的悬停色（脉冲中的待交互控件不动）。
   */
  private resetControlHovers(): void {
    for (const plates of Object.values(this.volumePlates)) {
      for (const plate of plates ?? []) {
        if (!this.stage.isPulsing(plate.ringMat)) plate.ringMat.color.copy(PLATE_BORDER);
      }
    }
    if (this.switchMats && !this.stage.isPulsing(this.switchMats.frameMat)) {
      this.switchMats.frameMat.color.copy(BLOCK_BORDER);
    }
    this.sidebarHover = null;
  }

  private refreshProgressInfo(): void {
    const progress = loadProgress();
    if (this.progressInfo) {
      this.progressInfo.textContent = progress
        ? `当前关卡 ${progress.current.split("/").pop()}\n${new Date(progress.updatedAt).toLocaleString()}`
        : "暂无存档";
    }
  }

  /** 全屏在角色挤压开关后生效：任意方向推铡刀都会切换，刀闸滑向另一端。 */
  private async applyFullscreen(): Promise<void> {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
    this.settings.fullscreen = !!document.fullscreenElement;
    saveSettings(this.settings);
    if (this.switchMats) {
      this.stage.slide(this.switchMats.blade, {
        z: this.settings.fullscreen ? BLADE_ON_Z : BLADE_OFF_Z,
      });
      this.switchMats.bladeMat.color.copy(this.settings.fullscreen ? ACCENT : KNOB_OFF);
      this.stage.flash(this.switchMats.baseMat);
    }
  }

  // ---------- 键位捕获 ----------

  private captureKey(action: KeyAction): void {
    if (this.capturing) return;
    this.capturing = action;
    for (const row of this.keyRows) {
      const active = row.action === action;
      row.button.classList.toggle("capturing", active);
      row.button.disabled = !active;
      if (active) row.button.textContent = "按键…";
    }
  }

  private finishCapture(key: string | null): void {
    const action = this.capturing;
    this.capturing = null;
    if (action && key) {
      this.settings.keymap[action] = key;
      saveSettings(this.settings);
    }
    for (const row of this.keyRows) {
      row.button.classList.remove("capturing");
      row.button.disabled = false;
      row.button.textContent = keyName(this.settings.keymap[row.action]);
    }
  }

  onKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    // 键位捕获中：下一次按键成为新绑定（Escape 取消）
    if (this.capturing) {
      event.preventDefault();
      this.finishCapture(event.key === "Escape" ? null : key);
      return;
    }
    // Escape 始终是返回（如同方向键始终是移动备选）
    if (event.key === "Escape" || key === this.settings.keymap.back.toLowerCase()) {
      this.clickSidebar("back");
      return;
    }
    this.kbNavigate(event);
  }
}
