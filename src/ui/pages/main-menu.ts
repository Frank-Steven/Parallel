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
import { activeSaveLabel, activeSlot, keyName, latestSave, loadSettings, setActiveSlot } from "../store";
import { allLevelUrls, levelIndex, levelUrl } from "../levels";
import type { LevelSelectPage } from "./level-select";
import { prefetchLevel } from "../level-prewarm";
import { guide } from "../guide";
import type { SavesPage } from "./saves";
import { ButtonBlock } from "../blocks/button";
import { audio } from "../../audio";
import type { MusicKey } from "../../audio/music";
import { ButtonGroup } from "../blocks/group";
import { TextBlock } from "../blocks/text";

/**
 * 主菜单岛（11×11 带框正方形）：标题文本块 + 六个文字按钮块，
 * 底行显示当前存档（槽位 · 进行到的关卡，每次换入刷新）。
 * 悬停（或键盘导航）时角色走到块的两侧但不挤；点击时角色到位后往中间
 * 挤一下 → 块闪一下 → 生效（转场/进关卡/提示）。「继续」落到当前活动存档所在章节的选关页（未细读章先读卡）
 * （底行展示的那个）；没有存档时「继续」「关卡进度」禁用（置灰、不可点击不可选中）。
 */

type MenuAction = "new" | "continue" | "levels" | "load" | "settings" | "exit";

const OPTIONS: { label: string; action: MenuAction }[] = [
  { label: "继续", action: "continue" },
  { label: "关卡进度", action: "levels" },
  { label: "存档", action: "load" },
  { label: "新游戏", action: "new" },
  { label: "设置", action: "settings" },
  { label: "退出游戏", action: "exit" },
];

/** 按钮块：居中占岛内侧 4–6 列、3–8 行 */
const OPTION_RECTS: Rect[] = OPTIONS.map((_, i) => ({ minX: 4, minY: 3 + i, maxX: 6, maxY: 3 + i }));

/** 无操作多久后把记住的悬停位置重置为初始位置（毫秒） */
const KEYBOARD_RESET_MS = 8000;

const SPECS: CharacterSpec[] = [
  {
    id: "A",
    spawn: { x: 2, y: 9 },
    // 转场站位只在最底行：按钮区已到 y8，不能站上按钮
    target: { minX: 1, minY: 9, maxX: 3, maxY: 9 },
    region: { minX: 1, minY: 1, maxX: 9, maxY: 9 },
  },
  {
    id: "B",
    spawn: { x: 8, y: 9 },
    target: { minX: 7, minY: 9, maxX: 9, maxY: 9 },
    region: { minX: 1, minY: 1, maxX: 9, maxY: 9 },
  },
];

