import * as THREE from "three";
import {
  EDGE_DEAD_LOOP,
  NODE_FLAG_CHOKE,
  NODE_FLAG_INTUITION,
  NODE_FLAG_OPTIMAL,
  NODE_FLAG_WIN,
  NODE_FLAG_WIN_LOOP_OUT,
  SCC_FLAG_HAS_WIN,
  SCC_FLAG_MANDATORY,
  SCC_FLAG_ON_OPTIMAL,
  computeLayeredPositions,
  computeNodeColors,
  type ColorScheme,
  type LayoutMode,
  type PsgGraph,
} from "./psg-model";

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

const VERTEX_SHADER = /* glsl */ `
  attribute float aVisible;
  attribute float aSize;
  varying vec3 vColor;
  varying float vVisible;
  varying float vDepthFade;
  uniform float uPixelRatio;
  uniform float uBaseSize;

  void main() {
    vColor = color;
    vVisible = aVisible;
    if (aVisible < 0.5) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      vDepthFade = 0.0;
      return;
    }
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(1.0, -mvPos.z);
    vDepthFade = clamp(1.18 - dist * 0.0022, 0.62, 1.0);
    gl_PointSize = clamp((uBaseSize * aSize * uPixelRatio) / dist, 3.8, 24.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vVisible;
  varying float vDepthFade;

  void main() {
    if (vVisible < 0.5) discard;
    vec2 p = (gl_PointCoord - vec2(0.5)) * 2.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;

    // 高亮自发光核心 + 轻微球面高光，在深蓝底色上保持高对比与立体感
    float z = sqrt(1.0 - r2);
    vec3 n = vec3(p.x, -p.y, z);
    vec3 lightDir = normalize(vec3(0.35, 0.55, 0.9));
    float diff = max(dot(n, lightDir), 0.0);
    float spec = pow(max(dot(n, normalize(lightDir + vec3(0.0, 0.0, 1.0))), 0.0), 20.0) * 0.42;

    vec3 lit = vColor * (0.76 + 0.34 * diff) + vec3(spec);
    lit *= vDepthFade;
    float edgeAA = smoothstep(1.0, 0.82, r2);
    gl_FragColor = vec4(lit, edgeAA);
  }
`;

