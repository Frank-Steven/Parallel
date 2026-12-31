import { Direction } from "../../core/direction";

export const EDGE_NONE = -1;
export const EDGE_WIN_LOOP = -2;
export const EDGE_DEAD_LOOP = -3;
export const EDGE_OUT_OF_SCOPE = -4;

export const NODE_FLAG_WIN = 1 << 0;
export const NODE_FLAG_OPTIMAL = 1 << 1;
export const NODE_FLAG_WIN_LOOP_OUT = 1 << 2;
export const NODE_FLAG_CLIFF_ENTRY = 1 << 3;
export const NODE_FLAG_CHOKE = 1 << 4;
export const NODE_FLAG_INTUITION = 1 << 5;

export const SCC_FLAG_HAS_WIN = 1 << 0;
export const SCC_FLAG_ON_OPTIMAL = 1 << 1;
export const SCC_FLAG_MANDATORY = 1 << 2;

export type ColorScheme =
  | "intuition"
  | "distToWin"
  | "liveDead"
  | "scc"
  | "distFromStart";
export type LayoutMode = "force" | "startLayers" | "winFunnel";

export const EXPORT_DIR_ORDER: readonly Direction[] = [
  Direction.North,
  Direction.East,
  Direction.South,
  Direction.West,
];

export const EXPORT_DIR_LABELS: readonly string[] = ["N", "E", "S", "W"];

export interface PsgScoreSummary {
  total: number;
  density: number;
  bottleneck: number;
  endgame: number;
  depthReuse: number;
  cleanliness: number;
}

export interface PsgStateGraphStats {
  complete: boolean;
  truncated: boolean;
  totalStates: number;
  liveStates: number;
  deadStates: number;
  winStates: number;
  liveRatio: number;
  cliffEdges: number;
  cliffEdgeRatio: number;
  cliffEntries: number;
  liveSccCount: number;
  maxLiveSccSize: number;
  optimalPhaseCount: number;
  mandatoryPhases: number;
}

export interface PsgHeader {
  version: number;
  levelPath: string;
  levelJson: string;
  truncated: boolean;
  layoutComputed: boolean;
  maxStates: number;
  nodeCount: number;
  sccCount: number;
  macroEdgeCount: number;
  prunedDeadStates: number;
  optimalMoves: string;
  optimalLength: number;
  summary: {
    score: PsgScoreSummary | null;
    misdirectionScore: number | null;
    chokePoints: number | null;
    chokeRatio: number | null;
    stateGraph: PsgStateGraphStats;
  };
}

export interface PsgGraph {
  readonly header: PsgHeader;
  readonly nodeCount: number;
  readonly sccCount: number;
  readonly macroEdgeCount: number;

  readonly pos: Float32Array;
  readonly out: Int32Array;
  readonly parent: Int32Array;
  readonly distToWin: Int32Array;
  readonly scc: Int32Array;
  readonly distFromStart: Uint16Array;
  readonly parentMove: Int8Array;
  readonly flags: Uint8Array;

  readonly sccPos: Float32Array;
  readonly sccSize: Uint32Array;
  readonly sccRepNode: Int32Array;
  readonly sccMinDistToWin: Int32Array;
  readonly sccMinDistFromStart: Uint32Array;
  readonly sccCliffOutCount: Uint32Array;
  readonly sccFlags: Uint32Array;
  readonly macroEdges: Uint32Array;
}

export interface PathResult {
  nodes: number[];
  moves: Direction[];
}

export interface PlayerTraceResult {
  status: "found" | "outOfScope" | "winLoop" | "deadLoop";
  nodeId: number;
  matchedSteps: number;
}

export function directionToExportIndex(dir: Direction): number {
  switch (dir) {
    case Direction.North:
      return 0;
    case Direction.East:
      return 1;
    case Direction.South:
      return 2;
    case Direction.West:
      return 3;
  }
}