export class MainMenuPage extends Page {
  readonly music: MusicKey = "p001";
  private readonly tiles: string[];
  private readonly saveLabel: TextBlock;
  private readonly buttons: ButtonBlock[];
  private readonly buttonGroup = new ButtonGroup(this);
  private rememberedIndex: number | null = null;
  private lastHoverTime = 0;

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "menu");
    this.tiles = islandTiles(11, 11, (x, y) =>
      OPTION_RECTS.some((r) => containsCell(r, { x, y })),
    );

    // 标题与副标题（文本块，不占空间）
    new TextBlock(this, "title", { minX: 1, minY: 1, maxX: 9, maxY: 1 }, "PARALLEL", "title");
    new TextBlock(this, "subtitle", { minX: 1, minY: 2, maxX: 9, maxY: 2 }, "同 行", "secondary");
    // 底行：当前存档（槽位 · 进行到的关卡），每次换入随存档刷新
    this.saveLabel = new TextBlock(
      this,
      "save",
      { minX: 1, minY: 9, maxX: 9, maxY: 9 },
      "",
      "secondary",
    );

    this.buttons = OPTIONS.map(
      (option, i) =>
        new ButtonBlock(this, {
          id: `menu:${option.action}`,
          rect: OPTION_RECTS[i],
          text: option.label,
          group: this.buttonGroup,
          action: () => this.activate(option.action),
          onIntent: () => this.prefetchFor(option.action),
          onHoverPrefetch: () => this.prefetchFor(option.action),
          onHover: () => {
            this.rememberedIndex = i;
            this.lastHoverTime = performance.now();
          },
        }),
    );

    this.addHint(() => {
      const km = loadSettings().keymap;
      return [
        "点击选择 · ",
        kbd(keyName(km.up)),
        kbd(keyName(km.down)),
        " 移动 · ",
        kbd(keyName(km.confirm)),
        " 确认",
      ];
    });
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
    for (const button of this.buttons) group.add(button.object);
    return [{ mapId: MAIN_MAP_ID, group }];
  }

  onSwapIn(stage: Stage): void {
    stage.world.removeBoxesExcept(new Set());
    stage.world.setConveyors([]);
    stage.world.setFlags([]);
    // 黑场掩护下刷新当前存档（可能刚在存档页换过槽）：揭示时文字已就位
    const noSave = !latestSave();
    this.saveLabel.setText(activeSaveLabel() ?? "无存档");
    // 无存档时「继续」「关卡进度」禁用（置灰、不可点击不可选中）
    this.buttons.forEach((button, i) => {
      const action = OPTIONS[i].action;
      button.setDisabled(noSave && (action === "continue" || action === "levels"));
    });
  }

  private prefetchFor(action: MenuAction): void {
    if (action !== "continue") return;
    const target = activeSlot() ?? latestSave();
    if (!target) return;
    const cleared = new Set(target.slot.cleared);
    if (!allLevelUrls().every((u) => cleared.has(u))) {
      prefetchLevel(target.slot.current, 10);
    }
  }

  onArrive(): void {
    this.prefetchFor("continue");
    this.kbIndex = null;
    this.syncKbdMode();
    this.kbContexts = [this.buttons.map((button) => button.kbItem())];
    guide.notifyMenuOverview(() => this.active());
    guide.notifyMenuArrive(() => this.active(), activeSlot() !== null || latestSave() !== null);
  }

  onDepart(): void {
    guide.dismissForSceneChange();
    this.buttonGroup.clearPending();
    for (const button of this.buttons) button.resetHover();
  }

  /** 点击选项的生效行为（挤压完成后才被调用）。 */
  private activate(action: MenuAction): void {
    switch (action) {
      case "settings":
        this.later(() => this.manager.goTo("settings"), NAV_DELAY_MS);
        break;
      case "load":
        // 存档页总是可用：空槽位可以直接开始新游戏
        this.later(() => this.manager.goTo("saves"), NAV_DELAY_MS);
        break;
      case "levels":
        this.later(() => this.manager.goTo("levels"), NAV_DELAY_MS);
        break;
      case "new":
        // 新游戏路由到存档页选择槽位（选槽模式：选完直接进第一关）
        this.later(() => {
          this.manager.sceneNamed<SavesPage>("saves")?.beginNewGamePick();
          this.manager.goTo("saves");
        }, NAV_DELAY_MS);
        break;
      case "continue": {
        // 继续当前活动存档（底行展示的那个），统一落到存档当前关所在章的选关页，不代跳直接进关；
        // 若本章必须品还没初章细读则先经读卡流程（读完同样回选关该章）；活动槽为空退最近更新存档。
        const target = activeSlot() ?? latestSave();
        if (target) {
          this.later(() => {
            setActiveSlot(target.index);
            const chapters = levelIndex().chapters;
            const normalized = target.slot.current.startsWith("/") ? target.slot.current : `/${target.slot.current}`;
            const chIdx = chapters.findIndex((ch) =>
              [...ch.levels, ...(ch.challenges ?? [])].some((f) => levelUrl(f) === normalized),
            );
            const chSeen = chIdx >= 0 && (activeSlot()?.slot.collectibleSeen ?? []).includes(chapters[chIdx].id);
            if (!chSeen && chIdx >= 0) {
              void this.manager.startLevel(target.slot.current);
              return;
            }
            this.manager.sceneNamed<LevelSelectPage>("levels")?.requestReturnChapter(Math.max(0, chIdx));
            this.manager.goTo("levels");
          }, NAV_DELAY_MS);
        } else {
          this.manager.toast("暂无存档", "denied");
        }
        break;
      }
      case "exit":
        audio.play("exit", { cooldown: 0.2 });
        this.later(() => {
          // Tauri 环境走原生退出；纯 web（浏览器）只能尝试关闭标签页
          const tauriExit = window.__TAURI__?.app?.exit;
          if (tauriExit) {
            void tauriExit(0);
            return;
          }
          window.close();
          this.manager.toast("如果窗口未关闭，请直接关闭游戏窗口");
        }, 400);
        break;
    }
  }

  /** 键盘导航起点：记住的最后悬停位置。 */
  protected kbStartIndex(): number {
    return this.rememberedIndex ?? 0;
  }

  onKey(event: KeyboardEvent): void {
    // 一段时间无操作后，记住的悬停位置重置为初始位置
    const key = event.key.toLowerCase();
    const km = loadSettings().keymap;
    const isMove = key === km.up.toLowerCase() || key === km.down.toLowerCase();
    if (isMove && performance.now() - this.lastHoverTime > KEYBOARD_RESET_MS) {
      this.rememberedIndex = null;
    }
    this.kbNavigate(event);
  }
}
