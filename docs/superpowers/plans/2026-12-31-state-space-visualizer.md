# Parallel State-Space Visualizer (Dev Mode) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dev-mode (`import.meta.env.DEV`) 3D state-space visualizer to Parallel backed by C++ `parallel_solver --export-graph` (compact `.psg` binary + multithreaded 3D layout + SCC macro DAG) and a Three.js `Points`-shader + live `WorldRenderer` board preview overlay.

**Architecture:** The C++ solver runs a graph-first pipeline (`graph-export.cpp`) that performs bounded BFS up to `--max-graph-states`, computes `distToWin`, Tarjan live SCC, pre-prune `summary.stateGraph`, optional `--dead-depth` pruning with `parent`-chain rebuild, SCC condensation macro DAG, and multithreaded Barnes-Hut 3D layout, then serializes a zero-parse `.psg` v1 binary (`"PSG1"` + JSON header with embedded `levelJson` + aligned TypedArrays). A dev-only Vite middleware (`/__dev/state-space/*`) invokes `parallel_solver` on demand with mtime-keyed LRU caching. Inside the game, `import.meta.env.DEV` + dynamic `import()` mounts an isolated overlay with a dual-scale Three.js graph view (`Points` GLSL shader + edge LOD + macro SCC `InstancedMesh`) synced to a right-hand `WorldRenderer` board preview and step player.

**Tech Stack:** C++20 (CMake, Threads), TypeScript, Vite 8 dev plugin, Three.js (`^0.187.0`, already installed — zero new npm dependencies), Vitest, CTest.

**Spec:** `docs/superpowers/specs/2026-12-31-state-space-visualizer-design.md`

## Global Constraints

- Zero new npm dependencies (`three ^0.187.0` is already in `package.json`).
- Strict `import.meta.env.DEV` + dynamic `import()` isolation: `yarn build` (`dist/`) must contain zero visualizer or middleware code.
- Opening the overlay adds 2 auxiliary WebGL contexts (3D graph + board preview); closing (`Esc` or close button) must `dispose()` all GPU resources, listeners, and timers and restore background gameplay input cleanly.
- Default export cap is `300000` states (configurable via `--max-graph-states`), preserving partial BFS subgraphs on truncation (`truncated: true`).
- Existing `parallel_solver` CLI behavior, `--analyze` output, and all existing C++ and TS tests must remain green.

## Review Focus

- **Unwinnable / WIP levels (`liveStates == 0`) with `--dead-depth K`:** Must skip dead-sea pruning (`prunedDeadStates = 0`) and still export the reachable graph from node `0` with `optimalMoves = ""`, `optimalLength = -1`, `summary.score = null` (pinned in Task 1).
- **Truncated / pruned edge sentinel `-4` vs. no-op `-1`:** Player-history tracking must stay at `cur` on `-1` and report out-of-scope on `-4`, and `[N/E/S/W]` labels must distinguish blocked/no-op from truncated/pruned boundaries (pinned in Tasks 1 & 5).
- **Dead-sea pruning (`--dead-depth K`) `parent` integrity:** Every kept node must have an unbroken `parent` chain back to node `0` even when its original shortest-path parent was a deeper dead node (pinned in Task 1).
- **Path-traversal & missing solver binary in Vite dev middleware:** Requesting `../package.json` or non-`.json` paths must return HTTP 400; missing `parallel_solver` binary must return structured JSON error with build instructions (pinned in Task 4).
- **Corrupt / offline `.psg` import:** Bad magic header or truncated buffer must fail with a clear error instead of crashing; valid offline `.psg` with embedded `levelJson` must parse and preview without fetching any server path (pinned in Task 5).

---

### Task 1: C++ State Graph Export Engine (`graph-export.h/.cpp`)

**Files:**
- Create: `solver/src/analysis/graph-export.h`
- Create: `solver/src/analysis/graph-export.cpp`
- Modify: `solver/CMakeLists.txt` (add `src/analysis/graph-export.cpp` to `parallel_core` and `tests/test-graph-export.cpp` to `parallel_solver_tests`)
- Test: `solver/tests/test-graph-export.cpp`

