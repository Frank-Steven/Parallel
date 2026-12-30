import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { LAYER, tintedFloor, tintedWall } from "../renderer/theme";

/**
 * 支持星野虚空（' ' 空格不画任何面）的 tiles 合并地形组：
 * - '.' 地板格合并为一块地板几何（颜色与 makeTerrain 完全一致）；
 * - '#'/'W' 墙格合并为一块墙几何；
 * - 支持在同一 Group 引用上原地刷新网格（不调用 world.setTerrains、不换地图视框，因此可在非黑场状态下安全更新桥板铺设进度）。
 */

const FLOOR_TEMPLATE = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const WALL_TEMPLATE = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

function disposeChildren(group: THREE.Group): void {
  for (const child of [...group.children]) {
    group.remove(child);
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat?.dispose();
  }
}

function fillGroup(group: THREE.Group, tiles: readonly string[]): void {
  disposeChildren(group);
  const floorGeos: THREE.BufferGeometry[] = [];
  const wallGeos: THREE.BufferGeometry[] = [];
  tiles.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === ".") {
        const g = FLOOR_TEMPLATE.clone().translate(x, LAYER.floor, y);
        floorGeos.push(g);
      } else if (ch === "#" || ch === "W") {
        const g = WALL_TEMPLATE.clone().translate(x, LAYER.wall, y);
        wallGeos.push(g);
      }
      // ' ' 虚空格不生成任何几何
    }
  });

  if (floorGeos.length > 0) {
    const merged = mergeGeometries(floorGeos);
    for (const g of floorGeos) g.dispose();
    if (merged) {
      group.add(new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ color: tintedFloor(), side: THREE.DoubleSide })));
    }
  }
  if (wallGeos.length > 0) {
    const merged = mergeGeometries(wallGeos);
    for (const g of wallGeos) g.dispose();
    if (merged) {
      group.add(new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ color: tintedWall(), side: THREE.DoubleSide })));
    }
  }
}

export interface TileTerrainHandle {
  group: THREE.Group;
  sync(tiles: readonly string[], force?: boolean): void;
}

export function createTileTerrainHandle(initialTiles: readonly string[]): TileTerrainHandle {
  const group = new THREE.Group();
  group.name = "ex-big-tile-terrain";
  let lastKey = "";
  const handle: TileTerrainHandle = {
    group,
    sync(tiles, force = false) {
      const key = tiles.join("\n");
      if (!force && key === lastKey) return;
      lastKey = key;
      fillGroup(group, tiles);
    },
  };
  handle.sync(initialTiles, true);
  return handle;
}
