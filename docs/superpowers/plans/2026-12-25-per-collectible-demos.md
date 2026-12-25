# Per-Collectible Demos & Demo Audio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:dispatching-parallel-agents to implement Tasks 1–4 in parallel, then Task 5 for integration and verification. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为全部 47 张特殊事件收藏卡编写专属微缩剧本并按卡片切换播放，同时为收藏品弹窗内全部演示动画（10 主线 + 47 特殊）接入 80% 音效总线音量的轻量音效。

**Architecture:** 47 套特殊事件剧本按章节分为 3 个独立子模块（`src/ui/demos/special-1-4.ts`、`special-5-7.ts`、`special-8-10.ts`），由 `src/ui/collectible-special-demos.ts` 汇总为 `SPECIAL_DEMOS` 并提供 `collectibleDemo(item)`；`CollectibleDemo` 通过可选参数 `soundGain?: number`（默认 `0` 静音，收藏品弹窗传 `0.8`）复刻关卡一次性音效；`CollectibleModal` 改为按 `item.id` 切换演示。

**Tech Stack:** TypeScript, Vitest, Three.js / WorldRenderer, Web Audio API.

**Spec:** [2026-12-25-per-collectible-demos-design.md](file:///Users/zhouc_yu/Code/parallel/docs/superpowers/specs/2026-12-25-per-collectible-demos-design.md)

## Global Constraints

- 47 张特殊事件卡 100% 各自拥有专属 `ChapterDemoSpec`（与 `SPECIAL_EVENTS` 一一对应，不缺漏、不多余）。
- 每套微缩剧本必须通过 `parseLevel` 校验，且 `GameState.applyMovement` 逐步执行后产生真实状态变化。
- 演示音效响度为 `sfx` 总线的 `0.8`（即 `soundGain = 0.8`），不播 `conveyorLoop` 和 `solve`，终末之诗（`EndPoem`）保持默认静音（`soundGain = 0`）。
- 演示在 `dispose()` 或 `paused` 后不得再发出任何延迟音效（如 `plateActivate` / `keyInsert`）。
- 不改动收藏品弹窗 DOM 布局与既有 10 章主线 `CHAPTER_DEMOS`。

## Review Focus

- `keyInsert(gain)` 内部含 `setTimeout`（110ms / 250ms），`CollectibleDemo` 若使用延时音必须确保 `dispose()` 时不残留（或走 `this.timers`）。
- 旋转/镜像、AND/OR 信号、自指/神谕、传送带真循环等复杂规则的微缩剧本容易出现方向搞反或被墙卡死导致 `states.length === 0`，必须用真实 `GameState` 跑通验证。
- `CollectibleDemo` 播放传送带真循环（`loopCycle`）时，仅在循环帧移动离带玩家时播脚步（传送带上的箱子/角色不叠脚步），避免高频噪音。
- 同一张特殊卡重复点击不应重建销毁画布；同章不同特殊卡切换必须重建为新剧本。
- `sfx` 音量为 `0` 时，演示音效与普通音效一样不得创建任何 `AudioBufferSourceNode`。

---

### Task 1: 音频系统增益参数与 `CollectibleDemo` 轻量音效

**Files:**
- Modify: `src/audio/index.ts`
- Modify: `src/audio/audio-lifecycle.test.ts`
- Modify: `src/ui/collectible-demo.ts`

**Interfaces:**
- Produces:
  - `AudioSystem.step(gain?: number): void`
  - `AudioSystem.lampOn(index: number, gain?: number): void`
  - `AudioSystem.keyInsert(gain?: number): void`
  - `DemoOptions.soundGain?: number`（默认 `0`）

- [ ] **Step 1:** 在 `src/audio/audio-lifecycle.test.ts` 中新增测试：验证 `step(0.8)`、`lampOn(0, 0.8)` 在 `sfx > 0` 时将 `gain` 缩放并作用于 `sfx` 总线，在 `sfx = 0` 时不创建声部。
- [ ] **Step 2:** 在 `src/audio/index.ts` 中为 `step(gain = 1)`、`lampOn(index, gain = 1)`、`keyInsert(gain = 1)` 增加可选 `gain` 倍率参数（默认 `1`，保持向后兼容）。
- [ ] **Step 3:** 在 `src/ui/collectible-demo.ts` 中为 `DemoOptions` 增加 `soundGain?: number`（默认 `0`）；在 `runScriptAction` / `step` / `playCuts` / `playTransfers` 中参考 `LevelPage` 补齐一次性音效（`step`、`blocked`、`doorOpen`、`doorClose`、`plateDown`、`plateUp`、`plateActivate`、`switch`、`keySlide`、`lockTurn`、`unlock`、`lampOn`、`lampOff`、`cut`、`characterCut`、`mapCut`、`portal`、`diveZoom`、`oracleEpsilon`、`oracleInfinity`），全部乘以 `soundGain` 且所有延时定时器挂在 `this.timers` 上随 `dispose()` 清理；不播 `conveyorLoop` 与 `solve`。
- [ ] **Step 4:** 运行 `./node_modules/.bin/vitest run src/audio/audio-lifecycle.test.ts` 确认通过。

---

### Task 2: 第 1–4 章特殊事件微缩剧本（18 套）

**Files:**
- Create: `src/ui/demos/special-1-4.ts`

**Interfaces:**
- Consumes: `Direction` from `../../core/direction`, `ChapterDemoSpec` from `../collectible-data`
- Produces: `export const SPECIAL_DEMOS_1_4: Readonly<Record<string, ChapterDemoSpec>>`
  包含全部 18 个键：`1-1.json`, `1-4.json`, `2-1.json`, `2-4.json`, `2-c1.json`, `2-c2.json`, `2-c3.json`, `2-c4.json`, `3-1.json`, `3-4.json`, `3-c1.json`, `3-c2.json`, `3-c3.json`, `3-c4.json`, `4-1.json`, `4-3.json`, `4-c1.json`, `4-c2.json`。

- [ ] **Step 1:** 逐一对照 `SPECIAL_EVENTS` 中第 1–4 章的 18 条剧情与玩法提示，编写 5×5 / 7×7 微缩房间与 2–7 步剧本。
- [ ] **Step 2:** 用真实 `parseLevel` + `GameState.applyMovement` 脚本验证全部 18 套剧本无校验错误、每套都能产生真实状态变化并触发对应机制（旋转/镜像、AND/OR 信号、灯灭/亮、关门切割等）。

---

### Task 3: 第 5–7 章特殊事件微缩剧本（17 套）

**Files:**
- Create: `src/ui/demos/special-5-7.ts`

**Interfaces:**
- Consumes: `Direction` from `../../core/direction`, `ChapterDemoSpec` from `../collectible-data`
- Produces: `export const SPECIAL_DEMOS_5_7: Readonly<Record<string, ChapterDemoSpec>>`
  包含全部 17 个键：`5-1.json`, `5-4.json`, `5-c1.json`, `5-c2.json`, `6-1.json`, `6-4.json`, `6-c1.json`, `6-c2.json`, `6-c3.json`, `6-c4.json`, `6-c5.json`, `7-1.json`, `7-3.json`, `7-c1.json`, `7-c2.json`, `7-c3.json`, `7-c4.json`, `7-c5.json`, `7-c6.json`（注：5章4个 + 6章7个 + 7章8个 = 19个，严格按 `SPECIAL_EVENTS` 实际清单补齐全部 19 项！）。

- [ ] **Step 1:** 逐一对照 `SPECIAL_EVENTS` 中第 5–7 章的全部 19 条剧情与玩法提示，编写微缩房间与 2–7 步剧本。
- [ ] **Step 2:** 用真实 `parseLevel` + `GameState.applyMovement` 验证全部 19 套剧本无校验错误且触发对应机制（传送门穿出/拐向、悖论盒进出、克隆体共享空间、切父箱连带切图、克隆体退化、切图信号失效等）。

---

### Task 4: 第 8–10 章特殊事件微缩剧本（14 套）

**Files:**
- Create: `src/ui/demos/special-8-10.ts`

**Interfaces:**
- Consumes: `Direction` from `../../core/direction`, `ChapterDemoSpec` from `../collectible-data`
- Produces: `export const SPECIAL_DEMOS_8_10: Readonly<Record<string, ChapterDemoSpec>>`
  包含 `SPECIAL_EVENTS` 中第 8–10 章全部 14 个键：`8-1.json`, `8-3.json`, `8-c1.json`, `8-c2.json`, `9-1.json`, `9-3.json`, `9-c1.json`, `9-c2.json`, `9-c3.json`, `10-1.json`, `10-2.json`, `10-3.json`, `10-c1.json`, `10-c2.json`。

- [ ] **Step 1:** 逐一对照 `SPECIAL_EVENTS` 中第 8–10 章的全部 14 条剧情与玩法提示，编写微缩房间与 2–7 步剧本。
- [ ] **Step 2:** 用真实 `parseLevel` + `GameState.applyMovement` 验证全部 14 套剧本无校验错误且触发对应机制（ε/∞ 神谕空间、传送带闭合循环、自含条件、OR 信号余温、综合收束等）。

---

### Task 5: 聚合导出、接入 `CollectibleModal` 与全量回归验证

**Files:**
- Create: `src/ui/collectible-special-demos.ts`
- Modify: `src/ui/collectible.ts`
- Modify: `src/ui/collectible-data.test.ts`

**Interfaces:**
- Consumes: `SPECIAL_DEMOS_1_4`, `SPECIAL_DEMOS_5_7`, `SPECIAL_DEMOS_8_10`, `CHAPTER_DEMOS`, `CollectibleItem`, `CollectibleDemo.fromSpec`
- Produces: `export const SPECIAL_DEMOS`, `export function collectibleDemo(item: Pick<CollectibleItem, "id" | "kind" | "chapterId">): ChapterDemoSpec`

- [ ] **Step 1:** 创建 `src/ui/collectible-special-demos.ts` 汇总三组特殊剧本并导出 `SPECIAL_DEMOS` 与 `collectibleDemo(item)`。
- [ ] **Step 2:** 修改 `src/ui/collectible.ts`：将 `demoChapterId` 改为 `demoItemId`，按 `item.id` 切换并调用 `CollectibleDemo.fromSpec(this.stageBoxEl, collectibleDemo(item), { soundGain: 0.8 })`。
- [ ] **Step 3:** 在 `src/ui/collectible-data.test.ts` 补充全量覆盖与执行测试：校验 `SPECIAL_EVENTS` 每一条都在 `SPECIAL_DEMOS` 中有专属剧本、全部通过 `parseLevel` 且产生有效状态变化、关键机制全部真实触发。
- [ ] **Step 4:** 运行 `./node_modules/.bin/vitest run && ./node_modules/.bin/tsc --noEmit` 全部通过。
