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

/** 五类边的分组键（优先级：死局 > 最优解 > 走廊 > SCC内/SCC外） */
export type EdgeGroup =
  | "optimal"
  | "corridor"
  | "intraScc"
  | "interScc"
  | "dead";

/**
 * 微观实体圆柱边渲染层，五桶互斥分类（优先级：死局 > 最优解 > 走廊 > SCC内/SCC外）：
 * - intraEdgesObj：SCC 内边
 * - interEdgesObj：SCC 外边
 * - corridorEdgesObj：最优解走廊边（两端均在 corridorMask）
 * - optimalEdgesObj：最优解骨架边（置顶）
 * - deadEdgesObj：任何一端为死局的边（含悬崖）
 * - dynamicEdgesObj：动态路径与选中节点 2 跳邻域边（置顶，独立于五桶）
 * 每桶不透明度由 setOpacities 实时控制，无硬编码特判
 */
export class EdgeLayer {
  readonly group = new THREE.Group();

  private intraEdgesObj: THREE.InstancedMesh | null = null;
  private interEdgesObj: THREE.InstancedMesh | null = null;
  private corridorEdgesObj: THREE.InstancedMesh | null = null;
  private optimalEdgesObj: THREE.InstancedMesh | null = null;
  private deadEdgesObj: THREE.InstancedMesh | null = null;
  private dynamicEdgesObj: THREE.InstancedMesh | null = null;
  private dimK = 0.0075;

  private opacities: Record<EdgeGroup, number> = {
    optimal: 1.0,
    corridor: 1.0,
    intraScc: 0.75,
    interScc: 0.5,
    dead: 0.5,
  };

  /** 面板滑条实时入口：立即作用于已存在的桶，rebuild 时沿用同一组值 */
  setOpacities(next: Partial<Record<EdgeGroup, number>>): void {
    Object.assign(this.opacities, next);
    const buckets: [EdgeGroup, THREE.InstancedMesh | null][] = [
      ["intraScc", this.intraEdgesObj],
      ["interScc", this.interEdgesObj],
      ["corridor", this.corridorEdgesObj],
      ["optimal", this.optimalEdgesObj],
      ["dead", this.deadEdgesObj],
    ];
    for (const [key, obj] of buckets) {
      if (!obj) continue;
      // 死局边同时受"SCC 外"滑条控制：有效不透明度 = 死局 × SCC外
      const eff =
        key === "dead"
          ? this.opacities.dead * this.opacities.interScc
          : this.opacities[key];
      (obj.material as THREE.MeshBasicMaterial).opacity = eff;
    }
  }