**Interfaces:**
- Consumes: `RuleSet`, `World`, `runTurn`, `hasRealCycle`, `isSolved`, `packKey`, `unpackKeyInto`, `hashKey`, `keyEquals`, `analyzeLevel` (`solver/src/analysis/metrics.h`)
- Produces:
  ```cpp
  namespace parallel {
      constexpr int32_t kExportNoEdge = -1;
      constexpr int32_t kExportWinLoop = -2;
      constexpr int32_t kExportDeadLoop = -3;
      constexpr int32_t kExportOutOfScope = -4;

      constexpr uint8_t kNodeFlagWin = 1u << 0;
      constexpr uint8_t kNodeFlagOptimal = 1u << 1;
      constexpr uint8_t kNodeFlagWinLoopOut = 1u << 2;
      constexpr uint8_t kNodeFlagCliffEntry = 1u << 3;

      constexpr uint32_t kSccFlagHasWin = 1u << 0;
      constexpr uint32_t kSccFlagOnOptimal = 1u << 1;

      struct GraphExportOptions {
          size_t maxStates = 300000;
          int deadDepth = -1;       // < 0 disables dead-sea pruning
          bool computeLayout = true;
          int threads = 0;
          double analyzeTimeoutSeconds = 5.0;
          std::string levelPath;
          std::string levelJson;    // raw level JSON text embedded in .psg header
      };

      struct MacroEdge { uint32_t fromScc; uint32_t toScc; uint32_t count; };

      struct ExportedStateGraph {
          std::string levelPath;
          std::string levelJson;
          bool truncated = false;
          bool layoutComputed = false;
          size_t maxStates = 300000;
          size_t prunedDeadStates = 0;
          std::string optimalMoves;
          int optimalLength = -1;

          // Pre-prune summary (score/misdirection/choke optional)
          StateGraphAnalysis stateGraph;
          bool hasScoreSummary = false;
          ScoreBreakdown score;
          double misdirectionScore = 0.0;
          int chokePoints = 0;
          double chokeRatio = 0.0;

          // Micro node columnar arrays (size == nodeCount)
          std::vector<float> pos;           // nodeCount * 3
          std::vector<int32_t> out;         // nodeCount * 4 ([N,E,S,W])
          std::vector<int32_t> parent;      // nodeCount
          std::vector<int32_t> distToWin;   // nodeCount (-1 = dead)
          std::vector<int32_t> scc;         // nodeCount (-1 = dead)
          std::vector<uint16_t> distFromStart;
          std::vector<int8_t> parentMove;   // -1 or 0..3
          std::vector<uint8_t> flags;

          // Macro SCC condensation DAG (size == sccCount)
          std::vector<float> sccPos;        // sccCount * 3
          std::vector<uint32_t> sccSize;
          std::vector<int32_t> sccRepNode;
          std::vector<int32_t> sccMinDistToWin;
          std::vector<uint32_t> sccMinDistFromStart;
          std::vector<uint32_t> sccCliffOutCount;
          std::vector<uint32_t> sccFlags;
          std::vector<MacroEdge> macroEdges;
      };

      ExportedStateGraph buildExportedStateGraph(
          const LevelData &level, const RuleSet &rules,
          const GraphExportOptions &options = {});
  }
  ```

- [ ] **Step 1: Write failing unit tests in `solver/tests/test-graph-export.cpp`**

Cover:
1. `test_graph_export_basic_level`: Export `levels/1-1.json` with `computeLayout = false`. Assert `!g.truncated`, `g.parent.size() > 1`, `g.parent[0] == -1`, `g.optimalLength > 0`, `g.hasScoreSummary == true`, every node `u` has valid `parent` chain back to `0` matching `runTurn` replay, and `g.sccSize.size() >= 1` with sum of `sccSize` equal to `g.stateGraph.liveStates`.
2. `test_graph_export_truncation_uses_out_of_scope_sentinel`: Export `levels/1-1.json` with `maxStates = 8`. Assert `g.truncated == true`, `g.parent.size() == 8`, `!g.hasScoreSummary`, and at least one edge in `g.out` equals `kExportOutOfScope` (`-4`).
3. `test_graph_export_dead_depth_pruning_preserves_parent_chain_and_preprune_stats`: Export a level with deadlocks (e.g. `levels/4-1.json` or `levels/2-c2.json`) with `deadDepth = 0` and `deadDepth = -1`. Assert `pruned.stateGraph.totalStates == full.stateGraph.totalStates`, `pruned.stateGraph.liveRatio == full.stateGraph.liveRatio`, `pruned.parent.size() + pruned.prunedDeadStates == full.parent.size()`, every kept node walks `parent` cleanly back to `0`, and pruned boundary edges are `kExportOutOfScope` (`-4`).
4. `test_graph_export_unwinnable_skips_dead_depth`: Construct a tiny unwinnable level in-memory (player boxed in walls with unreachable flag), export with `deadDepth = 0`. Assert `g.parent.size() >= 1`, `g.prunedDeadStates == 0`, `g.optimalLength == -1`, `g.optimalMoves.empty()`, `!g.hasScoreSummary`.
5. `test_graph_export_loop_level_marks_win_loop_out`: Export a loop test level (`solver/tests/astar-levels/loop-goal.json`). Assert `g.optimalLength > 0`, at least one edge equals `kExportWinLoop` (`-2`), and its source node has `kNodeFlagWinLoopOut` set.

