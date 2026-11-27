import * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { boundsOfTiles, islandTiles, solidCellsOfTiles } from "../tiles";
import { cellsOfRectSnapped, containsCell, rectAround } from "../../renderer/geometry";
import type { Rect } from "../../renderer/geometry";
import { MAIN_MAP_ID } from "../../renderer/map-view";
import type { TerrainSpec } from "../../renderer/map-view";
import { makeTerrain } from "../../renderer/theme";
import type { CharacterSpec } from "../character";
import { Page, kbd, NAV_DELAY_MS } from "../page";
import type { KbItem } from "../page";
import type { SceneManager } from "../scene";
import type { Stage } from "../stage";
import { levelIndex, levelUrl } from "../levels";
import { DEFAULT_KEYMAP, KEY_ACTION_LABELS, activeSlot, devSetCleared, keyName, loadSettings, saveSettings } from "../store";
import type { KeyAction, Settings } from "../store";
import { setGameboySuspended, virtualButtonsActive } from "../gameboy";
import { ButtonBlock, SwitchBlock } from "../blocks/button";
import { ButtonGroup, SliderGroup } from "../blocks/group";
import { TextBlock } from "../blocks/text";
import { audio } from "../../audio";
import type { MusicKey } from "../../audio/music";

/**
 * 设置岛：左侧栏走廊与右侧内容区之间是实墙，互不连通——角色 A 住侧栏区、
 * B 住内容区（B 的脚步更快），各自区域内的机关由本区角色过去交互。
 * 设置项用游戏机关呈现：音量是控件组（踏板 + 箱子滑条），开关是 1×1 铡刀。
 * 页内内容变化不涉及地形，不黑场：旧元素淡出 → 站位冲突的角色让位 →
 * 新元素淡入。进度管理在存档页，不在设置里。
 */

type SubPage = "volume" | "display" | "keys" | "dev";

// 岛屿 16×11：侧栏走廊 x1–5，隔墙 x=6，内容区 x7–14
const DIVIDER: Rect = { minX: 6, minY: 1, maxX: 6, maxY: 9 };

// 侧栏：按钮居中于宽 5 的走廊，按钮之间没有间隔；「开发」仅开发模式可见
const SIDEBAR_ITEMS: { page: SubPage; label: string; y: number }[] = [
  ...(import.meta.env.DEV ? [{ page: "dev" as SubPage, label: "开发", y: 3 }] : []),
  { page: "volume", label: "音量", y: 4 },
  { page: "display", label: "画面", y: 5 },
  { page: "keys", label: "键位", y: 6 },
];
const SIDEBAR_BACK_Y = 7;
const sidebarRect = (y: number): Rect => ({ minX: 2, minY: y, maxX: 4, maxY: y });

// 内容区：设置项文字左对齐于同一列，控件右对齐于同一列（右缘 x13；
// x14 整列留作推箱通道——箱子在右缘时角色要站到它右侧才能往左推）
const VOLUME_ROWS: { key: keyof Settings["volumes"]; label: string; y: number }[] = [
  { key: "music", label: "音乐", y: 2 },
  { key: "sfx", label: "音效", y: 5 },
  { key: "ui", label: "界面", y: 8 },
];
const PLATE_XS = [8, 9, 10, 11, 12, 13]; // 0/20/40/60/80/100，右对齐
const SWITCH_CELL: Vec2 = { x: 13, y: 4 };
const GAMEBOY_CELL: Vec2 = { x: 13, y: 7 };
// 按键尺寸滑条（画面页顶部行）：6 档倍率，最大档 100%（默认），其余依次缩小
const GB_SCALE_STEPS = [4 / 9, 5 / 9, 6 / 9, 7 / 9, 8 / 9, 1];
const GB_SCALE_ROW = 2;
const GB_SCALE_XS = [8, 9, 10, 11, 12, 13];
const GB_SCALE_BOX = "gb-scale";
const CONTENT_LABEL_X = 7.4;

/** 倍率最近的档位下标（存储值可能不是档位值，如旧版/手改数据） */
function gbScaleIndex(scale: number): number {
  let best = 0;
  GB_SCALE_STEPS.forEach((s, i) => {
    if (Math.abs(s - scale) < Math.abs(GB_SCALE_STEPS[best] - scale)) best = i;
  });
  return best;
}

