import type { Direction } from "../../core/direction";
import { isConveyor } from "../../core/entity";
import { parseLevel, type LevelData } from "../../core/level";
import { sealedEdges } from "../../core/queries";
import { activeSignalSources, litLamps, openDoors } from "../../core/signals";
import { GameState } from "../../core/state";
import { runTurn } from "../../core/turn";
import {
  MAP_TINTS,
  SIGNAL_COLORS,
  assignIdentityColors,
  makeTerrain,
} from "../../renderer/theme";
import type { ViewportRequest } from "../../renderer/viewport-layout";
import { WorldRenderer } from "../../renderer/world";
import {
  doorRotationFor,
  keyStylesFor,
  portalSpecFor,
  visibleTilingMaps,
} from "../../ui/level-views";

export class BoardPreview {
  private readonly host: HTMLElement;
  private readonly world: WorldRenderer;
  private readonly resizeObserver: ResizeObserver;

  private level: LevelData | null = null;
  private initialState: GameState | null = null;
  private cachedStates: GameState[] = [];
  private stepIdx = 0;

  private readonly tints = new Map<string, number>();
  private readonly mapOrder = new Map<string, number>();
  private readonly boxColors = new Map<string, number>();
  private readonly signalColors = new Map<string, number>();
  private disposed = false;

  constructor(container: HTMLElement) {
    this.host = container;
    this.world = new WorldRenderer(container, {
      recorderMaxTexel: 192,
      pixelRatioProvider: () => Math.min(window.devicePixelRatio || 1, 2),
    });
    this.world.setBackground("starfield");
    this.world.setContentInset(0);
    this.world.setThumbnailPlans(null);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
  }

  get stepCount(): number {
    return Math.max(0, this.cachedStates.length - 1);
  }

  get currentStep(): number {
    return this.stepIdx;
  }

  loadLevel(levelJsonText: string): void {
    if (this.disposed) return;
    const raw = JSON.parse(levelJsonText) as unknown;
    this.level = parseLevel(raw);
    this.initialState = GameState.fromLevel(this.level);
    this.cachedStates = [this.initialState];
    this.stepIdx = 0;

    this.tints.clear();
    this.mapOrder.clear();
    this.boxColors.clear();
    this.signalColors.clear();

    let idx = 0;
    for (const mapId of this.initialState.rules.maps.keys()) {
      this.mapOrder.set(mapId, idx++);
      this.tints.set(mapId, MAP_TINTS[this.tints.size % MAP_TINTS.length]);
    }

    this.world.resetForReuse();
    this.world.setBackground("starfield");
    this.world.setContentInset(0);
    this.world.setThumbnailPlans(null);
    this.world.setTerrains(
      [...this.initialState.rules.maps.values()].map((map) => ({
        mapId: map.id,
        group: makeTerrain(map.tiles, "W", this.tintOf(map.id)),
        tint: this.tintOf(map.id),
      })),
    );
    this.world.setCameraTarget(
      () =>
        this.world.stripBounds(
          visibleTilingMaps(
            this.currentState().rules,
            this.currentState(),
          ),
        ) ?? { minX: 0, minY: 0, maxX: 6, maxY: 6 },
      true,
    );

    this.setupLevelObjects(this.initialState);
    this.renderState(this.initialState, true);
  }

  setPath(moves: readonly Direction[]): void {
    if (this.disposed || !this.initialState) return;
    const states: GameState[] = [this.initialState];
    let cur = this.initialState;
    for (const dir of moves) {
      const result = runTurn(cur, dir);
      cur = result.states[result.states.length - 1] ?? cur;
      states.push(cur);
    }
    this.cachedStates = states;
    this.setStep(states.length - 1);
  }

  setStep(stepIndex: number, snap = true): void {
    if (this.disposed || this.cachedStates.length === 0) return;
    const clamped = Math.max(
      0,
      Math.min(this.cachedStates.length - 1, stepIndex),
    );
    this.stepIdx = clamped;
    this.renderState(this.cachedStates[clamped], snap);
  }

  resize(): void {
    if (this.disposed) return;
    if (this.cachedStates.length > 0) {
      this.world.renderNow();
    }
  }

  clear(): void {
    if (this.disposed) return;
    this.level = null;
    this.initialState = null;
    this.cachedStates = [];
    this.stepIdx = 0;
    this.world.resetForReuse();
    this.world.setBackground("starfield");
    this.world.renderNow();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resizeObserver.disconnect();
    this.world.dispose();
  }

  private currentState(): GameState {
    return this.cachedStates[this.stepIdx] ?? this.initialState!;
  }

  private tintOf(mapId: string): number {
    let t = this.tints.get(mapId);
    if (t === undefined) {
      t = MAP_TINTS[this.tints.size % MAP_TINTS.length];
      this.tints.set(mapId, t);
    }
    return t;
  }