- [ ] **Step 2: Register `graph-export.cpp` and `test-graph-export.cpp` in `solver/CMakeLists.txt` and verify build fails**

Run: `cmake --build solver/build --target parallel_solver_tests -j`
Expected: FAIL (missing `graph-export.h` / `graph-export.cpp`).

- [ ] **Step 3: Implement `solver/src/analysis/graph-export.h` and `solver/src/analysis/graph-export.cpp`**

Implement `buildExportedStateGraph` following the 7-step graph-first pipeline in Spec §5.1:
- Bounded BFS with open-addressing hash table (`Key` deduplication), recording `out[4]`, `parent`, `parentMove`, `distFromStart`, `isWin`, loop sentinels `-2`/`-3`, and `-4` on truncation boundary.
- Reverse BFS for `distToWin` (seeded from `isWin` nodes at dist `0` and nodes with `-2` out-edge at dist `1`), iterative Tarjan SCC on live nodes (`distToWin >= 0`), cliff-edge & `kNodeFlagCliffEntry` marking, and pre-prune `StateGraphAnalysis` aggregation.
- Conditional dead-sea pruning (`deadDepth >= 0 && liveStates > 0`): multi-source BFS of depth `deadDepth` from all live states, then BFS from node `0` restricted to kept nodes to compact indices and rebuild unbroken `parent`/`parentMove`/`distFromStart`, remapping dropped targets to `-4`.
- Optimal path extraction from `distToWin[0]` (greedy step to `distToWin[v] == distToWin[u] - 1` or `-2` loop edge) and `kNodeFlagOptimal` marking (`distFromStart[u] + distToWin[u] == distToWin[0]`).
- SCC condensation macro DAG construction (`sccSize`, `sccRepNode` with min `distFromStart`, `sccMinDistToWin`, `sccMinDistFromStart`, `sccCliffOutCount`, `sccFlags`, deduplicated `macroEdges`).
- Bounded `analyzeLevel()` call only when `!truncated && optimalLength >= 0`, with `ablate = false`, `simulate = false`, `timeoutSeconds = options.analyzeTimeoutSeconds`.

- [ ] **Step 4: Build and run `parallel_solver_tests`**

Run: `cmake --build solver/build --target parallel_solver_tests -j && ./solver/build/parallel_solver_tests`
Expected: PASS (all existing + 5 new graph-export tests pass).

- [ ] **Step 5: Commit**

```bash
git add solver/CMakeLists.txt solver/src/analysis/graph-export.h solver/src/analysis/graph-export.cpp solver/tests/test-graph-export.cpp
git commit -m "feat(solver): add graph-first state-space export engine with SCC condensation and dead-sea pruning"
```

---

### Task 2: C++ Multithreaded 3D Barnes-Hut Layout & `.psg` v1 Binary Serializer

**Files:**
- Modify: `solver/src/analysis/graph-export.h`
- Modify: `solver/src/analysis/graph-export.cpp`
- Test: `solver/tests/test-graph-export.cpp`

**Interfaces:**
- Consumes: `ExportedStateGraph` from Task 1
- Produces:
  ```cpp
  namespace parallel {
      void computeGraphLayout3D(ExportedStateGraph &graph, int threads = 0);
      std::vector<uint8_t> serializePsgV1(const ExportedStateGraph &graph);
  }
  ```
  - `serializePsgV1` produces the exact `"PSG1"` little-endian binary format defined in Spec §5.1 (magic `"PSG1"`, `uint32` header length, UTF-8 JSON header containing `levelPath`, `levelJson`, `truncated`, `nodeCount`, `sccCount`, `macroEdgeCount`, `prunedDeadStates`, `optimalMoves`, `optimalLength`, `summary`, `layoutComputed`, 4-byte zero padding, micro arrays in exact spec order, 4-byte alignment if needed, macro SCC arrays in exact spec order).

