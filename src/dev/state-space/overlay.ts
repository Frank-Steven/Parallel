import type { Direction } from "../../core/direction";
import { BoardPreview } from "./board-preview";
import {
  StateSpaceGraphView,
  type GraphScaleMode,
  type HoverInfo,
} from "./graph-view";
import {
  EDGE_DEAD_LOOP,
  EDGE_NONE,
  EDGE_OUT_OF_SCOPE,
  EDGE_WIN_LOOP,
  EXPORT_DIR_LABELS,
  NODE_FLAG_CHOKE,
  NODE_FLAG_CLIFF_ENTRY,
  NODE_FLAG_INTUITION,
  NODE_FLAG_OPTIMAL,
  NODE_FLAG_WIN,
  NODE_FLAG_WIN_LOOP_OUT,
  SCC_FLAG_HAS_WIN,
  SCC_FLAG_MANDATORY,
  SCC_FLAG_ON_OPTIMAL,
  parsePsgV1,
  reconstructPath,
  tracePlayerPosition,
  type ColorScheme,
  type LayoutMode,
  type PlayerTraceResult,
  type PsgGraph,
} from "./psg-model";
import type { DevLevelEntry } from "./vite-plugin";
import "./overlay.css";

export interface OpenStateSpaceOptions {
  initialLevelPath?: string;
  playerMoves?: readonly Direction[];
}

let activeController: StateSpaceOverlayController | null = null;

export function isStateSpaceOverlayOpen(): boolean {
  return activeController !== null;
}

export async function openStateSpaceOverlay(
  options: OpenStateSpaceOptions = {},
): Promise<void> {
  if (activeController) {
    activeController.dispose();
    activeController = null;
  }
  const ctrl = new StateSpaceOverlayController(options);
  activeController = ctrl;
  await ctrl.init();
}

function normalizeLevelPath(raw?: string): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/^\/+/, "");
  if (!cleaned.endsWith(".json")) return null;
  return cleaned.startsWith("levels/") ? cleaned : `levels/${cleaned}`;
}

class StateSpaceOverlayController {
  private readonly root: HTMLDivElement;
  private readonly opts: OpenStateSpaceOptions;
  private graphView: StateSpaceGraphView | null = null;
  private boardPreview: BoardPreview | null = null;

  private levels: DevLevelEntry[] = [];
  private currentLevelPath = "levels/1-1.json";
  private maxStates = 1000000;
  private deadDepth = 1;
  private scaleMode: GraphScaleMode = "micro";
  private layoutMode: LayoutMode = "force";
  private colorScheme: ColorScheme = "scc";
  private hideDead = false;
  private showOptimal = true;
  private showAllEdges = true;
  private corridorOnly = false;
  private intuitionOnly = false;
  private filterSccId: number | null = null;

  private graph: PsgGraph | null = null;
  private selectedNodeId = 0;
  private pathNodes: number[] = [0];
  private pathMoves: Direction[] = [];
  private playerTrace: PlayerTraceResult | null = null;
  private playTimer: number | null = null;
  private fetchAbort: AbortController | null = null;
  private fetchSeq = 0;
  private disposed = false;

  // UI elements
  private levelSelect!: HTMLSelectElement;
  private scaleBtnMicro!: HTMLButtonElement;
  private scaleBtnMacro!: HTMLButtonElement;
  private layoutSelect!: HTMLSelectElement;
  private colorSelect!: HTMLSelectElement;
  private deadDepthSelect!: HTMLSelectElement;
  private maxStatesSelect!: HTMLSelectElement;
  private viewBtn!: HTMLButtonElement;
  private opOptimal!: HTMLInputElement;
  private opCorridor!: HTMLInputElement;
  private opIntra!: HTMLInputElement;
  private opInter!: HTMLInputElement;
  private opDead!: HTMLInputElement;
  private locateBtn!: HTMLButtonElement;
  private statusBanner!: HTMLDivElement;
  private legendEl!: HTMLDivElement;
  private tooltipEl!: HTMLDivElement;
  private loadingEl!: HTMLDivElement;
  private errorEl!: HTMLDivElement;
  private stepsTextEl!: HTMLDivElement;
  private playBtn!: HTMLButtonElement;
  private stepCounterEl!: HTMLSpanElement;
  private metaEl!: HTMLDivElement;
  private edgesEl!: HTMLDivElement;
  private summaryEl!: HTMLDivElement;

  constructor(options: OpenStateSpaceOptions) {
    this.opts = options;
    this.root = document.createElement("div");
    this.root.className = "ssv-root";
    this.buildDom();
    document.body.appendChild(this.root);
    window.addEventListener("keydown", this.onGlobalKeyDown, true);
    window.addEventListener("keyup", this.onGlobalKeyUp, true);
  }