  private setupLevelObjects(state: GameState): void {
    const level = this.level!;
    const entities = [...state.entities.values()];

    const playerIds = new Set(
      entities.filter((e) => e.type === "player").map((e) => e.id),
    );
    for (const p of entities) {
      if (p.type !== "player") continue;
      this.world.addPlayer(p.id, this.world.mapToWorld(p.position, p.mapId));
      this.world.teleportEntity(
        p.id,
        this.world.mapToWorld(p.position, p.mapId),
      );
    }
    this.world.removePlayersExcept(playerIds);

    const uniqueBoxes = new Set<string>();
    for (const cond of level.conditions) {
      if (
        cond.type === "match" ||
        cond.type === "entity-cut" ||
        cond.type === "enter-oracle"
      ) {
        uniqueBoxes.add(cond.player);
      }
    }
    for (const [id, color] of assignIdentityColors({
      playerColors: entities
        .filter((e) => e.type === "player")
        .map((e) => this.world.playerColor(e.id)),
      boxIds: entities.filter((e) => e.type === "box").map((e) => e.id),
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
        .map((e) => ({
          id: e.id,
          position: e.position,
          color: this.boxColors.get(e.id),
          mapId: e.mapId,
        })),
    );
    const conveyors = entities.filter(isConveyor);
    this.world.setConveyors(
      conveyors.map((e) => ({
        position: e.position,
        entrance: e.entrance,
        exit: e.exit,
        mapId: e.mapId,
      })),
    );
    this.world.setFlags(
      entities
        .filter((e) => e.type === "flag")
        .map((flag) => ({
          id: flag.id,
          position: flag.position,
          mapId: flag.mapId,
          colors: level.conditions.flatMap((c) =>
            c.type === "match" && c.flag === flag.id
              ? [this.boxColors.get(c.player) ?? this.world.playerColor(c.player)]
              : [],
          ),
        })),
    );
    const keyStyles = keyStylesFor(level);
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
    for (const object of level.objects) {
      if (referencedSignals.has(object.id)) {
        this.signalColors.set(
          object.id,
          SIGNAL_COLORS[this.signalColors.size % SIGNAL_COLORS.length],
        );
      }
    }
    const signalSpec = (signals: string[]) =>
      signals.map((id) => ({
        id,
        color: this.signalColors.get(id) ?? SIGNAL_COLORS[0],
      }));

    this.world.setDevices({
      doors: entities
        .filter((e) => e.type === "door")
        .map((e) => ({
          id: e.id,
          position: e.position,
          rotation: doorRotationFor(
            level.maps.find((m) => m.id === e.mapId)?.tiles,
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
    this.world.setPortals(portalSpecFor(level));
  }

  private renderState(state: GameState, snap: boolean): void {
    const level = this.level;
    if (!level) return;

    const maps = visibleTilingMaps(state.rules, state);
    const reqs: ViewportRequest[] = maps.map((mapId, idx) => {
      const tiles = state.rules.maps.get(mapId)?.tiles ?? [""];
      return {
        slotKey: `slot:${mapId}`,
        mapId,
        cells: { w: tiles[0]?.length ?? 1, h: tiles.length },
        order: this.mapOrder.get(mapId) ?? idx,
      };
    });
    this.world.setViewportRequests(reqs);

    const sources = activeSignalSources(state);
    const statics = [...state.rules.staticEntities.values()];
    const sealed = new Map<string, Set<Direction>>();
    for (const map of level.maps) {
      const sides = sealedEdges(state, map.id);
      if (sides && sides.length > 0) sealed.set(map.id, new Set(sides));
    }
    this.world.updateDevices(
      {
        doorsOpen: openDoors(state),
        platesActive: new Set(
          statics
            .filter((e) => e.type === "plate" && sources.has(e.id))
            .map((e) => e.id),
        ),
        switchesActive: new Set(
          statics
            .filter((e) => e.type === "switch" && state.switchActive(e.id))
            .map((e) => e.id),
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

    for (const object of level.objects) {
      if (
        object.type !== "player" &&
        object.type !== "box" &&
        object.type !== "key" &&
        object.type !== "parabox" &&
        object.type !== "clone"
      ) {
        continue;
      }
      const entity = state.entities.get(object.id);
      this.world.setEntityVisible(
        object.id,
        entity !== undefined && !state.isKeyLatched(object.id),
      );
      if (entity && snap) {
        this.world.teleportEntity(
          object.id,
          this.world.mapToWorld(entity.position, entity.mapId),
        );
      }
    }

    this.world.sync(state);
    this.world.renderNow();
    void this.host;
  }
}
