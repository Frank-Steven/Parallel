import * as THREE from "three";
import {
  EDGE_DEAD_LOOP,
  NODE_FLAG_OPTIMAL,
  type PsgGraph,
} from "../psg-model";
import { disposeObject3D, type GraphFilters } from "./dispose";

interface DimUniformHolder {
  uDimK?: { value: number };
}

/**
 * 微观实体圆柱边渲染层：
 * - 静态普通边 / 悬崖边（depthTest: true）
 * - 最优解骨架边（depthTest: false，置顶）
 * - 动态路径与选中节点 2 跳邻域边（depthTest: false，置顶）
 */
export class EdgeLayer {
  readonly group = new THREE.Group();

  private staticEdgesObj: THREE.InstancedMesh | null = null;
  private optimalEdgesObj: THREE.InstancedMesh | null = null;
  private dynamicEdgesObj: THREE.InstancedMesh | null = null;
  private dimK = 0.0075;

  setDimK(k: number): void {
    this.dimK = k;
    for (const obj of [
      this.staticEdgesObj,
      this.optimalEdgesObj,
      this.dynamicEdgesObj,
    ]) {
      if (!obj) continue;
      const mat = obj.material as THREE.Material;
      const holder = mat.userData as DimUniformHolder;
      if (holder.uDimK) {
        holder.uDimK.value = k;
      }
    }
  }

  rebuildStatic(
    graph: PsgGraph,
    positions: Float32Array,
    filterVisible: Uint8Array,
    filters: GraphFilters,
    span: number,
  ): void {
    this.removeMesh(this.staticEdgesObj);
    this.staticEdgesObj = null;
    this.removeMesh(this.optimalEdgesObj);
    this.optimalEdgesObj = null;

    const N = graph.nodeCount;
    if (N === 0) return;

    let visibleCount = 0;
    for (let i = 0; i < N; i++) {
      if (filterVisible[i] !== 0) visibleCount++;
    }

    const drawGeneral = filters.showAllEdges || visibleCount <= 50000;
    const maxGeneral = 150000;
    const maxCliff = 30000;
    const sampleStride =
      drawGeneral && visibleCount > 60000
        ? Math.max(1, Math.floor((visibleCount * 2) / maxGeneral))
        : 1;

    const baseR = Math.min(0.25, Math.max(0.006, span * 0.00018));

    const segPos: number[] = [];
    const segCol: number[] = [];
    const segRad: number[] = [];
    const optPos: number[] = [];
    const optCol: number[] = [];
    const optRad: number[] = [];
    let generalCount = 0;
    let cliffCount = 0;

    const pushEdge = (
      arrP: number[],
      arrC: number[],
      arrR: number[],
      u: number,
      v: number,
      r: number,
      gr: number,
      b: number,
      rad: number,
    ) => {
      arrP.push(
        positions[u * 3],
        positions[u * 3 + 1],
        positions[u * 3 + 2],
        positions[v * 3],
        positions[v * 3 + 1],
        positions[v * 3 + 2],
      );
      arrC.push(r, gr, b);
      arrR.push(rad);
    };

    for (let u = 0; u < N; u++) {
      if (filterVisible[u] === 0) continue;
      const uLive = graph.distToWin[u] >= 0;
      const uOpt = (graph.flags[u] & NODE_FLAG_OPTIMAL) !== 0;

      for (let d = 0; d < 4; d++) {
        const v = graph.out[u * 4 + d];
        if (v < 0 || v >= N || filterVisible[v] === 0) continue;

        const vLive = graph.distToWin[v] >= 0;
        const vOpt = (graph.flags[v] & NODE_FLAG_OPTIMAL) !== 0;

        if (
          filters.showOptimal &&
          uOpt &&
          vOpt &&
          graph.distToWin[v] === graph.distToWin[u] - 1
        ) {
          pushEdge(optPos, optCol, optRad, u, v, 1.0, 0.9, 0.25, baseR * 2.2);
          continue;
        }
        if (uLive && !vLive) {
          if (cliffCount < maxCliff) {
            pushEdge(
              segPos,
              segCol,
              segRad,
              u,
              v,
              1.0,
              0.34,
              0.24,
              baseR * 1.3,
            );
            cliffCount++;
          }
          continue;
        }
        if (drawGeneral && generalCount < maxGeneral) {
          if (sampleStride === 1 || (u + d) % sampleStride === 0) {
            if (uLive && vLive) {
              if (v > u) {
                pushEdge(segPos, segCol, segRad, u, v, 0.32, 0.74, 0.88, baseR);
                generalCount++;
              }
            } else if (!uLive && !vLive) {
              if (v > u) {
                pushEdge(segPos, segCol, segRad, u, v, 0.72, 0.24, 0.28, baseR);
                generalCount++;
              }
            }
          }
        }
      }
    }

    this.staticEdgesObj = this.buildSolidEdges(
      segPos,
      segCol,
      segRad,
      0.52,
      0.78,
      true,
      0,
    );
    if (this.staticEdgesObj) this.group.add(this.staticEdgesObj);

    this.optimalEdgesObj = this.buildSolidEdges(
      optPos,
      optCol,
      optRad,
      0.92,
      1.0,
      true,
      10,
    );
    if (this.optimalEdgesObj) this.group.add(this.optimalEdgesObj);
  }