  async init(): Promise<void> {
    const graphHost = this.root.querySelector<HTMLDivElement>(".ssv-graph-canvas")!;
    const previewHost = this.root.querySelector<HTMLDivElement>(".ssv-preview-canvas")!;

    this.graphView = new StateSpaceGraphView({
      container: graphHost,
      onSelectNode: (id) => this.selectMicroNode(id),
      onSelectScc: (cid) => this.selectMacroScc(cid),
      onHover: (info) => this.renderTooltip(info),
    });
    this.boardPreview = new BoardPreview(previewHost);

    await this.loadLevelList();
    if (this.disposed) return;
    const preferred = normalizeLevelPath(this.opts.initialLevelPath);
    if (preferred) {
      this.currentLevelPath = preferred;
      this.levelSelect.value = preferred;
    } else if (this.levels.length > 0) {
      this.currentLevelPath = this.levels[0].path;
      this.levelSelect.value = this.currentLevelPath;
    }
    await this.fetchAndLoadGraph();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.fetchAbort?.abort();
    this.fetchAbort = null;
    this.stopPlayback();
    window.removeEventListener("keydown", this.onGlobalKeyDown, true);
    window.removeEventListener("keyup", this.onGlobalKeyUp, true);
    this.graphView?.dispose();
    this.boardPreview?.dispose();
    this.graphView = null;
    this.boardPreview = null;
    this.root.remove();
    if (activeController === this) activeController = null;
  }

  /** overlay 打开期间转发给 3D 视图的飞行按键（其余键一律吞掉，游戏静音） */
  private static readonly FORWARD_CODES = new Set([
    "KeyW",
    "KeyA",
    "KeyS",
    "KeyD",
    "Space",
    "ShiftLeft",
    "ShiftRight",
  ]);