export function parsePsgV1(buffer: ArrayBuffer): PsgGraph {
  if (buffer.byteLength < 8) {
    throw new Error("PSG1 数据截断：文件长度不足 8 字节");
  }
  const bytes = new Uint8Array(buffer);
  if (
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x53 ||
    bytes[2] !== 0x47 ||
    bytes[3] !== 0x31
  ) {
    throw new Error("无效的状态图文件头：期望魔数 PSG1");
  }

  const view = new DataView(buffer);
  const headerLen = view.getUint32(4, true);
  if (8 + headerLen > buffer.byteLength) {
    throw new Error("PSG1 数据截断：JSON 头部超出缓冲区长度");
  }

  const headerText = new TextDecoder("utf-8").decode(
    new Uint8Array(buffer, 8, headerLen),
  );
  const parsed = JSON.parse(headerText) as Partial<PsgHeader> | null;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("无效的 PSG1 JSON 头部");
  }
  if (parsed.version !== 1) {
    throw new Error(`不支持的 PSG1 头部 version：${String(parsed.version)}`);
  }
  const isNonNegInt = (v: unknown): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= 0;
  if (
    !isNonNegInt(parsed.nodeCount) ||
    !isNonNegInt(parsed.sccCount) ||
    !isNonNegInt(parsed.macroEdgeCount)
  ) {
    throw new Error("无效的 PSG1 头部计数：nodeCount/sccCount/macroEdgeCount 必须为非负整数");
  }
  if (!parsed.summary || typeof parsed.summary !== "object" || !parsed.summary.stateGraph) {
    throw new Error("无效的 PSG1 头部：缺少 summary.stateGraph");
  }
  const header = parsed as PsgHeader;
  const N = header.nodeCount;
  const S = header.sccCount;
  const E = header.macroEdgeCount;

  let offset = (8 + headerLen + 3) & ~3;
  const expectedBytes = offset + N * 44 + S * 36 + E * 12;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(
      `PSG1 数据截断：期望至少 ${expectedBytes} 字节，实际仅 ${buffer.byteLength} 字节`,
    );
  }

  const pos = new Float32Array(buffer, offset, N * 3);
  offset += N * 12;
  const out = new Int32Array(buffer, offset, N * 4);
  offset += N * 16;
  const parent = new Int32Array(buffer, offset, N);
  offset += N * 4;
  const distToWin = new Int32Array(buffer, offset, N);
  offset += N * 4;
  const scc = new Int32Array(buffer, offset, N);
  offset += N * 4;
  const distFromStart = new Uint16Array(buffer, offset, N);
  offset += N * 2;
  const parentMove = new Int8Array(buffer, offset, N);
  offset += N;
  const flags = new Uint8Array(buffer, offset, N);
  offset += N;

  const sccPos = new Float32Array(buffer, offset, S * 3);
  offset += S * 12;
  const sccSize = new Uint32Array(buffer, offset, S);
  offset += S * 4;
  const sccRepNode = new Int32Array(buffer, offset, S);
  offset += S * 4;
  const sccMinDistToWin = new Int32Array(buffer, offset, S);
  offset += S * 4;
  const sccMinDistFromStart = new Uint32Array(buffer, offset, S);
  offset += S * 4;
  const sccCliffOutCount = new Uint32Array(buffer, offset, S);
  offset += S * 4;
  const sccFlags = new Uint32Array(buffer, offset, S);
  offset += S * 4;
  const macroEdges = new Uint32Array(buffer, offset, E * 3);

  return {
    header,
    nodeCount: N,
    sccCount: S,
    macroEdgeCount: E,
    pos,
    out,
    parent,
    distToWin,
    scc,
    distFromStart,
    parentMove,
    flags,
    sccPos,
    sccSize,
    sccRepNode,
    sccMinDistToWin,
    sccMinDistFromStart,
    sccCliffOutCount,
    sccFlags,
    macroEdges,
  };
}

export function reconstructPath(graph: PsgGraph, nodeId: number): PathResult {
  if (nodeId < 0 || nodeId >= graph.nodeCount) {
    return { nodes: [], moves: [] };
  }
  const nodes: number[] = [];
  const moves: Direction[] = [];
  let cur = nodeId;
  let guard = 0;

  while (cur >= 0 && guard <= graph.nodeCount) {
    nodes.push(cur);
    if (cur === 0) break;
    const mv = graph.parentMove[cur];
    const p = graph.parent[cur];
    if (mv < 0 || mv >= 4 || p < 0 || p >= graph.nodeCount) break;
    moves.push(EXPORT_DIR_ORDER[mv]);
    cur = p;
    guard++;
  }

  nodes.reverse();
  moves.reverse();
  return { nodes, moves };
}

export function tracePlayerPosition(
  graph: PsgGraph,
  moves: readonly Direction[],
): PlayerTraceResult {
  if (graph.nodeCount === 0) {
    return { status: "outOfScope", nodeId: -1, matchedSteps: 0 };
  }
  let cur = 0;
  for (let i = 0; i < moves.length; i++) {
    const dirIdx = directionToExportIndex(moves[i]);
    const next = graph.out[cur * 4 + dirIdx];
    if (next === EDGE_NONE) {
      continue;
    }
    if (next === EDGE_OUT_OF_SCOPE) {
      return { status: "outOfScope", nodeId: cur, matchedSteps: i };
    }
    if (next === EDGE_WIN_LOOP) {
      return { status: "winLoop", nodeId: cur, matchedSteps: i };
    }
    if (next === EDGE_DEAD_LOOP) {
      return { status: "deadLoop", nodeId: cur, matchedSteps: i };
    }
    if (next < 0 || next >= graph.nodeCount) {
      return { status: "outOfScope", nodeId: cur, matchedSteps: i };
    }
    cur = next;
  }
  return { status: "found", nodeId: cur, matchedSteps: moves.length };
}

