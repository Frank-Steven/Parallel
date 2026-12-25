import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { WorldRenderer } from "./world";

function makeBareWorld(): WorldRenderer {
  const w = Object.create(WorldRenderer.prototype) as WorldRenderer;
  Object.assign(w, {
    scene: new THREE.Scene(),
    entities: new Map(),
    playerRigs: new Map(),
    playerColors: new Map(),
    facingGroups: new Map(),
    orientations: new Map(),
    entityMap: new Map(),
    paraboxRigs: new Map(),
    mapViews: new Map(),
    defaultMapId: "m",
    recordForceFrames: 0,
    setEntityLayer: () => {},
  });
  return w;
}

describe("跨关卡同 id 不同实体类型的重建", () => {
  it("上一关 parabox q 到下一关普通箱 q：旧悖论箱被移除并重建为 Mesh 箱子（8-2→8-3 连跳回归）", () => {
    const w = makeBareWorld();
    w.setParaboxes([
      { id: "q", position: { x: 2, y: 5 }, target: "u", mapId: "m", clone: false },
    ]);
    const oldObj = (w as unknown as { entities: Map<string, { object: THREE.Object3D }> }).entities.get("q")!.object;
    expect(oldObj.type).not.toBe("Mesh");

    // 修复前：removeBoxesExcept 保留 id 'q'，ensureBox 跳过，读 material.color 抛 TypeError
    expect(() =>
      w.setBoxes([{ id: "q", position: { x: 3, y: 2 }, color: 0x123456, mapId: "m" }]),
    ).not.toThrow();

    const entry = (w as unknown as { entities: Map<string, { object: THREE.Mesh; kind: string }> }).entities.get("q")!;
    expect(entry.kind).toBe("box");
    expect(entry.object.isMesh).toBe(true);
    expect(oldObj.parent).toBeNull();
    expect((w as unknown as { paraboxRigs: Map<string, unknown> }).paraboxRigs.has("q")).toBe(false);
    expect(((entry.object.material as THREE.MeshBasicMaterial).color.getHex())).toBe(0x123456);
  });

  it("普通箱/钥匙/悖论箱/克隆互相同 id 替换均落到正确 kind，parabox 同 id 换目标图也会更新", () => {
    const w = makeBareWorld();
    w.setBoxes([{ id: "k", position: { x: 1, y: 1 }, mapId: "m" }]);
    w.setKeys([{ id: "k", position: { x: 2, y: 1 }, shape: "circle", color: 0xffffff, mapId: "m" }]);
    expect((w as unknown as { entities: Map<string, { kind: string }> }).entities.get("k")!.kind).toBe("key");

    w.setParaboxes([{ id: "k", position: { x: 3, y: 1 }, target: "u", mapId: "m" }]);
    expect((w as unknown as { entities: Map<string, { kind: string }> }).entities.get("k")!.kind).toBe("parabox");
    expect((w as unknown as { paraboxRigs: Map<string, { target: string }> }).paraboxRigs.get("k")!.target).toBe("u");

    // 同 id 同类型但目标图改变：更新 target 不沿用旧目标
    w.setParaboxes([{ id: "k", position: { x: 3, y: 1 }, target: "inner", mapId: "m" }]);
    expect((w as unknown as { paraboxRigs: Map<string, { target: string }> }).paraboxRigs.get("k")!.target).toBe("inner");

    // clone 与普通 parabox 互转
    w.setParaboxes([{ id: "k", position: { x: 3, y: 1 }, target: "inner", mapId: "m", clone: true }]);
    expect((w as unknown as { entities: Map<string, { kind: string }> }).entities.get("k")!.kind).toBe("clone");
  });
});
