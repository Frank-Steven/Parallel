import type { Direction, Vec2 } from "../core/direction";
import { DIRECTION_BY_NAME, IDENTITY_ORIENTATION } from "../core/direction";
import { isConveyor } from "../core/entity";
import { sealedEdges } from "../core/queries";
import { activeSignalSources, litLamps, openDoors } from "../core/signals";
import { GameState } from "../core/state";
import { runTurn } from "../core/turn";
import type { Rect } from "../renderer/geometry";
import {
  assignIdentityColors,
  KEY_COLORS,
  KEY_SHAPES,
  MAP_TINTS,
  PORTAL_COLORS,
  SIGNAL_COLORS,
  makeTerrain,
} from "../renderer/theme";
import type { KeyShape } from "../renderer/theme";
import type { Stage } from "./stage";
import type { VignetteSpec } from "./end-poem-vignettes";

/** parabox 隐藏内图的水平偏移（格）：远离主相机视野，仅由观测窗独立录制相机可见 */
const HIDDEN_MAP_OFFSET_X = 80;
/** 主图并排时的图间空隙（格） */
const PRIMARY_MAP_GAP = 1;

export class VignetteRunner {
  private state: GameState;
  private mounted = false;
  private stepIndex = 0;
  private elapsedMs = 0;
  private holdElapsedMs = 0;
  private primaryBounds: Rect = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private readonly tints = new Map<string, number>();

  constructor(
    readonly spec: VignetteSpec,
    private readonly stage: Stage,
    private readonly charIds: readonly [string, string],
  ) {
    this.state = GameState.fromLevel(spec.level);
    spec.level.maps.forEach((map, i) => {
      if (i > 0) this.tints.set(map.id, MAP_TINTS[(i - 1) % MAP_TINTS.length]);
    });
  }

  /** 屏外静默装配演出岛地形、机关与物体，并将常驻双角色交接到岛内起点格。 */
  mount(center: Vec2): void {
    const world = this.stage.world;
    this.state = GameState.fromLevel(this.spec.level);
    this.stepIndex = 0;
    this.elapsedMs = 0;
    this.holdElapsedMs = 0;

    const terrains = this.spec.level.maps.map((map) => ({
      mapId: map.id,
      group: makeTerrain(map.tiles, "W", this.tints.get(map.id)),
      tint: this.tints.get(map.id),
    }));
    world.setTerrains(terrains, { offscreen: true });
    for (const hiddenId of this.spec.hiddenMapIds) {
      world.setMapPrimaryVisible(hiddenId, false);
    }
    this.arrangeAround(center);
    this.mountObjects();
    world.sync(this.state);
    this.applyDeviceState(this.state, true);

    for (const id of this.charIds) {
      const entity = this.state.entities.get(id);
      if (!entity) continue;
      world.setEntityVisible(id, true);
      world.setOrientation(id, entity.orientation);
      const pos = world.mapToWorld(entity.position, entity.mapId);
      this.stage.enterChar(id, pos);
    }
    this.mounted = true;
  }

  /** 窗口尺寸变化时同步重排世界坐标，并瞬移实体对齐新原点（避免穿墙补间）。 */
  reposition(center: Vec2): void {
    if (!this.mounted) return;
    this.arrangeAround(center);
    const world = this.stage.world;
    world.sync(this.state);
    for (const entity of this.state.entities.values()) {
      world.teleportEntity(entity.id, world.mapToWorld(entity.position, entity.mapId));
    }
  }

  /** 按 speed 推进预设输入序列；全部步进完成并停留 holdAfterMs 后返回 true。 */
  tick(dtSec: number, speed: number): boolean {
    if (!this.mounted) return true;
    const scaledMs = Math.max(0, dtSec) * 1000 * Math.max(speed, 1);
    if (this.stepIndex < this.spec.inputs.length) {
      this.elapsedMs += scaledMs;
      while (
        this.stepIndex < this.spec.inputs.length &&
        this.elapsedMs >= this.spec.stepMs
      ) {
        this.elapsedMs -= this.spec.stepMs;
        this.applyStep(this.spec.inputs[this.stepIndex]);
        this.stepIndex += 1;
      }
      return false;
    }
    this.holdElapsedMs += scaledMs;
    return this.holdElapsedMs >= this.spec.holdAfterMs;
  }

  /** 清理当前演出岛物体、隐藏地图并恢复双角色可见、layer 0 与恒等朝向（幂等）。 */
  unmount(): void {
    if (!this.mounted) return;
    this.mounted = false;
    const world = this.stage.world;
    world.clearLevelObjects();
    world.hideAllMaps(this.charIds);
    for (const id of this.charIds) {
      world.setEntityVisible(id, true);
      world.setOrientation(id, IDENTITY_ORIENTATION);
    }
  }