const SPECS: CharacterSpec[] = [
  {
    id: "A",
    spawn: { x: 1, y: 9 },
    target: { minX: 1, minY: 8, maxX: 5, maxY: 9 },
    region: { minX: 1, minY: 8, maxX: 5, maxY: 9 },
  },
  {
    id: "B",
    spawn: { x: 12, y: 9 },
    target: { minX: 7, minY: 9, maxX: 14, maxY: 9 },
    region: { minX: 7, minY: 9, maxX: 14, maxY: 9 },
    // 设置岛的 B 脚步更快
    stepInterval: 145,
  },
];

export class SettingsPage extends Page {
  readonly music: MusicKey = "p002";
  private readonly tiles: string[];
  private readonly sidebar: { block: ButtonBlock; page: SubPage | "back" }[];
  private readonly sidebarGroup = new ButtonGroup(this);
  private readonly sliders: Record<keyof Settings["volumes"], SliderGroup>;
  private readonly switchBlock: SwitchBlock;
  private readonly gameboySwitch: SwitchBlock;
  private readonly gbScaleSlider: SliderGroup;
  private readonly subRoots: Record<SubPage, HTMLElement>;
  private subPage: SubPage = "volume";
  private pageBusy = false;
  private readonly keyRows: { action: KeyAction; button: HTMLButtonElement; reset: HTMLButtonElement }[] = [];
  /** 开发页（仅开发模式）：逐关卡的通关状态网格 + 底部两个整体操作 */
  private readonly devCells: { url: string; x: number; y: number; button: HTMLButtonElement }[] = [];
  private devAll: HTMLButtonElement | null = null;
  private devNone: HTMLButtonElement | null = null;
  private capturing: KeyAction | null = null;
  /** 结束捕获的那次按键在松开前一律抑制：按住不放产生的连发不能触发页面行为 */
  private suppressKey: string | null = null;
  /** 各子页面的文本/设置器占据的格子（内容切换前角色要提前避开） */
  private readonly subTextCells: Record<SubPage, Vec2[]> = { volume: [], display: [], keys: [], dev: [] };
  /** 构造期：当前在为哪个子页面摆放文本块 */
  private building: SubPage | null = null;