- [ ] **Step 1: Add failing tests to `solver/tests/test-graph-export.cpp`**

Add:
1. `test_graph_layout_3d_finite_and_spread`: Export `levels/1-1.json` with `computeLayout = true`. Assert `g.layoutComputed == true`, `g.pos.size() == nodeCount * 3`, every coordinate in `g.pos` and `g.sccPos` is `std::isfinite`, and bounding box span > `0.5f`.
2. `test_psg_v1_binary_roundtrip`: Serialize `ExportedStateGraph` with `serializePsgV1(g)`. Assert bytes `0..3 == "PSG1"`, header JSON parses cleanly via `parseJson`, `header["nodeCount"] == nodeCount`, `header["levelJson"] == g.levelJson`, total byte length equals exact expected aligned offset + `nodeCount * 44` + `sccCount * 36` + `macroEdgeCount * 12`, and decoded `pos[0]`, `out[0..3]`, `parent[1]`, `distFromStart[0]`, `flags[0]`, `sccSize[0]` match `g` bit-for-bit.

- [ ] **Step 2: Run tests to verify failure**

Run: `cmake --build solver/build --target parallel_solver_tests -j`
Expected: FAIL (missing `computeGraphLayout3D` / `serializePsgV1`).

- [ ] **Step 3: Implement `computeGraphLayout3D` and `serializePsgV1` in `solver/src/analysis/graph-export.cpp`**

- Deterministic seeded initialization (`(distFromStart, sccAngle, localJitter)` cylindrical/spherical spread).
- Octree Barnes-Hut 3D repulsion (`theta = 0.8`, max depth 16, flat node pool to avoid heap churn) + spring attraction along valid `out[4]` edges + gentle Y-axis stratification toward `-distFromStart` + cooling damping; multithreaded over node chunks when `nodeCount >= 2048`. Adaptive iteration count: `<= 10000 ? 100 : (<= 100000 ? 55 : 30)`.
- Lightweight force layout for `sccPos` (exact O(S²) repulsion when `sccCount <= 1024`, Barnes-Hut otherwise).
- Wire `computeGraphLayout3D` into `buildExportedStateGraph` when `options.computeLayout == true`.
- Implement `serializePsgV1` writing little-endian primitives and exact 4-byte padding after JSON header and after micro byte arrays (`nodeCount * 44` is already 4-byte aligned).

- [ ] **Step 4: Build and run tests**