  bounds(): Rect {
    return this.primaryBounds;
  }

  private arrangeAround(center: Vec2): void {
    const origins = new Map<string, Vec2>();
    const primaries = this.spec.primaryMapIds
      .map((id) => this.spec.level.maps.find((m) => m.id === id))
      .filter((m): m is NonNullable<typeof m> => m !== undefined);

    const totalW =
      primaries.reduce((sum, m) => sum + m.width, 0) +
      Math.max(0, primaries.length - 1) * PRIMARY_MAP_GAP;
    const maxH = primaries.reduce((max, m) => Math.max(max, m.height), 1);

    let cursorX = Math.round(center.x - (totalW - 1) / 2);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const map of primaries) {
      const originY = Math.round(center.y - (map.height - 1) / 2);
      origins.set(map.id, { x: cursorX, y: originY });
      minX = Math.min(minX, cursorX);
      minY = Math.min(minY, originY);
      maxX = Math.max(maxX, cursorX + map.width - 1);
      maxY = Math.max(maxY, originY + map.height - 1);
      cursorX += map.width + PRIMARY_MAP_GAP;
    }

    let hiddenCursorX = Math.round(center.x) + HIDDEN_MAP_OFFSET_X;
    for (const hiddenId of this.spec.hiddenMapIds) {
      const map = this.spec.level.maps.find((m) => m.id === hiddenId);
      if (!map) continue;
      const originY = Math.round(center.y - (map.height - 1) / 2);
      origins.set(map.id, { x: hiddenCursorX, y: originY });
      hiddenCursorX += map.width + 6;
    }

    if (primaries.length > 0) {
      this.primaryBounds = { minX, minY, maxX, maxY };
    } else {
      this.primaryBounds = {
        minX: center.x - 1,
        minY: center.y - Math.floor(maxH / 2),
        maxX: center.x + 1,
        maxY: center.y + Math.floor(maxH / 2),
      };
    }

