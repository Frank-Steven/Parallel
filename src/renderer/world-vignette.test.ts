import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { LayerPool } from "./layer-pool";
import { WorldRenderer } from "./world";

function createTestWorld() {
  const world = Object.create(WorldRenderer.prototype) as WorldRenderer;
  const scene = new THREE.Scene();
  const hiddenLayers: { layer: number; visible: boolean }[] = [];
  const rig = {
    resetLayers: vi.fn(),
    setLayerVisible: vi.fn((layer: number, visible: boolean) => {
      hiddenLayers.push({ layer, visible });
    }),
  };
  const blackout = { value: () => 0 };
  const mapLayers = new LayerPool();
  const mapViews = new Map<string, { mapId: string; group: THREE.Group; origin: { x: number; y: number }; scale: number }>();

  Object.assign(world, {
    scene,
    rig,
    blackout,
    mapLayers,
    mapViews,
    mapCells: new Map(),
    mapColors: new Map(),
    mapCordons: new Map(),
    mapBlackouts: new Map(),
    recorders: new Map(),
    recordIdle: new Map(),
    recordActiveMaps: new Set(),
    recordForceFrames: 0,
    recordAllMaps: false,
    flagsGroups: new Map(),
    conveyorGroups: new Map(),
    conveyorBelts: [],
    portalGroups: new Map(),
    portalMarks: [],
    sourceLamps: new Map(),
    signalStrips: new Map(),
    deviceGroups: new Map(),
    doorRigs: new Map(),
    plateRigs: new Map(),
    switchRigs: new Map(),
    lampRigs: new Map(),
    keyholeRigs: new Map(),
    paraboxRigs: new Map(),
    entities: new Map(),
    entityMap: new Map(),
    playerRigs: new Map(),
    diveAnims: [],
    diveZooms: new Map(),
    quads: new Map(),
    layout: { clear: vi.fn(), targetSlots: () => [] },
    lastPlans: [],
    tiling: false,
    stripCursor: 0,
    defaultMapId: "main",
    layersDirty: false,
    thumbnailCuts: [],
    mapFades: [],
  });

  // Stub internal helpers not under test
  Object.assign(world, {
    clearScreenEffects: vi.fn(),
    clearThumbnailEffects: vi.fn(),
    endTiling: vi.fn(),
  });

  return { world, scene, rig, mapLayers, mapViews, hiddenLayers };
}

describe("WorldRenderer 演出关支持", () => {
  it("setTerrains 传 offscreen: true 时，黑场未盖满也不触发 devWarn", () => {
    const { world, mapViews } = createTestWorld();
    const existing = new THREE.Group();
    mapViews.set("old", { mapId: "old", group: existing, origin: { x: 0, y: 0 }, scale: 1 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const nextGroup = new THREE.Group();
    nextGroup.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
    world.setTerrains([{ mapId: "next", group: nextGroup }], { offscreen: true });

    expect(warn).not.toHaveBeenCalled();
    expect(mapViews.has("next")).toBe(true);
    expect(mapViews.has("old")).toBe(false);
    warn.mockRestore();
  });

  it("clearLevelObjects 清理机关、箱子、parabox 等关卡物体但保留常驻角色", () => {
    const { world, scene } = createTestWorld();
    const playerMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    scene.add(playerMesh, boxMesh);
    const entities = (world as unknown as { entities: Map<string, { object: THREE.Object3D; pos: { x: number; y: number } }> }).entities;
    const playerRigs = (world as unknown as { playerRigs: Map<string, unknown> }).playerRigs;
    const deviceGroups = (world as unknown as { deviceGroups: Map<string, THREE.Group> }).deviceGroups;
    const flagsGroups = (world as unknown as { flagsGroups: Map<string, THREE.Group> }).flagsGroups;
    entities.set("A", { object: playerMesh, pos: { x: 0, y: 0 } });
    entities.set("box1", { object: boxMesh, pos: { x: 1, y: 0 } });
    playerRigs.set("A", {});
    deviceGroups.set("m1", new THREE.Group());
    flagsGroups.set("m1", new THREE.Group());

    world.clearLevelObjects();

    expect(entities.has("A")).toBe(true);
    expect(entities.has("box1")).toBe(false);
    expect(deviceGroups.size).toBe(0);
    expect(flagsGroups.size).toBe(0);
  });

  it("fadeOutMap 随帧推进淡出目标地图材质并在结束时隐藏对应 layer", () => {
    const { world, mapLayers, mapViews, rig } = createTestWorld();
    const layer = mapLayers.acquire("sub");
    const mat = new THREE.MeshBasicMaterial({ opacity: 1 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    const group = new THREE.Group();
    group.add(mesh);
    mapViews.set("sub", { mapId: "sub", group, origin: { x: 0, y: 0 }, scale: 1 });

    world.fadeOutMap("sub", 400);
    const tickFades = (dt: number) =>
      (world as unknown as { tickMapFades(dt: number): void }).tickMapFades(dt);

    tickFades(0.2);
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.5, 2);
    expect(rig.setLayerVisible).not.toHaveBeenCalled();

    tickFades(0.25);
    expect(mat.opacity).toBe(0);
    expect(rig.setLayerVisible).toHaveBeenCalledWith(layer, false);
  });

  it("clearLevelObjects 取消进行中的 mapFades；setMapPrimaryVisible 隐藏隐藏内图 layer", () => {
    const { world, mapLayers, mapViews, rig } = createTestWorld();
    const layer = mapLayers.acquire("inner");
    const mat = new THREE.MeshBasicMaterial({ opacity: 1 });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
    mapViews.set("inner", { mapId: "inner", group, origin: { x: 80, y: 0 }, scale: 1 });

    world.fadeOutMap("inner", 400);
    world.clearLevelObjects();
    const tickFades = (dt: number) =>
      (world as unknown as { tickMapFades(dt: number): void }).tickMapFades(dt);
    tickFades(0.5);
    expect(rig.setLayerVisible).not.toHaveBeenCalled();

    world.setMapPrimaryVisible("inner", false);
    expect(rig.setLayerVisible).toHaveBeenCalledWith(layer, false);
  });
});