  setDimK(k: number): void {
    this.dimK = k;
    for (const obj of [
      this.intraEdgesObj,
      this.interEdgesObj,
      this.corridorEdgesObj,
      this.deadEdgesObj,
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
    corridorMask: Uint8Array,
    filters: GraphFilters,
    span: number,
  ): void {
    this.removeMesh(this.intraEdgesObj);
    this.intraEdgesObj = null;
    this.removeMesh(this.interEdgesObj);
    this.interEdgesObj = null;
    this.removeMesh(this.corridorEdgesObj);
    this.corridorEdgesObj = null;
    this.removeMesh(this.deadEdgesObj);
    this.deadEdgesObj = null;
    this.removeMesh(this.optimalEdgesObj);
    this.optimalEdgesObj = null;

    const N = graph.nodeCount;
    if (N === 0) return;

    let visibleCount = 0;
    for (let i = 0; i < N; i++) {
      if (filterVisible[i] !== 0) visibleCount++;
    }

    const drawGeneral = filters.showAllEdges || visibleCount <= 50000;
    // 全部边模式：不抽样、放宽封顶（用户显式要求全量，性能代价由其承担）；
    // 否则超大队列抽样 + 封顶保底帧率
    const maxGeneral = filters.showAllEdges ? 600000 : 150000;
    const maxCliff = filters.showAllEdges ? 200000 : 30000;
    const sampleStride =
      !filters.showAllEdges && drawGeneral && visibleCount > 60000
        ? Math.max(1, Math.floor((visibleCount * 2) / maxGeneral))
        : 1;

    const baseR = Math.min(0.25, Math.max(0.006, span * 0.00018));

    const intraPos: number[] = [];
    const intraCol: number[] = [];
    const intraRad: number[] = [];
    const interPos: number[] = [];
    const interCol: number[] = [];
    const interRad: number[] = [];
    const corridorPos: number[] = [];
    const corridorCol: number[] = [];
    const corridorRad: number[] = [];
    const deadPos: number[] = [];
    const deadCol: number[] = [];
    const deadRad: number[] = [];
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

        // 1) 死局：任何一端为死局（含悬崖），统一死局桶
        if (!uLive || !vLive) {
          if (cliffCount < maxCliff) {
            // 死-死边无向去重（v>u）；活↔死混合边只从活端推一次，避免两端各画一根
            if (uLive !== vLive ? uLive : v > u) {
              pushEdge(deadPos, deadCol, deadRad, u, v, 0.72, 0.24, 0.28, baseR);
              cliffCount++;
            }
          }
          continue;
        }
        // 2) 最优解骨架边
        if (
          filters.showOptimal &&
          uOpt &&
          vOpt &&
          graph.distToWin[v] === graph.distToWin[u] - 1
        ) {
          pushEdge(optPos, optCol, optRad, u, v, 1.0, 0.9, 0.25, baseR * 2.2);
          continue;
        }
        // 3) 走廊边 4) SCC 内边 5) SCC 外边
        if (drawGeneral && generalCount < maxGeneral) {
          if (sampleStride === 1 || (u + d) % sampleStride === 0) {
            if (v > u) {
              if (corridorMask[u] !== 0 && corridorMask[v] !== 0) {
                pushEdge(
                  corridorPos,
                  corridorCol,
                  corridorRad,
                  u,
                  v,
                  0.55,
                  0.85,
                  0.45,
                  baseR,
                );
              } else {
                const crossScc = !(
                  graph.scc[u] >= 0 &&
                  graph.scc[u] === graph.scc[v]
                );
                const target = crossScc
                  ? [interPos, interCol, interRad]
                  : [intraPos, intraCol, intraRad];
                pushEdge(target[0], target[1], target[2], u, v, 0.32, 0.74, 0.88, baseR);
              }
              generalCount++;
            }
          }
        }
      }
    }

    // SCC 内边
    this.intraEdgesObj = this.buildSolidEdges(
      intraPos,
      intraCol,
      intraRad,
      this.opacities.intraScc,
      0.78,
      true,
      0,
    );
    if (this.intraEdgesObj) this.group.add(this.intraEdgesObj);

    // SCC 外边
    this.interEdgesObj = this.buildSolidEdges(
      interPos,
      interCol,
      interRad,
      this.opacities.interScc,
      0.78,
      true,
      0,
    );
    if (this.interEdgesObj) this.group.add(this.interEdgesObj);

    // 最优解走廊边
    this.corridorEdgesObj = this.buildSolidEdges(
      corridorPos,
      corridorCol,
      corridorRad,
      this.opacities.corridor,
      0.78,
      true,
      0,
    );
    if (this.corridorEdgesObj) this.group.add(this.corridorEdgesObj);

    // 死局边（含悬崖）：有效不透明度 = 死局 × SCC外
    this.deadEdgesObj = this.buildSolidEdges(
      deadPos,
      deadCol,
      deadRad,
      this.opacities.dead * this.opacities.interScc,
      0.78,
      true,
      0,
    );
    if (this.deadEdgesObj) this.group.add(this.deadEdgesObj);

    this.optimalEdgesObj = this.buildSolidEdges(
      optPos,
      optCol,
      optRad,
      this.opacities.optimal,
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
    this.intraEdgesObj = null;
    this.interEdgesObj = null;
    this.corridorEdgesObj = null;
    this.deadEdgesObj = null;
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
