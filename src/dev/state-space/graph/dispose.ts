import * as THREE from "three";

export type GraphScaleMode = "micro" | "macro";

export interface GraphFilters {
  hideDead: boolean;
  showOptimal: boolean;
  showAllEdges: boolean;
  corridorOnly: boolean;
  intuitionOnly: boolean;
  filterSccId: number | null;
}

export interface HoverInfo {
  kind: "node" | "scc";
  id: number;
  x: number;
  y: number;
}

export interface GraphViewOptions {
  container: HTMLElement;
  onSelectNode: (nodeId: number) => void;
  onSelectScc: (sccId: number) => void;
  onHover?: (info: HoverInfo | null) => void;
}

export interface Bounds3D {
  cx: number;
  cy: number;
  cz: number;
  span: number;
}

export function disposeObject3D(obj: THREE.Object3D | null): void {
  if (!obj) return;
  obj.traverse((child) => {
    if (
      child instanceof THREE.Mesh ||
      child instanceof THREE.Points ||
      child instanceof THREE.LineSegments ||
      child instanceof THREE.Line
    ) {
      if (child instanceof THREE.InstancedMesh) child.dispose();
      child.geometry?.dispose();
      const mat = child.material;
      if (Array.isArray(mat)) {
        for (const m of mat) m.dispose();
      } else {
        mat?.dispose();
      }
    }
  });
}
