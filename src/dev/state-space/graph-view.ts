import * as THREE from "three";
import {
  NODE_FLAG_INTUITION,
  NODE_FLAG_OPTIMAL,
  computeLayeredPositions,
  type ColorScheme,
  type LayoutMode,
  type PsgGraph,
} from "./psg-model";
import { CameraController } from "./graph/camera-controller";
import {
  disposeObject3D,
  type Bounds3D,
  type GraphFilters,
  type GraphScaleMode,
  type GraphViewOptions,
  type HoverInfo,
} from "./graph/dispose";
import { EdgeLayer, type EdgeGroup } from "./graph/edge-layer";
import {
  MACRO_SPREAD,
  MacroLayer,
  computeSccRadius,
} from "./graph/macro-layer";
import { pickGraphTarget } from "./graph/picker";
import { StarField } from "./graph/star-field";

export type {
  GraphFilters,
  GraphScaleMode,
  GraphViewOptions,
  HoverInfo,
} from "./graph/dispose";

export class StateSpaceGraphView {
  private readonly container: HTMLElement;
  private readonly opts: GraphViewOptions;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly cameraController: CameraController;

  private readonly microGroup = new THREE.Group();
  private readonly markerGroup = new THREE.Group();
  private readonly starField = new StarField();
  private readonly edgeLayer = new EdgeLayer();
  private readonly macroLayer = new MacroLayer();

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
  private filterVisible: Uint8Array = new Uint8Array(0);
  private corridorMask: Uint8Array = new Uint8Array(0);
  private layeredCache = new Map<"startLayers" | "winFunnel", Float32Array>();
  private allowedSccSet: Set<number> | null = null;
  private lastSpan = 100;

  private selectedNodeId: number | null = null;
  private pathNodes: readonly number[] = [];
  private cursorNodeId: number | null = null;
  private playerNodeId: number | null = null;

  private lastLodAt = 0;
  private lastFrameAt = performance.now();
  private rafId = 0;
  private disposed = false;
  private readonly resizeObserver: ResizeObserver;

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