Run: `cmake --build solver/build --target parallel_solver_tests -j && ./solver/build/parallel_solver_tests`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add solver/src/analysis/graph-export.h solver/src/analysis/graph-export.cpp solver/tests/test-graph-export.cpp
git commit -m "feat(solver): add multithreaded 3D Barnes-Hut layout and PSG1 binary serializer"
```

---

### Task 3: C++ CLI `--export-graph` Integration

**Files:**
- Modify: `solver/src/cli/cli.cpp`
- Test: `solver/tests/test-cli.cpp`

**Interfaces:**
- Consumes: `buildExportedStateGraph`, `serializePsgV1`, `GraphExportOptions` (Tasks 1–2)
- Produces: CLI flags on `parallel_solver`:
  - `--export-graph`
  - `--max-graph-states <N>` (default `300000`, requires `--export-graph`)
  - `--dead-depth <K>` (default `-1`, integer `>= 0`, requires `--export-graph`)
  - `--no-layout` (requires `--export-graph`)
  - Compatible with `--out <file>` and `--threads <N>`; mutually exclusive with `--analyze`, `--play`, `--tui`, `--replay`, `--bench`, `--all-solution`, `--verify`, `--via`, `--state`, `--dump`, `--dump-final`, `--step`.

- [ ] **Step 1: Add failing CLI tests in `solver/tests/test-cli.cpp`**

Add tests invoking `runCli` (or `parallel_solver` via existing test helper in `test-cli.cpp`):
1. `--export-graph` with `--out <tmp.psg>` on `levels/1-1.json` exits `0` and writes a file starting with `"PSG1"`.
2. `--max-graph-states 10` without `--export-graph` returns non-zero exit code.
3. `--export-graph --analyze` returns non-zero exit code (mutual exclusion).
4. `--export-graph` with two level paths returns non-zero exit code (single-level only).

- [ ] **Step 2: Run CLI tests to verify failure**

Run: `cmake --build solver/build --target parallel_solver_tests -j && ./solver/build/parallel_solver_tests`
Expected: FAIL.

- [ ] **Step 3: Implement CLI parsing, validation, and binary output in `solver/src/cli/cli.cpp`**

- Parse `--export-graph`, `--max-graph-states`, `--dead-depth`, `--no-layout`; update bilingual usage help.
- Add mutual-exclusion checks matching existing `cli.cpp` style.
- Read raw level file bytes into `GraphExportOptions::levelJson`, call `buildExportedStateGraph` + `serializePsgV1`, write to `--out` in `std::ios::binary` mode or `std::cout.write(...)` (setting `_O_BINARY` on `_WIN32`).

- [ ] **Step 4: Build both `parallel_solver` and `parallel_solver_tests`, run `ctest`**

Run: `cmake --build solver/build -j && ctest --test-dir solver/build --output-on-failure`
Expected: PASS (100% tests pass, `solver/build/parallel_solver` updated).

- [ ] **Step 5: Commit**

```bash
git add solver/src/cli/cli.cpp solver/tests/test-cli.cpp
git commit -m "feat(solver): expose --export-graph CLI options and binary output"
```

---

### Task 4: Vite Dev Middleware (`/__dev/state-space/*`)

**Files:**
- Create: `src/dev/state-space/vite-plugin.ts`
- Modify: `vite.config.ts`
- Test: `src/dev/state-space/vite-plugin.test.ts`

**Interfaces:**
- Consumes: compiled `solver/build/parallel_solver` binary (Task 3), `levels/index.json`, `levels/ex/index.json`
- Produces:
  - `stateSpaceDevPlugin(repoRoot: string): Plugin` (uses `configureServer` only; `apply: "serve"` so it never runs during `vite build`)
  - Helper functions exported for unit testing:
    - `resolveSafeLevelPath(repoRoot: string, relPath: string): string | null`
    - `listAvailableLevels(repoRoot: string): DevLevelEntry[]`
    - `findSolverBinary(repoRoot: string): string | null`
  - HTTP endpoints in dev server:
    - `GET /__dev/state-space/levels` -> `{ levels: DevLevelEntry[] }`
    - `GET /__dev/state-space/graph?level=<relPath>&maxStates=<N>&deadDepth=<K>` -> `application/octet-stream` (`.psg` bytes) or HTTP 400/404/500 `{ error: string }`

- [ ] **Step 1: Write failing tests in `src/dev/state-space/vite-plugin.test.ts`**

Test:
1. `resolveSafeLevelPath` accepts `"levels/1-1.json"` and `"levels/ex/ex1-1.json"`, rejects `"../package.json"`, `"levels/../package.json"`, `"/etc/passwd"`, `"levels/1-1.txt"`.
2. `listAvailableLevels` returns entries from both main `levels/index.json` and `levels/ex/index.json` with `path`, `id`, `title`, `chapter`.
3. `findSolverBinary` locates `solver/build/parallel_solver` in this repo.

- [ ] **Step 2: Run Vitest to verify failure**

Run: `yarn test src/dev/state-space/vite-plugin.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/dev/state-space/vite-plugin.ts` and register in `vite.config.ts`**

- Implement `apply: "serve"` Vite plugin with `configureServer`.
- 6-entry LRU cache keyed by `${absPath}|${levelMtimeMs}|${solverMtimeMs}|${maxStates}|${deadDepth}`.
- Invoke `execFile(solverBin, [absPath, "--export-graph", "--max-graph-states", String(maxStates), ...(deadDepth >= 0 ? ["--dead-depth", String(deadDepth)] : [])], { encoding: "buffer", maxBuffer: 128 * 1024 * 1024, timeout: 30000 })`.
- If solver binary is missing, respond 503 with `{ error: "未找到 solver/build/parallel_solver，请先执行 cmake -S solver -B solver/build && cmake --build solver/build -j" }`.

- [ ] **Step 4: Run tests and typecheck**

Run: `yarn test src/dev/state-space/vite-plugin.test.ts && yarn tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/dev/state-space/vite-plugin.ts src/dev/state-space/vite-plugin.test.ts vite.config.ts
git commit -m "feat(dev): add Vite dev middleware for on-demand state-space graph export"
```

---

### Task 5: Frontend `.psg` Parser, Path Reconstruction, Player Tracking & Client Layouts

**Files:**
- Create: `src/dev/state-space/psg-model.ts`
- Test: `src/dev/state-space/psg-model.test.ts`

**Interfaces:**
- Consumes: `.psg` v1 binary format (Task 2), `Direction` (`src/core/direction.ts`)
- Produces:
  ```ts
  export const EDGE_NONE = -1;
  export const EDGE_WIN_LOOP = -2;
  export const EDGE_DEAD_LOOP = -3;
  export const EDGE_OUT_OF_SCOPE = -4;

  export const NODE_FLAG_WIN = 1;
  export const NODE_FLAG_OPTIMAL = 2;
  export const NODE_FLAG_WIN_LOOP_OUT = 4;
  export const NODE_FLAG_CLIFF_ENTRY = 8;

  export type ColorScheme = "distToWin" | "liveDead" | "scc" | "distFromStart";
  export type LayoutMode = "force" | "startLayers" | "winFunnel";

  export interface PsgGraph { /* header + zero-copy TypedArray views */ }
  export interface PathResult { nodes: number[]; moves: Direction[]; }
  export interface PlayerTraceResult {
    status: "found" | "outOfScope" | "winLoop" | "deadLoop";
    nodeId: number;       // last valid nodeId
    matchedSteps: number;
  }

  export function parsePsgV1(buffer: ArrayBuffer): PsgGraph;
  export function reconstructPath(graph: PsgGraph, nodeId: number): PathResult;
  export function tracePlayerPosition(graph: PsgGraph, moves: readonly Direction[]): PlayerTraceResult;
  export function computeLayeredPositions(graph: PsgGraph, mode: "startLayers" | "winFunnel"): Float32Array;
  export function computeNodeColors(graph: PsgGraph, scheme: ColorScheme): Float32Array;
  ```

- [ ] **Step 1: Write failing tests in `src/dev/state-space/psg-model.test.ts`**

Cover:
1. Rejects invalid magic (`"BAD!"`) and truncated `ArrayBuffer` with descriptive `Error`.
2. Parses a real `.psg` buffer produced by `solver/build/parallel_solver levels/1-1.json --export-graph` (or synthetic valid `"PSG1"` fixture + real solver smoke check): verifies `nodeCount`, `levelJson`, `sccCount`, and `reconstructPath` from a win node produces valid moves.
3. `tracePlayerPosition`: stays on `cur` when `out[cur*4 + dir] === -1` (no-op), returns `status: "outOfScope"` on `-4`, `"winLoop"` on `-2`, `"deadLoop"` on `-3`, and `"found"` with exact `nodeId` on normal transitions.
4. `computeLayeredPositions` (`"startLayers"` & `"winFunnel"`) and `computeNodeColors` (all 4 schemes) produce finite `Float32Array` of length `nodeCount * 3`.

- [ ] **Step 2: Run Vitest to verify failure**

Run: `yarn test src/dev/state-space/psg-model.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/dev/state-space/psg-model.ts`**

- Validate magic `"PSG1"`, header bounds, and exact byte length before constructing `Float32Array` / `Int32Array` / `Uint32Array` / `Uint16Array` / `Int8Array` / `Uint8Array` views over `buffer`.
- Implement `reconstructPath` (guarding against cycles with a `visited` limit `<= nodeCount`), `tracePlayerPosition` mapping `north=0, east=1, south=2, west=3`, `computeLayeredPositions` (Y = `-distFromStart` or `distToWin` with dead ring), and `computeNodeColors` (RGB `0..1`, golden-angle hue spacing for SCC).

- [ ] **Step 4: Run tests and typecheck**

Run: `yarn test src/dev/state-space/psg-model.test.ts && yarn tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/dev/state-space/psg-model.ts src/dev/state-space/psg-model.test.ts
git commit -m "feat(dev): add PSG1 binary parser, path reconstruction, and player trace model"
```

---

### Task 6: Three.js Dual-Scale 3D Graph View (`src/dev/state-space/graph-view.ts`)

**Files:**
- Create: `src/dev/state-space/graph-view.ts`

**Interfaces:**
- Consumes: `PsgGraph`, `ColorScheme`, `LayoutMode`, `computeLayeredPositions`, `computeNodeColors` (Task 5), `three`
- Produces:
  ```ts
  export type GraphScaleMode = "micro" | "macro";
  export interface GraphViewOptions {
    container: HTMLElement;
    onSelectNode: (nodeId: number) => void;
    onSelectScc: (sccId: number) => void;
    onHover?: (info: { kind: "node" | "scc"; id: number; x: number; y: number } | null) => void;
  }
  export class StateSpaceGraphView {
    constructor(options: GraphViewOptions);
    setGraph(graph: PsgGraph): void;
    setScaleMode(mode: GraphScaleMode): void;
    setLayoutMode(mode: LayoutMode): void;
    setColorScheme(scheme: ColorScheme): void;
    setFilters(filters: { hideDead: boolean; showOptimal: boolean; showAllEdges: boolean; filterSccId: number | null }): void;
    setSelection(nodeId: number | null, pathNodes: readonly number[], cursorNodeId: number | null, playerNodeId: number | null): void;
    focusNode(nodeId: number): void;
    focusScc(sccId: number): void;
    resize(): void;
    dispose(): void;
  }
  ```

- [ ] **Step 1: Implement `src/dev/state-space/graph-view.ts`**

Key implementation requirements from Spec §5.4:
- Single `THREE.WebGLRenderer` (antialiased, capped pixelRatio `<= 2`) with lightweight orbit camera (left-drag orbit, right/Shift-drag pan, wheel zoom, smooth lerp focus animation).
- **Micro mode**:
  - `THREE.Points` with custom GLSL `ShaderMaterial` (per-vertex `color`, `aVisible`, `aSize`; fragment shader renders soft antialiased glowing circle and `discard`s invisible points so toggling filters never reallocates geometry).
  - Marker sprites/rings for: start node (`0`), win / win-loop-out nodes, current player node (`◎`), selected node, and playback cursor node.
  - Edge LOD `THREE.LineSegments`: golden optimal edges, cyan selected-path edges, dark-red cliff edges (capped), local 2-hop neighborhood edges around selected node, plus optional general skeleton edges (`<= 15000` visible nodes automatically, or up to `120000` sampled edges when `showAllEdges` is toggled).
  - Fast screen-space nearest-point click picking over visible points (and throttled hover picking), no CPU sphere raycasting.
- **Macro SCC mode**:
  - `THREE.InstancedMesh` spheres (radius ∝ `log2(sccSize + 1)`) colored by `sccMinDistToWin` / SCC hue + `THREE.LineSegments` for `macroEdges` with direction color gradient + `Raycaster` picking for macro spheres.
- Clean `dispose()` releasing every geometry, material, render loop (`cancelAnimationFrame`), ResizeObserver, and calling `renderer.dispose()` + `renderer.domElement.remove()`.

- [ ] **Step 2: Run typecheck**

Run: `yarn tsc --noEmit`
Expected: PASS (zero errors).

- [ ] **Step 3: Commit**

```bash
git add src/dev/state-space/graph-view.ts
git commit -m "feat(dev): add Three.js dual-scale 3D state-space graph view with Points shader and SCC macro DAG"
```

---

### Task 7: Live Board Preview & Step Player (`src/dev/state-space/board-preview.ts`)

**Files:**
- Create: `src/dev/state-space/board-preview.ts`

**Interfaces:**
- Consumes: `parseLevel` (`src/core/level.ts`), `GameState` (`src/core/state.ts`), `runTurn` (`src/core/turn.ts`), `WorldRenderer` (`src/renderer/world.ts`), `level-views.ts` helpers, `theme.ts` (`makeTerrain`, `assignIdentityColors`, `MAP_TINTS`, `SIGNAL_COLORS`)
- Produces:
  ```ts
  export class BoardPreview {
    constructor(container: HTMLElement);
    loadLevel(levelJsonText: string): void;
    setPath(moves: readonly Direction[]): void;
    setStep(stepIndex: number): void;
    readonly stepCount: number;
    readonly currentStep: number;
    resize(): void;
    dispose(): void;
  }
  ```

- [ ] **Step 1: Implement `src/dev/state-space/board-preview.ts`**

- Reuse the exact `WorldRenderer` + `level-views.ts` rendering setup used by `CollectibleDemo` (silent, no HUD, full multi-map tiling, parabox windows, portals, doors, lamps, conveyors, oracle maps).
- When `setPath(moves)` is called, synchronously replay from initial `GameState` via `runTurn` and cache the `GameState[]` array (`length = moves.length + 1`).
- `setStep(i)` snaps/syncs the `WorldRenderer` to `cachedStates[i]` immediately (smoothly framed via `setViewportRequests`).
- `dispose()` stops its `requestAnimationFrame` loop, disposes `WorldRenderer`, and cleans up DOM.

- [ ] **Step 2: Run typecheck**

Run: `yarn tsc --noEmit`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/dev/state-space/board-preview.ts
git commit -m "feat(dev): add live WorldRenderer board preview and step cache for state-space viewer"
```

