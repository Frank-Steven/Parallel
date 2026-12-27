import type { Group } from "three";
import { audio, type SoundKey } from "../audio";
import type { Cell } from "../core/cell";
import { applyOrientation, sameCell } from "../core/direction";
import type { Direction, Orientation, Vec2 } from "../core/direction";
import { isConveyor } from "../core/entity";
import type { Entity } from "../core/entity";
import { parseLevel } from "../core/level";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import { activeSignalSources, litLamps, openDoors } from "../core/signals";
import { sealedEdges } from "../core/queries";
import { hasRealCycle } from "../core/turn";
import type { ViewportRect } from "../renderer/camera";
import type { ViewportRequest } from "../renderer/viewport-layout";
import { TRANSFER_DURATION, WorldRenderer, transferOrientationsFor } from "../renderer/world";
import {
  MAP_TINTS,
  SIGNAL_COLORS,
  assignIdentityColors,
  makeTerrain,
} from "../renderer/theme";
import { chapterDemo } from "./collectible-data";
import {
  DEMO_FRAME_INTERVAL_MS,
  DEMO_HOLD_MS,
  DEMO_START_DELAY_MS,
  DEMO_STEP_GAP_MS,
  DEMO_THUMB_CLOSE_MS,
  DEMO_THUMB_OPEN_MS,
  DEMO_WANDER_MS,
  demoActionsFor,
} from "./demo-script-plan";
import type { DemoScriptAction } from "./demo-script-plan";
import { createWanderSim, stepWanderSim } from "./demo-wander";
import type { WanderSim } from "./demo-wander";
import {
  demoThumbnailOverlayTarget,
  demoThumbnailPlans,
  doorRotationFor,
  echoBoxesFor,
  emptyConflictCells,
  keyStylesFor,
  mainMaps,
  portalSpecFor,
  transferBoxFor,
  visibleTilingMaps,
  windowPointFor,
} from "./level-views";

/** 连锁中间状态帧间隔（与关卡逐帧播放同序，演示略放慢便于看清） */
const FRAME_INTERVAL_MS = DEMO_FRAME_INTERVAL_MS;
/** 一步剧本动作播完后的停顿 */
const STEP_GAP_MS = DEMO_STEP_GAP_MS;
/** 剧本播完后的停留与重置间隔 */
const HOLD_BEFORE_RESET_MS = DEMO_HOLD_MS;

const DIVE_MS = 400;
const ORACLE_DIVE_MS = 650;

type DiveKind = "normal" | "magnify" | "shrink";

interface DiveSpec {
  key: string;
  source: string;
  target: string;
  boxMap: string;
  box: Vec2;
  direction: "in" | "out";
  kind: DiveKind;
  hold: boolean;
  exit?: Vec2;
  orientation?: Orientation;
}

export interface DemoSpec {
  readonly data: unknown;
  readonly moves: readonly Direction[];
  readonly actions?: readonly DemoScriptAction[];
  readonly thumbnails?: boolean;
}

export interface DemoOptions {
  /** 是否播完自动重置循环（藏品页默认 true；终末之诗单次播放传 false） */
  loop?: boolean;
  /** 初始是否暂停等待外部调用 start()（终末之诗滚入居中后再开播） */
  startPaused?: boolean;
  /** 动态速度倍率（1 = 常速，4 = 快进） */
  speed?: () => number;
  /** loop = false 时，全部剧本与尾帧停留播完后的回调 */
  onComplete?: () => void;
  /** 步间停顿覆盖（毫秒） */
  stepGapMs?: number;
  /** 末帧停留覆盖（毫秒） */
  holdMs?: number;
  /** 演示音效相对 sfx 总线的音量倍率（默认 0 = 静音，收藏品弹窗传 0.8） */
  soundGain?: number;
  /** 外部共享 WorldRenderer（传入后本实例不拥有也不销毁它，dispose 只停自己的帧循环与定时器） */
  world?: WorldRenderer;
  /** 预解析的 LevelData（与 spec.data 对应，跳过重复 parseLevel） */
  level?: LevelData;
  /** 预建地形组来源（单所有权：返回的 Group 移交 WorldRenderer 管理，不得再次返回同一实例） */
  terrainProvider?: (mapId: string, tint: number) => Group | undefined;
  /** 外部时钟（毫秒，单调递增的演示时间轴；提供后定时器与 busyUntil 都按该时钟计） */
  nowProvider?: () => number;
}

/**
 * 收藏品动画展示区：复用关卡同款 WorldRenderer 完整管线——
 * 投影平铺（setViewportRequests 槽位 + 录制投影合成 + 悖论盒实时观测窗）、
 * 完整实体/钥匙/机关/门方向/信号配色（与 LevelPage.onSwapIn 同源）、
 * 逐帧状态播放 + 切割碎块 + 跨图/传送门 playTransfer + 钻箱变焦 playDive +
 * 被挡挤压 nudge，去掉 HUD。默认所有可见普通地图在主区平铺（不显示缩略条）；
 * spec.thumbnails=true 或含 thumbOpen 动作时改走关卡式主区/顶部缩略条划分，
 * 支持 thumbOpen/thumbClose 缩略图放大、切换与收回；wander 动作用于主菜单式自主随机游走。
 * 真循环形成后锁定后续剧本动作（与关卡 loopLocked 一致），无限循环在间隙与末段停留期持续播放。
 * 无穷（神谕）地图只在里面有角色（player）时可见；角色进入无穷小等神谕空间后，原地图在变焦结束后退出平铺。
 * 默认静音（soundGain = 0），传入 soundGain > 0 时按该倍率播放一次性关卡音效。
 */