  rebuildDynamic(
    graph: PsgGraph,
    positions: Float32Array,
    filterVisible: Uint8Array,
    pathNodes: readonly number[],
    selectedNodeId: number | null,
    span: number,
  ): void {
    this.removeMesh(this.dynamicEdgesObj);
    this.dynamicEdgesObj = null;

    if (graph.nodeCount === 0) return;

    const baseR = Math.min(0.25, Math.max(0.006, span * 0.00018));
    const segPos: number[] = [];
    const segCol: number[] = [];
    const segRad: number[] = [];

    const pushEdge = (
      u: number,
      v: number,
      r: number,
      gr: number,
      b: number,
      rad: number,
    ) => {
      segPos.push(
        positions[u * 3],
        positions[u * 3 + 1],
        positions[u * 3 + 2],
        positions[v * 3],
        positions[v * 3 + 1],
        positions[v * 3 + 2],
      );
      segCol.push(r, gr, b);
      segRad.push(rad);
    };

    // 起点 -> 选中点路径（亮青色，加粗）
    for (let i = 0; i + 1 < pathNodes.length; i++) {
      const u = pathNodes[i];
      const v = pathNodes[i + 1];
      if (u >= 0 && v >= 0 && u < graph.nodeCount && v < graph.nodeCount) {
        pushEdge(u, v, 0.24, 0.94, 0.96, baseR * 2.0);
      }
    }

    // 选中节点 2 跳局部邻域边
    if (
      selectedNodeId !== null &&
      selectedNodeId >= 0 &&
      selectedNodeId < graph.nodeCount
    ) {
      const frontier = [selectedNodeId];
      const seen = new Set<number>(frontier);
      for (let hop = 0; hop < 2; hop++) {
        const next: number[] = [];
        for (const u of frontier) {
          for (let d = 0; d < 4; d++) {
            const v = graph.out[u * 4 + d];
            if (v >= 0 && v < graph.nodeCount && filterVisible[v] !== 0) {
              const isCliff = graph.distToWin[u] >= 0 && graph.distToWin[v] < 0;
              pushEdge(
                u,
                v,
                isCliff ? 0.98 : 0.45,
                isCliff ? 0.35 : 0.78,
                isCliff ? 0.24 : 0.85,
                isCliff ? baseR * 1.2 : baseR * 1.1,
              );
              if (!seen.has(v) && seen.size < 400) {
                seen.add(v);
                next.push(v);
              }
            } else if (v === EDGE_DEAD_LOOP) {
              // 仅作记录，无线段
            }
          }
        }
        frontier.length = 0;
        frontier.push(...next);
      }
    }

    this.dynamicEdgesObj = this.buildSolidEdges(
      segPos,
      segCol,
      segRad,
      0.85,
      0.9,
      true,
      15,
    );
    if (this.dynamicEdgesObj) this.group.add(this.dynamicEdgesObj);
  }

  clear(): void {
    disposeObject3D(this.group);
    this.group.clear();
    this.staticEdgesObj = null;
    this.optimalEdgesObj = null;
    this.dynamicEdgesObj = null;
  }

  private removeMesh(mesh: THREE.InstancedMesh | null): void {
    if (!mesh) return;
    this.group.remove(mesh);
    disposeObject3D(mesh);
  }

  /** 实体边材质：onBeforeCompile 注入按相机距离指数变暗，brightness 控制相对恒星的亮度比 */
  private makeEdgeMaterial(
    opacity: number,
    brightness: number,
  ): THREE.MeshBasicMaterial {
    const uDimK = { value: this.dimK };
    const uBrightness = { value: brightness };
    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uDimK = uDimK;
      shader.uniforms.uBrightness = uBrightness;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec3 vDimWorldPos;",
        )
        .replace(
          "#include <project_vertex>",
          `#include <project_vertex>
        vec4 dwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          dwp = instanceMatrix * dwp;
        #endif
        vDimWorldPos = (modelMatrix * dwp).xyz;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec3 vDimWorldPos;\nuniform float uDimK;\nuniform float uBrightness;",
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
        float dimDist = distance(vDimWorldPos, cameraPosition);
        diffuseColor.rgb *= exp(-dimDist * uDimK) * uBrightness;`,
        );
    };
    (mat.userData as DimUniformHolder).uDimK = uDimK;
    return mat;
  }

  /** 把线段数组（每边 6 个位置数 + 3 个颜色数 + 1 个半径）转成实例化圆柱键棍 */
  private buildSolidEdges(
    segPos: number[],
    segCol: number[],
    segRad: number[],
    opacity: number,
    brightness: number,
    depthTest: boolean,
    renderOrder: number,
  ): THREE.InstancedMesh | null {
    const n = segRad.length;
    if (n === 0) return null;
    const geom = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
    const mat = this.makeEdgeMaterial(opacity, brightness);
    mat.depthTest = depthTest;
    const inst = new THREE.InstancedMesh(geom, mat, n);

    const m = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const s = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const q = new THREE.Quaternion();
    const c = new THREE.Color();

    for (let i = 0; i < n; i++) {
      a.set(segPos[i * 6], segPos[i * 6 + 1], segPos[i * 6 + 2]);
      b.set(segPos[i * 6 + 3], segPos[i * 6 + 4], segPos[i * 6 + 5]);
      dir.subVectors(b, a);
      const len = dir.length();
      if (len < 1e-5) {
        m.makeScale(0, 0, 0);
        inst.setMatrixAt(i, m);
        inst.setColorAt(i, c.setRGB(0, 0, 0));
        continue;
      }
      dir.divideScalar(len);
      q.setFromUnitVectors(up, dir);
      mid.addVectors(a, b).multiplyScalar(0.5);
      const r = segRad[i];
      s.set(r, len, r);
      m.compose(mid, q, s);
      inst.setMatrixAt(i, m);
      inst.setColorAt(
        i,
        c.setRGB(segCol[i * 3], segCol[i * 3 + 1], segCol[i * 3 + 2]),
      );
    }

    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.frustumCulled = false;
    inst.renderOrder = renderOrder;
    return inst;
  }
}