const GOLDEN_ANGLE = 2.39996322972865332;

export function computeLayeredPositions(
  graph: PsgGraph,
  mode: "startLayers" | "winFunnel",
): Float32Array {
  const N = graph.nodeCount;
  const out = new Float32Array(N * 3);
  if (N === 0) return out;

  if (mode === "startLayers") {
    let maxDist = 1;
    for (let i = 0; i < N; i++) {
      if (graph.distFromStart[i] > maxDist) maxDist = graph.distFromStart[i];
    }
    const counts = new Uint32Array(maxDist + 1);
    const seen = new Uint32Array(maxDist + 1);
    for (let i = 0; i < N; i++) counts[graph.distFromStart[i]]++;

    const yScale = 2.0;
    const midY = (maxDist * yScale) * 0.5;
    for (let i = 0; i < N; i++) {
      const d = graph.distFromStart[i];
      const idx = seen[d]++;
      const total = counts[d];
      const cid = graph.scc[i];
      const angle = (cid >= 0 ? cid * GOLDEN_ANGLE : 0) + idx * GOLDEN_ANGLE;
      const r =
        total <= 1
          ? 0
          : (cid >= 0 ? 0.8 : 1.35) * Math.sqrt(idx + 1) * 0.85;
      out[i * 3 + 0] = Math.cos(angle) * r;
      out[i * 3 + 1] = midY - d * yScale;
      out[i * 3 + 2] = Math.sin(angle) * r;
    }
    return out;
  }

  // winFunnel: 活态 Y = distToWin（终局在底 0，起点在上），
  // 必死态沿父链继承跌落时的方位角，像钟乳石/瀑布一样挂在对应悬崖外侧向下垂落
  let maxWinDist = 1;
  for (let i = 0; i < N; i++) {
    if (graph.distToWin[i] > maxWinDist) maxWinDist = graph.distToWin[i];
  }
  const liveSeen = new Uint32Array(maxWinDist + 1);
  const yScale = 2.0;
  const midY = maxWinDist * yScale * 0.5;
  const angles = new Float32Array(N);
  const radii = new Float32Array(N);
  const cliffDepth = new Uint16Array(N);

  // 先排布所有活态（从外向内收敛到底部终局）
  let maxLiveRadius = 4.0;
  for (let i = 0; i < N; i++) {
    const dw = graph.distToWin[i];
    if (dw < 0) continue;
    const idx = liveSeen[dw]++;
    const ang = idx * GOLDEN_ANGLE;
    const r = idx === 0 && dw === 0 ? 0 : Math.sqrt(idx + 1) * 0.72;
    angles[i] = ang;
    radii[i] = r;
    if (r > maxLiveRadius) maxLiveRadius = r;
    out[i * 3 + 0] = Math.cos(ang) * r;
    out[i * 3 + 1] = dw * yScale - midY;
    out[i * 3 + 2] = Math.sin(ang) * r;
  }

  // 再按 BFS 序排布必死态：继承父节点角度并沿外侧向下垂落，避免跨圆盘乱拉弦线
  const deadRingStart = maxLiveRadius + 2.8;
  for (let i = 0; i < N; i++) {
    if (graph.distToWin[i] >= 0) continue;
    const p = graph.parent[i];
    const hasParent = p >= 0 && p < N;
    const pIsLive = hasParent && graph.distToWin[p] >= 0;
    const depth = pIsLive ? 1 : hasParent ? cliffDepth[p] + 1 : 1;
    cliffDepth[i] = depth;

    const jitter = (((i * 2654435761) >>> 0) / 4294967296 - 0.5) * 0.28;
    const ang = hasParent ? angles[p] + jitter : i * GOLDEN_ANGLE;
    angles[i] = ang;

    const baseR = pIsLive ? Math.max(radii[p] + 2.4, deadRingStart) : hasParent ? radii[p] + 0.55 : deadRingStart;
    const r = Math.min(baseR, deadRingStart + 18);
    radii[i] = r;

    const pY = hasParent ? out[p * 3 + 1] : 0;
    const y = pY - (pIsLive ? 1.4 : 0.75);
    out[i * 3 + 0] = Math.cos(ang) * r;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = Math.sin(ang) * r;
  }
  return out;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 1) + 1) % 1;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue * 6) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  const seg = Math.floor(hue * 6);
  if (seg === 0) [r, g, b] = [c, x, 0];
  else if (seg === 1) [r, g, b] = [x, c, 0];
  else if (seg === 2) [r, g, b] = [0, c, x];
  else if (seg === 3) [r, g, b] = [0, x, c];
  else if (seg === 4) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [r + m, g + m, b + m];
}