export class CollectibleDemo {
  private readonly world: WorldRenderer;
  private readonly ownsWorld: boolean;
  private readonly level: LevelData;
  private readonly actions: readonly DemoScriptAction[];
  private readonly thumbnailsEnabled: boolean;
  private readonly host: HTMLElement;
  private thumbnailPlansCache: { mapId: string; rect: ViewportRect }[] = [];
  private thumbInsetPx = 0;
  private thumbSizeKey = "";
  private openThumbMap: string | null = null;
  private scriptLocked = false;
  private wander: WanderSim | null = null;
  private readonly tints = new Map<string, number>();
  private readonly mapOrder = new Map<string, number>();
  private readonly boxColors = new Map<string, number>();
  private readonly signalColors = new Map<string, number>();
  private readonly slotOf = new Map<string, string>();
  private readonly conveyorCells = new Set<string>();
  /** 角色经神谕（ε/∞）离开后退出主区平铺的来源图（回到图内或 reset 时恢复） */
  private readonly exitedSourceMaps = new Set<string>();
  private state: GameState;
  private focusMap: string;
  private dive: DiveSpec | null = null;
  private readonly timers = new Set<number>();
  private readonly scheduled: { at: number; fn: () => void }[] = [];
  private readonly terrainProvider?: (mapId: string, tint: number) => Group | undefined;
  private readonly nowFn: () => number;
  private readonly externalClock: boolean;
  private startedAtMs = 0;

  private rafId: number | null = null;
  private disposed = false;
  private busyUntil = 0;

  private readonly loop: boolean;
  private readonly speedFn: () => number;
  private readonly onComplete?: () => void;
  private readonly stepGapMs: number;
  private readonly holdMs: number;
  private readonly soundGain: number;
  private paused: boolean;
  private completed = false;

  private scriptIndex = 0;
  /** 最后一个剧本动作的状态帧全部呈现完的时间锚点（重置/完成延时从它起算） */
  private lastActionDoneAt: number | null = null;
  private nextStepAt = 0;
  private nextFrameAt = 0;
  /** 动量循环帧（间隔/停留期持续无缝回放，直到下一步或到点重置，不计圈数停表） */
  private loopCycle: GameState[] | null = null;
  private loopIdx = 0;
  private readonly frameQueue: { state: GameState; conflicts: Cell[] }[] = [];

  static fromSpec(host: HTMLElement, spec: DemoSpec, options?: DemoOptions): CollectibleDemo {
    return new CollectibleDemo(host, spec, options);
  }

