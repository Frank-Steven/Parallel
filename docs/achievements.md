# Parallel 成就列表

游戏内置 **32 枚成就章**，直接融入收藏品体系，作为独立于暖金色「主线」和紫罗兰「特殊事件」之外的第三类收藏——**翡翠青绿「成就章」**（`kind: "achievement"`）。

## 展示与解锁规则

- **视觉规范**：列表分类色块与解锁 toast 为翡翠青绿（`#4fd1a5`），盖印后印章为深翡翠色（`#2fb88b`，配深墨字 `#0f1f1b`）。
- **隐藏解锁**：未解锁成就不在收藏册中占位；达成瞬间写入当前存档，弹出「解锁成就章 · 《xxx》」全局提示并排入收藏列表最末尾。
- **专属演示**：全部 32 枚成就章均配有呼应主题的实机微缩演示动画（以 80% 音效总线音量播放）。
- **Steam 映射友好**：每枚成就均拥有稳定的英文短横线 `AchievementId`（定义于 `src/ui/achievements-defs.ts`），后续接入 Steamworks 时可直接一对一映射。

---

## 一、菜单与系统彩蛋（4 枚）

| #   | ID              | 成就名     | 印章   | 触发条件                                                                         | 触发位置         |
| --- | --------------- | ---------- | ------ | -------------------------------------------------------------------------------- | ---------------- |
| 1   | `stage-tease`   | 三心二意   | `遛人` | 在菜单中角色尚未走到按钮旁时，连续 3 次改点其他按钮打断走位                      | `Stage.interact` |
| 2   | `total-silence` | 绝对寂静   | `寂静` | 在设置页将音乐、音效、界面三组音量箱子全部推至 `0`                               | `SettingsPage`   |
| 3   | `key-rebel`     | 键位叛徒   | `改键` | 在设置页将任意键位绑定修改为非默认按键（设为 `H/J/K/L` 时触发 Vim 专属彩蛋台词） | `SettingsPage`   |
| 4   | `idle-watcher`  | 摸鱼观察员 | `发呆` | 在菜单页不操作，静待小黄或小蓝自动开始闲置游走                                   | `Stage.tick`     |

## 二、物理与失误整活（7 枚）

| #   | ID                 | 成就名     | 印章   | 触发条件                                                           | 触发位置                                     |
| --- | ------------------ | ---------- | ------ | ------------------------------------------------------------------ | -------------------------------------------- |
| 5   | `wall-stubborn`    | 头铁到底   | `头铁` | 关卡内连续 8 次移动被墙或障碍挡住原地挤压（`states.length === 0`） | `LevelAchievementTracker.onBlocked`          |
| 6   | `head-on-clash`    | 狭路相逢   | `相撞` | 关卡内首次触发空位落点冲突（两物体争夺同一空格并闪红叉）           | `LevelAchievementTracker.onConflict`         |
| 7   | `back-and-forth`   | 左右横跳   | `横跳` | 关卡内连续 6 次有效移动均为相邻反方向（`N↔S` 或 `E↔W`）            | `LevelAchievementTracker.onMove`             |
| 8   | `back-to-zero`     | 退回原点   | `归零` | 单关内步数曾达到 ≥ 10 步后，不经重置一路撤销回到开局第 0 步        | `LevelAchievementTracker.onUndo`             |
| 9   | `time-rewind`      | 时光倒流症 | `倒流` | 单关内累计撤销 ≥ 15 次后最终通关                                   | `LevelAchievementTracker.onClear`            |
| 10  | `last-second-undo` | 临门反悔   | `反悔` | 通关后浮层弹出前的 0.5 秒呼吸缓冲期内按下撤销，撤回胜利            | `LevelAchievementTracker.onUndo`             |
| 11  | `closer-look`      | 凑近瞧瞧   | `细看` | 在多图关卡中使用顶部缩略图卡片的放大预览功能                       | `LevelAchievementTracker.onThumbOverlayOpen` |

## 三、机关与规则奇观（11 枚）

