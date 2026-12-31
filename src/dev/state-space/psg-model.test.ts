import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Direction } from "../../core/direction";
import {
  EDGE_DEAD_LOOP,
  EDGE_NONE,
  EDGE_OUT_OF_SCOPE,
  EDGE_WIN_LOOP,
  NODE_FLAG_WIN,
  computeLayeredPositions,
  computeNodeColors,
  parsePsgV1,
  reconstructPath,
  tracePlayerPosition,
  type ColorScheme,
  type PsgGraph,
} from "./psg-model";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function makeMinimalGraph(out: number[]): PsgGraph {
  const nodeCount = out.length / 4;
  return {
    header: {
      version: 1,
      levelPath: "synthetic",
      levelJson: "{}",
      truncated: false,
      layoutComputed: true,
      maxStates: 100,
      nodeCount,
      sccCount: 1,
      macroEdgeCount: 0,
      prunedDeadStates: 0,
      optimalMoves: "",
      optimalLength: -1,
      summary: {
        score: null,
        misdirectionScore: null,
        chokePoints: null,
        chokeRatio: null,
        stateGraph: {
          complete: true,
          truncated: false,
          totalStates: nodeCount,
          liveStates: nodeCount,
          deadStates: 0,
          winStates: 0,
          liveRatio: 1,
          cliffEdges: 0,
          cliffEdgeRatio: 0,
          cliffEntries: 0,
          liveSccCount: 1,
          maxLiveSccSize: nodeCount,
          optimalPhaseCount: 0,
          mandatoryPhases: 0,
        },
      },
    },
    nodeCount,
    sccCount: 1,
    macroEdgeCount: 0,
    pos: new Float32Array(nodeCount * 3),
    out: new Int32Array(out),
    parent: new Int32Array(nodeCount).fill(-1),
    distToWin: new Int32Array(nodeCount).fill(0),
    scc: new Int32Array(nodeCount).fill(0),
    distFromStart: new Uint16Array(nodeCount),
    parentMove: new Int8Array(nodeCount).fill(-1),
    flags: new Uint8Array(nodeCount),
    sccPos: new Float32Array(3),
    sccSize: new Uint32Array([nodeCount]),
    sccRepNode: new Int32Array([0]),
    sccMinDistToWin: new Int32Array([0]),
    sccMinDistFromStart: new Uint32Array([0]),
    sccCliffOutCount: new Uint32Array([0]),
    sccFlags: new Uint32Array([0]),
    macroEdges: new Uint32Array(0),
  };
}