function lerpColor(
  t: number,
  c0: readonly [number, number, number],
  c1: readonly [number, number, number],
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [
    c0[0] + (c1[0] - c0[0]) * k,
    c0[1] + (c1[1] - c0[1]) * k,
    c0[2] + (c1[2] - c0[2]) * k,
  ];
}

export function computeNodeColors(
  graph: PsgGraph,
  scheme: ColorScheme,
): Float32Array {
  const N = graph.nodeCount;
  const colors = new Float32Array(N * 3);
  if (N === 0) return colors;

  let maxWinDist = 1;
  let maxStartDist = 1;
  for (let i = 0; i < N; i++) {
    if (graph.distToWin[i] > maxWinDist) maxWinDist = graph.distToWin[i];
    if (graph.distFromStart[i] > maxStartDist) {
      maxStartDist = graph.distFromStart[i];
    }
  }

  const GOLD: [number, number, number] = [1.0, 0.89, 0.36];
  const CHOKE_BRIGHT: [number, number, number] = [1.0, 0.98, 0.72];
  const TEAL: [number, number, number] = [0.22, 0.94, 0.86];
  const DEEP_BLUE: [number, number, number] = [0.34, 0.58, 1.0];
  const DEAD_RED: [number, number, number] = [0.94, 0.28, 0.32];
  const CLIFF_ORANGE: [number, number, number] = [1.0, 0.62, 0.18];
  const DEAD_GRAY: [number, number, number] = [0.44, 0.46, 0.54];
  const INTUITION_MAGENTA: [number, number, number] = [0.94, 0.26, 0.98];
  const INTUITION_TRAP: [number, number, number] = [1.0, 0.36, 0.14];
  const INTUITION_SMOOTH: [number, number, number] = [0.46, 0.78, 1.0];
  const BG_LIVE: [number, number, number] = [0.16, 0.38, 0.52];
  const BG_DEAD: [number, number, number] = [0.22, 0.14, 0.2];
  const optLen = graph.header.optimalLength;

  for (let i = 0; i < N; i++) {
    const fl = graph.flags[i];
    const dw = graph.distToWin[i];
    let rgb: [number, number, number];

    if (scheme === "intuition") {
      if ((fl & NODE_FLAG_CHOKE) !== 0 || (fl & NODE_FLAG_WIN) !== 0 || (fl & NODE_FLAG_WIN_LOOP_OUT) !== 0) {
        rgb = CHOKE_BRIGHT;
      } else if ((fl & NODE_FLAG_OPTIMAL) !== 0) {
        rgb = GOLD;
      } else if ((fl & NODE_FLAG_INTUITION) !== 0) {
        if (dw < 0) {
          rgb = INTUITION_TRAP;
        } else {
          const detour = optLen >= 0 ? graph.distFromStart[i] + dw - optLen : 0;
          // 只有明显绕远（>= +4 步）才算误导区；顺手多走 1-3 步通关只是正常次优路径
          rgb = detour >= 4 ? INTUITION_MAGENTA : INTUITION_SMOOTH;
        }
      } else {
        rgb = dw >= 0 ? BG_LIVE : BG_DEAD;
      }
    } else if (scheme === "distToWin") {
      if (dw < 0) {
        rgb = (fl & NODE_FLAG_CLIFF_ENTRY) !== 0 ? CLIFF_ORANGE : DEAD_RED;
      } else {
        const t = dw / maxWinDist;
        rgb =
          t < 0.45
            ? lerpColor(t / 0.45, GOLD, TEAL)
            : lerpColor((t - 0.45) / 0.55, TEAL, DEEP_BLUE);
      }
    } else if (scheme === "liveDead") {
      if ((fl & NODE_FLAG_WIN) !== 0 || (fl & NODE_FLAG_WIN_LOOP_OUT) !== 0) {
        rgb = GOLD;
      } else if (dw < 0) {
        rgb = (fl & NODE_FLAG_CLIFF_ENTRY) !== 0 ? CLIFF_ORANGE : DEAD_RED;
      } else {
        rgb = TEAL;
      }
    } else if (scheme === "scc") {
      const cid = graph.scc[i];
      if (cid < 0) {
        rgb = DEAD_GRAY;
      } else {
        const h = (cid * 0.618033988749895) % 1;
        rgb = hslToRgb(h, 0.72, 0.6);
      }
    } else {
      const t = graph.distFromStart[i] / maxStartDist;
      rgb =
        t < 0.5
          ? lerpColor(t * 2, [0.3, 0.92, 0.85], [0.42, 0.56, 0.96])
          : lerpColor((t - 0.5) * 2, [0.42, 0.56, 0.96], [0.88, 0.42, 0.76]);
    }

    colors[i * 3 + 0] = rgb[0];
    colors[i * 3 + 1] = rgb[1];
    colors[i * 3 + 2] = rgb[2];
  }

  return colors;
}
