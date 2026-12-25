# Parallel 藏品剧情重写与《终末之诗》文学精修实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 以《终末之诗》的极简几何与元叙事温柔为核心，重写 `src/ui/collectible-data.ts` 的 10 章主线藏品（懵懂 → 逐渐清晰）与 47 条独立特殊事件，并按“局部化用 Minecraft 专有词 + 文学韵律打磨”策略精修 `src/ui/end-poem.ts` 中的《终末之诗》，全程零 UI 改动。

**Architecture:** 仅改动数据层文案与对应的文本不变量单元测试，完全不触碰渲染层、样式表、弹窗 UI 组件、动画演示（`CHAPTER_DEMOS`）和核心规则引擎。主线 10 章围绕解锁时机采用“踏入本章门槛的当下体感”视角，严格守住第四面墙直到《终末之诗》开篇；47 条特殊事件完全解耦于主线，各自围绕绑定关卡的二字关名与空间机制独立成篇。

**Tech Stack:** TypeScript, Vitest (`yarn test`), `tsc --noEmit`

**Spec:** `docs/superpowers/specs/2026-12-25-narrative-collectibles-end-poem-design.md`

## Global Constraints

- **零 UI 改动**：禁止修改 `src/ui/collectible.ts`、`src/ui/ui.css`、`src/ui/pages/`、`src/ui/collectible-demo.ts`、`src/ui/collectible-toast.ts`、`CHAPTER_DEMOS`、`listCollectibles` 及任何 `src/core/` 或 `src/renderer/` 文件。
- **主线数据结构与排布约束**：`CHAPTER_COLLECTIBLES` 共 10 章（`"1"`..`"10"`），每章 `lore` 段 ≥ 3、`note` 段 ≥ 1、初始化后 `segments[1].kind === "note"`、所有段落严禁包含 Markdown 粗体 `**`；每章首段 `lore` 必须可独立成引子，衔接其后被插入的 `note` 段而不显突兀；`note` 以 `玩法注解：` 开头（渲染层自动剥离该前缀），去除 `getStateJson()` 等开发者调试口吻。
- **标题长度约束**：主线 `mainTitle` 控制在 4–6 个汉字，清除“盐港 / 手台 / 档案 H-07”字样（`archiveCode` 统一改为如 `同行纪事 · 卷一`）；特殊事件 `title` 控制在 2–6 个汉字，去除 `挑战特殊档案：` 前缀。
- **第四面墙与独立性约束**：主线 10 章及 49 条特殊事件的 `lore` 正文一律不出现 `屏幕`、`键盘`、`玩家`（把第四面墙揭开的瞬间留给《终末之诗》开篇两句）；49 条特殊事件保持现有 49 个 `file` 绑定清单不变（20 主线 + 29 挑战），单条独立可读、不剧透主线、彼此无先后依赖。
- **《终末之诗》锚点与解析约束**：保留 `kindOf(line)` 依赖的全部前缀（`终末之诗`、`Albert：`、`Kai：`、`（一起）`、`醒来。`、`——...献...`）；保持 6 处 `END_POEM_VIGNETTES` 的 `anchorLine` 与 4 处 `CHOREO_ANCHORS` 逐字一致；将 `矿工 / 平坦而无边无际的地图`、`太阳是一个白色的方块`、`森林由一个人种下，种在一张平坦而无限的世界里` 化用为 *Parallel* 意象，保留“牛奶和爱 / 烧沸自己的行星 / 闻到饭菜的香味 / 宇宙说……”等经典人文致敬段并打磨中文语感；总行数与段落疏密保持与现版相近。
- **去 AI 腔标准**：避免高频“不是……而是……”、惊悚套话（“令人发冷”“后背发凉”“仿佛有一只看不见的手”）、同构三连排比与结尾强行说教。

## Review Focus

1. **第四面墙抢跑与旧设定残留**：主线 10 章或特殊事件 `lore` 中误出现 `屏幕 / 键盘 / 玩家` 或旧版 `盐港 / 手台 / 阿澜 / H-07` 字样（由 Task 1、Task 2 测试锁定）。
2. **主线首段与 `note` 拼接断裂**：`collectible-data.ts` 会把 `note` 移到 `segments[1]`，若首段 `lore` 写得像未完半句，卡片首屏读感会割裂（由 Task 1 写作要求与人工逐章复核保证）。
3. **特殊事件残留旧前缀或调试术语**：`挑战特殊档案：` 前缀或 `getStateJson()` 等开发口吻混入玩家文案（由 Task 2 测试锁定）。
4. **《终末之诗》锚点与编排断链**：润色诗句时意外改坏 6 处 `END_POEM_VIGNETTES` `anchorLine`、4 处 `CHOREO_ANCHORS` 或 `kindOf(line)` 行前缀（由 Task 3 测试 + 现有 `end-poem-vignettes.test.ts` 锁定）。
5. **Minecraft 专有词残留或篇幅失衡**：后半段残留 `矿工` / `白色的方块` 造成跳戏，或行数剧增破坏卷轴滚动节奏（由 Task 3 测试锁定）。