---

### Task 8: Dev Overlay Shell, Game Entry Hooks & End-to-End Verification

**Files:**
- Create: `src/dev/state-space/overlay.ts`
- Create: `src/dev/state-space/overlay.css`
- Modify: `src/ui/pages/level.ts` (track `moveHistory: Direction[]` alongside `history`, expose `devStateSpaceContext()`, bind `F9` under `import.meta.env.DEV`)
- Modify: `src/ui/pages/settings.ts` (add `状态空间` button to `dev` subpage under `import.meta.env.DEV`)

**Interfaces:**
- Consumes: `StateSpaceGraphView` (Task 6), `BoardPreview` (Task 7), `parsePsgV1`, `reconstructPath`, `tracePlayerPosition` (Task 5), Vite dev endpoints `/__dev/state-space/*` (Task 4)
- Produces:
  ```ts
  export interface OpenStateSpaceOptions {
    initialLevelPath?: string;
    playerMoves?: readonly Direction[];
  }
  export function openStateSpaceOverlay(options?: OpenStateSpaceOptions): Promise<void>;
  export function isStateSpaceOverlayOpen(): boolean;
  ```

- [ ] **Step 1: Implement `src/dev/state-space/overlay.css` and `src/dev/state-space/overlay.ts`**

- Dark minimalist theme matching Parallel's palette (`z-index` above game HUD).
- Top toolbar: level dropdown (from `/__dev/state-space/levels`), micro/macro toggle, layout selector (`力导向 / 距起点 / 终局漏斗`), color scheme selector (`距终局 / 活死悬崖 / SCC / 距起点`), dead-depth selector (`全量 / 留1层 / 留2层 / 仅活态`), max-states selector (`50K / 300K / 1M`), filter checkboxes (`隐藏死局 / 高亮最优解 / 全部边`), `定位当前状态` button, `导入 .psg` file input button, and `✕` close button.
- Left pane: `StateSpaceGraphView` + hover tooltip + legend + SCC drill-down pill (`返回全图` when filtered to a drilled-down SCC).
- Right pane: `BoardPreview` canvas, step string + playback bar (`|<`, `<`, `▶/⏸`, `>`, `>|`, syncing playback cursor on 3D graph), selected node/SCC metadata, `[N][E][S][W]` outgoing edge buttons with exact target labels (`活态 / 悬崖死局 / 通关 / 真循环胜 / 真循环死 / 原地无变化 / 超出范围`), and `summary` scoring card (displaying explored total, pruned dead count, rendered count, score breakdown, `MIS`, `liveRatio`, `cliffEdgeRatio`, `SCC`, `chokeRatio`, or clear `未评分` / `截断视图` badges).
- Capture-phase `keydown` guard while open so keys never leak to `LevelPage`/`SettingsPage`; `Esc` closes and calls `dispose()` on both views.

