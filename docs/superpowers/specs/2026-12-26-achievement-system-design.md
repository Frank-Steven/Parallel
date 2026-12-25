# 收藏品成就章系统设计（30 枚成就章）

## 1. 目标与视觉定位

复用现有收藏品体系，新增第三类卡片 **`kind: "achievement"`（成就章）**，与暖金色主线卡（`main`）、紫罗兰特殊事件卡（`special`）并列，构成三色收藏体系：
- **主题色**：翡翠青绿（列表标记 `#4fd1a5`、已盖印方块 `#2fb88b`、右侧印章 `#2fb88b` 配深墨字 `#0f1f1b`、toast 标记 `#4fd1a5`）。
- **展示规则**：不设未解锁占位（不在列表展示 `???`），达成即写入存档、弹「解锁成就章 · 《xxx》」全局 toast 并入册；排列在收藏列表最末尾。
- **终末之诗归类**：原 `special:end-poem` 正式升级归类为成就章 `achievement:end-poem`（保留「重温终末之诗」按钮与作者/GitHub 超链接，旧档 `special:end-poem` 记录加载时自动迁移）。
- **专属微缩演示**：30 枚成就章全部配备呼应主题的专属微缩演示剧本，复用 `CollectibleDemo` 80% 音效播放。

## 2. 30 枚成就章完整定义

### 一、菜单与系统彩蛋（4 枚）
1. `stage-tease` — **三心二意**（`遛人`）：菜单中角色尚未走到按钮旁时，连续 3 次点击其他按钮改目标。
2. `total-silence` — **绝对寂静**（`寂静`）：在设置页将音乐、音效、界面三组音量全部调为 `0`。
3. `key-rebel` — **键位叛徒**（`改键`）：在设置页将任意键位修改为非默认键。
4. `idle-watcher` — **摸鱼观察员**（`发呆`）：在菜单页不操作，看着角色自动进入闲置游走。

### 二、物理与失误整活（7 枚）
5. `wall-stubborn` — **头铁到底**（`头铁`）：关卡内连续 8 次移动被阻挡（`states.length === 0`）。
6. `head-on-clash` — **狭路相逢**（`相撞`）：关卡内首次触发空位落点冲突红叉。
7. `back-and-forth` — **左右横跳**（`横跳`）：关卡内连续 6 次有效移动均为相邻反方向（N↔S 或 E↔W）。
8. `back-to-zero` — **退回原点**（`归零`）：单关内步数曾达到 ≥ 10 步后，连续撤销直至历史栈清空回到开局第 0 步。
9. `time-rewind` — **时光倒流症**（`倒流`）：单关内累计撤销 ≥ 15 次后最终通关。
10. `last-second-undo` — **临门反悔**（`反悔`）：通关后浮层出现前的 0.5s 缓冲期内按下撤销取消结算。
11. `closer-look` — **凑近瞧瞧**（`细看`）：在多图关卡中打开顶部缩略卡放大预览。

### 三、机关与规则奇观（9 枚）
12. `self-cut` — **痛下杀手**（`自刃`）：首次通过关门切掉角色自身。
13. `whole-room-cut` — **连窝端了**（`连切`）：关门切掉一只内部正站着角色的悖论盒。
14. `double-cut` — **一门双响**（`双切`）：单次移动（含连锁切图）一次性移除 ≥ 2 个可移动实体。
15. `triple-cut` — **一刃三落**（`三切`）：单次移动（含连锁切图）一次性移除 ≥ 3 个可移动实体。
16. `door-escape` — **门缝求生**（`擦肩`）：角色刚离开一扇开着的门格，同一回合内该门立刻合拢。
17. `portal-dizzy` — **空间晕车**（`晕门`）：关卡内连续 4 步每步都发生传送门穿越。
18. `switch-disco` — **开关蹦迪**（`蹦迪`）：单关内累计切换开关状态 ≥ 10 次。
19. `hamster-wheel` — **电子仓鼠**（`死循`）：首次触发未通关的传送带无限循环并被锁定方向键。
20. `both-oracles` — **两极巡礼**（`两极`）：累计踏足过无穷小（ε）与无穷大（∞）两种神谕空间。

### 四、技巧、毅力与终局里程碑（10 枚）
21. `no-regret` — **无悔一步**（`无悔`）：在第 4 章及之后的关卡中，0 撤销、0 重置一次通关。
22. `three-streak` — **一气呵成**（`连胜`）：连续通关 3 关不同关卡，全程 0 撤销、0 重置。
23. `optimal-clear` — **一步不差**（`最优`）：在第 6 章及之后的关卡中，0 撤销、0 重置且步数 ≤ 求解器最优步数通关。
24. `attic-flawless` — **破晓阁楼**（`破晓`）：在最终关 `10-3` 做到 0 撤销、0 重置一次通关。
25. `ten-chapters-flawless` — **十章无瑕**（`无瑕`）：第 1–10 章每章至少有 1 关做到 0 撤销、0 重置通关。
26. `thousand-steps` — **千步之遥**（`执着`）：单关内累计走满 ≥ 1000 步不重开并最终通关。
27. `end-poem` — **终末之诗**（`终末`）：通关 `10-3`（附带「重温终末之诗」入口与作者/GitHub 超链接）。
28. `read-every-word` — **一字不落**（`细读`）：全程未跳过且未加速完整看完一遍《终末之诗》。
29. `all-levels-cleared` — **全图制霸**（`全通`）：通关全部主线关与挑战关。
30. `full-collection` — **藏册圆满**（`圆满`）：集齐并盖下全部主线章与特殊事件章。

## 3. 持久化与数据流

- `SaveSlot`（`src/ui/store.ts`）新增：
  - `achievements?: string[]`
  - `achievementProgress?: { oracles?: ("epsilon" | "infinity")[]; flawlessLevels?: string[]; flawlessStreak?: string[] }`
- `src/ui/store.ts` 提供 `unlockAchievements(ids)` 与 `updateAchievementProgress(fn)`，新解锁时同步追加 `achievement:<id>` 到 `acquiredCollectibles`；加载存档时将历史 `special:end-poem` 自动规范化为 `achievement:end-poem`。
- `src/ui/achievements.ts` 集中管理 30 枚成就定义、`OPTIMAL_STEPS`（来自 `solver/tests/witnesses.txt`）与 `awardAchievement(id)`（落盘 + 弹翡翠色成就 toast）。
- 30 套微缩演示拆分为 `src/ui/demos/achievements-1-15.ts` 与 `src/ui/demos/achievements-16-30.ts`，由 `src/ui/collectible-special-demos.ts` 汇总并由 `collectibleDemo(item)` 按 `achievement:<id>` 路由。