---

### Task 1: 重写 10 章主线藏品（`CHAPTER_COLLECTIBLES`）

**Files:**
- Modify: `src/ui/collectible-data.ts:24-145`
- Test: `src/ui/collectible-data.test.ts`

**Interfaces:**
- Consumes: `ChapterMainlineLore`, `lore()`, `note()`, 现有 `segments[1]` 自动置入逻辑（均位于 `src/ui/collectible-data.ts`）
- Produces: 重写后的 `CHAPTER_COLLECTIBLES["1"]`..`CHAPTER_COLLECTIBLES["10"]`（含 `mainTitle`、`archiveCode`、`demoCaption`、`segments`），被 `listCollectibles` 与 `CHAPTER_DEMOS` 消费。

- [ ] **Step 1: 在 `src/ui/collectible-data.test.ts` 中添加主线叙事不变量失败测试**

在现有 `describe("章节收藏品与特殊事件列表规则", ...)` 中新增用例，断言：
- 全部 10 章 `mainTitle` 长度在 2–6 个字符之间，且 `mainTitle`、`archiveCode`、`lore` 均不含旧设定遗留词 `/盐港|手台|阿澜|H-07|潮汐钟|四十万次/`；
- 全部 10 章 `lore` 文本不含打破第四面墙词汇 `/屏幕|键盘|玩家/`；
- 全部 10 章 `note` 文本以 `玩法注解：` 开头且不含 `getStateJson`。

- [ ] **Step 2: 运行测试确认新用例按预期失败**

Run: `yarn test src/ui/collectible-data.test.ts`
Expected: FAIL（当前旧版文案命中 `盐港`/`手台`/`屏幕` 等禁用词）。

- [ ] **Step 3: 重写 `src/ui/collectible-data.ts` 中的文件说明注释与 `CHAPTER_COLLECTIBLES["1"]`..`"10"]`**

严格遵循设计稿第 5 节的“踏入新章门槛视角”与“懵懂（1–3）→ 动摇（4–7）→ 澄明（8–10）”弧线：
- 第 1–2 章仅称“另一个”“对面那一个”，第 3–4 章自然呼出 Albert / Kai；
- 每章 3–4 段 `lore` + 1 段清晰准确的 `note`（不改动模块底部把 `note` 移到 `segments[1]` 的逻辑）；
- 每章第 1 段 `lore` 独立成引子，可自然托住紧随其后的 `note`，其余 `lore` 段在注解下方承接展开；
- 保持 `demoCaption` 简明准确并与 `CHAPTER_DEMOS` 匹配，不改 `CHAPTER_DEMOS` 定义。

- [ ] **Step 4: 运行单测确认全部通过**

Run: `yarn test src/ui/collectible-data.test.ts`
Expected: PASS（含新增主线叙事不变量测试与全部 10 章演示测试）。

---

### Task 2: 重写 47 条独立特殊事件（`SPECIAL_EVENTS`）

**Files:**
- Modify: `src/ui/collectible-data.ts:169-229`
- Test: `src/ui/collectible-data.test.ts`

**Interfaces:**
- Consumes: `SpecialEventLore`, `sp(file, title, loreText, noteText)`（位于 `src/ui/collectible-data.ts`），47 个既有关卡文件清单（`levels/index.json`）
- Produces: 重写后的 47 条 `SPECIAL_EVENTS`（20 主线 + 27 挑战），被 `listCollectibles` 消费。

- [ ] **Step 1: 在 `src/ui/collectible-data.test.ts` 中添加特殊事件不变量失败测试**

新增用例断言：
- 47 条 `SPECIAL_EVENTS` 每条 `title` 长度在 2–6 个字符之间；
- 所有 `lore` 与 `title` 不含 `挑战特殊档案：`、不含旧设定遗留词 `/盐港|手台|阿澜|H-07|潮汐钟|四十万次/`、不含打破第四面墙词 `/屏幕|键盘|玩家/`；
- 所有 `note` 不含 `getStateJson` 与 `**`。

- [ ] **Step 2: 运行测试确认新用例按预期失败**

Run: `yarn test src/ui/collectible-data.test.ts`
Expected: FAIL（当前旧版特殊事件含 `挑战特殊档案：`、`盐港`、`手台`、`屏幕`、`getStateJson`）。

- [ ] **Step 3: 逐章重写 `src/ui/collectible-data.ts` 中的全部 47 条 `SPECIAL_EVENTS`**

严格遵循设计稿第 6 节：
- 保持全部 47 个 `file` 绑定顺序与文件名零变更；
- 紧扣 `levels/index.json` 中每关的二字关名与 `docs/levels.md` 中该关的实际通关条件，每条写 60–120 字独立小品；
- 错落运用空间瞬写、双人两三句、几何寓言、动作余韵四种微体裁，彻底独立于主线，单条解锁即可完整成立；
- 同步将 47 条 `note` 顺手润色得清晰、自然、面向玩家（去除 `getStateJson()`、晦涩的内部实现名）。

