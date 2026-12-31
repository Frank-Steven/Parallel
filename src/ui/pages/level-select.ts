import * as THREE from "three";
import { islandTiles } from "../tiles";
import type { Vec2 } from "../../core/direction";
import { DEFAULT_MOTION } from "../../renderer/camera";
import { containsCell } from "../../renderer/geometry";
import type { Rect } from "../../renderer/geometry";
import { MAIN_MAP_ID } from "../../renderer/map-view";
import type { TerrainSpec } from "../../renderer/map-view";
import type { CharacterSpec } from "../character";
import { Page, kbd, NAV_DELAY_MS } from "../page";
import type { KbItem } from "../page";
import type { SceneManager } from "../scene";
import type { Stage } from "../stage";
import { levelDisplayLabel, levelIndex, levelUrl } from "../levels";
import { prefetchLevel } from "../level-prewarm";
import {
  COLLECTIBLES_CHANGED,
  activeSlot,
  clearFreshCollectibles,
  keyName,
  loadSettings,
  markCollectiblesRead,
  markCollectiblesStamped,
  markLastCollectible,
} from "../store";
import {
  chapterProgress,
  isChapterMainlineCleared,
  isChallengeUnlocked,
  isChapterUnlocked,
  isMainlineUnlocked,
} from "../progression";
import { ButtonBlock } from "../blocks/button";
import type { ButtonColorScheme } from "../blocks/button";
import { ButtonGroup } from "../blocks/group";
import { TextBlock } from "../blocks/text";
import { CollectibleModal } from "../collectible";
import { collectibleFlow } from "../collectible-flow";
import { hasUnreadCollectibleLamp, isFullCollectionStamped, isNonRequiredCollectibleId } from "../collectible-data";
import { awardAchievement } from "../achievements";
import { EndPoem } from "../end-poem";
import { exChapterIndexOfUrl, exManifest, exUrl, exBridgeStage } from "../ex-levels";
import {
  BIG_BOUNDS,
  BRIDGE_ASSEMBLY_MS,
  I1_ISLAND,
  I2_ISLAND,
  TRI_BY_ID,
  TRI_SPECS,
  buildBigTiles,
  collectWalkObstacles,
  defaultExLevelFocus,
  exSlotVisual,
  resolveJunctionTriKey,
  revealProgressFor,
  resolveIslandBtnDir,
  viewRectForMode,
  visibleTrisForView,
  walkFollowRect,
  walkTargetsForMode,
} from "../ex-bridge-model";
import type { BridgeSegment, NavDir, TriId, ViewMode } from "../ex-bridge-model";
import { createTileTerrainHandle } from "../ex-tile-terrain";
import type { TileTerrainHandle } from "../ex-tile-terrain";
import { createBridgeDebrisHandle, createSvgTriOverlay } from "../ex-bridge-view";
import type { BridgeDebrisHandle, SvgTriOverlay } from "../ex-bridge-view";
import { guide } from "../guide";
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
const EX1_PALETTE = {
  cleared: { bg: 0x1d4b58, border: 0x7fe3f2, text: "#dffaff" },
  open: { bg: 0x1f3340, border: 0x4d95a8, text: "#bfe9f2" },
  locked: { bg: 0x1c1f30, border: 0x38405c, text: "#8a91ab" },
} as const;
const EX2_PALETTE = {
  cleared: { bg: 0x5c3526, border: 0xf2a075, text: "#ffe5d8" },
  open: { bg: 0x352a30, border: 0xa86d55, text: "#efc3ae" },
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
  private readonly baseMainTiles: string[];
  private tiles: string[];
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
  // ---------- EX 拓展大地图（砖块桥 + T 字路口 + i1/i2 岛） ----------
  private exView: ViewMode = "main";
  /** 路标当前实际展示的内容视图：沿桥行走途中保持出发视图不变，待落定后再换目标视图 */
  private triDisplayView: ViewMode = "main";
  private returnExView: ViewMode | null = null;
  private returnExFocusSlot: number | null = null;
  private bridgeStage: 0 | 1 | 2 = 0;
  private assemblyStarts: Partial<Record<BridgeSegment, number>> = {};
  private lastTileKey = "";
  private lastStagePollMs = 0;
  private walkSeq = 0;
  private cameraFollowMode: ViewMode | null = null;
  private cameraRectOverride: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  private crackOverviewActive = false;
  private readonly ex1Buttons: ButtonBlock[] = [];
  private readonly ex2Buttons: ButtonBlock[] = [];
  private readonly ex1KbItems: KbItem[] = [];
  private readonly ex2KbItems: KbItem[] = [];
  private readonly exSlotByItem = new Map<KbItem, { pack: 0 | 1; slot: number }>();
  private readonly buttonKbCache = new WeakMap<ButtonBlock, KbItem>();
  private exHeaders!: { i1: TextBlock; i2: TextBlock; i1Sub: TextBlock; i2Sub: TextBlock };
  private tileTerrain: TileTerrainHandle | null = null;
  private debris: BridgeDebrisHandle | null = null;
  private readonly triSvg: SvgTriOverlay;
  private readonly triKbItems: Record<TriId, KbItem>;
  private readonly triItemMap = new Map<KbItem, TriId>();
  private hoveredTri: TriId | null = null;
  private collectible: CollectibleModal | null = null;
  private poem: EndPoem | null = null;
  private hiddenForPoem: HTMLElement[] = [];
  /** 被动/仪式自动弹窗关闭后要落脚的选关章节（仅 consumePendingAutoOpen 写入一次，手动打开不设置） */
  private postModalChapter: number | null = null;
  /** 被动自动弹窗关窗后用于「点新解锁章节切换」引导的下一章下标 */
  private nextGuideIndex: number | null = null;
  /** 到达选关页时要执行的被动自动弹窗指令（只由显式来源写入一次；手动点「收藏品」不入队） */
  private pendingAutoOpen: {
    chapterIndex: number;
    nextGuideIndex?: number;
    mode?: "chapter" | "library";
  } | null = null;
  /** 不自动弹窗的回选关请求落点章节（仅落选关章节不弹收藏窗） */
  private returnChapterIndex: number | null = null;
  private returnNextGuideIndex: number | null = null;

  constructor(stage: Stage, manager: SceneManager) {
    super(stage, manager, "levels");
    const index = levelIndex();

    this.baseMainTiles = islandTiles(ISLAND_COLS, ISLAND_ROWS, (x, y) => {
      if (containsCell(DIVIDER, { x, y })) return true;
      if (containsCell(HOME_RECT, { x, y }) || containsCell(COLLECTIBLE_RECT, { x, y })) return true;
      if (index.chapters.some((_, i) => containsCell(chapterRect(i), { x, y }))) return true;
      return [...MAINLINE_RECTS, ...CHALLENGE_RECTS].some((r) => containsCell(r, { x, y }));
    });
    this.bridgeStage = exBridgeStage(index.chapters, exManifest(), this.clearedList());
    this.tiles = buildBigTiles(this.baseMainTiles, this.bridgeStage);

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
          onIntent: () => this.prefetchMainSlot(i),
          onHoverPrefetch: () => this.prefetchMainSlot(i),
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
          onIntent: () => this.prefetchChallengeSlot(i),
          onHoverPrefetch: () => this.prefetchChallengeSlot(i),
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
    for (const pack of [0, 1] as const) {
      const buttons = pack === 0 ? this.ex1Buttons : this.ex2Buttons;
      const kbList = pack === 0 ? this.ex1KbItems : this.ex2KbItems;
      const layout = pack === 0 ? I1_ISLAND : I2_ISLAND;
      layout.buttonsWorld.forEach((rect, i) => {
        const btn = new ButtonBlock(this, {
          id: `ex${pack + 1}-slot:${i}`,
          rect,
          text: "",
          group: this.buttonGroup,
          color: () => this.exColor(pack, i),
          action: () => this.clickExLevel(pack, i),
          onIntent: () => {
            const u = this.exSlotUrl(pack, i);
            if (u) prefetchLevel(u, 14);
          },
          onHoverPrefetch: () => {
            const u = this.exSlotUrl(pack, i);
            if (u) prefetchLevel(u, 4);
          },
        });
        buttons.push(btn);
        const kb = btn.kbItem();
        kbList.push(kb);
        this.exSlotByItem.set(kb, { pack, slot: i });
      });
    }
    this.exHeaders = {
      i1: new TextBlock(this, "ex-i1-header", I1_ISLAND.headerWorld, "EX-1 · 裂流", "normal"),
      i2: new TextBlock(this, "ex-i2-header", I2_ISLAND.headerWorld, "EX-2 · 重匣", "normal"),
      i1Sub: new TextBlock(this, "ex-i1-sub", I1_ISLAND.subHeaderWorld, "", "secondary"),
      i2Sub: new TextBlock(this, "ex-i2-sub", I2_ISLAND.subHeaderWorld, "", "secondary"),
    };

    this.triSvg = createSvgTriOverlay({
      world: this.stage.world,
      layer: this.layer,
      onActivate: (id) => this.activateTriangle(id, false),
      onHover: (id, on) => {
        if (on) {
          this.hoveredTri = id;
          audio.play("hover", { cooldown: 0.05 });
        } else if (this.hoveredTri === id) {
          this.hoveredTri = null;
        }
      },
    });
    this.triKbItems = Object.fromEntries(
      TRI_SPECS.map((spec) => {
        const item: KbItem = {
          hover: () => {
            this.hoveredTri = spec.id;
          },
          leave: () => {
            if (this.hoveredTri === spec.id) this.hoveredTri = null;
          },
          click: () => this.activateTriangle(spec.id, true),
          pos: { x: spec.center.x, y: spec.center.y },
          el: this.triSvg.elementOf(spec.id),
        };
        this.triItemMap.set(item, spec.id);
        return [spec.id, item];
      }),
    ) as Record<TriId, KbItem>;

    // 库存/已读变化即同步按钮未读白灯（如页面停留不动时解锁「摸鱼观察员」等新卡直接入库的场景）
    window.addEventListener(
      COLLECTIBLES_CHANGED,
      () => {
        this.collectibleButton.setUnreadLamp(this.hasUnreadLamp());
        if (this.active() && !this.collectible && !collectibleFlow.isOpen()) {
          this.maybeNotifyButtonLampGuide();
        }
      },
      { signal: this.abort.signal },
    );

    this.addHint(() => this.exHintParts());
  }

  /** 沿桥寻路（cameraFollowMode）或裂岛铺桥演出（crackOverviewActive）期间视同忙状态：
   *  统一拒绝按钮悬停（walkAround）、点击挤压（interact）、按下高亮与键盘焦点/确认，
   *  防止角色在 main-i1-i2 途中被按钮选中事件拉走掉头。 */
  protected override busy(): boolean {
    return this.cameraFollowMode !== null || this.crackOverviewActive;
  }

  private exHintParts(): (string | HTMLElement)[] {
    const km = loadSettings().keymap;
    const backLabel = this.exView === "main" ? " 主菜单" : " 返回";
    return [
      kbd(keyName(km.up)),
      kbd(keyName(km.left)),
      kbd(keyName(km.down)),
      kbd(keyName(km.right)),
      " 选择 · ",
      kbd(keyName(km.confirm)),
      " 前往 · ",
      kbd(keyName(km.back)),
      backLabel,
    ];
  }

  private exStageSeenKey(): string {
    return `parallel:ex-bridge-stage:${activeSlot()?.index ?? -1}`;
  }

  private exSlotUrl(pack: 0 | 1, slot: number): string | null {
    const file = exManifest().chapters[pack]?.levels[slot];
    return file ? exUrl(file) : null;
  }

  private exColor(pack: 0 | 1, slot: number): ButtonColorScheme {
    const v = exSlotVisual(exManifest(), pack, slot, this.bridgeStage, this.clearedList());
    const pal = pack === 0 ? EX1_PALETTE : EX2_PALETTE;
    if (!v.unlocked) return pal.locked;
    return v.cleared ? pal.cleared : pal.open;
  }

  private clickExLevel(pack: 0 | 1, slot: number): void {
    if (!exSlotVisual(exManifest(), pack, slot, this.bridgeStage, this.clearedList()).unlocked) return;
    const url = this.exSlotUrl(pack, slot);
    if (!url) return;
    prefetchLevel(url, 14);
    void this.manager.startLevel(url);
  }

  /** 从 EX 关卡退出/结算回选关：落到对应拓展岛（由场景转场把角色送上该岛） */
  requestReturnEx(url: string): void {
    const packIdx = exChapterIndexOfUrl(exManifest(), url);
    if (packIdx < 0) return;
    const mode: ViewMode = packIdx === 1 ? "i2" : "i1";
    const file = url.startsWith("/ex/") ? url.slice(4) : url;
    const slot = exManifest().chapters[packIdx]?.levels.indexOf(file) ?? -1;
    this.returnExView = mode;
    this.returnExFocusSlot = slot >= 0 ? slot : null;
    this.exView = mode;
    this.cameraFollowMode = null;
    this.cameraRectOverride = null;
    this.pendingAutoOpen = null;
    this.returnChapterIndex = null;
  }

  /** 应用当前阶段 + 铺设进度生成 tiles 到合并地形句柄，并同步角色寻路阻挡 */
  private syncTilesToWorld(nowMs: number, force = false): void {
    // 量化到 24 档且铺图直接使用同一量化值（floor(p*24)/24 只在 p===1 时取到 1），保证最后一排一定精确铺满且至多重建 24 次
    const q = (startMs: number | undefined) =>
      startMs === undefined ? 24 : Math.floor(revealProgressFor(startMs, nowMs) * 24);
    const qTrunk = q(this.assemblyStarts.trunk);
    const qI1 = q(this.assemblyStarts.i1);
    const qI2 = q(this.assemblyStarts.i2);
    const key = `${this.bridgeStage}|${qTrunk}|${qI1}|${qI2}`;
    if (!force && key === this.lastTileKey) return;
    this.lastTileKey = key;
    this.tiles = buildBigTiles(this.baseMainTiles, this.bridgeStage, { trunk: qTrunk / 24, i1: qI1 / 24, i2: qI2 / 24 });
    this.tileTerrain?.sync(this.tiles);
    if (this.active() || this.exView !== "main") {
      this.stage.setBounds(BIG_BOUNDS);
      this.stage.setStaticWalls(this.solidCells());
    }
  }

  private applyCameraTarget(instant: boolean): void {
    const cam = this.stage.world.rig.primary;
    cam.padding = this.cameraFollowMode !== null ? 2.4 : 1.15;
    cam.motion = { ...DEFAULT_MOTION };
    this.stage.world.setCameraTarget(() => this.viewTargetRect(), instant);
  }

  private viewTargetRect(): Rect {
    if (this.cameraFollowMode !== null) {
      return walkFollowRect(this.stage.charactersRect());
    }
    if (this.cameraRectOverride) return this.cameraRectOverride;
    return viewRectForMode(this.exView, this.bridgeStage);
  }

  /**
   * 触发路标或返回键后：不瞬移角色，而是让角色通过真实 BFS 寻路沿桥走到目标岛/路口，
   * 镜头先跟随角色走（cameraFollowMode），全员停下（whenIdle）后再落到目标岛完整取景。
   */
  private walkPartyTo(mode: ViewMode, viaKeyboard: boolean): void {
    const token = ++this.walkSeq;
    this.exView = mode;
    this.hoveredTri = null;
    this.crackOverviewActive = false;
    this.cameraRectOverride = null;
    this.buttonGroup.clearPending();
    this.stage.cancelInteraction();
    this.blurKb();
    this.kbIndex = null;
    this.kbContext = 0;
    this.syncKbdMode();
    this.syncKbItemsForView();
    this.refreshContent();
    this.refreshHints();

    this.stage.setBounds(BIG_BOUNDS);
    this.stage.setStaticWalls(this.solidCells());
    const targets = walkTargetsForMode(mode);
    const specs: CharacterSpec[] = this.stage.charIds().map((id, i) => ({
      id,
      spawn: { x: targets[i % targets.length].target.minX, y: targets[i % targets.length].target.minY },
      target: { ...targets[i % targets.length].target },
      region: { ...targets[i % targets.length].region },
    }));
    // 设置 region 后使用 walkToTargets 做真实寻路
    this.cameraFollowMode = mode;
    this.applyCameraTarget(false);
    this.stage.walkToTargets(specs, this.solidCells());

    const finishWalk = () => {
      if (token !== this.walkSeq || this.cameraFollowMode !== mode) return;
      this.cameraFollowMode = null;
      this.applyCameraTarget(false);
      if (viaKeyboard) {
        const idx = this.defaultFocusIndexForView(mode);
        if (idx >= 0) this.applyKbFocus(idx);
      }
    };
    this.stage.whenIdle(finishWalk);
    this.later(finishWalk, 12_000); // 极端卡住兜底（仅当仍在本次行走 token 内才执行一次）
  }

  private defaultFocusIndexForView(mode: ViewMode, specificSlot?: number): number {
    const items = this.kbContexts[0] ?? [];
    if (mode === "main") return Math.min(this.chapter, this.chapterButtons.length - 1);
    if (mode === "junction") {
      const id = visibleTrisForView("junction", this.bridgeStage)[0] ?? "tri:to-main";
      return items.indexOf(this.triKbItems[id]);
    }
    if (mode === "i1") {
      const slot = specificSlot ?? defaultExLevelFocus(exManifest(), 0, this.bridgeStage, this.clearedList());
      return items.indexOf(this.ex1KbItems[slot] ?? this.ex1KbItems[0]);
    }
    const slot = specificSlot ?? defaultExLevelFocus(exManifest(), 1, this.bridgeStage, this.clearedList());
    return items.indexOf(this.ex2KbItems[slot] ?? this.ex2KbItems[0]);
  }

  private activateTriangle(id: TriId, viaKeyboard: boolean): void {
    if (this.poem || this.collectible || collectibleFlow.isOpen() || this.manager.locked() || this.busy()) return;
    const spec = TRI_BY_ID[id];
    // 安全校验：未显示的三角不响应（i2 未接通时不存在去 i2 的三角）
    if (!visibleTrisForView(this.exView, this.bridgeStage).includes(id)) return;
    audio.play("select", { cooldown: 0.05 });
    this.walkPartyTo(spec.targetView, viaKeyboard);
  }

  private syncKbItemsForView(): void {
    this.kbContext = 0;
    if (this.exView === "main") {
      this.kbContexts[0] = [
        ...this.kbButtonList().map((b) => this.cachedButtonKb(b)),
        ...(this.bridgeStage >= 1 ? [this.triKbItems["tri:bridge"]] : []),
      ];
    } else if (this.exView === "junction") {
      this.kbContexts[0] = visibleTrisForView("junction", this.bridgeStage).map((id) => this.triKbItems[id]);
    } else if (this.exView === "i1") {
      this.kbContexts[0] = [...this.ex1KbItems, this.triKbItems["tri:i1-back"]];
    } else {
      this.kbContexts[0] = [...this.ex2KbItems, this.triKbItems["tri:i2-back"]];
    }
    if (this.kbIndex !== null && this.kbIndex >= (this.kbContexts[0]?.length ?? 0)) this.kbIndex = null;
  }

  private cachedButtonKb(b: ButtonBlock): KbItem {
    let kb = this.buttonKbCache.get(b);
    if (!kb) {
      kb = b.kbItem();
      this.buttonKbCache.set(b, kb);
    }
    return kb;
  }

  /** 按阶段与已播记录判断是否需要播裂开/补桥演出；角色在桥铺好后真实沿桥走过去 */
  private tryStartCrackReveal(nowMs: number, onArrival: boolean): void {
    const stage = exBridgeStage(levelIndex().chapters, exManifest(), this.clearedList());
    if (stage === 0) {
      if (this.bridgeStage !== 0) {
        this.bridgeStage = 0;
        this.assemblyStarts = {};
        this.exView = "main";
        this.cameraFollowMode = null;
        this.cameraRectOverride = null;
        this.crackOverviewActive = false;
        this.lastTileKey = "";
        this.refreshContent();
        this.syncKbItemsForView();
      }
      this.bridgeStage = stage;
      return;
    }
    let seen = 0;
    try { seen = Number(localStorage.getItem(this.exStageSeenKey()) ?? "0") || 0; } catch { seen = stage; }
    const prev = this.bridgeStage;
    const isNewUnlock = stage > seen;
    this.bridgeStage = stage;

    if (!isNewUnlock) {
      if (prev !== stage) {
        this.lastTileKey = "";
        this.refreshContent();
      }
      return;
    }
    // 有弹窗时不偷播：留待下次无弹窗/到达时播
    if (this.pendingAutoOpen || this.collectible || collectibleFlow.isOpen()) return;
    if (!onArrival && !this.active()) return;

    try { localStorage.setItem(this.exStageSeenKey(), String(stage)); } catch { /* ignore */ }
    // 镜头先从主线岛或断口位置平滑推向建造全景，桥板按真实地图块逐排铺出
    this.cameraFollowMode = null;
    this.exView = "junction";
    const starts: Partial<Record<BridgeSegment, number>> = {};
    if (prev === 0 || stage === 1) {
      starts.trunk = nowMs + 380;
      starts.i1 = nowMs + 1250;
    }
    if (stage === 2) starts.i2 = nowMs + (prev === 0 ? 1450 : 420);
    this.assemblyStarts = { ...this.assemblyStarts, ...starts };

    this.crackOverviewActive = true;
    this.cameraRectOverride = prev === 0
      ? { minX: 0, minY: 9, maxX: 33, maxY: 27 }
      : { minX: -1, minY: 19, maxX: 18, maxY: 37 };
    this.applyCameraTarget(false);
    this.refreshContent();
    this.refreshHints();

    if (stage >= 2 && prev === 0) {
      // 从 0 直接到 2：两段桥依次铺完后再让人物沿桥走到路口
      this.later(() => this.beginCrackWalkOver("junction"), 4800);
    } else if (stage === 1) {
      this.later(() => this.beginCrackWalkOver("junction"), 3200);
    } else {
      // 从 1 到 2：只铺 i2 桥，不强行拉人物去 i2，铺完后镜头收回 T 字路口标准取景（i2 路标出现）
      this.later(() => {
        if (this.exView !== "junction" || this.cameraFollowMode !== null) return;
        this.crackOverviewActive = false;
        this.cameraRectOverride = null;
        this.applyCameraTarget(false);
      }, 2700);
    }
  }

  /** 桥铺好后让角色真实寻路沿桥走到目标区域（镜头跟随） */
  private beginCrackWalkOver(mode: ViewMode): void {
    if (this.poem || this.collectible || collectibleFlow.isOpen() || this.manager.locked()) return;
    if (this.exView !== "junction" && mode === "junction") return;
    this.cameraRectOverride = null;
    this.walkPartyTo(mode, false);
  }

  private updateExPerFrame(nowMs: number): void {
    if (nowMs - this.lastStagePollMs > 450 && this.active() && !this.collectible && !collectibleFlow.isOpen()) {
      this.lastStagePollMs = nowMs;
      this.tryStartCrackReveal(nowMs, false);
    }
    this.syncTilesToWorld(nowMs);
    // 清理播完的组装计时器
    for (const seg of ["trunk", "i1", "i2"] as const) {
      const st = this.assemblyStarts[seg];
      if (st !== undefined && nowMs - st > BRIDGE_ASSEMBLY_MS + 100) delete this.assemblyStarts[seg];
    }
    this.debris?.update(
      this.bridgeStage,
      this.assemblyStarts.i2 !== undefined,
      nowMs,
    );

    // 拓展岛控件与标题在桥未裂开时隐藏
    const exReady = this.bridgeStage >= 1;
    for (const b of [...this.ex1Buttons, ...this.ex2Buttons]) {
      b.object.visible = exReady;
      const el = b.kbItem().el;
      if (el) el.style.visibility = exReady ? "" : "hidden";
    }
    for (const tb of [this.exHeaders.i1, this.exHeaders.i2, this.exHeaders.i1Sub, this.exHeaders.i2Sub]) {
      tb.el.style.visibility = exReady ? "" : "hidden";
    }

    const items = this.kbContexts[0] ?? [];
    const curItem = this.kbIndex !== null ? items[this.kbIndex] : undefined;
    const focusedId = curItem ? this.triItemMap.get(curItem) ?? null : null;
    const triInteractive = this.cameraFollowMode === null && !this.crackOverviewActive;
    // 仅在落定可交互时切换展示的路标集合：行走全程 SVG 处于淡出/透明态，
    // 出发路标原地淡出，避免目标岛路标在途中被立即挂载而「闪一下再消失、到位又淡入」
    if (triInteractive) this.triDisplayView = this.exView;
    this.triSvg.update({
      visibleIds: visibleTrisForView(this.triDisplayView, this.bridgeStage),
      interactive: triInteractive,
      labels: Object.fromEntries(TRI_SPECS.map((t) => [t.id, t.label])) as Partial<Record<TriId, string>>,
      focusedId,
      hoveredId: this.hoveredTri,
      nowMs,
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
    if (!levelIndex().chapters[i] || !isChapterUnlocked(levelIndex().chapters, i, this.clearedList())) {
      return;
    }
    if (i !== this.chapter) {
      audio.play("chapter", { cooldown: 0.08 });
      this.chapter = i;
      this.refreshContent();
      this.prefetchCurrentChapterLow();
    }
    // 首次点击章节按钮进入章节：触发本章必须收藏品页（收集完成后留选关）
    if (this.maybeOpenChapterReveal(i)) return;
    this.maybeNotifyChapter2ChallengeGuide();
  }

  /** 首次入章揭示：有未展示过的本章必须收藏品且当前无弹窗时弹出获得新收藏品流程。 */
  private maybeOpenChapterReveal(chapterIndex: number, onDone?: () => void): boolean {
    if (this.collectible || collectibleFlow.isOpen()) return false;
    const ch = levelIndex().chapters[chapterIndex];
    const slot = activeSlot()?.slot;
    if (!ch || !slot || (slot.collectibleSeen ?? []).includes(ch.id)) return false;
    return collectibleFlow.openChapterReveal(chapterIndex, () => {
      this.refreshContent();
      onDone?.();
      if (this.active() && !this.collectible && !collectibleFlow.isOpen()) {
        guide.notifyLevelSelectReady(() =>
          Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen()),
        );
        this.maybeNotifyChapter2ChallengeGuide();
      }
    });
  }

  private prefetchMainSlot(i: number, priority = 9): void {
    const url = this.mainUrl(i);
    if (url && this.mainSlotUnlocked(i)) prefetchLevel(url, priority);
  }

  private prefetchChallengeSlot(i: number, priority = 9): void {
    const url = this.challengeUrl(i);
    if (url && this.challengeSlotUnlocked(i)) prefetchLevel(url, priority);
  }

  private prefetchCurrentChapterLow(): void {
    for (let i = 0; i < this.mainButtons.length; i++) this.prefetchMainSlot(i, 2);
    for (let i = 0; i < this.challengeButtons.length; i++) this.prefetchChallengeSlot(i, 2);
  }

  private clickMain(i: number): void {
    const url = this.mainUrl(i);
    if (!url || !this.mainSlotUnlocked(i)) return;
    prefetchLevel(url, 14);
    // 本章必须品未初章细读时由 SceneManager.startLevel 先弹读卡，读完留选关页本章不代跳进关
    void this.manager.startLevel(url);
  }

  private clickChallenge(i: number): void {
    const url = this.challengeUrl(i);
    if (!url || !this.challengeSlotUnlocked(i)) return;
    prefetchLevel(url, 14);
    void this.manager.startLevel(url);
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
    this.bridgeStage = exBridgeStage(index.chapters, exManifest(), this.clearedList());
    const ex = exManifest();
    const done = this.clearedList();
    for (const pack of [0, 1] as const) {
      const list = pack === 0 ? this.ex1Buttons : this.ex2Buttons;
      list.forEach((btn, i) => {
        const v = exSlotVisual(ex, pack, i, this.bridgeStage, done);
        btn.setText(v.label || "—");
        btn.setDisabled(!v.url || !v.unlocked);
        btn.refresh();
      });
      const ch = ex.chapters[pack];
      const clearedCount = ch ? ch.levels.filter((f) => done.includes(exUrl(f))).length : 0;
      (pack === 0 ? this.exHeaders.i1Sub : this.exHeaders.i2Sub).setText(`${clearedCount} / ${ch?.levels.length ?? 0} 已通关`);
    }
    this.collectibleButton.setUnreadLamp(this.hasUnreadLamp());
    this.maybeNotifyButtonLampGuide();
  }

  /** 选关页「收藏品」按钮冒未读白灯时挂一次引导（库窗或阅读/盖印窗开着时不弹）。 */
  private maybeNotifyButtonLampGuide(): void {
    if (this.collectible || collectibleFlow.isOpen()) return;
    guide.notifyCollectibleButtonLamp(() =>
      Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen() && this.hasUnreadLamp()),
    );
  }

  private hasUnreadLamp(): boolean {
    const slot = activeSlot()?.slot;
    const chapters = levelIndex().chapters;
    return hasUnreadCollectibleLamp({
      chapters,
      isChapterUnlocked: (i) => isChapterUnlocked(chapters, i, this.clearedList()),
      cleared: this.clearedList(),
      readIds: slot?.readCollectibles ?? [],
      stampedIds: slot?.stampedCollectibles ?? [],
      achievements: slot?.achievements ?? [],
      acquiredIds: slot?.acquiredCollectibles ?? [],
      chapterSeenIds: slot?.collectibleSeen ?? [],
      names: levelIndex().names,
    });
  }

  /** 第二章主线清章后提示挑战关已开放（不强制进入）：只在当前正在看第二章且弹窗未开时挂出 */
  private maybeNotifyChapter2ChallengeGuide(): void {
    if (this.collectible || collectibleFlow.isOpen()) return;
    const chapters = levelIndex().chapters;
    const found = chapters.findIndex((c) => c.id === "2");
    const ch2Idx = found >= 0 ? found : Math.min(1, chapters.length - 1);
    if (ch2Idx < 0 || !chapters[ch2Idx]) return;
    if (!isChapterMainlineCleared(chapters[ch2Idx], this.clearedList())) return;
    guide.notifyChapter2Challenge(() =>
      Boolean(
        this.active() &&
          !this.collectible &&
          !collectibleFlow.isOpen() &&
          this.chapter === ch2Idx &&
          isChapterMainlineCleared(chapters[ch2Idx], this.clearedList()),
      ),
    );
  }

  /** 只消费到达前显式登记的被动自动打开指令；无指令（如手动点「收藏品」）按本章主线卡浏览。 */
  private consumePendingAutoOpen(): void {
    const req = this.pendingAutoOpen;
    this.pendingAutoOpen = null;
    if (!req || this.collectible || collectibleFlow.isOpen()) return;
    const chapters = levelIndex().chapters;
    this.postModalChapter = null;
    this.nextGuideIndex = null;
    if (!chapters[req.chapterIndex]) return;
    if (req.mode === "chapter") {
      this.chapter = req.chapterIndex;
      this.refreshContent();
      this.maybeOpenChapterReveal(req.chapterIndex);
      return;
    }
    this.chapter = req.chapterIndex;
    this.postModalChapter = req.chapterIndex;
    this.nextGuideIndex = req.nextGuideIndex ?? null;
    this.refreshContent();
    this.openCollectible(req.chapterIndex, true);
  }

  private openCollectible(chapterIndex: number, passive = false): void {
    if (this.collectible || collectibleFlow.isOpen()) return;
    const chapters = levelIndex().chapters;
    const closeTarget = this.postModalChapter;
    this.postModalChapter = null;
    const nextGuideIdx = passive ? this.nextGuideIndex : null;
    this.nextGuideIndex = null;
    const slot = activeSlot()?.slot;
    this.collectible = new CollectibleModal(this.layer, {
      chapters,
      names: levelIndex().names,
      cleared: this.clearedList(),
      isChapterUnlocked: (i) => isChapterUnlocked(chapters, i, this.clearedList()),
      initialChapterIndex: chapterIndex,
      passive,
      acquiredIds: slot?.acquiredCollectibles ?? [],
      freshIds: passive
        ? (slot?.freshCollectibleIds ?? []).filter(isNonRequiredCollectibleId)
        : (slot?.freshCollectibleIds ?? []),
      onConsumeFresh: () => clearFreshCollectibles(),
      lastExitId: slot?.lastCollectibleId ?? null,
      readIds: slot?.readCollectibles ?? [],
      stampedIds: slot?.stampedCollectibles ?? [],
      achievements: slot?.achievements ?? [],
      onReadItems: (ids) => markCollectiblesRead(ids),
      onStampItems: (ids) => {
        markCollectiblesStamped(ids);
        const stamped = new Set(activeSlot()?.slot.stampedCollectibles ?? []);
        if (isFullCollectionStamped(chapters, stamped)) {
          awardAchievement("full-collection");
        }
      },
      onReplayEndPoem: () => this.startEndPoemReplay(),
      onClosed: (lastItemId) => {
        this.collectible = null;
        if (lastItemId) markLastCollectible(lastItemId);
        const target = closeTarget;
        if (target !== null && chapters[target]) {
          this.chapter = target;
          this.kbIndex = null;
          this.kbContext = 0;
          this.syncKbdMode();
        }
        this.refreshContent();
        guide.notifyLevelSelectReady(() =>
          this.active() && !this.collectible && !collectibleFlow.isOpen(),
        );
        this.maybeNotifyChapter2ChallengeGuide();
        if (nextGuideIdx !== null && chapters[nextGuideIdx]) {
          const ch = chapters[nextGuideIdx];
          guide.notifyNextChapterGuide(ch.id, ch.title, () =>
            Boolean(
              this.active() &&
                !this.collectible &&
                !collectibleFlow.isOpen() &&
                isChapterUnlocked(chapters, nextGuideIdx, this.clearedList()),
            ),
          );
        }
      },
    });
    // 弹窗背板下的原选关页仍可见（非离屏）：主世界渲染与舞台游走逻辑都保持实时运行、同步更新
    guide.notifyCollectiblePanelOpen(() => this.collectible !== null && !collectibleFlow.isOpen());
  }

  selectChapter(index: number): void {
    if (index >= 0 && index < levelIndex().chapters.length) {
      this.chapter = index;
      this.refreshContent();
    }
  }

  /** 新游戏建档首次进入游戏：到达选关后弹出第 1 章必须收藏品「获得新收藏品」页组 */
  requestNewGameReveal(): void {
    this.pendingAutoOpen = { chapterIndex: 0, mode: "chapter" };
  }

  /** 退出关卡回选关的被动自动弹窗（本次有新入库时）：按库进入焦点规则打开库 */
  requestPassiveExit(chapterIndex: number, nextGuideIndex?: number): void {
    this.pendingAutoOpen = { chapterIndex, nextGuideIndex, mode: "library" };
  }

  /** 退出关卡回选关但本次无新收藏品：只把选关页落到指定章，不弹收藏品窗 */
  requestReturnChapter(chapterIndex: number, nextGuideIndex?: number): void {
    this.returnChapterIndex = chapterIndex;
    this.returnNextGuideIndex = nextGuideIndex ?? null;
  }

  layout(): void {
    super.layout();
    this.updateExPerFrame(performance.now());
    this.collectible?.layout();
    this.poem?.tick(performance.now());
  }

  cameraTarget() {
    return () => this.viewTargetRect();
  }

  characters(): CharacterSpec[] {
    const mode = this.returnExView ?? (this.exView === "junction" ? "main" : this.exView);
    if (mode === "main") return SPECS;
    const targets = walkTargetsForMode(mode);
    return ["A", "B"].map((id, i) => ({
      ...SPECS[i],
      id,
      spawn: { x: targets[i].target.minX, y: targets[i].target.minY },
      target: { ...targets[i].target },
      region: { ...targets[i].region },
    }));
  }

  override noWanderCells(): Vec2[] {
    // 桥面上的格不允许角色闲置游走停留（防止角色在桥上乱走或堵住去路）
    return [...super.noWanderCells(), ...this.trunkAndBridgeCells()];
  }

  private trunkAndBridgeCells(): Vec2[] {
    const out: Vec2[] = [];
    for (let y = 14; y <= 32; y++) {
      for (let x = 15; x <= 22; x++) out.push({ x, y });
      for (const x of [4, 5, 6, 7, 8, 9]) out.push({ x, y });
    }
    return out;
  }

  bounds(): Rect {
    // 大地图边界供角色寻路使用；镜头取景由 cameraTarget 独立控制
    return BIG_BOUNDS;
  }

  solidCells() {
    return collectWalkObstacles(this.tiles, [...I1_ISLAND.buttonsWorld, ...I2_ISLAND.buttonsWorld]);
  }

  terrains(): TerrainSpec[] {
    const group = new THREE.Group();
    this.syncTilesToWorld(performance.now(), true);
    this.tileTerrain = createTileTerrainHandle(this.tiles);
    group.add(this.tileTerrain.group);
    this.debris = createBridgeDebrisHandle();
    group.add(this.debris.group);
    for (const block of [
      ...this.chapterButtons,
      ...this.mainButtons,
      ...this.challengeButtons,
      ...this.ex1Buttons,
      ...this.ex2Buttons,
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
    // 从终末之诗重播返回时，在黑场盖满后再恢复被隐藏的页面元素与键位提示，避免淡出期闪现
    for (const el of this.hiddenForPoem) {
      el.style.visibility = "";
      el.style.pointerEvents = "";
    }
    this.hiddenForPoem = [];
    this.setHintsVisible(true);
    // 带被动弹窗指令回选关时直接落在请求章节：slot.current 可能已被 recordLevelCleared 推到下一章，
    // 先用它会导致清章后选关页短暂跳到下一章、关窗又恢复
    const reqChapter = this.pendingAutoOpen?.chapterIndex ?? this.returnChapterIndex;
    this.chapter =
      reqChapter != null && levelIndex().chapters[reqChapter]
        ? reqChapter
        : this.chapterOfCurrent();
    this.exView = this.returnExView ?? "main";
    this.cameraRectOverride = null;
    this.crackOverviewActive = false;
    this.bridgeStage = exBridgeStage(levelIndex().chapters, exManifest(), this.clearedList());
    this.lastTileKey = "";
    this.syncTilesToWorld(performance.now(), true);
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
    this.collectibleButton.setUnreadLamp(this.hasUnreadLamp());
    this.kbIndex = null;
    this.kbContext = 0;
    this.syncKbdMode();
    const retMode = this.returnExView;
    const retSlot = this.returnExFocusSlot;
    this.returnExView = null;
    this.returnExFocusSlot = null;
    if (retMode) this.exView = retMode;
    this.cameraFollowMode = null;
    this.cameraRectOverride = null;
    this.stage.setBounds(BIG_BOUNDS);
    this.stage.setStaticWalls(this.solidCells());
    this.tryStartCrackReveal(performance.now(), true);
    this.syncKbItemsForView();
    this.applyCameraTarget(true);
    if (retMode && retSlot !== null) {
      const idx = this.defaultFocusIndexForView(this.exView, retSlot);
      void idx; // 与主线一致不主动亮键盘框，等玩家按键
    }
    this.finishArrivalFlows();
    this.refreshHints();
  }

  private finishArrivalFlows(): void {
    this.consumePendingAutoOpen();
    this.returnChapterIndex = null;
    const nextIdx = this.returnNextGuideIndex;
    this.returnNextGuideIndex = null;
    if (!this.collectible && !collectibleFlow.isOpen()) {
      if (nextIdx !== null && levelIndex().chapters[nextIdx]) {
        const ch = levelIndex().chapters[nextIdx];
        guide.notifyNextChapterGuide(ch.id, ch.title, () =>
          Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen() && isChapterUnlocked(levelIndex().chapters, nextIdx, this.clearedList())),
        );
      }
      guide.notifyLevelSelectReady(() =>
        Boolean(this.active() && !this.collectible && !collectibleFlow.isOpen()),
      );
      this.maybeNotifyChapter2ChallengeGuide();
      this.maybeNotifyButtonLampGuide();
    }
    this.prefetchCurrentChapterLow();
  }

  onDepart(): void {
    this.walkSeq++;
    this.cameraFollowMode = null;
    this.cameraRectOverride = null;
    this.crackOverviewActive = false;
    this.assemblyStarts = {};
    this.exView = "main";
    this.returnExView = null;
    this.returnExFocusSlot = null;
    this.hoveredTri = null;
    this.pendingAutoOpen = null;
    this.returnChapterIndex = null;
    this.returnNextGuideIndex = null;
    this.postModalChapter = null;
    this.nextGuideIndex = null;
    this.collectible?.dispose();
    this.collectible = null;
    this.poem?.dispose();
    this.poem = null;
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
      if (this.exView !== "main") {
        const defIdx = this.defaultFocusIndexForView(this.exView);
        if (defIdx >= 0 && enabled(defIdx)) this.applyKbFocus(defIdx);
        return true;
      }
      from = fallbackChapter();
      if (from >= 0 && enabled(from)) this.applyKbFocus(from);
      return true;
    }

    const curItem0 = items[from];
    const curTri = curItem0 ? this.triItemMap.get(curItem0) : undefined;
    if (curTri) {
      const dirName: NavDir = dir.y < 0 ? "up" : dir.y > 0 ? "down" : dir.x < 0 ? "left" : "right";
      if (this.exView === "main" && curTri === "tri:bridge") {
        if (dirName === "up") {
          const idx = Math.min(this.chapter, this.chapterButtons.length - 1);
          if (enabled(idx)) this.applyKbFocus(idx);
        }
        return true;
      }
      if (this.exView === "junction") {
        const vis = visibleTrisForView("junction", this.bridgeStage);
        const nextTri = resolveJunctionTriKey(dirName, curTri, vis);
        const idx = items.indexOf(this.triKbItems[nextTri]);
        if (idx >= 0 && idx !== from && enabled(idx)) this.applyKbFocus(idx);
        return true;
      }
      // i1 / i2 岛上的返回路标：向岛内方向键回到关卡按钮
      const pack = this.exView === "i1" ? 0 : 1;
      const slot = defaultExLevelFocus(exManifest(), pack, this.bridgeStage, this.clearedList());
      const kb = pack === 0 ? this.ex1KbItems[slot] : this.ex2KbItems[slot];
      const idx = items.indexOf(kb);
      if (idx >= 0 && (dirName === "right" || dirName === "down" || dirName === "up")) this.applyKbFocus(idx);
      return true;
    }

    if (this.exView === "i1" || this.exView === "i2") {
      const pack = this.exView === "i1" ? 0 : 1;
      const meta = this.exSlotByItem.get(curItem0);
      const curSlot = meta?.slot ?? 0;
      const buttons = pack === 0 ? this.ex1Buttons : this.ex2Buttons;
      const nodes = buttons.map((b, slot) => ({ slot, x: b.center.x, y: b.center.y, enabled: !b.kbItem().disabled?.() }));
      const dirName: NavDir = dir.y < 0 ? "up" : dir.y > 0 ? "down" : dir.x < 0 ? "left" : "right";
      const nextSlot = resolveIslandBtnDir(nodes, curSlot, dirName);
      if (nextSlot !== null) {
        const kb = pack === 0 ? this.ex1KbItems[nextSlot] : this.ex2KbItems[nextSlot];
        const idx = items.indexOf(kb);
        if (idx >= 0) this.applyKbFocus(idx);
      } else if (dirName === "up" || dirName === "left") {
        // 岛内走到边缘：聚焦本岛返回路标（i1、i2 必有一个返回三角）
        const backKb = pack === 0 ? this.triKbItems["tri:i1-back"] : this.triKbItems["tri:i2-back"];
        const idx = items.indexOf(backKb);
        if (idx >= 0) this.applyKbFocus(idx);
      }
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
      // 主线底排向下无更低按钮时，焦点移到桥头下桥倒三角
      if (best < 0 && dir.y > 0 && this.bridgeStage >= 1 && this.exView === "main") {
        const triIdx = items.indexOf(this.triKbItems["tri:bridge"]);
        if (triIdx >= 0) target = triIdx;
      }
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

  /** 从「终末之诗」藏品卡重温完整的终末之诗演出；播完或跳过后走标准黑场转场回到选关页。 */
  private startEndPoemReplay(): void {
    if (this.poem || !this.active()) return;
    this.stage.cancelInteraction();
    this.stage.clearJobs();
    this.blurKb();
    guide.dismissForSceneChange();
    this.setHintsVisible(false);
    this.hiddenForPoem = Array.from(this.layer.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement,
    );
    // 滚出前保留按钮文字投影，仅禁点击，避免点击变速时误点选关按钮
    for (const el of this.hiddenForPoem) el.style.pointerEvents = "none";
    audio.playMusic("p003");
    const poem = new EndPoem(
      this.stage,
      this.layer,
      [MAIN_MAP_ID],
      (info) => {
        if (this.poem !== poem) return;
        this.poem = null;
        if (info?.untouched) awardAchievement("read-every-word");
        // 诗滚到哪里，选关岛就在哪里出现：把角色与镜头平移到选关岛旁，转场走位只剩短程
        const bounds = this.bounds();
        const charsRect = this.stage.charactersRect();
        this.stage.shiftChars({
          x: Math.round((bounds.minX + bounds.maxX) / 2 - (charsRect.minX + charsRect.maxX) / 2),
          y: Math.round((bounds.minY + bounds.maxY) / 2 - (charsRect.minY + charsRect.maxY) / 2),
        });
        // 角色已平移到选关岛旁，而原选关岛地形还在场上：对直渲隐藏全部地图（角色保持可见），
        // 否则黑场淡入期间会闪回放大的选关岛；DOM 与键位提示延后到 onSwapIn 黑场盖满后恢复
        this.stage.world.hideAllMaps(this.stage.charIds());
        poem.dispose();
        this.manager.reenter(this);
      },
      () => {
        // 选关岛完全滚出顶缘后再隐藏其 DOM，避免中途文字突然消失留空壳
        for (const el of this.hiddenForPoem) el.style.visibility = "hidden";
      },
    );
    this.poem = poem;
    poem.begin();
  }

  onKey(event: KeyboardEvent): void {
    if (!this.manager.isActive(this)) return;
    if (this.poem) {
      event.preventDefault();
      if (event.repeat) return;
      const back = loadSettings().keymap.back;
      if (event.key.toLowerCase() === back.toLowerCase()) this.poem.skip();
      else this.poem.toggleSpeed();
      return;
    }
    if (collectibleFlow.isOpen()) {
      event.preventDefault();
      return;
    }
    if (this.collectible) {
      this.collectible.handleKey(event);
      return;
    }
    const key = event.key.toLowerCase();
    const km = loadSettings().keymap;
    if (key === km.back.toLowerCase()) {
      event.preventDefault();
      if (this.exView === "i1") {
        this.activateTriangle("tri:i1-back", true);
        return;
      }
      if (this.exView === "i2") {
        this.activateTriangle("tri:i2-back", true);
        return;
      }
      if (this.exView === "junction") {
        this.activateTriangle("tri:to-main", true);
        return;
      }
      this.homeButton.click();
      return;
    }
    this.kbNavigate(event);
  }

  override dispose(): void {
    this.triSvg.dispose();
    super.dispose();
  }
}