function disposeObject3D(obj: THREE.Object3D | null): void {
  if (!obj) return;
  obj.traverse((child) => {
    if (
      child instanceof THREE.Mesh ||
      child instanceof THREE.Points ||
      child instanceof THREE.LineSegments ||
      child instanceof THREE.Line
    ) {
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

export class StateSpaceGraphView {
  private readonly container: HTMLElement;
  private readonly opts: GraphViewOptions;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly microGroup = new THREE.Group();
  private readonly macroGroup = new THREE.Group();
  private readonly markerGroup = new THREE.Group();

  private graph: PsgGraph | null = null;
  private scaleMode: GraphScaleMode = "micro";
  private layoutMode: LayoutMode = "force";
  private colorScheme: ColorScheme = "distToWin";
  private filters: GraphFilters = {
    hideDead: false,
    showOptimal: true,
    showAllEdges: false,
    corridorOnly: false,
    intuitionOnly: false,
    filterSccId: null,
  };

  private activeMicroPos: Float32Array = new Float32Array(0);
  private microVisible: Float32Array = new Float32Array(0);
  private corridorMask: Uint8Array = new Uint8Array(0);
  private layeredCache = new Map<"startLayers" | "winFunnel", Float32Array>();
  private allowedSccSet: Set<number> | null = null;

  private microPoints: THREE.Points | null = null;
  private microPointsMat: THREE.ShaderMaterial | null = null;
  private staticEdgesObj: THREE.LineSegments | null = null;
  private optimalEdgesObj: THREE.LineSegments | null = null;
  private dynamicEdgesObj: THREE.LineSegments | null = null;
  private macroSpheres: THREE.InstancedMesh | null = null;

  private selectedNodeId: number | null = null;
  private pathNodes: readonly number[] = [];
  private cursorNodeId: number | null = null;
  private playerNodeId: number | null = null;

  // 飞行相机状态：target/desiredTarget 即相机位置（lerp 仅服务于聚焦/适配的平滑过渡），
  // 朝向由 yaw/pitch 决定；flySpeed 为飞行速度（世界单位/秒），由 fitCameraToBounds 更新
  private target = new THREE.Vector3(0, 0, 0);
  private desiredTarget = new THREE.Vector3(0, 0, 0);
  private yaw = Math.PI * 0.25;
  private pitch = Math.asin(-Math.cos(Math.PI * 0.42)); // 与原初始视角等效
  private flySpeed = 36;

  private dragging: "none" | "look" = "none";
  private dragMoved = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private lastHoverAt = 0;

  private readonly keys = new Set<string>();
  private lastFrameAt = performance.now();

  private rafId = 0;
  private disposed = false;
  private readonly resizeObserver: ResizeObserver;
  private readonly raycaster = new THREE.Raycaster();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, "YXZ");

  constructor(options: GraphViewOptions) {
    this.opts = options;
    this.container = options.container;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x070d24, 1);
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 4000);
    // 初始机位：原轨道相机等价位置（半径 36、phi/theta 同原 spherical）
    this.target.setFromSphericalCoords(36, Math.PI * 0.42, Math.PI * 0.25);
    this.desiredTarget.copy(this.target);

    const hemi = new THREE.HemisphereLight(0xf0f6ff, 0x1b2640, 0.85);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.25);
    keyLight.position.set(22, 34, 28);
    const rimLight = new THREE.DirectionalLight(0x7cc8ff, 0.55);
    rimLight.position.set(-24, -14, -22);
    this.scene.add(hemi, keyLight, rimLight);
    this.scene.add(this.microGroup, this.macroGroup, this.markerGroup);

    this.bindPointerEvents();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.resize();
    this.tick();
  }

  setGraph(graph: PsgGraph): void {
    this.graph = graph;
    this.layeredCache.clear();
    this.allowedSccSet = null;
    this.selectedNodeId = 0;
    this.pathNodes = [0];
    this.cursorNodeId = 0;
    this.playerNodeId = null;

    this.rebuildMicroGeometry();
    this.computeCorridorMask();
    this.rebuildMacroGeometry();
    this.syncVisibility();
    this.rebuildStaticEdges();
    this.rebuildDynamicEdges();
    this.rebuildMarkers();
    this.fitCameraToBounds();
  }

  setScaleMode(mode: GraphScaleMode): void {
    if (this.scaleMode === mode) return;
    this.scaleMode = mode;
    this.microGroup.visible = mode === "micro";
    this.macroGroup.visible = mode === "macro";
    this.rebuildMarkers();
    this.fitCameraToBounds();
  }

  setLayoutMode(mode: LayoutMode): void {
    if (this.layoutMode === mode) return;
    this.layoutMode = mode;
    if (!this.graph) return;
    this.applyMicroPositions();
    this.rebuildStaticEdges();
    this.rebuildDynamicEdges();
    this.rebuildMarkers();
    this.fitCameraToBounds();
  }

  setColorScheme(scheme: ColorScheme): void {
    if (this.colorScheme === scheme) return;
    this.colorScheme = scheme;
    if (!this.graph || !this.microPoints) return;
    const colors = computeNodeColors(this.graph, scheme);
    this.microPoints.geometry.setAttribute(
      "color",
      new THREE.BufferAttribute(colors, 3),
    );
  }

  setFilters(filters: GraphFilters): void {
    const prevScc = this.filters.filterSccId;
    const prevAll = this.filters.showAllEdges;
    const prevOpt = this.filters.showOptimal;
    const prevDead = this.filters.hideDead;
    const prevCorridor = this.filters.corridorOnly;
    const prevIntuition = this.filters.intuitionOnly;
    this.filters = { ...filters };

    if (prevScc !== filters.filterSccId) {
      this.allowedSccSet = this.computeAllowedSccSet(filters.filterSccId);
    }
    if (!this.graph) return;
    this.syncVisibility();
    if (
      prevScc !== filters.filterSccId ||
      prevAll !== filters.showAllEdges ||
      prevOpt !== filters.showOptimal ||
      prevDead !== filters.hideDead ||
      prevCorridor !== filters.corridorOnly ||
      prevIntuition !== filters.intuitionOnly
    ) {
      this.rebuildStaticEdges();
      this.rebuildDynamicEdges();
      this.rebuildMarkers();
      if (
        prevCorridor !== filters.corridorOnly ||
        prevIntuition !== filters.intuitionOnly
      ) {
        this.fitCameraToBounds();
      }
    }
  }

  setSelection(
    nodeId: number | null,
    pathNodes: readonly number[],
    cursorNodeId: number | null,
    playerNodeId: number | null,
  ): void {
    this.selectedNodeId = nodeId;
    this.pathNodes = pathNodes;
    this.cursorNodeId = cursorNodeId;
    this.playerNodeId = playerNodeId;
    this.rebuildDynamicEdges();
    this.rebuildMarkers();
  }

  focusNode(nodeId: number): void {
    if (!this.graph || nodeId < 0 || nodeId >= this.graph.nodeCount) return;
    const p = this.activeMicroPos;
    this.desiredTarget.set(p[nodeId * 3], p[nodeId * 3 + 1], p[nodeId * 3 + 2]);
  }

  focusScc(sccId: number): void {
    if (!this.graph || sccId < 0 || sccId >= this.graph.sccCount) return;
    const p = this.graph.sccPos;
    const spread = 1.15;
    this.desiredTarget.set(
      p[sccId * 3] * spread,
      p[sccId * 3 + 1] * spread,
      p[sccId * 3 + 2] * spread,
    );
  }

  resize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.microPointsMat) {
      this.microPointsMat.uniforms.uPixelRatio.value = Math.min(
        window.devicePixelRatio || 1,
        2,
      );
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.unbindPointerEvents();
    disposeObject3D(this.microGroup);
    disposeObject3D(this.macroGroup);
    disposeObject3D(this.markerGroup);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private computeAllowedSccSet(sccId: number | null): Set<number> | null {
    if (sccId === null || !this.graph) return null;
    const allowed = new Set<number>([sccId]);
    const me = this.graph.macroEdges;
    for (let i = 0; i < this.graph.macroEdgeCount; i++) {
      const u = me[i * 3 + 0];
      const v = me[i * 3 + 1];
      if (u === sccId) allowed.add(v);
      if (v === sccId) allowed.add(u);
    }
    return allowed;
  }

  private resolveMicroPositions(): Float32Array {
    if (!this.graph) return new Float32Array(0);
    if (this.layoutMode === "force" && this.graph.header.layoutComputed) {
      return this.graph.pos;
    }
    const mode =
      this.layoutMode === "winFunnel" ? "winFunnel" : "startLayers";
    let cached = this.layeredCache.get(mode);
    if (!cached) {
      cached = computeLayeredPositions(this.graph, mode);
      this.layeredCache.set(mode, cached);
    }
    return cached;
  }

  private applyMicroPositions(): void {
    if (!this.graph || !this.microPoints) return;
    this.activeMicroPos = this.resolveMicroPositions();
    this.microPoints.geometry.setAttribute(
      "position",
      new THREE.BufferAttribute(this.activeMicroPos, 3),
    );
    this.microPoints.geometry.computeBoundingSphere();
  }

  private rebuildMicroGeometry(): void {
    disposeObject3D(this.microGroup);
    this.microGroup.clear();
    this.microPoints = null;
    this.microPointsMat = null;
    this.staticEdgesObj = null;
    this.dynamicEdgesObj = null;

    const g = this.graph;
    if (!g || g.nodeCount === 0) return;

    this.activeMicroPos = this.resolveMicroPositions();
    const N = g.nodeCount;
    const colors = computeNodeColors(g, this.colorScheme);
    const sizes = new Float32Array(N);
    this.microVisible = new Float32Array(N).fill(1);

    for (let i = 0; i < N; i++) {
      const fl = g.flags[i];
      if (
        i === 0 ||
        (fl & NODE_FLAG_WIN) !== 0 ||
        (fl & NODE_FLAG_WIN_LOOP_OUT) !== 0 ||
        (fl & NODE_FLAG_CHOKE) !== 0
      ) {
        sizes[i] = 2.2;
      } else if ((fl & NODE_FLAG_OPTIMAL) !== 0) {
        sizes[i] = 1.55;
      } else if ((fl & NODE_FLAG_INTUITION) !== 0) {
        sizes[i] = 1.25;
      } else {
        sizes[i] = 1.0;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(this.activeMicroPos, 3));
    geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geom.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute("aVisible", new THREE.BufferAttribute(this.microVisible, 1));

    const baseSize = N > 100000 ? 105 : N > 20000 ? 150 : 210;
    this.microPointsMat = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      vertexColors: true,
      transparent: true,
      depthTest: true,
      depthWrite: true,
      blending: THREE.NormalBlending,
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
        uBaseSize: { value: baseSize },
      },
    });

    this.microPoints = new THREE.Points(geom, this.microPointsMat);
    this.microPoints.frustumCulled = false;
    this.microGroup.add(this.microPoints);
    this.microGroup.visible = this.scaleMode === "micro";
  }

  private rebuildMacroGeometry(): void {
    disposeObject3D(this.macroGroup);
    this.macroGroup.clear();
    this.macroSpheres = null;

    const g = this.graph;
    if (!g || g.sccCount === 0) return;

    // VSEPR 光泽球棍模型：高光球体 + 粗实顺滑渐变键棍（粗端在源、细端指下游）
    const S = g.sccCount;
    const spread = 1.15;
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
      const sz = g.sccSize[c];
      const rad = Math.min(0.92, 0.36 + 0.08 * Math.log2(sz + 1));
      pos.set(
        g.sccPos[c * 3] * spread,
        g.sccPos[c * 3 + 1] * spread,
        g.sccPos[c * 3 + 2] * spread,
      );
      scale.set(rad, rad, rad);
      mat4.compose(pos, quat, scale);
      inst.setMatrixAt(c, mat4);
      const fl = g.sccFlags[c];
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
    this.macroSpheres = inst;
    this.macroGroup.add(inst);

    if (g.macroEdgeCount > 0) {
      const E = g.macroEdgeCount;
      // 微锥形实心键棍（源端稍粗 0.16 → 下游端 0.09），自然指示单向流向，无违和悬浮箭头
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
        const u = g.macroEdges[i * 3 + 0];
        const v = g.macroEdges[i * 3 + 1];
        pA.set(
          g.sccPos[u * 3 + 0] * spread,
          g.sccPos[u * 3 + 1] * spread,
          g.sccPos[u * 3 + 2] * spread,
        );
        pB.set(
          g.sccPos[v * 3 + 0] * spread,
          g.sccPos[v * 3 + 1] * spread,
          g.sccPos[v * 3 + 2] * spread,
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
      this.macroGroup.add(sticks);
    }

    this.macroGroup.visible = this.scaleMode === "macro";
  }

  /** 计算距最优解骨架 2 跳以内的走廊子图（含紧邻悬崖陷阱），把几十万态浓缩为可读骨架 */
  private computeCorridorMask(): void {
    const g = this.graph;
    if (!g || g.nodeCount === 0) {
      this.corridorMask = new Uint8Array(0);
      return;
    }
    const N = g.nodeCount;
    const mask = new Uint8Array(N);
    const dist = new Int8Array(N).fill(-1);
    const queue: number[] = [];

    for (let u = 0; u < N; u++) {
      if ((g.flags[u] & NODE_FLAG_OPTIMAL) !== 0 || u === 0) {
        dist[u] = 0;
        mask[u] = 1;
        queue.push(u);
      }
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      if (dist[u] >= 2) continue;
      for (let d = 0; d < 4; d++) {
        const v = g.out[u * 4 + d];
        if (v >= 0 && v < N && dist[v] < 0) {
          dist[v] = dist[u] + 1;
          mask[v] = 1;
          if (g.distToWin[v] >= 0) {
            // 活态外扩 2 跳；必死态只留 1 跳悬崖入口，避免死海泛滥
            queue.push(v);
          }
        }
      }
    }
    this.corridorMask = mask;
  }

  private syncVisibility(): void {
    const g = this.graph;
    if (!g || !this.microPoints) return;
    const N = g.nodeCount;
    const vis = this.microVisible;
    const hideDead = this.filters.hideDead;
    const corridorOnly = this.filters.corridorOnly;
    const intuitionOnly = this.filters.intuitionOnly;
    const allowedScc = this.allowedSccSet;

    for (let i = 0; i < N; i++) {
      let ok = true;
      if (hideDead && g.distToWin[i] < 0) ok = false;
      if (ok && corridorOnly && this.corridorMask[i] === 0) ok = false;
      if (ok && intuitionOnly) {
        const fl = g.flags[i];
        ok =
          i === 0 ||
          (fl & NODE_FLAG_OPTIMAL) !== 0 ||
          (fl & NODE_FLAG_INTUITION) !== 0;
      }
      if (ok && allowedScc !== null) {
        const cid = g.scc[i];
        ok = cid >= 0 && allowedScc.has(cid);
      }
      vis[i] = ok ? 1 : 0;
    }
    const attr = this.microPoints.geometry.getAttribute(
      "aVisible",
    ) as THREE.BufferAttribute;
    attr.needsUpdate = true;
  }

  private rebuildStaticEdges(): void {
    if (this.staticEdgesObj) {
      this.microGroup.remove(this.staticEdgesObj);
      disposeObject3D(this.staticEdgesObj);
      this.staticEdgesObj = null;
    }
    if (this.optimalEdgesObj) {
      this.microGroup.remove(this.optimalEdgesObj);
      disposeObject3D(this.optimalEdgesObj);
      this.optimalEdgesObj = null;
    }
    const g = this.graph;
    if (!g || g.nodeCount === 0) return;

    const N = g.nodeCount;
    const pos = this.activeMicroPos;
    const vis = this.microVisible;
    let visibleCount = 0;
    for (let i = 0; i < N; i++) {
      if (vis[i] > 0.5) visibleCount++;
    }

    const drawGeneral = this.filters.showAllEdges || visibleCount <= 50000;
    const maxGeneral = 150000;
    const maxCliff = 30000;
    const sampleStride =
      drawGeneral && visibleCount > 60000
        ? Math.max(1, Math.floor((visibleCount * 2) / maxGeneral))
        : 1;

    const segPos: number[] = [];
    const segCol: number[] = [];
    const optPos: number[] = [];
    const optCol: number[] = [];
    let generalCount = 0;
    let cliffCount = 0;

    const pushEdge = (
      arrP: number[],
      arrC: number[],
      u: number,
      v: number,
      r: number,
      gr: number,
      b: number,
    ) => {
      arrP.push(
        pos[u * 3],
        pos[u * 3 + 1],
        pos[u * 3 + 2],
        pos[v * 3],
        pos[v * 3 + 1],
        pos[v * 3 + 2],
      );
      arrC.push(r, gr, b, r, gr, b);
    };

    for (let u = 0; u < N; u++) {
      if (vis[u] < 0.5) continue;
      const uLive = g.distToWin[u] >= 0;
      const uOpt = (g.flags[u] & NODE_FLAG_OPTIMAL) !== 0;

      for (let d = 0; d < 4; d++) {
        const v = g.out[u * 4 + d];
        if (v < 0 || v >= N || vis[v] < 0.5) continue;

        const vLive = g.distToWin[v] >= 0;
        const vOpt = (g.flags[v] & NODE_FLAG_OPTIMAL) !== 0;

        if (
          this.filters.showOptimal &&
          uOpt &&
          vOpt &&
          g.distToWin[v] === g.distToWin[u] - 1
        ) {
          pushEdge(optPos, optCol, u, v, 1.0, 0.9, 0.25);
          continue;
        }
        if (uLive && !vLive) {
          if (cliffCount < maxCliff) {
            pushEdge(segPos, segCol, u, v, 1.0, 0.34, 0.24);
            cliffCount++;
          }
          continue;
        }
        if (drawGeneral && generalCount < maxGeneral) {
          if (sampleStride === 1 || ((u + d) % sampleStride === 0)) {
            if (uLive && vLive) {
              if (v > u) {
                pushEdge(segPos, segCol, u, v, 0.32, 0.74, 0.88);
                generalCount++;
              }
            } else if (!uLive && !vLive) {
              if (v > u) {
                pushEdge(segPos, segCol, u, v, 0.72, 0.24, 0.28);
                generalCount++;
              }
            }
          }
        }
      }
    }

    if (segPos.length > 0) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(segPos, 3));
      geom.setAttribute("color", new THREE.Float32BufferAttribute(segCol, 3));
      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: visibleCount > 20000 ? 0.26 : 0.48,
        depthWrite: false,
      });
      this.staticEdgesObj = new THREE.LineSegments(geom, mat);
      this.staticEdgesObj.frustumCulled = false;
      this.microGroup.add(this.staticEdgesObj);
    }

    // 最优解骨架边始终透视置顶（depthTest: false），绝不被 20 万死局点云遮埋
    if (optPos.length > 0) {
      const optGeom = new THREE.BufferGeometry();
      optGeom.setAttribute("position", new THREE.Float32BufferAttribute(optPos, 3));
      optGeom.setAttribute("color", new THREE.Float32BufferAttribute(optCol, 3));
      const optMat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false,
      });
      this.optimalEdgesObj = new THREE.LineSegments(optGeom, optMat);
      this.optimalEdgesObj.renderOrder = 10;
      this.optimalEdgesObj.frustumCulled = false;
      this.microGroup.add(this.optimalEdgesObj);
    }
  }

  private rebuildDynamicEdges(): void {
    if (this.dynamicEdgesObj) {
      this.microGroup.remove(this.dynamicEdgesObj);
      disposeObject3D(this.dynamicEdgesObj);
      this.dynamicEdgesObj = null;
    }
    const g = this.graph;
    if (!g || g.nodeCount === 0) return;

    const pos = this.activeMicroPos;
    const segPos: number[] = [];
    const segCol: number[] = [];

    const pushEdge = (
      u: number,
      v: number,
      r: number,
      gr: number,
      b: number,
    ) => {
      segPos.push(
        pos[u * 3],
        pos[u * 3 + 1],
        pos[u * 3 + 2],
        pos[v * 3],
        pos[v * 3 + 1],
        pos[v * 3 + 2],
      );
      segCol.push(r, gr, b, r, gr, b);
    };

    // 起点 -> 选中点路径（亮青色）
    for (let i = 0; i + 1 < this.pathNodes.length; i++) {
      const u = this.pathNodes[i];
      const v = this.pathNodes[i + 1];
      if (u >= 0 && v >= 0 && u < g.nodeCount && v < g.nodeCount) {
        pushEdge(u, v, 0.24, 0.94, 0.96);
      }
    }

    // 选中节点 2 跳局部邻域边
    if (
      this.selectedNodeId !== null &&
      this.selectedNodeId >= 0 &&
      this.selectedNodeId < g.nodeCount
    ) {
      const frontier = [this.selectedNodeId];
      const seen = new Set<number>(frontier);
      for (let hop = 0; hop < 2; hop++) {
        const next: number[] = [];
        for (const u of frontier) {
          for (let d = 0; d < 4; d++) {
            const v = g.out[u * 4 + d];
            if (v >= 0 && v < g.nodeCount && this.microVisible[v] > 0.5) {
              const isCliff = g.distToWin[u] >= 0 && g.distToWin[v] < 0;
              pushEdge(
                u,
                v,
                isCliff ? 0.98 : 0.45,
                isCliff ? 0.35 : 0.78,
                isCliff ? 0.24 : 0.85,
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

    if (segPos.length === 0) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(segPos, 3));
    geom.setAttribute("color", new THREE.Float32BufferAttribute(segCol, 3));
    // 选中路径始终透视置顶（depthTest: false），确保在 20 万点云里也清晰可见
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
      depthWrite: false,
    });
    this.dynamicEdgesObj = new THREE.LineSegments(geom, mat);
    this.dynamicEdgesObj.renderOrder = 15;
    this.dynamicEdgesObj.frustumCulled = false;
    this.microGroup.add(this.dynamicEdgesObj);
  }

  private rebuildMarkers(): void {
    disposeObject3D(this.markerGroup);
    this.markerGroup.clear();
    const g = this.graph;
    if (!g || g.nodeCount === 0 || this.scaleMode !== "micro") return;

    const addMarker = (nodeId: number | null, color: number, radius: number) => {
      if (nodeId === null || nodeId < 0 || nodeId >= g.nodeCount) return;
      if (this.microVisible[nodeId] < 0.5) return;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius, radius * 0.22, 12, 28),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.98,
          depthTest: false,
          depthWrite: false,
        }),
      );
      ring.renderOrder = 20;
      ring.position.set(
        this.activeMicroPos[nodeId * 3],
        this.activeMicroPos[nodeId * 3 + 1],
        this.activeMicroPos[nodeId * 3 + 2],
      );
      ring.lookAt(this.camera.position);
      ring.userData.billboard = true;
      this.markerGroup.add(ring);
    };

    const baseR = g.nodeCount > 50000 ? 0.52 : 0.42;
    addMarker(0, 0x52f2c8, baseR * 1.15);
    addMarker(this.playerNodeId, 0xc084fc, baseR * 1.45);
    addMarker(this.selectedNodeId, 0x38bdf8, baseR * 1.35);
    if (this.cursorNodeId !== null && this.cursorNodeId !== this.selectedNodeId) {
      addMarker(this.cursorNodeId, 0xfef08a, baseR * 1.6);
    }
  }

  /** WASD + Space/LShift 沿相机本地三轴正交飞行（跟随视角）；每帧由 tick 调用，dt 为秒 */
  private updateKeyboardPan(dt: number): void {
    if (this.keys.size === 0) return;
    // 门禁：指针不在图区内不响应，避免和游戏/页面其他键盘操作冲突
    if (!this.container.matches(":hover")) return;

    // 飞行速度（世界单位/秒），由 fitCameraToBounds 按图规模更新
    const speed = this.flySpeed;

    // 三轴全部取自相机本地坐标系：互为正交、跟随头转
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(
      this.camera.quaternion,
    );
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(
      this.camera.quaternion,
    );
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(
      this.camera.quaternion,
    );

    const move = new THREE.Vector3();
    if (this.keys.has("KeyW")) move.add(fwd); // 头朝方向
    if (this.keys.has("KeyS")) move.sub(fwd);
    if (this.keys.has("KeyD")) move.add(right); // 右平移
    if (this.keys.has("KeyA")) move.sub(right); // 左平移
    if (this.keys.has("Space")) move.add(up); // 视口上方
    if (this.keys.has("ShiftLeft")) move.sub(up); // 视口下方（LShift）

    if (move.lengthSq() === 0) return;
    move.normalize().multiplyScalar(speed * dt);

    // 键盘直接生效（干脆跟手）；聚焦/适配仍只写 desiredTarget、走 lerp 平滑
    this.desiredTarget.add(move);
    this.target.copy(this.desiredTarget);
  }

  private fitCameraToBounds(): void {
    const g = this.graph;
    if (!g) return;
    const arr =
      this.scaleMode === "macro" ? g.sccPos : this.activeMicroPos;
    const count = this.scaleMode === "macro" ? g.sccCount : g.nodeCount;
    const scaleFactor = this.scaleMode === "macro" ? 1.15 : 1.0;
    if (count === 0) return;

    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      if (this.scaleMode === "micro" && this.microVisible[i] < 0.5) continue;
      const x = arr[i * 3] * scaleFactor;
      const y = arr[i * 3 + 1] * scaleFactor;
      const z = arr[i * 3 + 2] * scaleFactor;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (!Number.isFinite(minX)) return;
    const cx = 0.5 * (minX + maxX);
    const cy = 0.5 * (minY + maxY);
    const cz = 0.5 * (minZ + maxZ);
    const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 6);
    this.flySpeed = Math.max(6, span * 0.6); // 飞行速度随图规模自适应
    // 保持当前朝向，沿视线后退到能装下整个图的位置（飞行相机版的"取景适配"）
    const viewDir = new THREE.Vector3(0, 0, -1).applyQuaternion(
      this.camera.quaternion,
    );
    const back = span * 1.45;
    this.target.set(cx - viewDir.x * back, cy - viewDir.y * back, cz - viewDir.z * back);
    this.desiredTarget.copy(this.target);
  }

  private pickAt(clientX: number, clientY: number): HoverInfo | null {
    const g = this.graph;
    if (!g) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;

    if (this.scaleMode === "macro" && this.macroSpheres) {
      const ndc = new THREE.Vector2(
        (sx / rect.width) * 2 - 1,
        -(sy / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(ndc, this.camera);
      const hits = this.raycaster.intersectObject(this.macroSpheres, false);
      if (hits.length > 0 && hits[0].instanceId !== undefined) {
        return { kind: "scc", id: hits[0].instanceId, x: sx, y: sy };
      }
      return null;
    }

    // 微观模式：快速屏幕空间投影最近点扫描（避免 30 万球体 CPU 射线检测）
    const N = g.nodeCount;
    const pos = this.activeMicroPos;
    const vis = this.microVisible;
    const halfW = rect.width * 0.5;
    const halfH = rect.height * 0.5;
    const maxDist2 = 14 * 14;
    let bestId = -1;
    let bestScore = Infinity;

    this.camera.updateMatrixWorld();
    const m = this.camera.projectionMatrix.elements;
    const mv = this.camera.matrixWorldInverse.elements;
    const pm = new THREE.Matrix4().multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    ).elements;
    void m;
    void mv;

    for (let i = 0; i < N; i++) {
      if (vis[i] < 0.5) continue;
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = pos[i * 3 + 2];
      const w = pm[3] * x + pm[7] * y + pm[11] * z + pm[15];
      if (w <= 0.001) continue;
      const invW = 1 / w;
      const ndcX = (pm[0] * x + pm[4] * y + pm[8] * z + pm[12]) * invW;
      const ndcY = (pm[1] * x + pm[5] * y + pm[9] * z + pm[13]) * invW;
      const ndcZ = (pm[2] * x + pm[6] * y + pm[10] * z + pm[14]) * invW;
      if (ndcZ < -1 || ndcZ > 1 || ndcX < -1.05 || ndcX > 1.05 || ndcY < -1.05 || ndcY > 1.05) {
        continue;
      }
      const px = (ndcX + 1) * halfW;
      const py = (1 - ndcY) * halfH;
      const dx = px - sx;
      const dy = py - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 <= maxDist2) {
        // 综合屏幕距离与深度优先靠前的点
        const score = d2 + (ndcZ + 1) * 4;
        if (score < bestScore) {
          bestScore = score;
          bestId = i;
        }
      }
    }

    return bestId >= 0 ? { kind: "node", id: bestId, x: sx, y: sy } : null;
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return; // 只保留左键：拖拽 = 转头；右键平移等已取消
    this.dragging = "look";
    this.dragMoved = false;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    if (this.dragging !== "none") {
      if (Math.abs(dx) + Math.abs(dy) > 2) this.dragMoved = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      // 拖拽 = 视角转头（mouselook）：yaw 水平转、pitch 俯仰（钳制防翻转）
      this.yaw -= dx * 0.0065;
      this.pitch = Math.max(
        -Math.PI / 2 + 0.08,
        Math.min(Math.PI / 2 - 0.08, this.pitch - dy * 0.0065),
      );
      return;
    }

    if (this.opts.onHover) {
      const now = performance.now();
      if (now - this.lastHoverAt >= 48) {
        this.lastHoverAt = now;
        this.opts.onHover(this.pickAt(e.clientX, e.clientY));
      }
    }
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    const wasClick = this.dragging !== "none" && !this.dragMoved && e.button === 0;
    this.dragging = "none";
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    }
    if (wasClick) {
      const hit = this.pickAt(e.clientX, e.clientY);
      if (hit) {
        if (hit.kind === "node") this.opts.onSelectNode(hit.id);
        else this.opts.onSelectScc(hit.id);
      }
    }
  };

  private readonly onContextMenu = (e: MouseEvent) => e.preventDefault();

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
    if (e.code === "Space") e.preventDefault(); // 阻止空格滚动页面/触发按钮
    this.keys.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onWindowBlur = (): void => {
    this.keys.clear(); // 切走窗口时清空，防"卡键"
  };

  private bindPointerEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("pointermove", this.onPointerMove);
    el.addEventListener("pointerup", this.onPointerUp);
    el.addEventListener("contextmenu", this.onContextMenu);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onWindowBlur);
  }

  private unbindPointerEvents(): void {
    const el = this.renderer.domElement;
    el.removeEventListener("pointerdown", this.onPointerDown);
    el.removeEventListener("pointermove", this.onPointerMove);
    el.removeEventListener("pointerup", this.onPointerUp);
    el.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onWindowBlur);
  }

  private readonly tick = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    // 帧间隔（秒），钳制上限防止切后台回来瞬移
    const now = performance.now();
    const dt = Math.min((now - this.lastFrameAt) / 1000, 0.1);
    this.lastFrameAt = now;

    this.updateKeyboardPan(dt);

    // 位置：lerp 平滑只服务于聚焦/适配；朝向：yaw/pitch 直接合成（YXZ 先偏航后俯仰）
    this.target.lerp(this.desiredTarget, 0.16);
    this.camera.position.copy(this.target);
    this.tmpEuler.set(this.pitch, this.yaw, 0);
    this.camera.quaternion.setFromEuler(this.tmpEuler);
    for (const child of this.markerGroup.children) {
      if (child.userData.billboard) child.lookAt(this.camera.position);
    }
    this.renderer.render(this.scene, this.camera);
  };
}