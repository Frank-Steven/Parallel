import * as THREE from "three";
import {
  SCC_FLAG_HAS_WIN,
  SCC_FLAG_MANDATORY,
  SCC_FLAG_ON_OPTIMAL,
  type PsgGraph,
} from "../psg-model";
import { disposeObject3D } from "./dispose";

export const MACRO_SPREAD = 1.15;

function sccColor(
  sccId: number,
  hasWin: boolean,
  mandatory: boolean,
  onOptimal: boolean,
): THREE.Color {
  if (hasWin) return new THREE.Color(0xffe45e);
  if (mandatory) return new THREE.Color(0xff9e2c);
  if (onOptimal) return new THREE.Color(0x3ad6be);
  const hue = (sccId * 0.618033988749895) % 1;
  return new THREE.Color().setHSL(hue, 0.68, 0.56);
}

export function computeSccRadius(sccSize: number): number {
  return Math.min(0.92, 0.36 + 0.08 * Math.log2(sccSize + 1));
}

/** 宏观 SCC 球棍模型渲染层 */
export class MacroLayer {
  readonly group = new THREE.Group();
  private spheres: THREE.InstancedMesh | null = null;

  get instancedSpheres(): THREE.InstancedMesh | null {
    return this.spheres;
  }

  rebuild(graph: PsgGraph): void {
    this.clear();
    const S = graph.sccCount;
    if (S === 0) return;

    const sphereGeom = new THREE.SphereGeometry(1, 28, 22);
    const sphereMat = new THREE.MeshPhongMaterial({
      shininess: 120,
      specular: new THREE.Color(0xffffff),
    });
    const inst = new THREE.InstancedMesh(sphereGeom, sphereMat, S);
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();

    for (let c = 0; c < S; c++) {
      const rad = computeSccRadius(graph.sccSize[c]);
      pos.set(
        graph.sccPos[c * 3] * MACRO_SPREAD,
        graph.sccPos[c * 3 + 1] * MACRO_SPREAD,
        graph.sccPos[c * 3 + 2] * MACRO_SPREAD,
      );
      scale.set(rad, rad, rad);
      mat4.compose(pos, quat, scale);
      inst.setMatrixAt(c, mat4);
      const fl = graph.sccFlags[c];
      inst.setColorAt(
        c,
        sccColor(
          c,
          (fl & SCC_FLAG_HAS_WIN) !== 0,
          (fl & SCC_FLAG_MANDATORY) !== 0,
          (fl & SCC_FLAG_ON_OPTIMAL) !== 0,
        ),
      );
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    this.spheres = inst;
    this.group.add(inst);

    if (graph.macroEdgeCount > 0) {
      const E = graph.macroEdgeCount;
      // 微锥形实心键棍（源端稍粗 0.16 → 下游端 0.09），自然指示单向流向
      const stickGeom = new THREE.CylinderGeometry(0.09, 0.16, 1, 14, 1);
      const stickMat = new THREE.MeshPhongMaterial({
        color: 0xcbd8ec,
        shininess: 90,
        specular: new THREE.Color(0xeef5ff),
      });
      const sticks = new THREE.InstancedMesh(stickGeom, stickMat, E);

      const pA = new THREE.Vector3();
      const pB = new THREE.Vector3();
      const dir = new THREE.Vector3();
      const mid = new THREE.Vector3();
      const up = new THREE.Vector3(0, 1, 0);
      const q = new THREE.Quaternion();
      const s = new THREE.Vector3();

      for (let i = 0; i < E; i++) {
        const u = graph.macroEdges[i * 3 + 0];
        const v = graph.macroEdges[i * 3 + 1];
        pA.set(
          graph.sccPos[u * 3 + 0] * MACRO_SPREAD,
          graph.sccPos[u * 3 + 1] * MACRO_SPREAD,
          graph.sccPos[u * 3 + 2] * MACRO_SPREAD,
        );
        pB.set(
          graph.sccPos[v * 3 + 0] * MACRO_SPREAD,
          graph.sccPos[v * 3 + 1] * MACRO_SPREAD,
          graph.sccPos[v * 3 + 2] * MACRO_SPREAD,
        );
        dir.subVectors(pB, pA);
        const totalLen = dir.length();
        if (totalLen < 0.01) {
          mat4.makeScale(0, 0, 0);
          sticks.setMatrixAt(i, mat4);
          continue;
        }
        dir.divideScalar(totalLen);
        q.setFromUnitVectors(up, dir);
        mid.addVectors(pA, pB).multiplyScalar(0.5);
        s.set(1, totalLen, 1);
        mat4.compose(mid, q, s);
        sticks.setMatrixAt(i, mat4);
      }
      sticks.instanceMatrix.needsUpdate = true;
      this.group.add(sticks);
    }
  }

  clear(): void {
    disposeObject3D(this.group);
    this.group.clear();
    this.spheres = null;
  }
}