  constructor(host: HTMLElement, chapterIdOrSpec: string | DemoSpec, options?: DemoOptions) {
    const demo =
      typeof chapterIdOrSpec === "string" ? chapterDemo(chapterIdOrSpec) : chapterIdOrSpec;
    this.host = host;
    this.actions = demoActionsFor(demo);
    this.thumbnailsEnabled =
      demo.thumbnails ?? this.actions.some((action) => action.type === "thumbOpen");
    this.level = options?.level ?? parseLevel(demo.data);
    this.state = GameState.fromLevel(this.level);
    this.focusMap = this.level.maps[0].id;
    this.loop = options?.loop ?? true;
    this.paused = options?.startPaused ?? false;
    this.speedFn = options?.speed ?? (() => 1);
    this.onComplete = options?.onComplete;
    this.stepGapMs = options?.stepGapMs ?? STEP_GAP_MS;
    this.holdMs = options?.holdMs ?? HOLD_BEFORE_RESET_MS;
    this.soundGain = options?.soundGain ?? 0;
    this.terrainProvider = options?.terrainProvider;
    this.nowFn = options?.nowProvider ?? (() => performance.now());
    this.externalClock = options?.nowProvider !== undefined;

    let mapIndex = 0;
    for (const mapId of this.state.rules.maps.keys()) {
      this.mapOrder.set(mapId, mapIndex++);
      this.tints.set(mapId, MAP_TINTS[this.tints.size % MAP_TINTS.length]);
    }

    // 高清渲染：弹窗整体经 CSS transform scale 放大，按实际屏幕缩放系数算像素比（覆盖物理像素并超采样），
    // 并放宽录制纹理 texel 上限让悖论盒观测窗/平铺槽同样清晰；关闭动态降档。
    this.ownsWorld = !options?.world;
    if (options?.world) {
      this.world = options.world;
      this.world.resetForReuse();
    } else {
      this.world = new WorldRenderer(host, {
        recorderMaxTexel: 256,
        pixelRatioProvider: () => {
          // 只取弹窗的固定适配倍率 --fit-scale（忽略弹入/关闭的缩放动画倍率，避免动画中每帧重建画布缓冲）
          const panel = host.closest(".collectible-panel") as HTMLElement | null;
          const fitScale = panel
            ? parseFloat(getComputedStyle(panel).getPropertyValue("--fit-scale")) || 1
            : 1;
          const dpr = window.devicePixelRatio || 1;
          return Math.min(2.5, Math.max(1.5, dpr * fitScale * 1.15));
        },
      });
    }
    this.world.setBackground("starfield");
    this.world.setContentInset(0);
    this.world.setThumbnailPlans(null);
    this.world.setTerrains(
      [...this.state.rules.maps.values()].map((map) => ({
        mapId: map.id,
        group: this.terrainGroupOf(map.id, map.tiles),
        tint: this.tintOf(map.id),
      })),
      { offscreen: !this.ownsWorld },
    );
    this.world.setCameraTarget(
      () =>
        this.world.stripBounds(this.visibleMaps(this.state)) ?? {
          minX: 0,
          minY: 0,
          maxX: 6,
          maxY: 6,
        },
      true,
    );

    this.setupLevelObjects();
    this.snapToState(this.state);
    this.startedAtMs = this.now();
    this.nextStepAt = this.startedAtMs + (this.paused ? 0 : 800);
    // 初始静态帧先画一次：startPaused 的演示在正式开播前挂起世界渲染循环，避免背景空转
    this.world.renderNow();
    if (this.paused) this.world.setPaused(true);
    const loop = () => {
      if (this.disposed) return;
      this.tick();
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  private now(): number {
    return this.nowFn();
  }

  private terrainGroupOf(mapId: string, tiles: string[]): Group {
    return this.terrainProvider?.(mapId, this.tintOf(mapId)) ?? makeTerrain(tiles, "W", this.tintOf(mapId));
  }

  /** 解除初始暂停并立即开始按剧本播放。 */
  start(): void {
    if (!this.paused || this.disposed) return;
    this.paused = false;
    this.startedAtMs = this.now();
    this.world.setPaused(false);
    this.nextStepAt = this.now() + DEMO_START_DELAY_MS;
  }

  get isCompleted(): boolean {
    return this.completed;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** 以当前 now() 为起点立即执行一次状态推进（外部时间轴跳变后对齐用）。 */
  stepNow(): void {
    this.tick(this.now());
  }

  private playSfx(
    key: SoundKey,
    opts: { gain?: number; rate?: number; cooldown?: number } = {},
  ): void {
    if (this.soundGain <= 0 || this.disposed || this.paused) return;
    audio.play(key, { ...opts, gain: (opts.gain ?? 1) * this.soundGain });
  }

  private playStep(): void {
    if (this.soundGain <= 0 || this.disposed || this.paused) return;
    audio.step(this.soundGain);
  }

  private playLampOn(index: number): void {
    if (this.soundGain <= 0 || this.disposed || this.paused) return;
    audio.lampOn(index, this.soundGain);
  }

  private isOnConveyor(mapId: string, position: Vec2): boolean {
    return this.conveyorCells.has(`${mapId}:${position.x},${position.y}`);
  }

  private movedPlayersOffConveyor(before: GameState, after: GameState): number {
    let count = 0;
    for (const entity of after.entities.values()) {
      if (entity.type !== "player") continue;
      const prev = before.entities.get(entity.id);
      if (!prev) continue;
      const moved =
        prev.mapId !== entity.mapId ||
        prev.position.x !== entity.position.x ||
        prev.position.y !== entity.position.y;
      if (moved && !this.isOnConveyor(entity.mapId, entity.position)) count++;
    }
    return count;
  }

  private later(fn: () => void, ms: number): void {
    if (this.externalClock) {
      this.scheduled.push({ at: this.now() + ms, fn });
      return;
    }
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      if (!this.disposed) fn();
    }, ms);
    this.timers.add(id);
  }

  private flushScheduled(now: number): void {
    if (this.scheduled.length === 0) return;
    for (let i = this.scheduled.length - 1; i >= 0; i--) {
      if (this.scheduled[i].at <= now) {
        const [item] = this.scheduled.splice(i, 1);
        if (!this.disposed) item.fn();
      }
    }
  }

  private clearLater(): void {
    for (const id of this.timers) window.clearTimeout(id);
    this.timers.clear();
    this.scheduled.length = 0;
  }

  private tintOf(mapId: string): number {
    let tint = this.tints.get(mapId);
    if (tint === undefined) {
      tint = MAP_TINTS[this.tints.size % MAP_TINTS.length];
      this.tints.set(mapId, tint);
    }
    return tint;
  }

  private orderOf(mapId: string): number {
    let order = this.mapOrder.get(mapId);
    if (order === undefined) {
      order = this.mapOrder.size;
      this.mapOrder.set(mapId, order);
    }
    return order;
  }

  private mapCells(mapId: string): { w: number; h: number } {
    const tiles = this.state.rules.maps.get(mapId)?.tiles ?? [""];
    return { w: tiles[0]?.length ?? 1, h: tiles.length };
  }

  private visibleMaps(state: GameState): string[] {
    return visibleTilingMaps(state.rules, state);
  }

  private playerColorOf(id: string): number {
    return this.world.playerColor(id);
  }

  /** 与 LevelPage.onSwapIn 同源的实体/机关/配色铺设（去掉舞台走位与 HUD 刷新）。 */
  private setupLevelObjects(): void {
    const state = this.state;
    const entities = [...state.entities.values()];
    this.boxColors.clear();
    this.signalColors.clear();
    this.slotOf.clear();
    this.exitedSourceMaps.clear();

    const playerIds = new Set(entities.filter((e) => e.type === "player").map((e) => e.id));
    for (const p of entities) {
      if (p.type !== "player") continue;
      this.world.addPlayer(p.id, this.world.mapToWorld(p.position, p.mapId));
      this.world.teleportEntity(p.id, this.world.mapToWorld(p.position, p.mapId));
    }
    this.world.removePlayersExcept(playerIds);

    const uniqueBoxes = new Set<string>();
    for (const condition of this.level.conditions) {
      if (
        condition.type === "match" ||
        condition.type === "entity-cut" ||
        condition.type === "enter-oracle"
      ) {
        uniqueBoxes.add(condition.player);
      }
    }
    for (const [id, color] of assignIdentityColors({
      playerColors: entities.filter((e) => e.type === "player").map((e) => this.playerColorOf(e.id)),
      boxIds: entities.filter((e) => e.type === "box").map((entity) => entity.id),
      paraboxEntries: entities
        .filter((e) => e.type === "parabox" || e.type === "clone")
        .map((e) => ({ id: e.id, target: e.target, clone: e.type === "clone" })),
      uniqueIds: uniqueBoxes,
      mapTintOf: (mapId) => this.tintOf(mapId),
    })) {
      this.boxColors.set(id, color);
    }

    this.world.setBoxes(
      entities
        .filter((e) => e.type === "box")
        .map((e) => ({ id: e.id, position: e.position, color: this.boxColors.get(e.id), mapId: e.mapId })),
    );
    const conveyors = entities.filter(isConveyor);
    this.conveyorCells.clear();
    for (const c of conveyors) {
      this.conveyorCells.add(`${c.mapId}:${c.position.x},${c.position.y}`);
    }
    this.world.setConveyors(
      conveyors.map((e) => ({ position: e.position, entrance: e.entrance, exit: e.exit, mapId: e.mapId })),
    );
    this.world.setFlags(
      entities
        .filter((e) => e.type === "flag")
        .map((flag) => ({
          id: flag.id,
          position: flag.position,
          mapId: flag.mapId,
          colors: this.level.conditions.flatMap((c) =>
            c.type === "match" && c.flag === flag.id
              ? [this.boxColors.get(c.player) ?? this.playerColorOf(c.player)]
              : [],
          ),
        })),
    );
    const keyStyles = keyStylesFor(this.level);
    this.world.setKeys(
      entities
        .filter((e) => e.type === "key")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          shape: keyStyles.get(e.id)!.shape,
          color: keyStyles.get(e.id)!.color,
        })),
    );
    this.world.setParaboxes(
      entities
        .filter((e) => e.type === "parabox" || e.type === "clone")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          target: e.target,
          clone: e.type === "clone",
          color: uniqueBoxes.has(e.id) ? this.boxColors.get(e.id) : undefined,
          orientation: e.orientation,
        })),
    );

    const referencedSignals = new Set(
      entities
        .filter((e) => e.type === "door" || e.type === "lamp")
        .flatMap((e) => e.signals),
    );
    for (const object of this.level.objects) {
      if (referencedSignals.has(object.id)) {
        this.signalColors.set(
          object.id,
          SIGNAL_COLORS[this.signalColors.size % SIGNAL_COLORS.length],
        );
      }
    }
    const signalSpec = (signals: string[]) =>
      signals.map((id) => ({ id, color: this.signalColors.get(id) ?? SIGNAL_COLORS[0] }));

    this.world.setDevices({
      doors: entities
        .filter((e) => e.type === "door")
        .map((e) => ({
          id: e.id,
          position: e.position,
          rotation: doorRotationFor(
            this.level.maps.find((m) => m.id === e.mapId)?.tiles,
            e.position,
            e.orientation.rotation,
          ),
          mode: e.signalMode,
          signals: signalSpec(e.signals),
          mapId: e.mapId,
        })),
      plates: entities
        .filter((e) => e.type === "plate")
        .map((e) => ({
          id: e.id,
          position: e.position,
          signalColor: this.signalColors.get(e.id),
          mapId: e.mapId,
        })),
      switches: entities
        .filter((e) => e.type === "switch")
        .map((e) => ({
          id: e.id,
          position: e.position,
          signalColor: this.signalColors.get(e.id),
          mapId: e.mapId,
        })),
      lamps: entities
        .filter((e) => e.type === "lamp")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mode: e.signalMode,
          signals: signalSpec(e.signals),
          mapId: e.mapId,
        })),
      keyholes: entities
        .filter((e) => e.type === "keyhole")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          shape: keyStyles.get(e.key)!.shape,
          color: keyStyles.get(e.key)!.color,
          signalColor: this.signalColors.get(e.id),
        })),
    });
    this.world.setPortals(portalSpecFor(this.level));

    this.updateTiling(state, undefined, false);
    this.world.sync(state);
    this.applyDeviceState(state, true);
  }

  /** 与 LevelPage.applyDeviceState 完全同源的机关状态与实体可见性。 */
  private applyDeviceState(state: GameState, snap = false): void {
    const sources = activeSignalSources(state);
    const statics = [...state.rules.staticEntities.values()];
    const sealed = new Map<string, Set<Direction>>();
    for (const map of this.level.maps) {
      const sides = sealedEdges(state, map.id);
      if (sides && sides.length > 0) sealed.set(map.id, new Set(sides));
    }
    this.world.updateDevices(
      {
        doorsOpen: openDoors(state),
        platesActive: new Set(
          statics.filter((e) => e.type === "plate" && sources.has(e.id)).map((e) => e.id),
        ),
        switchesActive: new Set(
          statics.filter((e) => e.type === "switch" && state.switchActive(e.id)).map((e) => e.id),
        ),
        lampsLit: litLamps(state),
        keyholesActive: new Set(
          statics
            .filter((e) => e.type === "keyhole" && state.keyholeActive(e.id))
            .map((e) => e.id),
        ),
        sourcesActive: sources,
        sealedEdges: sealed,
      },
      snap,
    );
    for (const object of this.level.objects) {
      if (
        object.type !== "player" &&
        object.type !== "box" &&
        object.type !== "key" &&
        object.type !== "parabox" &&
        object.type !== "clone"
      )
        continue;
      const entity = state.entities.get(object.id);
      this.world.setEntityVisible(
        object.id,
        entity !== undefined && !state.isKeyLatched(object.id),
      );
    }
  }

  /** 所有可见地图都进主区投影平铺槽（无缩略条交接）；槽/钻箱变焦逻辑同 LevelPage.updateTiling。 */
  private updateTiling(state: GameState, previous?: GameState, animate = false): void {
    let crossed = false;
    if (previous) {
      for (const entity of state.entities.values()) {
        if (entity.type !== "player") continue;
        const before = previous.entities.get(entity.id);
        if (!before || before.mapId === entity.mapId) continue;
        this.focusMap = entity.mapId;
        crossed = true;
        if (state.rules.maps.get(entity.mapId)?.oracle || entity.mapId.startsWith("oracle:")) {
          this.exitedSourceMaps.add(before.mapId);
        }
        if (animate && !this.dive) {
          const box = this.findTransferBox(before.mapId, entity.mapId, before.position, state);
          const sourceCount = [...previous.entities.values()].filter(
            (e) => e.type === "player" && e.mapId === before.mapId,
          ).length;
          const oracle = entity.mapId.startsWith("oracle:")
            ? entity.mapId.split(":")[2]
            : undefined;
          const kind: DiveKind =
            oracle === "epsilon" ? "magnify" : oracle === "infinity" ? "shrink" : "normal";
          if (
            box &&
            (sourceCount === 1 || kind !== "normal") &&
            !this.slotOf.has(entity.mapId)
          ) {
            const direction = box.mapId === before.mapId ? "in" : "out";
            const hold = sourceCount === 1 && (direction === "in" || kind === "magnify");
            const key = this.slotOf.get(box.mapId) ?? `slot:${box.mapId}`;
            this.dive = {
              key,
              source: before.mapId,
              target: entity.mapId,
              boxMap: box.mapId,
              box: { ...box.position },
              direction,
              kind,
              hold,
              exit: kind === "shrink" ? { ...before.position } : undefined,
              orientation: box.orientation,
            };
            if (hold) this.slotOf.set(entity.mapId, key);
            this.busyUntil = Math.max(
              this.busyUntil,
              this.now() + (kind === "normal" ? DIVE_MS : ORACLE_DIVE_MS),
            );
            this.later(
              () => this.endDive(),
              kind === "normal" ? DIVE_MS : ORACLE_DIVE_MS,
            );
          }
        }
      }
    }

    if (this.dive?.hold) {
      this.ensureTerrain(this.dive.target, state);
      this.syncThumbnails(state, new Set([this.dive.source]));
      this.world.setViewportRequests([
        {
          slotKey: this.dive.key,
          mapId: this.dive.source,
          cells: this.mapCells(this.dive.source),
          order: this.orderOf(this.dive.source),
        },
      ]);
      return;
    }

    const withPlayers = new Set<string>();
    for (const entity of state.entities.values()) {
      if (entity.type === "player") withPlayers.add(entity.mapId);
    }
    if (!crossed && !withPlayers.has(this.focusMap) && withPlayers.size > 0) {
      this.focusMap = [...withPlayers][0];
    }
    for (const mapId of withPlayers) this.exitedSourceMaps.delete(mapId);

    const display = this.visibleMaps(state);
    const mainSet = this.thumbnailsEnabled
      ? new Set(mainMaps(state, this.focusMap, state.rules))
      : null;
    const membership = display.filter(
      (mapId) =>
        (!mainSet || mainSet.has(mapId)) &&
        (!this.exitedSourceMaps.has(mapId) || withPlayers.has(mapId)),
    );
    for (const mapId of display) this.ensureTerrain(mapId, state);

    const memberSet = new Set(membership);
    const requests: ViewportRequest[] = [];
    const taken = new Set<string>();
    for (const mapId of membership) {
      let slotKey = this.slotOf.get(mapId);
      if (!slotKey || taken.has(slotKey)) {
        slotKey = undefined;
        if (previous) {
          for (const entity of state.entities.values()) {
            if (entity.type !== "player" || entity.mapId !== mapId) continue;
            const before = previous.entities.get(entity.id);
            if (!before || before.mapId === entity.mapId) continue;
            const sourceSlot = this.slotOf.get(before.mapId);
            if (sourceSlot && !memberSet.has(before.mapId) && !taken.has(sourceSlot)) {
              slotKey = sourceSlot;
              break;
            }
          }
        }
        slotKey ??= this.freeSlotKey(`slot:${mapId}`, taken);
        this.slotOf.set(mapId, slotKey);
      }
      taken.add(slotKey);
      requests.push({
        slotKey,
        mapId,
        cells: this.mapCells(mapId),
        order: this.orderOf(mapId),
      });
    }
    for (const mapId of [...this.slotOf.keys()]) {
      if (!memberSet.has(mapId)) this.slotOf.delete(mapId);
    }
    requests.sort((a, b) => a.order - b.order);
    this.syncThumbnails(state, new Set(requests.map((r) => r.mapId)));
    this.world.setViewportRequests(requests);
  }

  /** 缩略图模式：未进主区平铺的正常地图进顶部缩略条，并为缩略条预留顶部内缩。 */
  private syncThumbnails(state: GameState, mainIds: ReadonlySet<string>): void {
    if (!this.thumbnailsEnabled) {
      this.thumbInsetPx = 0;
      this.world.setContentInset(0);
      return;
    }
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    this.thumbSizeKey = `${w}x${h}`;
    const thumbs = this.visibleMaps(state).filter(
      (mapId) => !mainIds.has(mapId) && !state.cutMaps.has(mapId),
    );
    const { stripH, plans } = demoThumbnailPlans(
      thumbs,
      (mapId) => this.mapCells(mapId),
      w,
      h,
      (mapId) => this.tintOf(mapId),
      mainIds,
    );
    this.thumbInsetPx = stripH;
    this.thumbnailPlansCache = plans.map((p) => ({ mapId: p.mapId, rect: p.rect }));
    this.world.setContentInset(stripH);
    this.world.setThumbnailPlans(plans);
  }

  private thumbOverlayRects(mapId: string): { target: ViewportRect; source: ViewportRect } {
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    const target = demoThumbnailOverlayTarget(
      this.mapCells(mapId),
      this.world.contentAreaWithInset(this.thumbInsetPx),
      w,
      h,
    );
    const source =
      this.world.thumbnailCardRect(mapId) ??
      this.thumbnailPlansCache.find((p) => p.mapId === mapId)?.rect ??
      target;
    return { target, source };
  }

  private openThumbOverlayFor(mapId?: string): void {
    const resolved =
      mapId && this.state.rules.maps.has(mapId)
        ? mapId
        : (this.thumbnailPlansCache[0]?.mapId ?? this.focusMap);
    this.ensureTerrain(resolved, this.state);
    const { target, source } = this.thumbOverlayRects(resolved);
    this.world.openThumbnailOverlay(resolved, target, source, this.tintOf(resolved));
    this.openThumbMap = resolved;
  }

  private findTransferBox(
    fromMap: string,
    toMap: string,
    near?: Vec2,
    state?: GameState,
  ): Entity | undefined {
    return transferBoxFor(state ?? this.state, fromMap, toMap, near);
  }

  private ensureTerrain(mapId: string, state: GameState): void {
    if (this.world.mapView(mapId)) return;
    const map = state.rules.maps.get(mapId);
    if (map) {
      this.world.addTerrain(
        map.id,
        this.terrainGroupOf(map.id, map.tiles),
        this.tintOf(map.id),
      );
    }
  }

  private freeSlotKey(base: string, taken: Set<string>): string {
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}#${n}`;
    return key;
  }

  private endDive(): void {
    if (!this.dive) return;
    this.dive = null;
    this.updateTiling(this.state, undefined, false);
  }

  /** 对比相邻两帧状态，消失的实体播放切割裂解（连锁切割错拍，与关卡一致）。 */
  private playCuts(before: GameState, after: GameState): void {
    let order = 0;
    let mapCut = false;
    for (const mapId of after.cutMaps) {
      if (!before.cutMaps.has(mapId)) mapCut = true;
    }
    if (mapCut) this.playSfx("mapCut", { cooldown: 0.2 });
    for (const id of before.entities.keys()) {
      if (after.entities.has(id)) continue;
      const entity = before.entities.get(id);
      if (!(mapCut && entity && after.isMapCut(entity.mapId))) {
        if (entity?.type === "player") this.playSfx("characterCut", { cooldown: 0.1 });
        else this.playSfx("cut", { cooldown: 0.05 });
      }
      this.world.playCut(id, order++ * 0.06);
    }
  }

  /** 与 LevelPage.playDeviceSounds 同源：门/压力板/开关/钥匙/灯的一次性音效（不含传送带循环与通关音）。 */
  private playDeviceSounds(before: GameState, after: GameState): void {
    const beforeSources = activeSignalSources(before);
    const afterSources = activeSignalSources(after);
    const beforeDoors = openDoors(before);
    const afterDoors = openDoors(after);
    let opened = false;
    let closed = false;
    for (const id of afterDoors) {
      if (!beforeDoors.has(id) && after.entities.has(id)) opened = true;
    }
    for (const id of beforeDoors) {
      if (!afterDoors.has(id) && after.entities.has(id)) closed = true;
    }
    if (opened) this.playSfx("doorOpen", { cooldown: 0.08 });
    if (closed) this.playSfx("doorClose", { cooldown: 0.08 });

    for (const entity of after.rules.staticEntities.values()) {
      if (after.isMapCut(entity.mapId) || !after.entities.has(entity.id)) continue;
      if (entity.type === "plate") {
        const was = beforeSources.has(entity.id);
        const now = afterSources.has(entity.id);
        if (now && !was) {
          this.playSfx("plateDown", { cooldown: 0.06 });
          this.later(() => this.playSfx("plateActivate", { cooldown: 0.1 }), 70);
        } else if (was && !now) {
          this.playSfx("plateUp", { cooldown: 0.06 });
        }
      } else if (entity.type === "switch") {
        if (before.switchActive(entity.id) !== after.switchActive(entity.id)) {
          this.playSfx("switch", { cooldown: 0.06 });
        }
      } else if (entity.type === "keyhole") {
        if (!before.keyholeActive(entity.id) && after.keyholeActive(entity.id)) {
          this.playSfx("keySlide", { gain: 0.9, cooldown: 0.2 });
          this.later(() => this.playSfx("lockTurn", { gain: 0.9, cooldown: 0.2 }), 110);
          this.later(() => this.playSfx("unlock", { gain: 0.8, cooldown: 0.2 }), 250);
        }
      }
    }

    const beforeLit = litLamps(before);
    const afterLit = litLamps(after);
    let lit = 0;
    let unlit = 0;
    for (const id of afterLit) if (!beforeLit.has(id)) lit++;
    for (const id of beforeLit) if (!afterLit.has(id)) unlit++;
    if (lit > 0) this.playLampOn(afterLit.size - 1);
    if (unlit > 0) this.playSfx("lampOff", { cooldown: 0.08 });
  }

  /** 与 LevelPage.playTransfers 同源：跨图/传送门 playTransfer、观测窗锚点、同族回声与钻箱变焦。 */
  private playTransfers(before: GameState, after: GameState): void {
    const now = this.now();
    for (const entity of after.entities.values()) {
      const prev = before.entities.get(entity.id);
      if (!prev) continue;
      if (prev.mapId !== entity.mapId) {
        if (entity.mapId.startsWith("oracle:")) {
          if (entity.mapId.endsWith(":epsilon")) this.playSfx("oracleEpsilon", { cooldown: 0.2 });
          else if (entity.mapId.endsWith(":infinity")) this.playSfx("oracleInfinity", { cooldown: 0.2 });
        }
        const box = transferBoxFor(this.state, prev.mapId, entity.mapId, prev.position);
        const entry = box !== undefined && box.mapId === prev.mapId;
        const shrink =
          entity.mapId.startsWith("oracle:") && entity.mapId.endsWith(":infinity");
        this.world.playTransfer(
          entity.id,
          { position: prev.position, mapId: prev.mapId },
          { position: entity.position, mapId: entity.mapId },
          box && !shrink
            ? entry
              ? {
                  mesh: {
                    position: windowPointFor(
                      this.mapCells(entity.mapId),
                      box.position,
                      entity.position,
                      box.orientation,
                    ),
                    mapId: prev.mapId,
                  },
                }
              : {
                  ghost: {
                    position: windowPointFor(
                      this.mapCells(prev.mapId),
                      box.position,
                      prev.position,
                      box.orientation,
                    ),
                    mapId: entity.mapId,
                  },
                }
            : undefined,
          box && !shrink && entity.type !== "player"
            ? echoBoxesFor(this.state, box, entry ? prev.mapId : entity.mapId).map((echo) => ({
                position: entry
                  ? windowPointFor(
                      this.mapCells(entity.mapId),
                      echo.position,
                      entity.position,
                      echo.orientation,
                    )
                  : windowPointFor(
                      this.mapCells(prev.mapId),
                      echo.position,
                      prev.position,
                      echo.orientation,
                    ),
                mapId: echo.mapId,
              }))
            : undefined,
          transferOrientationsFor(prev.orientation, entity.orientation),
        );
        this.busyUntil = Math.max(this.busyUntil, now + TRANSFER_DURATION * 1000);
        if (this.dive && this.dive.source === prev.mapId && this.dive.target === entity.mapId) {
          this.playSfx("diveZoom", { cooldown: 0.2 });
          this.world.playDive({
            key: this.dive.key,
            boxMap: this.dive.boxMap,
            box: this.dive.box,
            overlayMap:
              this.dive.kind === "normal" && this.dive.direction === "in"
                ? this.dive.target
                : this.dive.source,
            direction: this.dive.direction,
            kind: this.dive.kind,
            zoom: this.dive.kind === "normal" || (this.dive.kind === "magnify" && this.dive.hold),
            exit: this.dive.exit,
            orientation: this.dive.orientation,
            duration: (this.dive.kind === "normal" ? DIVE_MS : ORACLE_DIVE_MS) / 1000,
          });
          this.busyUntil = Math.max(
            this.busyUntil,
            now + (this.dive.kind === "normal" ? DIVE_MS : ORACLE_DIVE_MS),
          );
        }
        continue;
      }
      const jump = Math.max(
        Math.abs(entity.position.x - prev.position.x),
        Math.abs(entity.position.y - prev.position.y),
      );
      if (jump >= 2) {
        this.playSfx("portal", { cooldown: 0.08 });
        this.world.playTransfer(
          entity.id,
          { position: prev.position, mapId: prev.mapId },
          { position: entity.position, mapId: entity.mapId },
          undefined,
          undefined,
          transferOrientationsFor(prev.orientation, entity.orientation),
        );
        this.busyUntil = Math.max(this.busyUntil, now + TRANSFER_DURATION * 1000);
      }
    }
  }

  private nudgeUnmoved(before: GameState, after: GameState, direction: Direction): void {
    for (const entity of before.entities.values()) {
      if (entity.type !== "player") continue;
      const next = after.entities.get(entity.id);
      if (!next) continue;
      if (next.mapId === entity.mapId && sameCell(next.position, entity.position)) {
        this.world.nudge(entity.id, applyOrientation(entity.orientation, direction));
      }
    }
  }

  /** 冲突格红叉：与 LevelPage.flashConflicts 同源，空格上触发落点仲裁时压红叉。 */
  private flashConflicts(state: GameState, cells: readonly Cell[]): void {
    if (cells.length === 0) return;
    const emptyCells = emptyConflictCells(state, cells);
    if (emptyCells.length > 0) this.world.effects.markConflicts(emptyCells);
  }

  private applyFrame(
    next: GameState,
    previous: GameState,
    repeat: boolean,
    conflicts: readonly Cell[] = [],
  ): void {
    this.state = next;
    if (!repeat) {
      this.updateTiling(next, previous, true);
      this.playCuts(previous, next);
      this.playTransfers(previous, next);
      this.flashConflicts(next, conflicts);
      if (this.movedPlayersOffConveyor(previous, next) > 0) this.playStep();
      this.playDeviceSounds(previous, next);
    } else if (this.movedPlayersOffConveyor(previous, next) > 0) {
      this.playStep();
    }
    // 循环回放与关卡 presentLoopFrame 一致：只同步位置与机关，不重排槽位
    this.world.sync(next);
    this.applyDeviceState(next);
  }

  private snapToState(state: GameState): void {
    this.world.sync(state);
    for (const entity of state.entities.values()) {
      this.world.teleportEntity(entity.id, this.world.mapToWorld(entity.position, entity.mapId));
      this.world.setOrientation(entity.id, entity.orientation);
    }
    this.applyDeviceState(state, true);
  }

  /** 立即重开一轮剧本播放（供 loop=false 首遍完成后继续循环播放；不改动 paused 标志）。 */
  restart(): void {
    if (this.disposed) return;
    this.completed = false;
    this.reset();
    if (!this.paused) this.world.setPaused(false);
  }

  private reset(): void {
    this.clearLater();
    this.dive = null;
    this.wander = null;
    this.scriptLocked = false;
    this.openThumbMap = null;
    this.world.clearThumbnails();
    this.world.setContentInset(0);
    this.state = GameState.fromLevel(this.level);
    this.focusMap = this.level.maps[0].id;
    this.scriptIndex = 0;
    this.frameQueue.length = 0;
    this.loopCycle = null;
    this.loopIdx = 0;
    this.lastActionDoneAt = null;
    this.busyUntil = 0;
    this.setupLevelObjects();
    this.snapToState(this.state);
    if (!this.paused && !this.completed) this.world.setPaused(false);
    this.startedAtMs = this.now();
    this.nextStepAt = this.now() + 700;
  }

  private tick(now = this.now()): void {
    if (this.disposed) return;
    this.flushScheduled(now);
    if (this.paused || this.completed) return;
    const speed = Math.max(this.speedFn(), 1);
    const frameInterval = FRAME_INTERVAL_MS / speed;
    const stepGap = this.stepGapMs / speed;
    const holdDuration = this.holdMs / speed;

    if (this.thumbnailsEnabled) {
      const sizeKey = `${this.host.clientWidth || 1}x${this.host.clientHeight || 1}`;
      if (sizeKey !== this.thumbSizeKey) this.updateTiling(this.state, undefined, false);
      if (this.openThumbMap) {
        const { target, source } = this.thumbOverlayRects(this.openThumbMap);
        this.world.setThumbnailOverlayTarget(target, source);
      }
    }

    // 自主随机游走段落：各角色独立选路/步频/停顿直接驱动世界网格补间，不走全局规则输入
    if (this.wander) {
      if (now < this.wander.until) {
        const firstMap = this.level.maps[0]?.id ?? this.focusMap;
        for (const move of stepWanderSim(this.wander, this.state.rules.maps.get(firstMap)?.tiles ?? [""], now, speed)) {
          const mapId = this.state.entities.get(move.id)?.mapId ?? firstMap;
          this.world.moveEntity(move.id, this.world.mapToWorld(move.pos, mapId));
        }
        return;
      }
      const endedAt = this.wander.until;
      this.wander = null;
      this.lastActionDoneAt = endedAt;
      this.nextStepAt = endedAt + stepGap;
    }

    // 当前动作自身的中间状态帧逐帧呈现（rAF 驱动、绝对时间步进防累积漂移，有限追帧防长帧后爆发）
    if (this.frameQueue.length > 0) {
      let steps = 0;
      while (this.frameQueue.length > 0 && now >= this.nextFrameAt && steps < 3) {
        const previous = this.state;
        const item = this.frameQueue.shift()!;
        this.applyFrame(item.state, previous, false, item.conflicts);
        this.nextFrameAt += frameInterval;
        if (this.nextFrameAt < now - frameInterval * 2) this.nextFrameAt = now + frameInterval;
        steps++;
        if (this.frameQueue.length === 0) {
          // 当前动作最后一帧呈现完毕：以此刻记为动作完成锚点
          this.lastActionDoneAt = now;
          this.nextStepAt = now + stepGap;
        }
      }
      return;
    }

    // 动作之间的间隙与末段停留期：循环动作在间隙里持续无缝转动（不停表），计时照常推进
    if (this.loopCycle && this.loopCycle.length > 0 && now >= this.nextFrameAt) {
      const s = this.loopCycle[this.loopIdx % this.loopCycle.length];
      this.loopIdx++;
      this.applyFrame(s, this.state, true);
      this.nextFrameAt += frameInterval;
      if (this.nextFrameAt < now - frameInterval * 2) this.nextFrameAt = now + frameInterval;
    }

    if (!this.scriptLocked && this.scriptIndex < this.actions.length) {
      if (now >= this.nextStepAt && now >= this.busyUntil) {
        this.runScriptAction(now, stepGap, speed);
      }
      return;
    }

    // 重置延时从最后一个动作呈现完开始计时（含无限循环：不再多转几圈停下来后才开始计）
    const anchor = this.lastActionDoneAt ?? this.startedAtMs;
    if (now - anchor >= holdDuration) {
      if (this.loop) {
        this.reset();
      } else {
        this.completed = true;
        // 定格最后一帧后暂停演示世界循环（终末之诗播完场景常亮静态帧即可，不再空转 GPU）
        this.world.renderNow();
        this.world.setPaused(true);
        this.onComplete?.();
      }
    }
  }

  private runScriptAction(now: number, stepGap: number, speed: number): void {
    const action = this.actions[this.scriptIndex];
    this.scriptIndex++;
    this.loopCycle = null;
    if (action.type === "thumbOpen") {
      this.openThumbOverlayFor(action.mapId);
      const dur = DEMO_THUMB_OPEN_MS / speed;
      this.lastActionDoneAt = now + dur;
      this.nextStepAt = now + dur + stepGap;
      return;
    }
    if (action.type === "thumbClose") {
      this.world.closeThumbnailOverlay();
      this.openThumbMap = null;
      const dur = DEMO_THUMB_CLOSE_MS / speed;
      this.lastActionDoneAt = now + dur;
      this.nextStepAt = now + dur + stepGap;
      return;
    }
    if (action.type === "wander") {
      const players = [...this.state.entities.values()]
        .filter((e) => e.type === "player")
        .map((e) => ({ id: e.id, position: e.position }));
      this.wander = createWanderSim(players, now, action.durationMs ?? DEMO_WANDER_MS, speed);
      this.lastActionDoneAt = this.wander.until;
      this.nextStepAt = this.wander.until;
      this.scriptLocked = true;
      return;
    }
    const before = this.state;
    const direction = action.direction;
    const result = this.state.applyMovement(direction);
    // 真循环（含已满足循环条件的胜利循环）在关卡里锁定移动，演示同样不再执行后续主动输入
    if (hasRealCycle(result)) this.scriptLocked = true;
    if (result.states.length === 0) {
      this.playSfx("blocked", { cooldown: 0.08 });
      this.nudgeUnmoved(before, before, direction);
      this.flashConflicts(before, result.conflicts[0] ?? []);
      this.lastActionDoneAt = now;
      this.nextStepAt = now + stepGap;
      return;
    }
    this.nudgeUnmoved(before, result.states[0], direction);
    result.states.forEach((state, i) =>
      this.frameQueue.push({ state, conflicts: result.conflicts[i] ?? [] }),
    );
    this.nextFrameAt = now;
    if (result.loopFrom !== undefined && result.loopFrom < result.states.length - 1) {
      this.loopCycle = result.states.slice(result.loopFrom);
      this.loopIdx = 0;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.clearLater();
    if (this.ownsWorld) {
      this.world.dispose();
    } else {
      this.world.clearThumbnails();
      this.world.setContentInset(0);
      this.world.setViewportRequests([]);
      this.world.setPaused(true);
    }
  }
}