  private readonly onGlobalKeyDown = (e: KeyboardEvent) => {
    // overlay 打开期间独占全部键盘：游戏静音，飞行键显式转发给 graph-view 相机，
    // 避免 WASD/Space/Shift 同时驱动游戏角色和状态图相机
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)
      return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.dispose();
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "ArrowLeft") {
      this.stepPlayback(-1);
    } else if (e.key === "ArrowRight") {
      this.stepPlayback(1);
    } else if (e.key === "p" || e.key === "P") {
      this.togglePlayback();
    } else if (StateSpaceOverlayController.FORWARD_CODES.has(e.code)) {
      this.graphView?.injectKeyDown(e.code);
    }
  };

  private readonly onGlobalKeyUp = (e: KeyboardEvent) => {
    // keyup 同样拦截：controller 自己的 window 监听在捕获阶段被掐，不转发会"卡键"
    e.stopImmediatePropagation();
    this.graphView?.injectKeyUp(e.code);
  };

  private buildDom(): void {
    this.root.innerHTML = `
      <div class="ssv-toolbar">
        <select class="ssv-level-sel" title="选择关卡"></select>
        <button class="ssv-scale-micro active" title="微观原始状态点云">微观</button>
        <button class="ssv-scale-macro" title="宏观 SCC 缩点 DAG">SCC 宏观</button>
        <select class="ssv-layout-sel" title="3D 坐标布局">
          <option value="force">力导向 (3D)</option>
          <option value="startLayers">距起点分层</option>
          <option value="winFunnel">终局漏斗</option>
        </select>
        <select class="ssv-color-sel" title="着色方案">
          <option value="intuition">配色：直觉陷阱</option>
          <option value="distToWin">配色：距终局</option>
          <option value="liveDead">配色：活死/悬崖</option>
          <option value="scc" selected>配色：Tarjan SCC</option>
          <option value="distFromStart">配色：距起点</option>
        </select>
        <select class="ssv-dead-sel" title="死海折叠深度">
          <option value="-1">死局：全量</option>
          <option value="2">死局：留 2 层</option>
          <option value="1" selected>死局：留 1 层</option>
          <option value="0">死局：仅活态</option>
        </select>
        <select class="ssv-cap-sel" title="最大展开状态数">
          <option value="50000">上限 50K</option>
          <option value="300000">上限 300K</option>
          <option value="1000000" selected>上限 1M</option>
        </select>
        <button class="ssv-view-btn" title="切换视图范围（直觉+最优 ⇄ 全部边）">视图：直觉+最优</button>
        <div class="ssv-op-grid" title="各类对象不透明度">
          <label>最优解 <input type="range" class="ssv-op-optimal" min="0" max="100" value="100" /></label>
          <label>走廊 <input type="range" class="ssv-op-corridor" min="0" max="100" value="100" /></label>
          <label>SCC内 <input type="range" class="ssv-op-intra" min="0" max="100" value="75" /></label>
          <label>SCC外 <input type="range" class="ssv-op-inter" min="0" max="100" value="50" /></label>
          <label>死局 <input type="range" class="ssv-op-dead" min="0" max="100" value="50" /></label>
        </div>
        <button class="ssv-locate-btn" title="定位并聚焦当前游玩状态">定位当前状态</button>
        <button class="ssv-import-btn" title="导入离线导出的 .psg 文件">导入 .psg</button>
        <input type="file" class="ssv-file-input" accept=".psg" style="display:none" />
        <span class="ssv-spacer"></span>
        <button class="ssv-close-btn" title="关闭 (Esc)">✕ 关闭</button>
      </div>
      <div class="ssv-error"></div>
      <div class="ssv-body">
        <div class="ssv-graph-pane">
          <div class="ssv-graph-canvas"></div>
          <div class="ssv-status-banner"></div>
          <div class="ssv-tooltip"></div>
          <div class="ssv-legend">
            <span><i class="ssv-dot" style="background:#52f2c8"></i>起点(光环)</span>
            <span><i class="ssv-dot" style="background:#fff799"></i>必经咽喉/终局</span>
            <span><i class="ssv-dot" style="background:#fad157"></i>最优解</span>
            <span><i class="ssv-dot" style="background:#75c7ff"></i>顺手路径</span>
            <span><i class="ssv-dot" style="background:#f042fa"></i>直觉绕远误导</span>
            <span><i class="ssv-dot" style="background:#ff5c24"></i>直觉踩坑死局</span>
            <span><i class="ssv-dot" style="background:#c084fc"></i>当前游玩(光环)</span>
            <span>左键拖拽转头 · WASD/Space/LShift 飞行 · 点击选点</span>
          </div>
          <div class="ssv-loading">正在导出并布局状态空间...</div>
        </div>
        <div class="ssv-side">
          <div class="ssv-preview-wrap">
            <div class="ssv-preview-canvas"></div>
          </div>
          <div class="ssv-section">
            <div class="ssv-section-title">
              <span>路径步骤回放</span>
              <span class="ssv-playback-label">0 / 0</span>
            </div>
            <div class="ssv-steps-text"></div>
            <div class="ssv-playback">
              <button data-act="first" title="起点">|&lt;</button>
              <button data-act="prev" title="上一步 (←)">&lt;</button>
              <button data-act="play" title="播放/暂停 (Space)">▶ 播放</button>
              <button data-act="next" title="下一步 (→)">&gt;</button>
              <button data-act="last" title="当前选中态">&gt;|</button>
            </div>
          </div>
          <div class="ssv-section">
            <div class="ssv-section-title"><span>节点与出边漫游</span></div>
            <div class="ssv-meta-grid"></div>
            <div class="ssv-edges-grid"></div>
          </div>
          <div class="ssv-section">
            <div class="ssv-section-title"><span>关卡评分与图谱摘要</span></div>
            <div class="ssv-summary-body"></div>
          </div>
        </div>
      </div>
    `;

    this.levelSelect = this.root.querySelector(".ssv-level-sel")!;
    this.scaleBtnMicro = this.root.querySelector(".ssv-scale-micro")!;
    this.scaleBtnMacro = this.root.querySelector(".ssv-scale-macro")!;
    this.layoutSelect = this.root.querySelector(".ssv-layout-sel")!;
    this.colorSelect = this.root.querySelector(".ssv-color-sel")!;
    this.deadDepthSelect = this.root.querySelector(".ssv-dead-sel")!;
    this.maxStatesSelect = this.root.querySelector(".ssv-cap-sel")!;
    this.viewBtn = this.root.querySelector(".ssv-view-btn")!;
    this.opOptimal = this.root.querySelector(".ssv-op-optimal")!;
    this.opCorridor = this.root.querySelector(".ssv-op-corridor")!;
    this.opIntra = this.root.querySelector(".ssv-op-intra")!;
    this.opInter = this.root.querySelector(".ssv-op-inter")!;
    this.opDead = this.root.querySelector(".ssv-op-dead")!;
    this.locateBtn = this.root.querySelector(".ssv-locate-btn")!;
    this.statusBanner = this.root.querySelector(".ssv-status-banner")!;
    this.legendEl = this.root.querySelector(".ssv-legend")!;
    this.tooltipEl = this.root.querySelector(".ssv-tooltip")!;
    this.renderLegend();
    this.loadingEl = this.root.querySelector(".ssv-loading")!;
    this.errorEl = this.root.querySelector(".ssv-error")!;
    this.stepsTextEl = this.root.querySelector(".ssv-steps-text")!;
    this.playBtn = this.root.querySelector('button[data-act="play"]')!;
    this.stepCounterEl = this.root.querySelector(".ssv-playback-label")!;
    this.metaEl = this.root.querySelector(".ssv-meta-grid")!;
    this.edgesEl = this.root.querySelector(".ssv-edges-grid")!;
    this.summaryEl = this.root.querySelector(".ssv-summary-body")!;

    this.levelSelect.addEventListener("change", () => {
      this.currentLevelPath = this.levelSelect.value;
      this.filterSccId = null;
      void this.fetchAndLoadGraph();
    });

    this.scaleBtnMicro.addEventListener("click", () => this.setScale("micro"));
    this.scaleBtnMacro.addEventListener("click", () => this.setScale("macro"));

    this.layoutSelect.addEventListener("change", () => {
      this.layoutMode = this.layoutSelect.value as LayoutMode;
      this.graphView?.setLayoutMode(this.layoutMode);
    });

    this.colorSelect.addEventListener("change", () => {
      this.colorScheme = this.colorSelect.value as ColorScheme;
      this.graphView?.setColorScheme(this.colorScheme);
      this.renderLegend();
    });

    this.deadDepthSelect.addEventListener("change", () => {
      this.deadDepth = Number(this.deadDepthSelect.value);
      void this.fetchAndLoadGraph();
    });

    this.maxStatesSelect.addEventListener("change", () => {
      this.maxStates = Number(this.maxStatesSelect.value);
      void this.fetchAndLoadGraph();
    });

    const syncViewBtn = () => {
      // 双状态视图开关：A 直觉+最优（intuitionOnly）⇄ B 全部边（showAllEdges）
      this.viewBtn.textContent = this.showAllEdges
        ? "视图：全部边"
        : "视图：直觉+最优";
    };
    const syncFilters = () => {
      this.graphView?.setFilters({
        intuitionOnly: this.intuitionOnly,
        corridorOnly: false,
        hideDead: false,
        showOptimal: true,
        showAllEdges: this.showAllEdges,
        filterSccId: this.filterSccId,
      });
    };
    this.viewBtn.addEventListener("click", () => {
      this.showAllEdges = !this.showAllEdges;
      this.intuitionOnly = !this.showAllEdges;
      syncViewBtn();
      syncFilters();
    });
    syncViewBtn();
    syncFilters();

    const syncOpacity = () => {
      this.graphView?.setEdgeOpacities({
        optimal: Number(this.opOptimal.value) / 100,
        corridor: Number(this.opCorridor.value) / 100,
        intraScc: Number(this.opIntra.value) / 100,
        interScc: Number(this.opInter.value) / 100,
        dead: Number(this.opDead.value) / 100,
      });
    };
    for (const el of [
      this.opOptimal,
      this.opCorridor,
      this.opIntra,
      this.opInter,
      this.opDead,
    ]) {
      el.addEventListener("input", syncOpacity);
    }

    this.locateBtn.addEventListener("click", () => {
      if (!this.playerTrace || this.playerTrace.nodeId < 0) return;
      this.setScale("micro");
      this.selectMicroNode(this.playerTrace.nodeId);
      this.graphView?.focusNode(this.playerTrace.nodeId);
    });

    const fileInput = this.root.querySelector<HTMLInputElement>(".ssv-file-input")!;
    this.root.querySelector(".ssv-import-btn")!.addEventListener("click", () => {
      fileInput.value = "";
      fileInput.click();
    });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        this.setError(null);
        const ab = await file.arrayBuffer();
        this.applyPsgBuffer(ab, true);
      } catch (err) {
        this.setError(err instanceof Error ? err.message : String(err));
      }
    });

    this.root.querySelector(".ssv-close-btn")!.addEventListener("click", () => {
      this.dispose();
    });

    this.root.querySelectorAll<HTMLButtonElement>(".ssv-playback button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act;
        if (act === "first") this.jumpStep(0);
        else if (act === "prev") this.stepPlayback(-1);
        else if (act === "play") this.togglePlayback();
        else if (act === "next") this.stepPlayback(1);
        else if (act === "last") this.jumpStep(this.pathMoves.length);
      });
    });
  }

  private setScale(mode: GraphScaleMode): void {
    this.scaleMode = mode;
    this.scaleBtnMicro.classList.toggle("active", mode === "micro");
    this.scaleBtnMacro.classList.toggle("active", mode === "macro");
    this.graphView?.setScaleMode(mode);
    this.renderBanner();
    this.renderLegend();
  }

  private renderLegend(): void {
    const dot = (color: string, text: string) =>
      `<span><i class="ssv-dot" style="background:${color}"></i>${text}</span>`;
    const hint = `<span>左键拖拽转头 · WASD/Space/LShift 飞行 · 点击选点</span>`;

    if (this.scaleMode === "macro") {
      this.legendEl.innerHTML = [
        dot("#ffe45e", "含终局 SCC"),
        dot("#ff9e2c", "必经阶段 SCC"),
        dot("#3ad6be", "最优解经过 SCC"),
        dot("#8b94c8", "其余可逆 SCC（球径 ∝ 状态数）"),
        dot("#67b7dc", "单向桥（箭指下游）"),
        hint,
      ].join("");
      return;
    }

    const commonRings = [
      dot("#52f2c8", "起点(光环)"),
      dot("#c084fc", "当前游玩(光环)"),
    ];
    let items: string[];
    if (this.colorScheme === "intuition") {
      items = [
        ...commonRings,
        dot("#fff799", "必经咽喉/终局"),
        dot("#fad157", "最优解"),
        dot("#75c7ff", "顺手路径"),
        dot("#f042fa", "直觉绕远误导"),
        dot("#ff5c24", "直觉踩坑死局"),
      ];
    } else if (this.colorScheme === "distToWin") {
      items = [
        ...commonRings,
        dot("#ffe45e", "近终局"),
        dot("#38f0dc", "中距活态"),
        dot("#5794ff", "远距活态"),
        dot("#ff9e2c", "悬崖入口"),
        dot("#f04752", "必死态"),
      ];
    } else if (this.colorScheme === "liveDead") {
      items = [
        ...commonRings,
        dot("#ffe45e", "通关态"),
        dot("#38f0dc", "活态"),
        dot("#ff9e2c", "悬崖入口"),
        dot("#f04752", "必死态"),
      ];
    } else if (this.colorScheme === "scc") {
      items = [
        ...commonRings,
        dot("#e879f9", "同色 = 同一可逆 SCC 团块"),
        dot("#70758a", "必死态（无 SCC）"),
      ];
    } else {
      items = [
        ...commonRings,
        dot("#4debd9", "近起点"),
        dot("#6b8ff5", "中层深度"),
        dot("#e06bc2", "最深层"),
      ];
    }
    this.legendEl.innerHTML = [...items, hint].join("");
  }

  private setError(msg: string | null): void {
    if (!msg) {
      this.errorEl.classList.remove("show");
      this.errorEl.textContent = "";
    } else {
      this.errorEl.classList.add("show");
      this.errorEl.textContent = msg;
    }
  }

  private async loadLevelList(): Promise<void> {
    try {
      const resp = await fetch("/__dev/state-space/levels");
      if (!resp.ok) return;
      const data = (await resp.json()) as { levels?: DevLevelEntry[] };
      this.levels = data.levels ?? [];
      this.levelSelect.innerHTML = "";
      const groups = new Map<string, HTMLOptGroupElement>();
      for (const entry of this.levels) {
        let grp = groups.get(entry.chapter);
        if (!grp) {
          grp = document.createElement("optgroup");
          grp.label = entry.chapter;
          groups.set(entry.chapter, grp);
          this.levelSelect.appendChild(grp);
        }
        const opt = document.createElement("option");
        opt.value = entry.path;
        opt.textContent = entry.isChallenge ? `★ ${entry.title}` : entry.title;
        grp.appendChild(opt);
      }
    } catch {
      // 忽略清单加载失败，仍支持离线导入 .psg
    }
  }

  private async fetchAndLoadGraph(): Promise<void> {
    this.stopPlayback();
    this.fetchAbort?.abort();
    const abort = new AbortController();
    this.fetchAbort = abort;
    const seq = ++this.fetchSeq;
    this.setError(null);
    this.loadingEl.classList.add("show");
    try {
      const qs = new URLSearchParams({
        level: this.currentLevelPath,
        maxStates: String(this.maxStates),
        deadDepth: String(this.deadDepth),
      });
      const resp = await fetch(`/__dev/state-space/graph?${qs.toString()}`, {
        signal: abort.signal,
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = (await resp.json()) as { error?: string };
          if (errJson.error) detail = errJson.error;
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      const ab = await resp.arrayBuffer();
      if (this.disposed || seq !== this.fetchSeq) return;
      this.applyPsgBuffer(ab, false);
    } catch (err) {
      if (abort.signal.aborted || this.disposed || seq !== this.fetchSeq) return;
      this.setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!this.disposed && seq === this.fetchSeq) {
        this.loadingEl.classList.remove("show");
      }
    }
  }

  private applyPsgBuffer(buffer: ArrayBuffer, offline: boolean): void {
    const graph = parsePsgV1(buffer);
    this.graph = graph;
    this.filterSccId = null;

    if (graph.header.levelJson) {
      this.boardPreview?.loadLevel(graph.header.levelJson);
    } else {
      this.boardPreview?.clear();
    }

    const sameLevelAsPlaying =
      !offline &&
      this.opts.playerMoves !== undefined &&
      normalizeLevelPath(this.opts.initialLevelPath) === this.currentLevelPath;
    this.playerTrace = sameLevelAsPlaying
      ? tracePlayerPosition(graph, this.opts.playerMoves!)
      : null;
    this.locateBtn.disabled = !this.playerTrace || this.playerTrace.nodeId < 0;

    this.graphView?.setColorScheme(this.colorScheme);
    this.graphView?.setGraph(graph);
    this.graphView?.setFilters({
      intuitionOnly: this.intuitionOnly,
      corridorOnly: this.corridorOnly,
      hideDead: this.hideDead,
      showOptimal: this.showOptimal,
      showAllEdges: this.showAllEdges,
      filterSccId: null,
    });

    if (graph.nodeCount === 0) {
      this.pathNodes = [];
      this.pathMoves = [];
      this.stepsTextEl.textContent = "（空图，0 个节点）";
      this.stepCounterEl.textContent = "0 / 0";
      this.metaEl.innerHTML = "";
      this.edgesEl.innerHTML = "";
    } else {
      const initialNode =
        this.playerTrace && this.playerTrace.nodeId >= 0
          ? this.playerTrace.nodeId
          : 0;
      this.selectMicroNode(initialNode);
    }
    this.renderBanner();
    this.renderSummary();
  }

  private selectMicroNode(nodeId: number): void {
    if (!this.graph || nodeId < 0 || nodeId >= this.graph.nodeCount) return;
    this.stopPlayback();
    this.selectedNodeId = nodeId;
    const path = reconstructPath(this.graph, nodeId);
    this.pathNodes = path.nodes;
    this.pathMoves = path.moves;

    this.boardPreview?.setPath(this.pathMoves);
    this.syncSelectionVisuals();
    this.renderSteps();
    this.renderNodeInspector();
  }

  private selectMacroScc(sccId: number): void {
    if (!this.graph || sccId < 0 || sccId >= this.graph.sccCount) return;
    const rep = this.graph.sccRepNode[sccId];
    if (rep >= 0 && rep < this.graph.nodeCount) {
      this.stopPlayback();
      this.selectedNodeId = rep;
      const path = reconstructPath(this.graph, rep);
      this.pathNodes = path.nodes;
      this.pathMoves = path.moves;
      this.boardPreview?.setPath(this.pathMoves);
      this.syncSelectionVisuals();
      this.renderSteps();
    }
    this.renderSccInspector(sccId);
  }

  private syncSelectionVisuals(): void {
    const step = this.boardPreview?.currentStep ?? this.pathNodes.length - 1;
    const cursorNode =
      this.pathNodes[Math.max(0, Math.min(this.pathNodes.length - 1, step))] ??
      this.selectedNodeId;
    const playerNode =
      this.playerTrace && this.playerTrace.nodeId >= 0
        ? this.playerTrace.nodeId
        : null;
    this.graphView?.setSelection(
      this.selectedNodeId,
      this.pathNodes,
      cursorNode,
      playerNode,
    );
  }

  private jumpStep(stepIdx: number): void {
    this.stopPlayback();
    if (!this.boardPreview) return;
    this.boardPreview.setStep(stepIdx);
    this.syncSelectionVisuals();
    this.renderSteps();
  }

  private stepPlayback(delta: number): void {
    if (!this.boardPreview) return;
    const next = this.boardPreview.currentStep + delta;
    if (next < 0 || next > this.pathMoves.length) return;
    this.boardPreview.setStep(next);
    this.syncSelectionVisuals();
    this.renderSteps();
  }

  private togglePlayback(): void {
    if (this.playTimer !== null) {
      this.stopPlayback();
      return;
    }
    if (!this.boardPreview || !this.graph) return;
    // 若当前选中起点（0 步），自动切到最优解终点并从第 0 步开始播放
    if (this.pathMoves.length === 0) {
      const optNode = this.findOptimalTargetNode();
      if (optNode > 0) {
        this.selectMicroNode(optNode);
      } else {
        return;
      }
    }
    if (this.boardPreview.currentStep >= this.pathMoves.length) {
      this.boardPreview.setStep(0, true);
      this.syncSelectionVisuals();
      this.renderSteps();
    }
    this.playBtn.textContent = "⏸ 暂停";
    this.playTimer = window.setInterval(() => {
      if (!this.boardPreview || this.disposed) {
        this.stopPlayback();
        return;
      }
      if (this.boardPreview.currentStep >= this.pathMoves.length) {
        this.stopPlayback();
        return;
      }
      this.boardPreview.setStep(this.boardPreview.currentStep + 1, false);
      this.syncSelectionVisuals();
      this.renderSteps();
    }, 260);
  }

  private findOptimalTargetNode(): number {
    const g = this.graph;
    if (!g || g.nodeCount <= 1) return -1;
    // 优先找落在最优解上的通关态或真循环点火态
    let bestWin = -1;
    let bestDist = Infinity;
    for (let u = 1; u < g.nodeCount; u++) {
      const fl = g.flags[u];
      const isTarget =
        (fl & NODE_FLAG_WIN) !== 0 || (fl & NODE_FLAG_WIN_LOOP_OUT) !== 0;
      if (isTarget && g.distFromStart[u] < bestDist) {
        bestDist = g.distFromStart[u];
        bestWin = u;
      }
    }
    if (bestWin > 0) return bestWin;
    // 无解/截断时退化为最远可达节点
    let farthest = 0;
    for (let u = 1; u < g.nodeCount; u++) {
      if (g.distFromStart[u] > g.distFromStart[farthest]) farthest = u;
    }
    return farthest;
  }

  private stopPlayback(): void {
    if (this.playTimer !== null) {
      window.clearInterval(this.playTimer);
      this.playTimer = null;
    }
    if (this.playBtn) this.playBtn.textContent = "▶ 播放";
  }

  private renderSteps(): void {
    const curStep = this.boardPreview?.currentStep ?? 0;
    const total = this.pathMoves.length;
    this.stepCounterEl.textContent = `${curStep} / ${total}`;
    if (total === 0) {
      const optLen = this.graph?.header.optimalLength ?? -1;
      this.stepsTextEl.textContent =
        optLen > 0
          ? `（起点状态，0 步 · 点「▶ 播放」自动演示 ${optLen} 步最优解）`
          : "（起点状态，0 步）";
      return;
    }
    this.stepsTextEl.innerHTML = "";
    this.pathMoves.forEach((dir, i) => {
      const span = document.createElement("span");
      span.className = "ssv-step-char";
      if (i + 1 === curStep) span.classList.add("cur");
      else if (i + 1 < curStep) span.classList.add("done");
      span.textContent = dir[0];
      span.title = `第 ${i + 1} 步`;
      span.addEventListener("click", () => this.jumpStep(i + 1));
      this.stepsTextEl.appendChild(span);
    });
  }

  private renderNodeInspector(): void {
    const g = this.graph;
    if (!g) return;
    const u = this.selectedNodeId;
    const dw = g.distToWin[u];
    const ds = g.distFromStart[u];
    const cid = g.scc[u];
    const fl = g.flags[u];

    const stateTag =
      (fl & NODE_FLAG_WIN) !== 0
        ? "★ 通关态"
        : (fl & NODE_FLAG_WIN_LOOP_OUT) !== 0
          ? "★ 真循环点火态"
          : dw >= 0
            ? "活态"
            : (fl & NODE_FLAG_CLIFF_ENTRY) !== 0
              ? "悬崖入口（必死）"
              : "必死态";

    const optLen = g.header.optimalLength;
    const detour = dw >= 0 && optLen >= 0 ? ds + dw - optLen : -1;
    const intuitionText =
      (fl & NODE_FLAG_INTUITION) === 0
        ? "否"
        : dw < 0
          ? "是（直觉踩坑死局）"
          : detour >= 4
            ? `是（直觉绕远 +${detour} 步）`
            : "是（正常顺手路径）";

    this.metaEl.innerHTML = `
      <div>节点 ID：<strong>#${u}</strong></div>
      <div>状态：<strong>${stateTag}</strong></div>
      <div>距起点：<strong>${ds}</strong></div>
      <div>距终局：<strong>${dw >= 0 ? dw : "∞ (死局)"}</strong></div>
      <div>所属 SCC：<strong>${cid >= 0 ? `#${cid} (${g.sccSize[cid]} 态)` : "无（死局）"}</strong></div>
      <div>最优解骨架：<strong>${(fl & NODE_FLAG_OPTIMAL) !== 0 ? "是" : "否"}</strong></div>
      <div>必经咽喉点：<strong>${(fl & NODE_FLAG_CHOKE) !== 0 ? "★ 是" : "否"}</strong></div>
      <div>直觉探索触及：<strong>${intuitionText}</strong></div>
    `;

    this.edgesEl.innerHTML = "";
    for (let d = 0; d < 4; d++) {
      const target = g.out[u * 4 + d];
      const btn = document.createElement("button");
      btn.className = "ssv-edge-btn";

      let label = "";
      let tagClass = "muted";
      if (target === EDGE_NONE) {
        label = "原地无变化";
        btn.disabled = true;
      } else if (target === EDGE_OUT_OF_SCOPE) {
        label = "超出范围";
        btn.disabled = true;
      } else if (target === EDGE_WIN_LOOP) {
        label = "真循环胜";
        tagClass = "win";
        btn.disabled = true;
      } else if (target === EDGE_DEAD_LOOP) {
        label = "真循环死";
        tagClass = "dead";
        btn.disabled = true;
      } else {
        const tWin = (g.flags[target] & NODE_FLAG_WIN) !== 0;
        const tLive = g.distToWin[target] >= 0;
        if (tWin) {
          label = `#${target} 通关`;
          tagClass = "win";
        } else if (tLive) {
          label = `#${target} (d=${g.distToWin[target]})`;
          tagClass = "live";
        } else {
          label = `#${target} ${dw >= 0 ? "悬崖死局" : "死局"}`;
          tagClass = dw >= 0 ? "cliff" : "dead";
        }
        btn.addEventListener("click", () => {
          this.selectMicroNode(target);
          this.graphView?.focusNode(target);
        });
      }

      btn.innerHTML = `<span>${EXPORT_DIR_LABELS[d]}</span><span class="ssv-edge-tag ${tagClass}">${label}</span>`;
      this.edgesEl.appendChild(btn);
    }
  }

  private renderSccInspector(sccId: number): void {
    const g = this.graph;
    if (!g) return;
    const fl = g.sccFlags[sccId];
    const dw = g.sccMinDistToWin[sccId];
    this.metaEl.innerHTML = `
      <div>宏观 SCC：<strong>#${sccId}</strong></div>
      <div>团块规模：<strong>${g.sccSize[sccId]} 态</strong></div>
      <div>最小距起点：<strong>${g.sccMinDistFromStart[sccId]}</strong></div>
      <div>最小距终局：<strong>${dw >= 0 ? dw : "∞"}</strong></div>
      <div>含终局：<strong>${(fl & SCC_FLAG_HAS_WIN) !== 0 ? "是" : "否"}</strong></div>
      <div>必经阶段：<strong>${(fl & SCC_FLAG_MANDATORY) !== 0 ? "★ 是" : "否"}</strong></div>
      <div>最优解经过：<strong>${(fl & SCC_FLAG_ON_OPTIMAL) !== 0 ? "是" : "否"}</strong></div>
      <div>悬崖出边数：<strong>${g.sccCliffOutCount[sccId]}</strong></div>
      <div>代表节点：<strong>#${g.sccRepNode[sccId]}</strong></div>
    `;
    this.edgesEl.innerHTML = "";
    const drillBtn = document.createElement("button");
    drillBtn.className = "ssv-drill-btn";
    drillBtn.textContent = `下钻查看 SCC #${sccId} 及相邻团块的微观状态`;
    drillBtn.addEventListener("click", () => {
      this.filterSccId = sccId;
      this.setScale("micro");
      this.graphView?.setFilters({
        intuitionOnly: this.intuitionOnly,
        corridorOnly: this.corridorOnly,
        hideDead: this.hideDead,
        showOptimal: this.showOptimal,
        showAllEdges: this.showAllEdges,
        filterSccId: sccId,
      });
      if (g.sccRepNode[sccId] >= 0) {
        this.selectMicroNode(g.sccRepNode[sccId]);
        this.graphView?.focusNode(g.sccRepNode[sccId]);
      }
      this.renderBanner();
    });
    this.edgesEl.appendChild(drillBtn);
  }

  private renderBanner(): void {
    const g = this.graph;
    this.statusBanner.innerHTML = "";
    if (!g) return;

    const addPill = (text: string, cls = "", onClick?: () => void) => {
      const el = document.createElement("div");
      el.className = `ssv-pill ${cls}`.trim();
      el.textContent = text;
      if (onClick) el.addEventListener("click", onClick);
      this.statusBanner.appendChild(el);
    };

    const sg = g.header.summary.stateGraph;
    addPill(
      `探索 ${sg.totalStates.toLocaleString()} 态 · 渲染 ${g.nodeCount.toLocaleString()} 态 · ${g.sccCount} SCC`,
    );
    if (g.header.prunedDeadStates > 0) {
      addPill(`已折叠 ${g.header.prunedDeadStates.toLocaleString()} 深层死局`);
    }
    if (g.header.truncated) {
      addPill(`截断视图（上限 ${g.header.maxStates.toLocaleString()}）`, "warn");
    }
    if (this.playerTrace && this.playerTrace.status === "outOfScope") {
      addPill("当前游玩状态超出导出/裁剪范围", "warn");
    } else if (this.playerTrace && this.playerTrace.status === "winLoop") {
      addPill("当前游玩已进入获胜真循环（定位在点火前态）", "action");
    } else if (this.playerTrace && this.playerTrace.status === "deadLoop") {
      addPill("当前游玩已进入非获胜真循环（定位在循环前态）", "warn");
    }
    if (this.filterSccId !== null) {
      addPill(`当前下钻：SCC #${this.filterSccId}（点击返回全图）`, "action", () => {
        this.filterSccId = null;
        this.graphView?.setFilters({
          intuitionOnly: this.intuitionOnly,
          corridorOnly: this.corridorOnly,
          hideDead: this.hideDead,
          showOptimal: this.showOptimal,
          showAllEdges: this.showAllEdges,
          filterSccId: null,
        });
        this.renderBanner();
      });
    }
  }

  private renderSummary(): void {
    const g = this.graph;
    if (!g) return;
    const sum = g.header.summary;
    const sg = sum.stateGraph;

    const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
    let html = `
      <div class="ssv-meta-grid">
        <div>最短步数：<strong>${g.header.optimalLength >= 0 ? g.header.optimalLength : "无解 / 未触达"}</strong></div>
        <div>活态率：<strong>${pct(sg.liveRatio)}</strong></div>
        <div>活 / 死态：<strong>${sg.liveStates} / ${sg.deadStates}</strong></div>
        <div>悬崖边占比：<strong>${pct(sg.cliffEdgeRatio)}</strong></div>
        <div>活态 SCC：<strong>${sg.liveSccCount}</strong></div>
        <div>最大 SCC：<strong>${sg.maxLiveSccSize}</strong></div>
      </div>
    `;

    if (sum.score) {
      const s = sum.score;
      const bar = (label: string, val: number) => `
        <div>
          <div style="display:flex;justify-content:space-between"><span>${label}</span><span>${val.toFixed(1)}/20</span></div>
          <div class="ssv-bar-track"><div class="ssv-bar-fill" style="width:${Math.min(100, (val / 20) * 100)}%"></div></div>
        </div>
      `;
      html += `
        <div style="margin-top:8px;display:flex;justify-content:space-between;font-size:12px">
          <span>结构总分：<strong style="color:#fad157">${s.total.toFixed(1)} / 100</strong></span>
          <span>误导副分 MIS：<strong style="color:#f59e0b">${(sum.misdirectionScore ?? 0).toFixed(1)} / 20</strong></span>
        </div>
        <div style="margin-top:4px;font-size:11px;color:#94a3b8">
          咽喉点：${sum.chokePoints ?? 0}（咽喉比 ${pct(sum.chokeRatio ?? 0)}）
        </div>
        <div class="ssv-score-bars">
          ${bar("密度", s.density)}
          ${bar("咽喉", s.bottleneck)}
          ${bar("终局", s.endgame)}
          ${bar("复用", s.depthReuse)}
          ${bar("干净", s.cleanliness)}
        </div>
      `;
    } else {
      html += `<div style="margin-top:8px;font-size:11px;color:#94a3b8">未评分（${g.header.truncated ? "截断视图跳过完整评分" : "当前图内无可达终局或评分超时"}）</div>`;
    }

    this.summaryEl.innerHTML = html;
  }

  private renderTooltip(info: HoverInfo | null): void {
    const g = this.graph;
    if (!info || !g) {
      this.tooltipEl.style.display = "none";
      return;
    }
    if (info.kind === "node") {
      const id = info.id;
      const dw = g.distToWin[id];
      const cid = g.scc[id];
      this.tooltipEl.textContent =
        `节点 #${id}\n距起点: ${g.distFromStart[id]}  距终局: ${dw >= 0 ? dw : "∞"}\nSCC: ${cid >= 0 ? `#${cid} (${g.sccSize[cid]}态)` : "死局"}`;
    } else {
      const c = info.id;
      const dw = g.sccMinDistToWin[c];
      this.tooltipEl.textContent =
        `SCC #${c} (${g.sccSize[c]} 态)\n最小距起点: ${g.sccMinDistFromStart[c]}  最小距终局: ${dw >= 0 ? dw : "∞"}\n悬崖出边: ${g.sccCliffOutCount[c]}`;
    }
    this.tooltipEl.style.left = `${info.x + 14}px`;
    this.tooltipEl.style.top = `${info.y + 14}px`;
    this.tooltipEl.style.display = "block";
  }
}