| #   | ID               | 成就名   | 印章   | 触发条件                                                                                       | 触发位置                                 |
| --- | ---------------- | -------- | ------ | ---------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 12  | `self-cut`       | 痛下杀手 | `自刃` | 首次通过关门把角色自身（Albert 或 Kai）切掉                                                    | `LevelAchievementTracker.onTurnEnd`      |
| 13  | `whole-room-cut` | 连窝端了 | `连切` | 关门切掉一只内部正站着角色的悖论盒（连房带人一起收走）                                         | `LevelAchievementTracker.onTurnEnd`      |
| 14  | `double-cut`     | 一门双响 | `双切` | 单回合关门或连锁切图一次性移除 ≥ 2 个可移动实体                                                | `LevelAchievementTracker.onTurnEnd`      |
| 15  | `triple-cut`     | 一刃三落 | `三切` | 单回合关门或连锁切图一次性移除 ≥ 3 个可移动实体                                                | `LevelAchievementTracker.onTurnEnd`      |
| 16  | `door-escape`    | 门缝求生 | `擦肩` | 角色刚离开一扇开着的门格，同一帧内该门立刻在身后合拢                                           | `LevelAchievementTracker.onFrame`        |
| 17  | `portal-dizzy`   | 空间晕车 | `晕门` | 关卡内连续 4 步每一步都发生了传送门穿越                                                        | `LevelAchievementTracker.onMove`         |
| 18  | `switch-disco`   | 开关蹦迪 | `蹦迪` | 单关内累计切换开关状态 ≥ 10 次                                                                 | `LevelAchievementTracker.onSwitchToggle` |
| 19  | `hamster-wheel`  | 电子仓鼠 | `死循` | 首次触发未满足通关条件的传送带无限循环并锁定方向键                                             | `LevelAchievementTracker.onLoopLocked`   |
| 20  | `both-oracles`   | 两极巡礼 | `两极` | 当前存档累计踏足过无穷小（ε）与无穷大（∞）两种神谕空间                                         | `LevelPage.playTransfers`                |
| 21  | `orphan-oracle`  | 无根之页 | `无根` | 角色正身处 ε / ∞ 神谕空间时，该神谕的来源地图被切掉而角色仍安然留在神谕空间中                  | `LevelAchievementTracker.onTurnEnd`      |
| 22  | `conveyor-brake` | 以静制动 | `制动` | 单回合内靠垂直动量抵消让受传送带推动的物体原地停住，同时让另一条传送带上原本受阻的实体趁机脱困 | `LevelAchievementTracker.onMove`         |

## 四、技巧、毅力与终局里程碑（10 枚）

| #   | ID                      | 成就名   | 印章   | 触发条件                                                               | 触发位置                                 |
| --- | ----------------------- | -------- | ------ | ---------------------------------------------------------------------- | ---------------------------------------- |
| 23  | `no-regret`             | 无悔一步 | `无悔` | 在第 4 章及之后的任意关卡中，0 撤销、0 重置一次通关                    | `LevelAchievementTracker.onClear`        |
| 24  | `three-streak`          | 一气呵成 | `连胜` | 连续通关 3 关不同关卡，期间全程 0 撤销、0 重置（撤销或重置清空连胜）   | `recordFlawlessClear`                    |
| 25  | `optimal-clear`         | 一步不差 | `最优` | 在第 6 章及之后的任意关卡中，0 撤销、0 重置且步数 ≤ 求解器最优步数通关 | `LevelAchievementTracker.onClear`        |
| 26  | `attic-flawless`        | 破晓阁楼 | `破晓` | 在最终主线关 `10-3 阁楼`（最优 30 步）做到 0 撤销、0 重置一次通关      | `LevelAchievementTracker.onClear`        |
| 27  | `ten-chapters-flawless` | 十章无瑕 | `无瑕` | 第 1–10 章每一章都至少有 1 关做到 0 撤销、0 重置通关                   | `recordFlawlessClear`                    |
| 28  | `thousand-steps`        | 百转千回 | `执着` | 单关内累计走满 ≥ 250 步不重开并最终通关                                | `LevelAchievementTracker.onClear`        |
| 29  | `end-poem`              | 终末之诗 | `终末` | 通关最终主线关 `10-3`（附带「重温终末之诗」入口与作者 / GitHub 外链）  | `LevelAchievementTracker.onClear` / 派生 |
| 30  | `read-every-word`       | 一字不落 | `细读` | 全程不跳过、不加速完整看完一遍《终末之诗》                             | `EndPoem.finish`                         |
| 31  | `all-levels-cleared`    | 全图制霸 | `全通` | 通关全部主线关卡与全部挑战关卡                                         | `LevelAchievementTracker.onClear` / 派生 |
| 32  | `full-collection`       | 藏册圆满 | `圆满` | 集齐并盖下全部主线章、全部特殊事件章以及其余全部 31 枚成就章           | `LevelSelectPage` / 派生                 |

---

## 存档持久化结构

数据保存在当前存档槽 `SaveSlot`（`src/ui/store.ts`）中：

- `achievements?: string[]`：已解锁成就 ID 列表（如 `"orphan-oracle"`）。
- `achievementProgress?: { oracles?: ("epsilon" | "infinity")[]; flawlessLevels?: string[]; flawlessStreak?: string[] }`：跨局累积进度（神谕到访记录、无悔通关关卡集合、当前连续无悔通关序列）。
- 里程碑成就 `end-poem`、`all-levels-cleared`、`full-collection` 既在达成瞬间落盘弹 toast，也在 `listCollectibles()` 中做兜底派生，确保已有老存档无缝补齐。
