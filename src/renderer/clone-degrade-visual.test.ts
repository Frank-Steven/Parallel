import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Direction, IDENTITY_ORIENTATION } from "../core/direction";
import { isActiveClone } from "../core/queries";
import { parseLevel } from "../core/level";
import { GameState } from "../core/state";
import { BOX_COLOR } from "./theme";
import { WorldRenderer } from "./world";

function makeWorldForClone(): WorldRenderer {
  const scene = new THREE.Scene();
  const w = Object.create(WorldRenderer.prototype) as WorldRenderer;
  Object.assign(w, {
    scene,
    entities: new Map(),
    paraboxRigs: new Map(),
    cloneSpecs: new Map([["c", { target: "t" }]]),
    degradedClones: new Set<string>(),
    orientations: new Map(),
    entityMap: new Map([["c", "m"]]),
    transferAnims: new Map(),
    setEntityLayer: (id: string, mapId: string) => {
      (w as unknown as { entityMap: Map<string, string> }).entityMap.set(id, mapId);
    },
    setOrientation: () => {},
    invalidateRecordings: () => {},
  });
  return w;
}

type Internals = {
  entities: Map<string, { object: THREE.Object3D; kind: string; pos: { x: number; y: number }; target?: { x: number; y: number } }>;
  paraboxRigs: Map<string, unknown>;
  syncCloneContainer: (state: GameState, id: string, mapId: string, orientation: typeof IDENTITY_ORIENTATION) => void;
};

describe("克隆退化与撤销恢复的视觉切换", () => {
  const level = parseLevel({
    maps: [
      { id: "m", tiles: ["WWWWWWWWW", "W.......W", "W.......W", "W.......W", "WWWWWWWWW"] },
      { id: "t", tiles: ["WWW", "W.W", "WWW"] },
    ],
    objects: [
      { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
      { type: "box", id: "holder", map: "m", position: { x: 2, y: 2 } },
      { type: "door", id: "d", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
      { type: "parabox", id: "p", map: "m", position: { x: 5, y: 1 }, target: "t" },
      { type: "clone", id: "c", of: "p", map: "m", position: { x: 3, y: 2 } },
    ],
    conditions: [],
  });

  it("父箱存在时保持克隆观测窗组；父箱被切后原地换成灰蓝普通箱 Mesh，撤销恢复克隆组", () => {
    const level2 = parseLevel({
      maps: level.maps.map((m) => ({ id: m.id, tiles: [...m.tiles] })),
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 1 }, target: "t" },
        { type: "clone", id: "c", of: "p", map: "m", position: { x: 3, y: 2 } },
      ],
      conditions: [],
    });
    const initState = GameState.fromLevel(level2);
    const cutState = initState.applyMovement(Direction.East).states.at(-1) ?? initState;
    expect(cutState.entities.has("p")).toBe(false);
    expect(isActiveClone(cutState, cutState.entities.get("c")!)).toBe(false);

    const w = makeWorldForClone();
    const group = new THREE.Group();
    group.position.set(3, 0, 2);
    w.scene.add(group);
    const internals = w as unknown as Internals;
    internals.entities.set("c", {
      object: group,
      kind: "clone",
      pos: { x: 3, y: 2 },
      target: { x: 3.5, y: 2.2 },
    });
    internals.paraboxRigs.set("c", {
      rig: { facing: new THREE.Group(), windowMat: new THREE.MeshBasicMaterial(), windowMesh: new THREE.Mesh() },
      target: "t",
    });

    // 父箱仍在：不换壳
    internals.syncCloneContainer(initState, "c", "m", IDENTITY_ORIENTATION);
    expect(internals.entities.get("c")!.object).toBe(group);

    // 父箱被切：换成普通箱 Mesh，保留渲染位置与补间目标
    internals.syncCloneContainer(cutState, "c", "m", IDENTITY_ORIENTATION);
    const entry = internals.entities.get("c")!;
    expect((entry.object as THREE.Mesh).isMesh).toBe(true);
    expect(((entry.object as THREE.Mesh).material as THREE.MeshBasicMaterial).color.getHex()).toBe(BOX_COLOR);
    expect(w.scene.children).not.toContain(group);
    expect(internals.paraboxRigs.has("c")).toBe(false);
    expect(entry.pos).toEqual({ x: 3, y: 2 });
    expect(entry.target).toEqual({ x: 3.5, y: 2.2 });

    // 幂等：再次以退化状态同步不重复重建对象
    internals.syncCloneContainer(cutState, "c", "m", IDENTITY_ORIENTATION);
    expect(internals.entities.get("c")!.object).toBe(entry.object);

    // 父箱恢复（撤销）：重新长出克隆观测窗组
    internals.syncCloneContainer(initState, "c", "m", IDENTITY_ORIENTATION);
    const restored = internals.entities.get("c")!.object;
    expect(restored).toBeInstanceOf(THREE.Group);
    expect(internals.paraboxRigs.has("c")).toBe(true);
    expect(internals.entities.get("c")!.target).toEqual({ x: 3.5, y: 2.2 });
  });
});
