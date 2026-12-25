# End Poem One-Take Vignettes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the post-finale `EndPoem` (`src/ui/end-poem.ts`) into a one-take continuous scroll with full-poem top/bottom gradual fade, 5 embedded real-`core` mechanic vignettes (mirror, signal/door, map-cut, parabox, clone/loop) that pause briefly at screen center, subtle cosmic-section margin choreography + timeline ambiance, a `1-1` finale island, and a symmetric two-character curtain-call flanking「醒来。」.

**Architecture:** Use a hybrid architecture: embedded mechanic islands (Acts 1–5 & 7) run as miniature `LevelData` instances driven by the existing pure-TS `src/core/` rules engine (`parseLevel` + `GameState.fromLevel` + `runTurn`) via a reusable `VignetteRunner`, while inter-island transitions, Act 6 cosmic margin choreography, and Act 8 curtain-call use `Stage` + `WorldRenderer` lightweight animation. Strict single-island-on-screen spacing guarantees zero conflict with `WorldRenderer`'s single-active-level device model and `LayerPool` (31 layers), and off-screen advance/catch-up handoffs avoid any closed-room or cut-character continuity breaks.

**Tech Stack:** TypeScript, Three.js (`WorldRenderer`), pure-TS `src/core/` rules engine, DOM/CSS (`src/ui/end-poem.ts`, `src/ui/ui.css`), Vitest.