    const hemi = new THREE.HemisphereLight(0xf0f6ff, 0x1b2640, 0.85);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.25);
    keyLight.position.set(22, 34, 28);
    const rimLight = new THREE.DirectionalLight(0x7cc8ff, 0.55);
    rimLight.position.set(-24, -14, -22);
    this.scene.add(hemi, keyLight, rimLight);

    this.microGroup.add(this.starField.group, this.edgeLayer.group);
    this.macroLayer.group.visible = false;
    this.scene.add(this.microGroup, this.macroLayer.group, this.markerGroup);

    this.cameraController = new CameraController(
      this.container,
      this.renderer.domElement,
      this.camera,
      {
        onClick: (clientX, clientY) => {
          const hit = this.pickAt(clientX, clientY);
          if (!hit) return;
          if (hit.kind === "node") this.opts.onSelectNode(hit.id);
          else this.opts.onSelectScc(hit.id);
        },
        onHover: this.opts.onHover
          ? (clientX, clientY) => {
              this.opts.onHover?.(this.pickAt(clientX, clientY));
            }
          : undefined,
        nearestStar: () => this.starField.getNearestStar(),
      },
    );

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

    this.activeMicroPos = this.resolveMicroPositions();
    this.computeCorridorMask();
    this.filterVisible = new Uint8Array(graph.nodeCount).fill(1);
    this.computeFilterVisibility();

    // 先算真实图规模，确保点云、边半径与距离变暗系数从首帧起即一致
    const bounds = this.computeActiveBounds();
    if (bounds) this.lastSpan = bounds.span;
    const dimK = this.currentDimK();

    this.starField.rebuild(
      graph,
      this.activeMicroPos,
      this.colorScheme,
      this.container.clientHeight,
      this.camera.fov,
      this.lastSpan,
      dimK,
    );
    this.starField.syncFilterVisibility(this.filterVisible);
    this.macroLayer.rebuild(graph);

    this.edgeLayer.setDimK(dimK);
    this.edgeLayer.rebuildStatic(
      graph,
      this.activeMicroPos,
      this.filterVisible,
      this.corridorMask,
      this.filters,
      this.lastSpan,
    );
    this.edgeLayer.rebuildDynamic(
      graph,
      this.activeMicroPos,
      this.filterVisible,
      this.pathNodes,
      this.selectedNodeId,
      this.lastSpan,
    );
    this.rebuildMarkers();

    this.microGroup.visible = this.scaleMode === "micro";
    this.macroLayer.group.visible = this.scaleMode === "macro";
    if (bounds) this.cameraController.fitBounds(bounds);
    this.lastLodAt = 0;
  }

  setScaleMode(mode: GraphScaleMode): void {
    if (this.scaleMode === mode) return;
    this.scaleMode = mode;
    this.microGroup.visible = mode === "micro";
    this.macroLayer.group.visible = mode === "macro";
    this.rebuildMarkers();
    this.fitCameraToBounds();
    this.lastLodAt = 0;
  }

  setLayoutMode(mode: LayoutMode): void {
    if (this.layoutMode === mode) return;
    this.layoutMode = mode;
    if (!this.graph) return;

    this.activeMicroPos = this.resolveMicroPositions();
    this.starField.setPositions(this.activeMicroPos);

    const bounds = this.computeActiveBounds();
    if (bounds) this.lastSpan = bounds.span;
    this.syncDimK();

    this.edgeLayer.rebuildStatic(
      this.graph,
      this.activeMicroPos,
      this.filterVisible,
      this.corridorMask,
      this.filters,
      this.lastSpan,
    );
    this.edgeLayer.rebuildDynamic(
      this.graph,
      this.activeMicroPos,
      this.filterVisible,
      this.pathNodes,
      this.selectedNodeId,
      this.lastSpan,
    );
    this.rebuildMarkers();
    if (bounds) this.cameraController.fitBounds(bounds);
    this.lastLodAt = 0;
  }

  setColorScheme(scheme: ColorScheme): void {
    if (this.colorScheme === scheme) return;
    this.colorScheme = scheme;
    if (!this.graph) return;
    this.starField.setColors(this.graph, scheme);
    this.lastLodAt = 0;
  }

  setFilters(filters: GraphFilters): void {
    const prev = this.filters;
    this.filters = { ...filters };

    if (prev.filterSccId !== filters.filterSccId) {
      this.allowedSccSet = this.computeAllowedSccSet(filters.filterSccId);
    }
    if (!this.graph) return;

    this.computeFilterVisibility();
    this.starField.syncFilterVisibility(this.filterVisible);

    const changed =
      prev.filterSccId !== filters.filterSccId ||
      prev.showAllEdges !== filters.showAllEdges ||
      prev.showOptimal !== filters.showOptimal ||
      prev.hideDead !== filters.hideDead ||
      prev.corridorOnly !== filters.corridorOnly ||
      prev.intuitionOnly !== filters.intuitionOnly;

    if (changed) {
      const shouldRefit =
        prev.corridorOnly !== filters.corridorOnly ||
        prev.intuitionOnly !== filters.intuitionOnly;
      const bounds = shouldRefit ? this.computeActiveBounds() : null;
      if (bounds) {
        this.lastSpan = bounds.span;
        this.syncDimK();
      }

      this.edgeLayer.rebuildStatic(
        this.graph,
        this.activeMicroPos,
        this.filterVisible,
        this.corridorMask,
        this.filters,
        this.lastSpan,
      );
      this.edgeLayer.rebuildDynamic(
        this.graph,
        this.activeMicroPos,
        this.filterVisible,
        this.pathNodes,
        this.selectedNodeId,
        this.lastSpan,
      );
      this.rebuildMarkers();
      if (bounds) this.cameraController.fitBounds(bounds);
    }
    this.lastLodAt = 0;
  }

  /** 面板五条不透明度滑条的统一入口（死局同时作用于死局节点与死局边） */
  setEdgeOpacities(op: Partial<Record<EdgeGroup, number>>): void {
    this.edgeLayer.setOpacities(op);
    if (op.dead !== undefined) this.starField.setDeadAlpha(op.dead);
    this.lastLodAt = 0;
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
    if (this.graph) {
      this.edgeLayer.rebuildDynamic(
        this.graph,
        this.activeMicroPos,
        this.filterVisible,
        this.pathNodes,
        this.selectedNodeId,
        this.lastSpan,
      );
    }
    this.rebuildMarkers();
  }

  focusNode(nodeId: number): void {
    if (!this.graph || nodeId < 0 || nodeId >= this.graph.nodeCount) return;
    const p = this.activeMicroPos;
    const r = this.starField.getNodeRadius(nodeId, this.lastSpan);
    const dist = Math.max(r * 16, this.lastSpan * 0.03, 0.8);
    this.cameraController.focusPoint(
      p[nodeId * 3],
      p[nodeId * 3 + 1],
      p[nodeId * 3 + 2],
      dist,
    );
  }

  focusScc(sccId: number): void {
    if (!this.graph || sccId < 0 || sccId >= this.graph.sccCount) return;
    const p = this.graph.sccPos;
    const rad = computeSccRadius(this.graph.sccSize[sccId]);
    const dist = Math.max(rad * 6, 3.5);
    this.cameraController.focusPoint(
      p[sccId * 3] * MACRO_SPREAD,
      p[sccId * 3 + 1] * MACRO_SPREAD,
      p[sccId * 3 + 2] * MACRO_SPREAD,
      dist,
    );
  }

  /** 键盘注入：overlay 独占键盘期间把飞行按键转发给相机控制器 */
  injectKeyDown(code: string): void {
    this.cameraController.pressKey(code);
  }

  injectKeyUp(code: string): void {
    this.cameraController.releaseKey(code);
  }

  resize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.starField.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.cameraController.dispose();
    this.starField.clear();
    this.edgeLayer.clear();
    this.macroLayer.clear();
    disposeObject3D(this.markerGroup);
    this.markerGroup.clear();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private currentDimK(): number {
    return 0.75 / Math.max(this.lastSpan, 12);
  }

  private syncDimK(): void {
    const k = this.currentDimK();
    this.starField.setDimK(k);
    this.edgeLayer.setDimK(k);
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

  /** 计算距最优解骨架 2 跳以内的走廊子图（含紧邻悬崖陷阱） */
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
            queue.push(v);
          }
        }
      }
    }
    this.corridorMask = mask;
  }

  private computeFilterVisibility(): void {
    const g = this.graph;
    if (!g) return;
    const N = g.nodeCount;
    if (this.filterVisible.length !== N) {
      this.filterVisible = new Uint8Array(N);
    }
    const vis = this.filterVisible;
    const { hideDead, corridorOnly, intuitionOnly } = this.filters;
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
  }

  private computeActiveBounds(): Bounds3D | null {
    const g = this.graph;
    if (!g) return null;
    const isMacro = this.scaleMode === "macro";
    const arr = isMacro ? g.sccPos : this.activeMicroPos;
    const count = isMacro ? g.sccCount : g.nodeCount;
    const scaleFactor = isMacro ? MACRO_SPREAD : 1.0;
    if (count === 0) return null;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < count; i++) {
      if (!isMacro && this.filterVisible[i] === 0) continue;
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
    if (!Number.isFinite(minX)) return null;
    return {
      cx: 0.5 * (minX + maxX),
      cy: 0.5 * (minY + maxY),
      cz: 0.5 * (minZ + maxZ),
      span: Math.max(maxX - minX, maxY - minY, maxZ - minZ, 6),
    };
  }

  private fitCameraToBounds(): void {
    const bounds = this.computeActiveBounds();
    if (!bounds) return;
    this.lastSpan = bounds.span;
    this.syncDimK();
    this.cameraController.fitBounds(bounds);
  }

  private rebuildMarkers(): void {
    disposeObject3D(this.markerGroup);
    this.markerGroup.clear();
    const g = this.graph;
    if (!g || g.nodeCount === 0 || this.scaleMode !== "micro") return;

    const addMarker = (nodeId: number | null, color: number, scale: number) => {
      if (nodeId === null || nodeId < 0 || nodeId >= g.nodeCount) return;
      if (this.filterVisible[nodeId] === 0) return;
      const nodeR = this.starField.getNodeRadius(nodeId, this.lastSpan);
      const radius = nodeR * scale;
      const tube = Math.max(nodeR * 0.14, radius * 0.09);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius, tube, 12, 28),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
          depthTest: true,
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

    addMarker(0, 0x52f2c8, 1.32);
    addMarker(this.playerNodeId, 0xc084fc, 1.52);
    addMarker(this.selectedNodeId, 0x38bdf8, 1.42);
    if (
      this.cursorNodeId !== null &&
      this.cursorNodeId !== this.selectedNodeId
    ) {
      addMarker(this.cursorNodeId, 0xfef08a, 1.65);
    }
  }

  private pickAt(clientX: number, clientY: number): HoverInfo | null {
    if (!this.graph) return null;
    return pickGraphTarget(
      {
        graph: this.graph,
        scaleMode: this.scaleMode,
        domElement: this.renderer.domElement,
        camera: this.camera,
        macroSpheres: this.macroLayer.instancedSpheres,
        microPositions: this.activeMicroPos,
        microVisible: this.filterVisible,
        nodeSizes: this.starField.sizes,
        span: this.lastSpan,
      },
      clientX,
      clientY,
    );
  }

  private readonly tick = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    const now = performance.now();
    const dt = Math.min((now - this.lastFrameAt) / 1000, 0.1);
    this.lastFrameAt = now;

    this.cameraController.update(dt);

    const lodInterval =
      this.graph && this.graph.nodeCount <= 20000 ? 0 : 60;
    if (now - this.lastLodAt >= lodInterval) {
      this.lastLodAt = now;
      this.starField.updateLOD(
        this.activeMicroPos,
        this.filterVisible,
        this.camera,
        this.container.clientHeight,
        this.lastSpan,
        this.scaleMode === "micro",
      );
    }

    for (const child of this.markerGroup.children) {
      if (child.userData.billboard) child.lookAt(this.camera.position);
    }
    this.renderer.render(this.scene, this.camera);
  };
}
