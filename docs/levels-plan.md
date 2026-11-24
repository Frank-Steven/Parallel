# Parallel 新关卡 · 当前计划（8 章 × 8 关 = 64 关）

- 状态：**64 / 64 可解**；52 关默认 BFS，3 关 `A* safe` 证明最短，9 关 witness。
- 总最短步数：**1657**。
- 逐关 L / 条件 / witness：`levels-coverage.md`。
- 总览 / 试玩：[README.md](../README.md)。
- 设计标准：`docs/levels-design.md`。
- 选关 UI 容量不作为约束；同事会改 UI。需要时继续加第 9 章或扩章。

## 章节

| 章 | 标题 | 主题 | 条件重点 |
| --- | --- | --- | --- |
| 1 | 同行 | 共享输入、镜像、墙锚、身体障碍 | `match` |
| 2 | 信号 | 板 / 门 / 开关 / 灯 | `match` + `lamps` |
| 3 | 切割 | 钥匙、切箱、切图、牺牲 | `match` + `entity-cut` + `map-cut` |
| 4 | 容器 | 传送门、parabox、clone、oracle | `match` + `enter-oracle` |
| 5 | 悖论 | loop、self-contain、map-cut | `loop` + `self-contain` + `map-cut` |
| 6 | 合流 | 混合条件 | 多条件汇合 |
| 7 | 回响 | clone / parabox 回响、自含、互指 | `self-contain` + `loop` + `map-cut` |
| 8 | 试炼 | 高难混合，4–6 条件 / 关 | 全部条件 |

## 章节 brief

### 第 1 章 · 同行（8）

`ch1-1` 与 `ch1-2` 已互换：首关 14 步，第二关 22 步；`ch1-1..4` 是 v1 的入门；`ch1-5` 镜像 + 箱子 flag；`ch1-6` 身体当单向门；`ch1-7` 两箱共享走廊；`ch1-8` 章末，镜像 + 两箱 + 两旗，终点格互相占位。第 1 章允许整体偏轻。

### 第 2 章 · 信号（8）

`ch2-1..4` 保留 v1；`ch2-2` 加强（第二 claimant / 结构失败），`ch2-4` 保留。`ch2-5` 奇偶开关；`ch2-6` 灯作为独立终态；`ch2-7` 一块板 / 两扇门的冲突时序；`ch2-8` 章末，两开关 + 两板 + 两灯，最后一拍同时结算。

### 第 3 章 · 切割（8）

`ch3-1` 交叉钥匙；`ch3-2` 切箱清路；`ch3-3` 切父箱切图（保留现状）；`ch3-4` 一刀两命；`ch3-5` 切钥匙 / 箱子；`ch3-6` 先救内容再切图；`ch3-7` 两个牺牲选一个；`ch3-8` 章末，双切 + 两个玩家目标。

### 第 4 章 · 容器（8）

`ch4-1..4` 跨图交换、父箱位置 = 出口、口袋、oracle + 自指 p + clone。`ch4-5` clone / Mobius 绕行；`ch4-6` 父箱决定 clone 出口；`ch4-7` 挪门：A 在密封口袋里把父箱推三格，第三推才把 B 的出口从墙变成走廊；`ch4-8` 环门：clone 同时是开竖井的钥匙和神谕入口，离板的一刻竖井永久封死。

### 第 5 章 · 悖论（8）

`ch5-1` loop relay（50 步 witness）；`ch5-2` 4box + 双板；`ch5-3` self-contain via clone；`ch5-4` 反锁：把 parabox 推进传送门让它自含，同时堵死传送门；`ch5-5` loop 机器；`ch5-6` 两个 clone 成环；`ch5-7` 连锁：切 clone → 松板 → 关门 → 切父箱 → 切图；`ch5-8` 章末，loop + 传送门自含 + 切图，A 必须跟进自己的箱子把 p 推上板。

### 第 6 章 · 合流（8）

> 合流：前面各章的条件在这里汇合，不是最终章；真正的最终考试在第 8 章。

`ch6-1` 第一关可以简单；`ch6-2` 灯独立；`ch6-3` 封库：先清空库房再切图；`ch6-4` oracle + self-contain + lamps。`ch6-5` 门后：混合 oracle / clone，t 内 (2,1) 的墙让 ε clone 无法被推开；`ch6-6` clone 环 + lamps；`ch6-7` 原处：sac 既是走廊塞子又是唯一刑场，正解是原地切；`ch6-8` 章末考试，t 内 (2,1) 的墙同样把 ε 入口固定住。

### 第 7 章 · 回响（8）

`ch7-1` clone 环入门；`ch7-2` 两个 clone 共享 parent；`ch7-3` Mobius 推箱；`ch7-4` self-contain via clone；`ch7-5` 切父箱、clone 退化为箱子；`ch7-6` 回声：两个 clone 共享同一房间，外层 clone 是唯一入口也是祭品；`ch7-7` 两图互指，移动父箱破环；`ch7-8` 收尾：两箱上板 + 父箱自含 + 同一父箱再上 q4 打开 A 的终点门。

### 第 8 章 · 试炼（8）

`ch8-1` 两图 / 四条条件；`ch8-2` 双切：两刀有硬顺序，先切 q 会杀掉第二扇门的开关；`ch8-3` self-contain + oracle + loop；`ch8-4` 克隆刀：灯的舱盖就是 c1 的终点格，先送人进舱再落盖；`ch8-5` 三箱路：闸门格同时是三箱通道和 parabox 唯一能死的地方，B 做 relay，A 撑门；`ch8-6` 借刀：盒子既是门闩也是祭品，两次切割各有一个刽子手；`ch8-7` 过桥：clone 是 A 进神谕的桥，B 必须等 A 过桥后再拆；`ch8-8` 终关：loop 由箱子承载，切图 + 灯 + 三个 match。

## 条件覆盖

| 条件 | 章节 |
| --- | --- |
| `match` | 全部 64 关 |
| `lamps` on/off | Ch2、Ch4、Ch6、Ch8 |
| `entity-cut` | Ch3、Ch6、Ch7、Ch8 |
| `map-cut` | Ch3、Ch5、Ch6、Ch7、Ch8 |
| `enter-oracle` | Ch4、Ch6、Ch8 |
| `self-contain` | Ch5、Ch6、Ch7、Ch8 |
| `loop` | Ch5、Ch7、Ch8 |
| clone / parabox | Ch4、Ch5、Ch7、Ch8 |

## 设计与验收规则

- 每关必须有：第一眼计划完整且错；3–5 步承诺；状态变化失败；两人 / 关键物体 stake；有意义的等待；第二拍。
- 难度优先于长度；不要用空走补长度。
- 每关可解；默认 BFS 优先，状态爆炸时用 `--astar-safe` 或 `--verify` witness。
- loop 关以 `--verify` 为准；A* 对 loop 可能返回假解。
- 逐关串行跑 solver；不要对整个目录并行跑。
- 验收时先跑已知 witness；witness 通过即可确认可解，再按需重跑 BFS 取最短。
