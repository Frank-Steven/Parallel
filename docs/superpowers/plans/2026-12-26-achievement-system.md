# Achievement System (30 Achievement Badges) Implementation Plan

> **For agentic workers:** Execute Tasks 1–3 in parallel via subagents, then Tasks 4–5 in parallel, then Task 6 for integration and full verification.

**Goal:** 在收藏品系统中新增翡翠青绿主题的第三类「成就章」，实现全部 30 枚趣味与高难成就的持久化、运行时触发、toast 提示与 30 套专属微缩演示动画，并将「终末之诗」归入成就章。

**Spec:** [2026-12-26-achievement-system-design.md](file:///Users/zhouc_yu/Code/parallel/docs/superpowers/specs/2026-12-26-achievement-system-design.md)

---

### Task 1: 成就注册表、最优步数表与前 15 套成就微缩剧本
- Create `src/ui/achievements.ts`（30 枚 `ACHIEVEMENTS` 定义、全部 67 关 `OPTIMAL_STEPS`、`AchievementId` 联合类型、触发通知封装 `awardAchievement` / `awardAchievements`）
- Create `src/ui/demos/achievements-1-15.ts`（前 15 枚成就的专属微缩剧本，经 `parseLevel` + `GameState` 验证）

### Task 2: 后 15 套成就微缩剧本（含 `end-poem`）
- Create `src/ui/demos/achievements-16-30.ts`（后 15 枚成就的专属微缩剧本，经 `parseLevel` + `GameState` 验证）

### Task 3: 存档持久化与收藏品系统集成（三色体系 + 翡翠青绿）
- Modify `src/ui/store.ts`（`SaveSlot.achievements`、`achievementProgress`、`unlockAchievements`、`updateAchievementProgress`、旧档 `special:end-poem` 迁移）
- Modify `src/ui/collectible-data.ts`（`kind: "main" | "special" | "achievement"`、`END_POEM_COLLECTIBLE_ID = "achievement:end-poem"`、`listCollectibles` 接入成就章与里程碑派生）
- Modify `src/ui/collectible-special-demos.ts`（接入 30 套成就微缩剧本 `ACHIEVEMENT_DEMOS`）
- Modify `src/ui/collectible-toast.ts`（支持 `kind: "achievement"`）
- Modify `src/ui/collectible.ts`（支持 `achievement` 副标题、印章与已盖齐触发 `full-collection`）
- Modify `src/ui/ui.css`（翡翠青绿 `#4fd1a5` / `#2fb88b` 成就章全套样式）

### Task 4: 全游戏运行时触发点接入
- Modify `src/ui/stage.ts`（`stage-tease` 连续 3 次改目标、`idle-watcher` 触发闲置游走回调）
- Modify `src/ui/pages/settings.ts`（`total-silence` 三音量全 0、`key-rebel` 改键）
- Modify `src/ui/end-poem.ts`（`read-every-word` 全程未加速未跳过自然播完）
- Modify `src/ui/pages/level.ts`（全部关卡内成就：`wall-stubborn`、`head-on-clash`、`back-and-forth`、`back-to-zero`、`time-rewind`、`last-second-undo`、`closer-look`、`self-cut`、`whole-room-cut`、`double-cut`、`triple-cut`、`door-escape`、`portal-dizzy`、`switch-disco`、`hamster-wheel`、`both-oracles`、`no-regret`、`three-streak`、`optimal-clear`、`attic-flawless`、`ten-chapters-flawless`、`thousand-steps`、`end-poem`、`all-levels-cleared`）
- Modify `src/ui/pages/level-select.ts`（把 `achievements` 传入 `CollectibleModal` 并在盖章后检查 `full-collection`）

### Task 5: 单元测试与全量回归验证
- Create `src/ui/achievements.test.ts`（校验 30 枚成就定义完整、30 套微缩剧本全量通过 `parseLevel` + `GameState`、存档解锁/幂等/迁移、派生里程碑与连胜逻辑）
- Update `src/ui/collectible-data.test.ts`（更新 `END_POEM_COLLECTIBLE_ID` 断言为 `achievement:end-poem` 且 `kind: "achievement"`）
- Run `./node_modules/.bin/vitest run && ./node_modules/.bin/tsc --noEmit`