describe("psg-model", () => {
  it("rejects invalid magic and truncated buffers", () => {
    const badMagic = new Uint8Array([66, 65, 68, 33, 2, 0, 0, 0, 123, 125]).buffer;
    expect(() => parsePsgV1(badMagic)).toThrow(/PSG1/);

    const tooShort = new Uint8Array([80, 83, 71, 49, 100, 0, 0, 0]).buffer;
    expect(() => parsePsgV1(tooShort)).toThrow(/截断|长度|truncated/i);

    // 有效魔数但 JSON 头部缺失字段或为负数计数
    const emptyHeaderJson = new TextEncoder().encode("{}");
    const emptyBuf = new ArrayBuffer(8 + emptyHeaderJson.length);
    const dv1 = new DataView(emptyBuf);
    new Uint8Array(emptyBuf, 0, 4).set([0x50, 0x53, 0x47, 0x31]);
    dv1.setUint32(4, emptyHeaderJson.length, true);
    new Uint8Array(emptyBuf, 8).set(emptyHeaderJson);
    expect(() => parsePsgV1(emptyBuf)).toThrow(/头部|version|nodeCount|无效/i);

    const negHeaderJson = new TextEncoder().encode(
      JSON.stringify({ version: 1, nodeCount: -5, sccCount: 0, macroEdgeCount: 0, summary: { stateGraph: {} } }),
    );
    const negBuf = new ArrayBuffer(8 + negHeaderJson.length);
    const dv2 = new DataView(negBuf);
    new Uint8Array(negBuf, 0, 4).set([0x50, 0x53, 0x47, 0x31]);
    dv2.setUint32(4, negHeaderJson.length, true);
    new Uint8Array(negBuf, 8).set(negHeaderJson);
    expect(() => parsePsgV1(negBuf)).toThrow(/nodeCount|非法|无效/i);
  });

  it("parses real PSG1 output from parallel_solver and reconstructs valid win path", () => {
    const solverBin = resolve(REPO_ROOT, "solver/build/parallel_solver");
    const levelAbs = resolve(REPO_ROOT, "levels/1-1.json");
    const raw = execFileSync(solverBin, [levelAbs, "--export-graph"], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const graph = parsePsgV1(ab);

    expect(graph.nodeCount).toBeGreaterThan(5);
    expect(graph.sccCount).toBeGreaterThanOrEqual(1);
    expect(graph.header.levelJson.length).toBeGreaterThan(20);
    expect(graph.header.optimalLength).toBeGreaterThan(0);

    let winNode = -1;
    for (let u = 0; u < graph.nodeCount; u++) {
      if ((graph.flags[u] & NODE_FLAG_WIN) !== 0) {
        winNode = u;
        break;
      }
    }
    expect(winNode).toBeGreaterThan(0);

    const path = reconstructPath(graph, winNode);
    expect(path.nodes[0]).toBe(0);
    expect(path.nodes[path.nodes.length - 1]).toBe(winNode);
    expect(path.moves.length).toBe(graph.distFromStart[winNode]);

    const traced = tracePlayerPosition(graph, path.moves);
    expect(traced.status).toBe("found");
    expect(traced.nodeId).toBe(winNode);
  });

  it("tracePlayerPosition distinguishes -1 no-op, -4 outOfScope, -2 winLoop, -3 deadLoop", () => {
    // 节点 0: N->1, E->-1(no-op), S->-4(out), W->-2(winLoop)
    // 节点 1: N->-3(deadLoop), E->-1, S->0, W->-1
    const g = makeMinimalGraph([
      1, EDGE_NONE, EDGE_OUT_OF_SCOPE, EDGE_WIN_LOOP,
      EDGE_DEAD_LOOP, EDGE_NONE, 0, EDGE_NONE,
    ]);

    expect(tracePlayerPosition(g, [Direction.East, Direction.North])).toEqual({
      status: "found",
      nodeId: 1,
      matchedSteps: 2,
    });
    expect(tracePlayerPosition(g, [Direction.South])).toEqual({
      status: "outOfScope",
      nodeId: 0,
      matchedSteps: 0,
    });
    expect(tracePlayerPosition(g, [Direction.West])).toEqual({
      status: "winLoop",
      nodeId: 0,
      matchedSteps: 0,
    });
    expect(tracePlayerPosition(g, [Direction.North, Direction.North])).toEqual({
      status: "deadLoop",
      nodeId: 1,
      matchedSteps: 1,
    });
  });

  it("computeLayeredPositions and computeNodeColors produce finite Float32Arrays", () => {
    const g = makeMinimalGraph([1, -1, -1, -1, -1, -1, 0, -1]);
    g.distFromStart[1] = 1;
    g.distToWin[0] = 2;
    g.distToWin[1] = -1;
    g.scc[1] = -1;

    for (const mode of ["startLayers", "winFunnel"] as const) {
      const pos = computeLayeredPositions(g, mode);
      expect(pos.length).toBe(g.nodeCount * 3);
      for (const v of pos) expect(Number.isFinite(v)).toBe(true);
    }

    const schemes: ColorScheme[] = ["intuition", "distToWin", "liveDead", "scc", "distFromStart"];
    for (const s of schemes) {
      const colors = computeNodeColors(g, s);
      expect(colors.length).toBe(g.nodeCount * 3);
      for (const v of colors) {
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});