    this.stage.world.arrangeMaps(origins);
  }

  private mountObjects(): void {
    const world = this.stage.world;
    const entities = [...this.state.entities.values()];
    const uniqueBoxes = new Set<string>();
    for (const condition of this.spec.level.conditions) {
      if (
        condition.type === "match" ||
        condition.type === "entity-cut" ||
        condition.type === "enter-oracle"
      ) {
        uniqueBoxes.add(condition.player);
      }
    }
    const boxColors = assignIdentityColors({
      playerColors: entities
        .filter((e) => e.type === "player")
        .map((e) => this.stage.charColor(e.id)),
      boxIds: entities.filter((e) => e.type === "box").map((e) => e.id),
      paraboxEntries: entities
        .filter((e) => e.type === "parabox" || e.type === "clone")
        .map((e) => ({ id: e.id, target: e.target, clone: e.type === "clone" })),
      uniqueIds: uniqueBoxes,
      mapTintOf: (mapId) => this.tints.get(mapId) ?? MAP_TINTS[0],
    });

    world.setBoxes(
      entities
        .filter((e) => e.type === "box")
        .map((e) => ({ id: e.id, position: e.position, color: boxColors.get(e.id), mapId: e.mapId })),
    );
    world.setConveyors(
      entities
        .filter(isConveyor)
        .map((e) => ({ position: e.position, entrance: e.entrance, exit: e.exit, mapId: e.mapId })),
    );
    world.setFlags(
      entities
        .filter((e) => e.type === "flag")
        .map((flag) => ({
          id: flag.id,
          position: flag.position,
          mapId: flag.mapId,
          colors: this.spec.level.conditions.flatMap((c) =>
            c.type === "match" && c.flag === flag.id
              ? [boxColors.get(c.player) ?? this.stage.charColor(c.player)]
              : [],
          ),
        })),
    );

    const keyStyles = new Map<string, { shape: KeyShape; color: number }>();
    for (const object of this.spec.level.objects) {
      if (object.type !== "key") continue;
      const idx = keyStyles.size;
      keyStyles.set(object.id, {
        shape: KEY_SHAPES[idx % KEY_SHAPES.length],
        color: KEY_COLORS[idx % KEY_COLORS.length],
      });
    }
    world.setKeys(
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
    world.setParaboxes(
      entities
        .filter((e) => e.type === "parabox" || e.type === "clone")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          target: e.target,
          clone: e.type === "clone",
          color: uniqueBoxes.has(e.id) ? boxColors.get(e.id) : undefined,
        })),
    );

    const referencedSignals = new Set(
      entities
        .filter((e) => e.type === "door" || e.type === "lamp")
        .flatMap((e) => e.signals),
    );
    const signalColors = new Map<string, number>();
    for (const object of this.spec.level.objects) {
      if (referencedSignals.has(object.id)) {
        signalColors.set(object.id, SIGNAL_COLORS[signalColors.size % SIGNAL_COLORS.length]);
      }
    }
    const signalSpec = (signals: string[]) =>
      signals.map((id) => ({ id, color: signalColors.get(id) ?? SIGNAL_COLORS[0] }));

    world.setDevices({
      doors: entities
        .filter((e) => e.type === "door")
        .map((e) => ({
          id: e.id,
          position: e.position,
          rotation: this.doorRotation(e.mapId, e.position, e.orientation.rotation),
          mode: e.signalMode,
          signals: signalSpec(e.signals),
          mapId: e.mapId,
        })),
      plates: entities
        .filter((e) => e.type === "plate")
        .map((e) => ({ id: e.id, position: e.position, signalColor: signalColors.get(e.id), mapId: e.mapId })),
      switches: entities
        .filter((e) => e.type === "switch")
        .map((e) => ({ id: e.id, position: e.position, signalColor: signalColors.get(e.id), mapId: e.mapId })),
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
          signalColor: signalColors.get(e.id),
        })),
    });

    const portalEnds: { id: string; position: Vec2; direction: Direction; color: number; mapId?: string }[] = [];
    this.spec.level.portalPairs.forEach((pair, index) => {
      const color = PORTAL_COLORS[index % PORTAL_COLORS.length];
      for (const end of [pair.a, pair.b]) {
        portalEnds.push({
          id: pair.id,
          position: end.position,
          direction: DIRECTION_BY_NAME[end.direction],
          color,
          mapId: end.mapId,
        });
      }
    });
    world.setPortals({ ends: portalEnds });
  }

  private applyStep(direction: Direction): void {
    const before = this.state;
    const turn = runTurn(before, direction);
    const after = turn.states[turn.states.length - 1] ?? before;
    this.state = after;

    const world = this.stage.world;
    world.sync(after);
    // 跨图转移（如进入 parabox 隐藏内图）：直接瞬移到目标图世界坐标，避免跨屏横穿星空补间
    for (const [id, afterEnt] of after.entities) {
      const beforeEnt = before.entities.get(id);
      if (beforeEnt && beforeEnt.mapId !== afterEnt.mapId) {
        world.teleportEntity(id, world.mapToWorld(afterEnt.position, afterEnt.mapId));
      }
    }
    this.applyDeviceState(after, false);

    // 切割视觉反馈：消失实体播 playCut，被切主图播直渲平滑淡出
    let order = 0;
    for (const id of before.entities.keys()) {
      if (!after.entities.has(id)) {
        world.playCut(id, order * 0.08);
        order += 1;
      }
    }
    for (const mapId of after.cutMaps) {
      if (!before.cutMaps.has(mapId) && this.spec.primaryMapIds.includes(mapId)) {
        world.fadeOutMap(mapId);
      }
    }
  }

  private applyDeviceState(state: GameState, snap: boolean): void {
    const sources = activeSignalSources(state);
    const statics = [...state.rules.staticEntities.values()];
    const sealed = new Map<string, Set<Direction>>();
    for (const map of this.spec.level.maps) {
      const sides = sealedEdges(state, map.id);
      if (sides && sides.length > 0) sealed.set(map.id, new Set(sides));
    }
    this.stage.world.updateDevices(
      {
        doorsOpen: openDoors(state),
        platesActive: new Set(statics.filter((e) => e.type === "plate" && sources.has(e.id)).map((e) => e.id)),
        switchesActive: new Set(statics.filter((e) => e.type === "switch" && state.switchActive(e.id)).map((e) => e.id)),
        lampsLit: litLamps(state),
        keyholesActive: new Set(
          statics.filter((e) => e.type === "keyhole" && state.keyholeActive(e.id)).map((e) => e.id),
        ),
        sourcesActive: sources,
        sealedEdges: sealed,
      },
      snap,
    );
    for (const object of this.spec.level.objects) {
      if (
        object.type !== "player" &&
        object.type !== "box" &&
        object.type !== "key" &&
        object.type !== "parabox" &&
        object.type !== "clone"
      )
        continue;
      const entity = state.entities.get(object.id);
      this.stage.world.setEntityVisible(
        object.id,
        entity !== undefined && !state.isKeyLatched(object.id),
      );
    }
  }

  private doorRotation(mapId: string, position: Vec2, declared: number): number {
    const tiles = this.spec.level.maps.find((m) => m.id === mapId)?.tiles;
    const fallback = ((declared % 2) + 2) % 2;
    if (!tiles) return fallback;
    const isWall = (x: number, y: number) => tiles[y]?.[x] === "W";
    const horizontal = isWall(position.x - 1, position.y) && isWall(position.x + 1, position.y);
    const vertical = isWall(position.x, position.y - 1) && isWall(position.x, position.y + 1);
    if (horizontal !== vertical) return horizontal ? 0 : 1;
    return fallback;
  }
}