**Spec:** [docs/superpowers/specs/2026-12-25-end-poem-vignettes-design.md](file:///Users/zhouc_yu/Code/parallel/docs/superpowers/specs/2026-12-25-end-poem-vignettes-design.md)

## Global Constraints

- One-take continuous camera flow: no blackout screen cuts during `EndPoem`; no `devWarn` triggered during off-screen terrain swaps.
- Pure-watch interaction only: any key / click toggles `1×` ↔ `4×` speed; `back` key skips to「（一起）醒来。」+ curtain-call.
- No changes to `src/core/` game rules; read-only reuse of `parseLevel`, `GameState.fromLevel`, `runTurn`, and signal/parabox queries.
- At most ONE active vignette island on screen at any time (`>= viewportCells + HANDOFF_BUFFER` vertical spacing between consecutive islands).
- Primary maps of every vignette island have total horizontal width `<= 9` cells (matching `1-1`'s 9×7 upper bound); parabox hidden inner maps sit off-screen horizontally (`x = cx + 80`) so only the parabox observation recorder sees them.
- Background music `p003` plays continuously; vignette SFX must be muted during `4×` fast-forward and `skip()`.
- Before `onDone()` exits to level select, all temporary level objects are cleared and both stage characters are restored to visible + `IDENTITY_ORIENTATION`.

## Review Focus

1. **Viewport resize mid-poem (desktop ↔ narrow/portrait):** Gap heights and active island world-center coordinates must recompute cleanly without putting two islands on screen at once or desyncing DOM gaps from WebGL islands. (Pinned in Task 5)
2. **`skip()` invoked mid-vignette (during `approaching`, `playing`, or after Act 2 character cut):** Must cancel active `fadeOutMap`, unmount level objects, restore both characters' visibility and `IDENTITY_ORIENTATION`, and place them cleanly at Act 8 curtain-call stations with zero ghost terrain. (Pinned in Task 3 & Task 5)
3. **`4×` speed toggled mid-vignette:** Step intervals, center-pause hold timers, and character sprint speed must rescale immediately without skipping scripted steps, stalling, or double-triggering an island. (Pinned in Task 3 & Task 5)
4. **Act 2 character cut + Act 3 map cut followed by Act 4 parabox:** Cut characters must be restored on unmount, Act 3's cut map layer must not linger as a ghost map, and Act 4's hidden inner map at `cx + 80` must stay outside wide viewports. (Pinned in Task 1, Task 2 & Task 3)
5. **`dispose()` called mid-animation or mid-fade:** All timers, `fadeOutMap` tweens, DOM nodes, and event listeners must be cleaned up with no leaked callbacks or thrown errors. (Pinned in Task 1 & Task 5)

---

### Task 1: `WorldRenderer` Off-Screen Terrain Swap, Object Clear, and Direct-Mode Map Fade-Out

**Files:**
- Modify: `src/renderer/world.ts` (`setTerrains`, new `clearLevelObjects`, new `fadeOutMap`, tick loop & `dispose`)
- Test: `src/renderer/world-vignette.test.ts`

**Interfaces:**
- Consumes: existing `WorldRenderer` (`mapViews`, `mapLayers`, `rig`, `entities`, `deviceGroups`, `flagsGroups`, `conveyorGroups`, `portalGroups`, `paraboxRigs`, `devWarn`)
- Produces:
  - `WorldRenderer.setTerrains(terrains: TerrainSpec[], options?: { offscreen?: boolean }): void`
  - `WorldRenderer.clearLevelObjects(): void`
  - `WorldRenderer.fadeOutMap(mapId: string, durationMs?: number): void`

- [ ] **Step 1: Write failing unit tests for map fade-out helper and off-screen swap option**

Create `src/renderer/world-vignette.test.ts` testing:
- `fadeOutMap` progress math / material opacity interpolation from `1` to `0` over `durationMs`, hiding the map layer on completion, and cancellation when `setTerrains` or `dispose` runs mid-fade.
- `setTerrains(terrains, { offscreen: true })` does not emit the blackout `devWarn` even when `blackout.value() < 0.98`.
- `clearLevelObjects()` clears boxes, paraboxes, keys, flags, conveyors, portals, and devices while preserving registered player entities.

- [ ] **Step 2: Run test to verify it fails**

Run: `yarn test src/renderer/world-vignette.test.ts`
Expected: FAIL (missing `clearLevelObjects` / `fadeOutMap` / `offscreen` option).

- [ ] **Step 3: Implement `offscreen` option on `setTerrains`, `clearLevelObjects()`, and `fadeOutMap()` in `src/renderer/world.ts`**

- In `setTerrains(terrains: TerrainSpec[], options?: { offscreen?: boolean })`: guard `devWarn` with `!options?.offscreen`, and cancel/clear any active `mapFades` before disposing old `mapViews`.
- Add `clearLevelObjects(): void`: dispose and clear `deviceGroups`, `doorRigs`, `plateRigs`, `switchRigs`, `lampRigs`, `keyholeRigs`, `sourceLamps`, `signalStrips`, `flagsGroups`, `conveyorGroups`, `conveyorBelts`, `portalGroups`, `portalMarks`, `paraboxRigs`, and remove all non-player entries from `entities` (keeping players intact).
- Add `fadeOutMap(mapId: string, durationMs = 500): void`: clone/enable `transparent = true` on meshes in `mapViews.get(mapId).group`, track an active fade entry `{ mapId, elapsed, duration, materials }` updated in the render loop, and on `elapsed >= duration` set opacity `0` and call `this.rig.setLayerVisible(layer, false)`. Clear `mapFades` in `dispose()`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `yarn test src/renderer/world-vignette.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/world.ts src/renderer/world-vignette.test.ts
git commit -m "feat(renderer): 支持屏外无警告换图、清关卡物体与直渲单图淡出"
```

---

### Task 2: Author and Core-Verify the 6 Miniature Vignette Levels

**Files:**
- Create: `src/ui/end-poem-vignettes.ts`
- Test: `src/ui/end-poem-vignettes.test.ts`

**Interfaces:**
- Consumes: `parseLevel` (`src/core/level.ts`), `GameState` (`src/core/state.ts`), `runTurn` (`src/core/turn.ts`), `Direction` (`src/core/direction.ts`), `levels/1-1.json`
- Produces:
  - `export interface VignetteSpec { id: string; anchorLine: string; level: LevelData; inputs: readonly Direction[]; stepMs: number; holdAfterMs: number; primaryMapIds: readonly string[]; hiddenMapIds: readonly string[]; }`
  - `export const END_POEM_VIGNETTES: readonly VignetteSpec[]`

- [ ] **Step 1: Write failing tests verifying all 6 vignettes against real `core` rules**

Create `src/ui/end-poem-vignettes.test.ts` with assertions for each of the 6 entries in `END_POEM_VIGNETTES`:
1. All 6 `anchorLine` strings exist verbatim in `POEM` in strictly increasing order.
2. Every vignette's `primaryMapIds` combined width (including 1-cell gap for multi-map Act 3) is `<= 9` cells, and every vignette has players `"A"` and `"B"`.
3. Running `GameState.fromLevel(spec.level)` followed by each `runTurn(state, dir)` in `spec.inputs`:
   - `mirror` (Act 1): `"B"` has `mirrored: true`; after inputs, `"A"` and `"B"` both moved symmetrically and remain uncut.
   - `door-cut` (Act 2): at least one door opens mid-sequence and at least one entity is cut by the end (`before.entities.size > after.entities.size`).
   - `map-cut` (Act 3): has 2 primary maps; by end of `inputs`, `state.cutMaps.size >= 1`.
   - `parabox` (Act 4): has 1 primary map and 1 hidden inner map in `hiddenMapIds`; at least one entity transfers across maps during `inputs`.
   - `loop-echo` (Act 5): includes a `clone` or loop interaction that visibly moves/echoes during `inputs`.
   - `first-level` (Act 7): matches `levels/1-1.json` dimensions (9×7) and solves all win conditions (`checkWin(state) === true`) by the final input.

- [ ] **Step 2: Run test to verify it fails**

Run: `yarn test src/ui/end-poem-vignettes.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Create `src/ui/end-poem-vignettes.ts` with the 6 `VignetteSpec` definitions**

Author compact, visually expressive mini-levels (5–9 cells wide, 4–7 cells tall, 4–10 crisp scripted inputs each so every act plays cleanly in ~2–5 seconds at 1× speed):
- `mirror`: anchored after `Albert：后来他知道，那是镜子。`
- `door-cut`: anchored after `Kai：门就会关。关上的门，会切掉还站在原地的人。`
- `map-cut`: anchored after `Albert：这就是他学会的第一件事。`
- `parabox`: anchored after `Kai：不。那是他在推他自己。`
- `loop-echo`: anchored after `Kai：所以他走到了最后。`
- `first-level`: anchored after `Kai：他们知道你会回来。`, reusing `levels/1-1.json` geometry/objects with a clean shortest-path win sequence.

- [ ] **Step 4: Run test to verify all 6 vignettes pass real `core` simulation**

Run: `yarn test src/ui/end-poem-vignettes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/end-poem-vignettes.ts src/ui/end-poem-vignettes.test.ts
git commit -m "feat(end-poem): 编写并验证 6 幕终末之诗迷你演出关数据"
```

---

### Task 3: Reusable `VignetteRunner` (Mount, Step, Cut/Map-Fade Sync, Unmount)

**Files:**
- Create: `src/ui/end-poem-vignette-runner.ts`
- Test: `src/ui/end-poem-vignette-runner.test.ts`

**Interfaces:**
- Consumes: `VignetteSpec` (Task 2), `WorldRenderer.setTerrains(..., { offscreen: true })`, `clearLevelObjects`, `fadeOutMap` (Task 1), `GameState.fromLevel`, `runTurn`, `activeSignalSources`, `openDoors`, `litLamps`, `sealedEdges`, `Stage`
- Produces:
  - `export class VignetteRunner`
    - `constructor(spec: VignetteSpec, stage: Stage, charIds: readonly [string, string])`
    - `mount(center: Vec2): void`
    - `reposition(center: Vec2): void`
    - `tick(dtSec: number, speed: number): boolean` (returns `true` once all inputs + `holdAfterMs` complete)
    - `unmount(): void`
    - `bounds(): Rect` (world bounds of primary maps for exit-top detection)

- [ ] **Step 1: Write failing tests for `VignetteRunner` lifecycle**

Create `src/ui/end-poem-vignette-runner.test.ts` using a lightweight mock `WorldRenderer` & `Stage`:
- `mount(center)` calls `setTerrains(..., { offscreen: true })`, places primary maps centered around `center` and hidden inner maps at `x = center.x + 80`, sets player orientations, and teleports the two stage characters to their mapped `core` start positions.
- `tick(dt, speed)` steps through `spec.inputs` at `stepMs / speed` intervals, calls `sync`, `updateDevices`, `setEntityVisible`, `playCut` for cut entities, and `fadeOutMap` when `after.cutMaps` gains a new map; returns `true` only after `holdAfterMs / speed` elapses past the final step.
- Calling `unmount()` mid-playback (e.g., on `skip()` right after a character cut) calls `clearLevelObjects()`, restores both stage characters to `setEntityVisible(id, true)` and `setOrientation(id, IDENTITY_ORIENTATION)`, and is idempotent if called twice.

- [ ] **Step 2: Run test to verify it fails**

Run: `yarn test src/ui/end-poem-vignette-runner.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `VignetteRunner` in `src/ui/end-poem-vignette-runner.ts`**

- Map vignette player IDs `"A"` / `"B"` to `charIds[0]` / `charIds[1]` when syncing positions, orientations, and visibility to `WorldRenderer` (if `charIds` already equal `["A", "B"]`, direct pass-through; otherwise alias consistently).
- Build terrain meshes using the same tile-mesh builder used by `LevelPage` (extract shared helper if needed, keeping diff minimal).
- Compute `arrangeMaps` origins: pack `primaryMapIds` horizontally with 1-cell gap centered at `center`, and place `hiddenMapIds` at `{ x: center.x + 80, y: center.y }`.
- On each step: run `runTurn(state, dir)`, sync entities & devices, trigger `world.playCut(id)` for newly cut entities and `world.fadeOutMap(mapId)` for newly cut primary maps. Do not play SFX when `speed > 1`.

- [ ] **Step 4: Run test to verify it passes**

Run: `yarn test src/ui/end-poem-vignette-runner.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/end-poem-vignette-runner.ts src/ui/end-poem-vignette-runner.test.ts
git commit -m "feat(end-poem): 实现迷你演出关运行器 VignetteRunner"
```

---

### Task 4: `Stage` Multi-Directional Station Walk + Act 6 Margin Choreography & Act 8 Curtain-Call

**Files:**
- Modify: `src/ui/stage.ts` (add `walkToStation`)
- Create: `src/ui/end-poem-choreography.ts`
- Test: `src/ui/end-poem-choreography.test.ts`

**Interfaces:**
- Consumes: `Stage` (`enterChar`, `trackStation`, `walkToStation`, `world.setEyeOpen`, `world.lookToward`, `world.entityMaterials`, `effects.flash`)
- Produces:
  - `Stage.walkToStation(id: string, station: Vec2): void` (straight grid path allowing both upward and downward steps, unlike `trackStation` which only steps downward)
  - `export interface MarginStation { fx: number; fy: number }`
  - `export class EndPoemChoreography`
    - `constructor(stage: Stage, chars: readonly string[])`
    - `stationsForProgress(activeSection: "default" | "breath" | "stars" | "embrace" | "curtain"): readonly [MarginStation, MarginStation]`
    - `tick(nowMs: number, activeSection: "default" | "breath" | "stars" | "embrace" | "curtain", speed: number): void`
    - `reset(): void`

- [ ] **Step 1: Write failing tests for `EndPoemChoreography` and `Stage.walkToStation`**

Create `src/ui/end-poem-choreography.test.ts` testing:
- `"default"` returns `{ fx: 0.1, fy: 0.42 }` and `{ fx: 0.9, fy: 0.58 }`.
- `"breath"` triggers periodic synchronized `setEyeOpen(id, 0)` → `setEyeOpen(id, null)` blink + inward `lookToward` facing each other.
- `"stars"` triggers subtle periodic `effects.flash` on character materials without spamming every frame.
- `"embrace"` converges stations smoothly toward `{ fx: 0.15, fy: 0.46 }` and `{ fx: 0.85, fy: 0.54 }` while facing each other.
- `"curtain"` returns symmetric curtain-call stations `{ fx: 0.22, fy: 0.50 }` and `{ fx: 0.78, fy: 0.50 }` with gentle facing & blink.
- `reset()` clears eye overrides (`setEyeOpen(id, null, true)`).

- [ ] **Step 2: Run test to verify it fails**

Run: `yarn test src/ui/end-poem-choreography.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Add `walkToStation` in `src/ui/stage.ts` and implement `EndPoemChoreography` in `src/ui/end-poem-choreography.ts`**

- In `Stage.walkToStation(id, station)`: same straight-line grid path as `trackStation`, except vertical steps follow `Math.sign(ty - y)` in either direction (needed for curtain-call horizontal/vertical centering and smooth exit sprints).
- In `EndPoemChoreography`: implement clean time-based state for `"breath"`, `"stars"`, `"embrace"`, and `"curtain"` sections, calling `setEyeOpen`, `lookToward`, and `effects.flash` cleanly and restoring neutral eye state on section exit / `reset()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `yarn test src/ui/end-poem-choreography.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/stage.ts src/ui/end-poem-choreography.ts src/ui/end-poem-choreography.test.ts
git commit -m "feat(end-poem): 添加中后段边距轻演出与终幕谢幕编排"
```

---

### Task 5: Integrate One-Take Vignette Director, Full-Poem Dual-Edge Fade, Dynamic Spacing & Curtain-Call into `EndPoem`

**Files:**
- Modify: `src/ui/end-poem.ts`
- Modify: `src/ui/ui.css`
- Test: `src/ui/end-poem.test.ts`

**Interfaces:**
- Consumes: `END_POEM_VIGNETTES` (Task 2), `VignetteRunner` (Task 3), `EndPoemChoreography` & `Stage.walkToStation` (Task 4), `WorldRenderer` (Task 1)
- Produces: upgraded `EndPoem` with identical public API (`constructor`, `begin()`, `tick(now)`, `toggleSpeed()`, `skip()`, `dispose()`) so `src/ui/pages/level.ts` requires zero signature changes.

- [ ] **Step 1: Write failing tests for `EndPoem` scroll state machine, dual-edge fade, resize spacing, fast-forward & skip**

Create `src/ui/end-poem.test.ts` (using happy-dom / jsdom or lightweight DOM mocks matching `src/ui/*.test.ts` conventions) verifying:
- **Dual-edge fade:** lines near the bottom edge fade smoothly `0 → 1` over `2.6 * cell` and lines approaching the top edge fade smoothly `1 → 0` over `2.6 * cell`.
- **Single-island spacing:** given any `viewportCells` (desktop `14` cells and portrait `22` cells), computed vertical distance between consecutive `end-poem-stage-gap` centers is `>= viewportCells + HANDOFF_BUFFER`.
- **State machine flow:** transitions cleanly `scrolling → approaching → playing (scroll speed eases to 0) → resuming → exiting → scrolling` for an island, keeping at most one mounted `VignetteRunner` at a time.
- **`toggleSpeed()` mid-`playing`:** immediately rescales step & hold timers without skipping steps or stalling.
- **`skip()` mid-`playing`:** unmounts active `VignetteRunner`, restores both characters to visible + `IDENTITY_ORIENTATION`, places them at Act 8 curtain-call stations (`fx: 0.22 / 0.78, fy: 0.50`), and transitions to `"outro"`/`"hold"`.
- **`dispose()` mid-poem:** removes all DOM elements, unmounts any active runner, resets choreography, and clears timers without throwing.

- [ ] **Step 2: Run test to verify it fails**

Run: `yarn test src/ui/end-poem.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `src/ui/ui.css` and `src/ui/end-poem.ts`**

- In `src/ui/ui.css`:
  - Add `.end-poem-stage-gap` styling (invisible layout spacer anchoring each island's world Y).
  - Add `.end-poem-backdrop.stage-focus` (`opacity: 0.38` on the `0.45` base, yielding ~`0.17` effective alpha) and `.end-poem-backdrop.timeline-glow` (subtle cosmic Act 6 radial/vertical timeline ambiance).
  - Smooth opacity transition on `.end-poem-line` for gradual top/bottom and pause-edge fading.
- In `src/ui/end-poem.ts`:
  - Insert `.end-poem-stage-gap` blocks after each `VignetteSpec.anchorLine`, dynamically sizing inter-island spacer padding on `begin()` and viewport resize so consecutive island centers stay `>= viewportCells + HANDOFF_BUFFER` apart while centering the intervening 5–7 line stanza.
  - Upgrade `positionText()` to apply **both bottom fade-in and top fade-out** (`2.6 * cell` range each), plus subtle edge softening while an island is centered.
  - Implement the per-island state machine (`scrolling` → `approaching`: sprint chars off bottom → offscreen `runner.mount(center)` → ease `scrollFactor` to `0` at center → `playing`: `runner.tick(dt, speed)` → ease `scrollFactor` back to `1` → `exiting`: wait until `runner.bounds().maxY < viewRect.minY - 1` → `runner.unmount()` → chars enter from top edge and jog down to margin stations).
  - Drive `EndPoemChoreography` during Act 6 (`"breath"` / `"stars"` / `"embrace"` detected by which anchor line has crossed screen center) and during `outro`/`hold` (`"curtain"` symmetric curtain-call stations flanking「醒来。」).
  - Ensure `skip()` and `dispose()` unconditionally unmount any active `VignetteRunner`, reset `EndPoemChoreography`, and restore characters cleanly.

- [ ] **Step 4: Run test to verify it passes**

Run: `yarn test src/ui/end-poem.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/end-poem.ts src/ui/ui.css src/ui/end-poem.test.ts
git commit -m "feat(end-poem): 实装一镜到底内嵌演出岛、双端渐进淡入淡出与终幕谢幕"
```

---

### Task 6: Full Suite Verification & Type/Build Check

**Files:**
- Verify only (no planned code edits unless a regression surfaces)

- [ ] **Step 1: Run full Vitest suite**

Run: `yarn test`
Expected: All existing and new tests PASS.

- [ ] **Step 2: Run TypeScript type check**

Run: `yarn tsc --noEmit`
Expected: Exit code 0, zero type errors.

- [ ] **Step 3: Run Web production bundle check**

Run: `yarn vite build`
Expected: Clean production build with zero errors.