  /** 文本块登记覆盖范围（基类登记 + 按子页面归档）。 */
  override registerTextRect(rect: Rect): void {
    super.registerTextRect(rect);
    if (this.building) this.subTextCells[this.building].push(...cellsOfRectSnapped(rect));
  }

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "settings");
    this.tiles = islandTiles(16, 11, (x, y) => {
      if (containsCell(DIVIDER, { x, y })) return true;
      return [...SIDEBAR_ITEMS.map((i) => i.y), SIDEBAR_BACK_Y].some((row) =>
        containsCell(sidebarRect(row), { x, y }),
      );
    });

    // 侧栏：页面块（点亮 = 当前页）
    const sidebarEntries: { page: SubPage | "back"; label: string; y: number }[] = [
      ...SIDEBAR_ITEMS,
      { page: "back", label: "返回", y: SIDEBAR_BACK_Y },
    ];
    this.sidebar = sidebarEntries.map((entry) => ({
      page: entry.page,
      block: new ButtonBlock(this, {
        id: `sidebar:${entry.page}`,
        rect: sidebarRect(entry.y),
        text: entry.label,
        group: this.sidebarGroup,
        lit: () => entry.page === this.subPage,
        action: () => this.clickSidebar(entry.page),
      }),
    }));

    // 音量页：标签 + 踏板滑条组（箱子由角色推动）
    this.building = "volume";
    const volumeRoot = this.pageDiv();
    this.sliders = Object.fromEntries(
      VOLUME_ROWS.map((row) => {
        // 标签放在踏板行的上方、与踏板左缘对齐
        new TextBlock(
          this,
          `volume-label:${row.key}`,
          { minX: PLATE_XS[0] - 0.4, minY: row.y - 0.72, maxX: PLATE_XS[PLATE_XS.length - 1], maxY: row.y - 0.72 },
          row.label,
          "secondary",
          "left",
          volumeRoot,
        );
        const group = new SliderGroup(
          this,
          {
            id: `volume:${row.key}`,
            row: row.y,
            xs: PLATE_XS,
            boxId: `vol-${row.key}`,
            value: () => Math.round(this.settings.volumes[row.key] / 20),
            onChange: (index) => {
              this.settings.volumes[row.key] = index * 20;
              saveSettings(this.settings);
            },
          },
          volumeRoot,
        );
        return [row.key, group];
      }),
    ) as Record<keyof Settings["volumes"], SliderGroup>;

    // 画面页：按键尺寸滑条（踏板 + 箱子，同音量页）+ 全屏与虚拟按键开关
    // （1×1 铡刀，任意方向推动都切换）
    this.building = "display";
    const displayRoot = this.pageDiv();
    new TextBlock(
      this,
      "gb-scale-label",
      { minX: GB_SCALE_XS[0] - 0.4, minY: GB_SCALE_ROW - 0.72, maxX: GB_SCALE_XS[GB_SCALE_XS.length - 1], maxY: GB_SCALE_ROW - 0.72 },
      "按键尺寸",
      "secondary",
      "left",
      displayRoot,
    );
    this.gbScaleSlider = new SliderGroup(
      this,
      {
        id: GB_SCALE_BOX,
        row: GB_SCALE_ROW,
        xs: GB_SCALE_XS,
        boxId: GB_SCALE_BOX,
        value: () => gbScaleIndex(this.settings.gameboyScale),
        onChange: (index) => {
          this.settings.gameboyScale = GB_SCALE_STEPS[index];
          saveSettings(this.settings);
        },
      },
      displayRoot,
    );
    new TextBlock(
      this,
      "display-label",
      { minX: CONTENT_LABEL_X, minY: SWITCH_CELL.y, maxX: SWITCH_CELL.x, maxY: SWITCH_CELL.y },
      "全屏",
      "normal",
      "left",
      displayRoot,
    );
    this.switchBlock = new SwitchBlock(
      this,
      "fullscreen",
      SWITCH_CELL,
      () => this.settings.fullscreen,
      () => this.applyFullscreen(),
      displayRoot,
    );
    new TextBlock(
      this,
      "gameboy-label",
      { minX: CONTENT_LABEL_X, minY: GAMEBOY_CELL.y, maxX: GAMEBOY_CELL.x, maxY: GAMEBOY_CELL.y },
      "显示虚拟按键",
      "normal",
      "left",
      displayRoot,
    );
    this.gameboySwitch = new SwitchBlock(
      this,
      "virtual-buttons",
      GAMEBOY_CELL,
      // auto 模式下开关显示的是当前生效状态（随设备与屏幕比例变化）
      () => virtualButtonsActive(this.settings),
      () => this.applyVirtualButtons(),
      displayRoot,
    );

    // 键位页：动作与绑定的列表（点击或确认后按新键绑定，方向键是移动的备选）
    this.building = "keys";
    const keysRoot = this.pageDiv();
    new TextBlock(
      this,
      "keys-note",
      { minX: 7, minY: 1, maxX: 14, maxY: 1 },
      "点击后按新键绑定 · 方向键始终是移动备选",
      "secondary",
      "center",
      keysRoot,
    );
    const { signal } = this.abort;
    (Object.keys(KEY_ACTION_LABELS) as KeyAction[]).forEach((action, i) => {
      const y = 2 + i * 0.85;
      new TextBlock(
        this,
        `key-label:${action}`,
        { minX: CONTENT_LABEL_X, minY: y, maxX: 12, maxY: y },
        KEY_ACTION_LABELS[action],
        "normal",
        "left",
        keysRoot,
      );
      const button = document.createElement("button");
      button.className = "key-binding";
      button.textContent = keyName(this.settings.keymap[action]);
      button.addEventListener("click", () => this.clickKeyRow(action), { signal });
      keysRoot.appendChild(button);
      this.project(button, { x: 12, y }, 1.5, "center");
      // 重置键：恢复该动作的默认绑定（捕获中禁用）；键位区右缘留出一格空隙（不越过 x13.5）
      const reset = document.createElement("button");
      reset.className = "key-binding key-reset";
      reset.textContent = "↺";
      reset.title = `恢复默认（${keyName(DEFAULT_KEYMAP[action])}）`;
      reset.addEventListener("click", () => this.resetKeyRow(action), { signal });
      keysRoot.appendChild(reset);
      this.project(reset, { x: 13.15, y }, 0.62, "center");
      this.keyRows.push({ action, button, reset });
      // 键位设置器也是文字区：角色要提前避开
      this.subTextCells.keys.push(...cellsOfRectSnapped({ minX: 11.25, minY: y, maxX: 13.46, maxY: y }));
    });
    // 结束捕获的按键松开后才解除抑制（见 suppressKey）
    window.addEventListener(
      "keyup",
      (event) => {
        if (this.suppressKey !== null && event.key.toLowerCase() === this.suppressKey) {
          this.suppressKey = null;
        }
      },
      { signal: this.abort.signal },
    );
    // 开发页（仅开发模式）：逐关卡的通关状态网格（行=章节、列=章内序号），
    // 用于调试关卡解锁与终末之诗；生产构建没有侧栏入口，本页不可达
    this.building = "dev";
    const devRoot = this.pageDiv();
    new TextBlock(
      this,
      "dev-note",
      { minX: 7, minY: 1, maxX: 14, maxY: 1 },
      "通关进度调整 · 点击切换单关 · 写入当前存档",
      "secondary",
      "center",
      devRoot,
    );
    levelIndex().chapters.forEach((chapter, r) => {
      const y = 2 + r * 0.85;
      chapter.levels.forEach((file, c) => {
        const url = levelUrl(file);
        const x = 7.55 + c * 0.88;
        const button = document.createElement("button");
        button.className = "key-binding dev-cell";
        button.textContent = file.replace(/\.json$/, "");
        button.addEventListener("click", () => this.toggleLevelCleared(url), { signal });
        devRoot.appendChild(button);
        this.project(button, { x, y }, 0.8, "center");
        this.devCells.push({ url, x, y, button });
      });
    });
    this.subTextCells.dev.push(
      ...cellsOfRectSnapped({ minX: 7.15, minY: 2, maxX: 14.11, maxY: 7.95 }),
    );
    const devActionY = 9;
    const devAll = document.createElement("button");
    devAll.className = "key-binding";
    devAll.textContent = "全部通关";
    devAll.addEventListener("click", () => this.devSetAll(true), { signal });
    devRoot.appendChild(devAll);
    this.project(devAll, { x: 10.3, y: devActionY }, 1.9, "center");
    this.devAll = devAll;
    const devNone = document.createElement("button");
    devNone.className = "key-binding";
    devNone.textContent = "清空进度";
    devNone.addEventListener("click", () => this.devSetAll(false), { signal });
    devRoot.appendChild(devNone);
    this.project(devNone, { x: 12.9, y: devActionY }, 1.9, "center");
    this.devNone = devNone;
    this.subTextCells.dev.push(
      ...cellsOfRectSnapped({ minX: 9.35, minY: devActionY, maxX: 13.85, maxY: devActionY }),
    );
    this.building = null;
    this.subRoots = { volume: volumeRoot, display: displayRoot, keys: keysRoot, dev: devRoot };

    // 系统级退出全屏（如按 Esc）时回同步开关状态
    document.addEventListener(
      "fullscreenchange",
      () => {
        this.settings.fullscreen = !!document.fullscreenElement;
        saveSettings(this.settings);
        this.switchBlock.refresh();
      },
      { signal: this.abort.signal },
    );

    this.addHint(() => {
      const km = loadSettings().keymap;
      return [
        kbd(keyName(km.reset)),
        " 切换区域 · ",
        kbd(keyName(km.up)),
        kbd(keyName(km.down)),
        " 选择 · ",
        kbd(keyName(km.left)),
        kbd(keyName(km.right)),
        " 调整 · ",
        kbd(keyName(km.confirm)),
        " 确认 · ",
        kbd(keyName(km.back)),
        " 返回",
      ];
    });
  }

  protected busy(): boolean {
    return this.pageBusy;
  }

  private pageDiv(): HTMLElement {
    const div = document.createElement("div");
    div.className = "page-layer hidden";
    this.layer.appendChild(div);
    return div;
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
    for (const entry of this.sidebar) group.add(entry.block.object);
    for (const group_ of Object.values(this.sliders)) {
      for (const block of group_.blocks) group.add(block.object);
    }
    for (const block of this.gbScaleSlider.blocks) group.add(block.object);
    group.add(this.switchBlock.object, this.gameboySwitch.object);
    return [{ mapId: MAIN_MAP_ID, group }];
  }

  /** 黑场盖满后换入本岛：音量箱/按键尺寸箱就位（位置即当前值），应用当前页面状态。 */
  onSwapIn(stage: Stage): void {
    stage.world.setConveyors([]);
    stage.world.setFlags([]);
    const keep = new Set<string>();
    for (const row of VOLUME_ROWS) {
      const boxId = `vol-${row.key}`;
      const pos = stage.boxCell(boxId) ?? {
        x: PLATE_XS[Math.round(this.settings.volumes[row.key] / 20)],
        y: row.y,
      };
      stage.trackBox(boxId, pos);
      stage.world.ensureBox(boxId, pos);
      keep.add(boxId);
    }
    const gbPos = stage.boxCell(GB_SCALE_BOX) ?? {
      x: GB_SCALE_XS[gbScaleIndex(this.settings.gameboyScale)],
      y: GB_SCALE_ROW,
    };
    stage.trackBox(GB_SCALE_BOX, gbPos);
    stage.world.ensureBox(GB_SCALE_BOX, gbPos);
    keep.add(GB_SCALE_BOX);
    stage.world.removeBoxesExcept(keep);
    for (const slider of Object.values(this.sliders)) slider.refresh();
    this.gbScaleSlider.refresh();
    this.refreshDevCells();
    this.applyPage(this.subPage, true);
  }

  /** 闲置游走不停留的格子：当前子页面的文本/设置器 + 踏板行（可行走但不停留）。 */
  override noWanderCells(): Vec2[] {
    return [
      ...this.subTextCells[this.subPage],
      ...VOLUME_ROWS.flatMap((row) => PLATE_XS.map((x) => ({ x, y: row.y }))),
      ...GB_SCALE_XS.map((x) => ({ x, y: GB_SCALE_ROW })),
    ];
  }

  onArrive(): void {
    this.switchBlock.refresh();
    this.gameboySwitch.refresh();
    this.kbIndex = null;
    this.refreshKb();
  }

  /** 键盘导航起点：忘记高亮位置后回到当前页面对应的侧栏按钮（而不是永远第一个）。 */
  protected kbStartIndex(context: number): number {
    if (context !== 0) return 0;
    const index = this.sidebar.findIndex((entry) => entry.page === this.subPage);
    return index >= 0 ? index : 0;
  }

  onDepart(): void {
    // 离开设置页：恢复 gameboy 模式（键位子页的暂停仅限本页）
    setGameboySuspended(false);
    this.clearPending();
    this.resetControlHovers();
  }

  // ---------- 子页面切换（岛内容变化，不黑场） ----------

  /** 各子页面的实心机关格（内容变化时角色需要让位的格子）。 */
  private pageSolidCells(page: SubPage): Vec2[] {
    if (page === "display") {
      return [
        SWITCH_CELL,
        GAMEBOY_CELL,
        this.stage.boxCell(GB_SCALE_BOX) ?? {
          x: GB_SCALE_XS[gbScaleIndex(this.settings.gameboyScale)],
          y: GB_SCALE_ROW,
        },
      ];
    }
    if (page === "volume") {
      return VOLUME_ROWS.map(
        (row) =>
          this.stage.boxCell(`vol-${row.key}`) ?? {
            x: PLATE_XS[Math.round(this.settings.volumes[row.key] / 20)],
            y: row.y,
          },
      );
    }
    return [];
  }

  /** 子页面的淡入淡出目标：音量页包含踏板与箱子，画面页是开关与尺寸滑条。 */
  private pageFadeTargets(page: SubPage): { objects: THREE.Object3D[]; entityIds: string[] } {
    if (page === "volume") {
      const objects = Object.values(this.sliders).flatMap((slider) =>
        slider.fadeTargets().objects,
      );
      return { objects, entityIds: VOLUME_ROWS.map((row) => `vol-${row.key}`) };
    }
    if (page === "display") {
      return {
        objects: [
          this.switchBlock.object,
          this.gameboySwitch.object,
          ...this.gbScaleSlider.fadeTargets().objects,
        ],
        entityIds: [GB_SCALE_BOX],
      };
    }
    return { objects: [], entityIds: [] };
  }

  /** 应用子页面障碍（实心机关 + 当前子页面的箱子为障碍）。 */
  private applyPageObstacles(page: SubPage): void {
    this.stage.setDynamicWalls(page === "display" ? [SWITCH_CELL, GAMEBOY_CELL] : []);
    this.stage.setActiveBoxes(
      page === "volume"
        ? VOLUME_ROWS.map((row) => `vol-${row.key}`)
        : page === "display"
          ? [GB_SCALE_BOX]
          : [],
    );
  }

  /** 立即切到某子页面（转场到达用，岛屿刚亮起，不做内容动画）。 */
  private applyPage(page: SubPage, instant: boolean): void {
    this.subPage = page;
    this.applyPageObstacles(page);
    this.applyGameboySuspension(page);
    for (const p of ["volume", "display", "keys", "dev"] as const) {
      const visible = p === page;
      this.subRoots[p].classList.toggle("hidden", !visible);
      if (instant) {
        this.stage.effects.setFadeNow(this.pageFadeTargets(p).objects, visible ? 1 : 0);
        for (const row of VOLUME_ROWS) {
          this.stage.world.setEntityVisible(`vol-${row.key}`, page === "volume");
        }
        this.stage.world.setEntityVisible(GB_SCALE_BOX, page === "display");
      }
    }
    for (const entry of this.sidebar) entry.block.refresh();
  }

  /**
   * 子页面切换（不涉及地形，不黑场）：旧元素淡出 → 站位冲突的角色
   * 移动到安全位置让位（含新页面的文本/设置器格子，提前避开文字）→
   * 应用新障碍 → 新元素淡入。
   */
  private changeSubPage(page: SubPage): void {
    if (page === this.subPage || this.pageBusy) return;
    audio.play("subpage", { cooldown: 0.1 });
    this.pageBusy = true;
    this.clearPending();
    this.resetControlHovers();
    const oldPage = this.subPage;
    this.subPage = page;
    this.applyGameboySuspension(page);
    for (const entry of this.sidebar) entry.block.refresh();
    this.subRoots[oldPage].classList.add("hidden");
    // 淡出与让位同时开始，都完成后新元素淡入
    const ready = this.afterAll(2, () => {
      this.applyPageObstacles(page);
      this.stage.setNoWander(this.noWanderCells());
      this.subRoots[page].classList.remove("hidden");
      this.refreshKb();
      this.stage.effects.fade(this.pageFadeTargets(page), 1, () => {
        this.pageBusy = false;
      });
    });
    this.stage.effects.fade(this.pageFadeTargets(oldPage), 0, ready);
    const incoming = [...this.pageSolidCells(page), ...this.subTextCells[page]];
    this.stage.evacuate(new Set(incoming.map((c) => `${c.x},${c.y}`)));
    this.stage.whenIdle(ready);
  }

  private refreshKb(): void {
    this.blurKb();
    this.kbIndex = null;
    this.kbContext = 0;
    this.syncKbdMode();
    const sidebarItems: KbItem[] = this.sidebar.map((entry) => entry.block.kbItem());
    const contentItems: KbItem[] = [];
    if (this.subPage === "volume") {
      for (const key of ["music", "sfx", "ui"] as const) contentItems.push(this.sliders[key].kbItem());
    } else if (this.subPage === "display") {
      contentItems.push(
        this.gbScaleSlider.kbItem(),
        this.switchBlock.kbItem(),
        this.gameboySwitch.kbItem(),
      );
    } else if (this.subPage === "keys") {
      for (const [rowIndex, row] of this.keyRows.entries()) {
        contentItems.push({
          hover: () => {
            row.button.classList.add("kb-focus");
            this.stage.walkAround(rectAround({ x: 12, y: Math.round(2 + rowIndex * 0.85) }, 0));
          },
          leave: () => row.button.classList.remove("kb-focus"),
          click: () => this.clickKeyRow(row.action),
          // 键位行也参与空间导航：左右键可在侧栏与本区之间智能跳转（见 page.kbNavigate）
          pos: { x: 12, y: 2 + rowIndex * 0.85 },
        });
        contentItems.push({
          hover: () => {
            row.reset.classList.add("kb-focus");
            this.stage.walkAround(rectAround({ x: 13, y: Math.round(2 + rowIndex * 0.85) }, 0));
          },
          leave: () => row.reset.classList.remove("kb-focus"),
          click: () => this.resetKeyRow(row.action),
          pos: { x: 13.15, y: 2 + rowIndex * 0.85 },
        });
      }
    } else if (this.subPage === "dev") {
      for (const cell of this.devCells) {
        contentItems.push({
          hover: () => {
            cell.button.classList.add("kb-focus");
            this.stage.walkAround(rectAround({ x: Math.round(cell.x), y: Math.round(cell.y) }, 0));
          },
          leave: () => cell.button.classList.remove("kb-focus"),
          click: () => this.toggleLevelCleared(cell.url),
          pos: { x: cell.x, y: cell.y },
        });
      }
      for (const button of [this.devAll, this.devNone]) {
        if (!button) continue;
        const x = button === this.devAll ? 10.3 : 12.9;
        contentItems.push({
          hover: () => {
            button.classList.add("kb-focus");
            this.stage.walkAround(rectAround({ x: Math.round(x), y: 9 }, 0));
          },
          leave: () => button.classList.remove("kb-focus"),
          click: () => button.click(),
          pos: { x, y: 9 },
        });
      }
    }
    // 两个键盘上下文：Tab 在侧栏与内容区之间切换（见 page.kbNavigate）
    this.kbContexts = [sidebarItems, contentItems];
  }

  /**
   * 键位/开发子页暂停 gameboy 模式（全屏取景、隐藏虚拟按键）：密集列表
   * 在取景有效区里太挤，回到引入 gameboy 之前的呈现规格；触屏改用点击。
   */
  private applyGameboySuspension(page: SubPage): void {
    setGameboySuspended(page === "keys" || page === "dev");
  }

  private clickSidebar(page: SubPage | "back"): void {
    if (page === "back") {
      // 与各页面一致：生效后停留片刻再离开（见 page.NAV_DELAY_MS）
      this.later(() => this.manager.goTo("menu"), NAV_DELAY_MS);
    } else if (page !== this.subPage) {
      this.changeSubPage(page);
    }
  }

  /** 离开子页面/转场时丢弃排队的推箱与目标样式。 */
  private clearPending(): void {
    this.stage.clearJobs();
    this.sidebarGroup.clearPending();
    for (const slider of Object.values(this.sliders)) slider.clearPending();
    this.gbScaleSlider.clearPending();
  }

  /** 层隐藏时指针可能收不到 mouseleave：统一恢复悬停/按下态。 */
  private resetControlHovers(): void {
    for (const entry of this.sidebar) entry.block.resetHover();
    for (const slider of Object.values(this.sliders)) {
      slider.resetHovers();
      slider.refresh();
    }
    this.gbScaleSlider.resetHovers();
    this.gbScaleSlider.refresh();
    this.switchBlock.resetHover();
    this.gameboySwitch.resetHover();
  }

  /** 全屏在角色挤压开关后生效（乐观更新；系统级退出由 fullscreenchange 回同步）。 */
  private applyFullscreen(): void {
    const target = !document.fullscreenElement;
    this.settings.fullscreen = target;
    saveSettings(this.settings);
    if (target) void document.documentElement.requestFullscreen().catch(() => {});
    else void document.exitFullscreen().catch(() => {});
  }

  /**
   * 虚拟按键开关：翻转当前生效状态。auto（移动设备竖屏默认启用）下首次
   * 切换后转为显式开/关；取景有效区的应用由 main.ts 监听设置变化完成。
   */
  private applyVirtualButtons(): void {
    this.settings.virtualButtons = !virtualButtonsActive(this.settings);
    saveSettings(this.settings);
  }

  // ---------- 开发页：通关进度调整 ----------

  /** 切换单个关卡的通关状态，写活动存档并按章节规则重算解锁。 */
  private toggleLevelCleared(url: string): void {
    if (!this.active() || this.pageBusy) return;
    const cleared = new Set(activeSlot()?.slot.cleared ?? []);
    const done = cleared.has(url);
    if (done) cleared.delete(url);
    else cleared.add(url);
    devSetCleared(cleared);
    audio.play("keyRebindBound", { cooldown: 0.05 });
    this.refreshDevCells();
  }

  /** 整体操作：全部通关 / 清空进度。 */
  private devSetAll(cleared: boolean): void {
    if (!this.active() || this.pageBusy) return;
    const all = levelIndex().chapters.flatMap((chapter) => chapter.levels.map(levelUrl));
    devSetCleared(cleared ? all : []);
    audio.play("keyRebindBound", { cooldown: 0.05 });
    this.refreshDevCells();
    this.manager.toast(cleared ? "已标记全部关卡通关" : "已清空通关进度");
  }

  /** 关卡格子的点亮状态随活动存档刷新（换入与每次调整后调用）。 */
  private refreshDevCells(): void {
    const cleared = new Set(activeSlot()?.slot.cleared ?? []);
    for (const cell of this.devCells) {
      cell.button.classList.toggle("dev-cleared", cleared.has(cell.url));
    }
  }

  // ---------- 键位捕获 ----------

  /** 点击/确认键位行：进入捕获；捕获中再点同一行则取消（任何按键都会被绑定，取消只能这样）。 */
  private clickKeyRow(action: KeyAction): void {
    if (!this.active() || this.pageBusy) return;
    if (this.capturing === action) this.finishCapture(null);
    else this.captureKey(action);
  }

  /** 重置键：恢复该动作的默认绑定；捕获中点击则先取消捕获。 */
  private resetKeyRow(action: KeyAction): void {
    if (!this.active() || this.pageBusy) return;
    audio.play("keyRebindReset", { cooldown: 0.05 });
    if (this.capturing) this.finishCapture(null);
    this.settings.keymap[action] = DEFAULT_KEYMAP[action];
    saveSettings(this.settings);
    for (const row of this.keyRows) {
      row.button.textContent = keyName(this.settings.keymap[row.action]);
    }
  }

  private captureKey(action: KeyAction): void {
    if (this.capturing) return;
    audio.play("keyRebindStart", { cooldown: 0.05 });
    this.capturing = action;
    for (const row of this.keyRows) {
      const active = row.action === action;
      row.button.classList.toggle("capturing", active);
      row.button.disabled = !active;
      row.reset.disabled = true;
      if (active) row.button.textContent = "按键…";
    }
  }

  private finishCapture(key: string | null, rawKey?: string): void {
    const action = this.capturing;
    this.capturing = null;
    if (action && key) {
      this.settings.keymap[action] = key;
      saveSettings(this.settings);
      audio.play("keyRebindBound", { cooldown: 0.05 });
    }
    // 结束捕获的按键在松开前抑制其连发（见 onKey）
    if (rawKey !== undefined) this.suppressKey = rawKey.toLowerCase();
    for (const row of this.keyRows) {
      row.button.classList.remove("capturing");
      row.button.disabled = false;
      row.reset.disabled = false;
      row.button.textContent = keyName(this.settings.keymap[row.action]);
    }
  }

  onKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    // 刚结束捕获的按键仍按着：吞掉它（含连发），不触发任何页面行为
    if (this.suppressKey !== null && key === this.suppressKey) {
      event.preventDefault();
      return;
    }
    // 键位捕获中：下一次按键成为新绑定（任何键都可绑定；取消靠再点同一行）
    if (this.capturing) {
      event.preventDefault();
      this.finishCapture(key, event.key);
      return;
    }
    if (key === this.settings.keymap.back.toLowerCase()) {
      const back = this.sidebar.find((entry) => entry.page === "back");
      back?.block.click();
      return;
    }
    this.kbNavigate(event);
  }
}