- [ ] **Step 2: Wire `LevelPage` (`src/ui/pages/level.ts`) and `SettingsPage` (`src/ui/pages/settings.ts`)**

- In `LevelPage`: maintain `private moveHistory: Direction[] = []` (push on move alongside `this.history.push`, pop on undo alongside `this.history.pop`, clear on reset); under `if (import.meta.env.DEV)`, bind `F9` (when not in modal/guide) to dynamically `import("../../dev/state-space/overlay")` and open with `{ initialLevelPath: ..., playerMoves: this.moveHistory }`.
- In `SettingsPage`: under `if (import.meta.env.DEV)`, add a `状态空间` button in the `dev` subpage bottom row (adjusting row spacing for 4 buttons at `y = 8.0`) calling dynamic `import("../../dev/state-space/overlay")` to open the overlay.

- [ ] **Step 3: Full verification suite**

Run:
1. `ctest --test-dir solver/build --output-on-failure` (all C++ tests pass)
2. `yarn test` (all TS unit tests pass)
3. `yarn tsc --noEmit` (clean TypeScript build)
4. `yarn build` and verify `grep -rn "state-space\|PSG1\|__dev/state-space" dist/` returns **zero** matches (production bundle 100% isolated!).

- [ ] **Step 4: Commit**

```bash
git add src/dev/state-space/overlay.ts src/dev/state-space/overlay.css src/ui/pages/level.ts src/ui/pages/settings.ts
git commit -m "feat(dev): integrate 3D state-space visualizer overlay into dev mode"
```
