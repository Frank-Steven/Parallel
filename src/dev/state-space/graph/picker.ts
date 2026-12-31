import * as THREE from "three";
import type { PsgGraph } from "../psg-model";
import type { GraphScaleMode, HoverInfo } from "./dispose";
import { computeStarBaseRadius } from "./star-field";

export interface PickContext {
  graph: PsgGraph;
  scaleMode: GraphScaleMode;
  domElement: HTMLElement;
  camera: THREE.PerspectiveCamera;
  macroSpheres: THREE.InstancedMesh | null;
  microPositions: Float32Array;
  microVisible: Uint8Array;
  nodeSizes: Float32Array;
  span: number;
}

const sharedRaycaster = new THREE.Raycaster();
const sharedNdc = new THREE.Vector2();

/**
 * 屏幕坐标拾取：
 * - 宏观模式：InstancedMesh Raycaster
 * - 微观模式：精确世界空间射线-球相交（按前表面深度 tHit 排序，防止穿透前景大球点中后方小球），
 *   对远处极小点云保留 3px 屏幕容差作为兜底。
 */
export function pickGraphTarget(
  ctx: PickContext,
  clientX: number,
  clientY: number,
): HoverInfo | null {
  const rect = ctx.domElement.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;

  ctx.camera.updateMatrixWorld();
  sharedNdc.set((sx / rect.width) * 2 - 1, -(sy / rect.height) * 2 + 1);
  sharedRaycaster.setFromCamera(sharedNdc, ctx.camera);

  if (ctx.scaleMode === "macro") {
    if (!ctx.macroSpheres) return null;
    const hits = sharedRaycaster.intersectObject(ctx.macroSpheres, false);
    if (hits.length > 0 && hits[0].instanceId !== undefined) {
      return { kind: "scc", id: hits[0].instanceId, x: sx, y: sy };
    }
    return null;
  }

  const N = ctx.graph.nodeCount;
  if (N === 0 || ctx.nodeSizes.length < N) return null;
  const pos = ctx.microPositions;
  const vis = ctx.microVisible;
  const sizes = ctx.nodeSizes;

  const rBase = computeStarBaseRadius(ctx.span, N);
  const K = rect.height / (2 * Math.tan((ctx.camera.fov * Math.PI) / 360));
  const minPxPerUnit = 3 / K; // 3px 屏幕容差对应的世界半径 / 距离比
  const near = ctx.camera.near;

  const ox = sharedRaycaster.ray.origin.x;
  const oy = sharedRaycaster.ray.origin.y;
  const oz = sharedRaycaster.ray.origin.z;
  const dx = sharedRaycaster.ray.direction.x;
  const dy = sharedRaycaster.ray.direction.y;
  const dz = sharedRaycaster.ray.direction.z;

  // 优先返回真正击中球面的最近前表面；未直接击中球面时再回退到 3px 容差命中
  let bestExactId = -1;
  let bestExactT = Infinity;
  let bestFuzzyId = -1;
  let bestFuzzyPx2 = Infinity;
  let bestFuzzyT = Infinity;

  for (let i = 0; i < N; i++) {
    if (vis[i] === 0) continue;
    const ocx = pos[i * 3] - ox;
    const ocy = pos[i * 3 + 1] - oy;
    const ocz = pos[i * 3 + 2] - oz;

    // 球心沿射线方向的投影距离
    const t = ocx * dx + ocy * dy + ocz * dz;
    if (t <= near) continue;

    const oc2 = ocx * ocx + ocy * ocy + ocz * ocz;
    const perp2 = oc2 - t * t;

    const r = rBase * sizes[i];
    const r2 = r * r;
    if (perp2 <= r2) {
      const halfChord = Math.sqrt(Math.max(0, r2 - perp2));
      const tHit = t - halfChord;
      if (tHit >= near && tHit < bestExactT) {
        bestExactT = tHit;
        bestExactId = i;
      }
      continue;
    }

    // 未直接点中球面且尚无精确命中时，检查远处小星的 3px 容差圈
    if (bestExactId < 0) {
      const fuzzyR = t * minPxPerUnit;
      if (perp2 <= fuzzyR * fuzzyR) {
        const px2 = (perp2 * K * K) / (t * t);
        if (px2 < bestFuzzyPx2 - 0.5 || (Math.abs(px2 - bestFuzzyPx2) <= 0.5 && t < bestFuzzyT)) {
          bestFuzzyPx2 = px2;
          bestFuzzyT = t;
          bestFuzzyId = i;
        }
      }
    }
  }

  const hitId = bestExactId >= 0 ? bestExactId : bestFuzzyId;
  return hitId >= 0 ? { kind: "node", id: hitId, x: sx, y: sy } : null;
}