- [ ] **Step 4: 运行单测确认全部通过**

Run: `yarn test src/ui/collectible-data.test.ts`
Expected: PASS。

---

### Task 3: 文学精修《终末之诗》（`POEM`）

**Files:**
- Modify: `src/ui/end-poem.ts:106-326`
- Test: `src/ui/end-poem.test.ts`, `src/ui/end-poem-vignettes.test.ts`

**Interfaces:**
- Consumes: `CHOREO_ANCHORS` (`src/ui/end-poem.ts:57-62`), `END_POEM_VIGNETTES` (`src/ui/end-poem-vignettes.ts`), `kindOf(line)` (`src/ui/end-poem.ts:329-337`)
- Produces: 精修后的 `POEM` 字符串（导出给 `EndPoem` 渲染与 `end-poem-vignettes.test.ts` 校验）。

- [ ] **Step 1: 在 `src/ui/end-poem.test.ts` 中添加《终末之诗》文本与编排锚点不变量失败测试**

导出或复用检查逻辑，新增用例断言：
- `POEM` 不包含 Minecraft 专有跳戏词 `/矿工|白色的方块/`；
- 4 处 `CHOREO_ANCHORS` 锚定句（`Albert：现在，把手放回键盘。`、`Kai：再往回走。`、`Kai：宇宙说：我看见你。`、`Kai：游戏结束了。`）均按顺序存在于 `POEM` 中；
- 收尾关键行（`终末之诗`、`（一起）`、`醒来。` 与含 `献` 的尾行）均完整存在，且总非空行数维持在现版 ±15% 范围内（保证滚动节奏稳定）。

- [ ] **Step 2: 运行测试确认新用例按预期失败**

Run: `yarn test src/ui/end-poem.test.ts`
Expected: FAIL（当前 `POEM` 含 `矿工` 与 `白色的方块`）。

- [ ] **Step 3: 精修 `src/ui/end-poem.ts` 中的 `POEM`**

遵循设计稿第 7 节：
- 完整保留主题、Albert 与 Kai 的双人声线区分、章回顺序、全部 6 处 `END_POEM_VIGNETTES` `anchorLine` 与 4 处 `CHOREO_ANCHORS`（逐字不动）；
- 将“矿工 / 平坦而无边无际的地图”、“太阳是一个白色的方块”、“森林由一个人种下，种在一张平坦而无限的世界里”三处化用为贴合 *Parallel* 的方格、双光点、墙与重来意象；
- 保留“由牛奶和爱做成”“恒星烧沸行星只为在你眼角亮一下”“闻到饭菜的香味”“宇宙说……”等经典人文段落，同时顺一遍全篇的字句凝练度、顿挫感与翻译腔痕迹。

- [ ] **Step 4: 运行全部终末之诗测试确认通过**

Run: `yarn test src/ui/end-poem.test.ts src/ui/end-poem-vignettes.test.ts src/ui/end-poem-choreography.test.ts src/ui/end-poem-vignette-runner.test.ts`
Expected: PASS。

---

### Task 4: 去 AI 味全篇审校与最终验证

**Files:**
- Modify (按需润色): `src/ui/collectible-data.ts`, `src/ui/end-poem.ts`

**Interfaces:**
- Consumes: Task 1–3 完成的全部文案内容。
- Produces: 经去 AI 味审校定稿、通过全部自动化测试与类型检查的最终文案改动。

- [ ] **Step 1: 执行去 AI 味与一致性通读审校**

对照 `lieflat-less-ai-tone` 规则与设计稿第 8 节，对 10 章主线 + 47 条特殊事件 + 《终末之诗》做全量扫描与局部精修：
- 统计并压低“不是……而是……”频率，消除套话（“仿佛”“令人……”“原来……”反复起头）、同构三连排比与结尾强行升华；
- 复核第 1–10 章“懵懂 → 动摇 → 澄明”的递进手感，确认每章首段 `lore` 与 `note` 衔接自然；
- 复核随机抽取的特殊事件在脱离主线单独阅读时是否自洽、凝练、贴合二字关名。

- [ ] **Step 2: 运行完整测试、类型检查与改动范围核查**

Run: `yarn test src/ui/collectible-data.test.ts src/ui/end-poem.test.ts src/ui/end-poem-vignettes.test.ts src/ui/end-poem-choreography.test.ts src/ui/end-poem-vignette-runner.test.ts && yarn tsc --noEmit && git diff --stat`
Expected: 全部测试 PASS、`tsc --noEmit` 退出码 0、`git diff --stat` 仅包含文案与对应单测文件（零 UI / 样式 / 核心逻辑改动）。
