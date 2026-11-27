# Parallel 关卡格式

## 概述

关卡是 `levels/` 下的 JSON 文件，按「章-序号」命名（如 `levels/1-1.json`）。`core/level.ts` 的 `parseLevel` 负责校验并规范化，`GameState.fromLevel` 负责构建运行时状态。

坐标以左上角为原点，x 向右、y 向下。方向名固定为 `north`、`south`、`east`、`west`。

## 关卡清单

`levels/index.json` 不是单关数据，而是关卡清单：

```jsonc
{
  "chapters": [
    {
      "id": "1",
      "title": "第 1 章 · 同行",
      "levels": ["1-1.json", "1-2.json", "1-3.json"]
    }
  ]
}
```

`chapters` 的顺序就是流程顺序；`levels` 里的文件名相对 `levels/`。通关一关解锁清单中的下一关，选关岛与「新游戏」的起点都以此为准。

## 顶层结构

```jsonc
{
  "maps": [],
  "objects": [],
  "conditions": [],
}
```

| 字段         | 类型 | 说明                                 |
| ------------ | ---- | ------------------------------------ |
| `maps`       | 数组 | 必填且非空；每项是一张地图           |
| `objects`    | 数组 | 必填；每项是一个关卡对象             |
| `conditions` | 数组 | 必填；可为空数组；每项是一条通关条件 |
| `cutMaps`    | 数组 | 可选；状态快照中已被切掉的地图 id，可包含 Oracle map |
| `looped`     | 布尔 | 可选；状态快照是否由真循环产生       |

`LevelData.portalPairs` 是 `parseLevel` 从 `portal` 归一化出的运行时字段（地图已填好、表面唯一性已校验），不写在 JSON 里。

一个最小的可通关关卡：

```jsonc
{
  "maps": [{ "id": "1", "tiles": ["WWWWW", "W...W", "WWWWW"] }],
  "objects": [
    { "type": "player", "id": "A", "position": { "x": 1, "y": 1 } },
    { "type": "flag", "id": "a", "position": { "x": 3, "y": 1 } },
  ],
  "conditions": [{ "type": "match", "player": "A", "flag": "a" }],
}
```

## 地图

```jsonc
{
  "id": "1",
  "tiles": ["WWWWW", "W...W", "WWWWW"],
}
```

| 字段    | 类型       | 说明                                             |
| ------- | ---------- | ------------------------------------------------ |
| `id`    | 字符串     | 必填且非空；对象通过 `map` 引用它                |
| `tiles` | 字符串数组 | 必填且非空；每行长度必须一致，宽度和高度由此推导 |

地图的 `width`/`height` 不写在 JSON 里，由字符画推导。边长奇偶不再强制：Parabox 的进入落点是进入侧的边中心格，只有奇数边长的边才有唯一边中心格——偶数边长的边无法作为进入侧（从该侧进入时落点不存在、进入不发生），宽高均为偶数的地图因此无法进入；离开不受边长奇偶限制。target 为长方形的 parabox 在箱格内被拉伸为正方形渲染，进入后恢复正常方格比例（见 multiview-parabox.md §7.7）。

> 现状：加载期校验仍要求宽高为奇数，按上述规则放开是待办（放开后只有「从偶数边进入」这一行为在运行时被拒绝，地图本身可以加载）。

字符画里 `W` 是墙，`.` 是空地。核心只把 `W` 当作阻挡，其它字符不会让加载失败，但目前也没有为它们定义语义。

地图 id 应唯一；当前不校验重复 id，重复时运行时的地图表会保留最后一张。

运行时的 Oracle map 由 `GameRules.fromLevel` 为每张源地图生成（epsilon/infinity 各一张），不写在关卡 JSON 的 `maps` 里；但对象的 `map` 可以按 id 引用它（见上表）。模板固定为 5×5：中心格是墙（原 Map 箱），边界无墙，物体的初始位置校验同样适用（不能放在中心墙上）。

## 对象通用字段

| 字段          | 类型   | 说明                                                                    |
| ------------- | ------ | ----------------------------------------------------------------------- |
| `id`          | 字符串 | 必填且非空；所有对象（包括 `portal`）的 id 必须唯一                     |
| `type`        | 字符串 | 必填；取值见下方类型表                                                  |
| `position`    | 对象   | `{ "x": number, "y": number }`；除 `portal` 外必填                      |
| `map`         | 字符串 | 可选；对象所在的地图 id，缺省为 `maps[0].id`。也可以引用运行时 Oracle 地图 `oracle:<源地图id>:<epsilon\|infinity>`，把物体直接配置进神谕空间。`portal` 没有这个字段 |
| `orientation` | 对象   | 可选；`{ "rotation": number, "mirrored": boolean }`，缺省不旋转不镜像   |
| `cut`         | 布尔   | 可选；状态快照中该可移动实体已被切掉；静态装置不能单独 cut |

`position` 的坐标是数字，当前不校验整数。只有 `player`、`box`、`key`、`parabox`、`clone` 的初始位置会检查是否在地图内、是否在墙上；其它静态装置的初始位置不做这项检查。

`orientation.rotation` 是顺时针 90° 的次数，运行时按 4 取模归一化到 0–3；`mirrored` 是沿竖直轴镜像。应用顺序是先旋转后镜像。玩家的输入变换、`parabox` 的进/出几何和 `clone` 的进入几何会使用它；其它类型保留但不使用。

## 对象类型

| `type`       | 专有字段                | 说明                                                  |
| ------------ | ----------------------- | ----------------------------------------------------- |
| `player`     | 无                      | 可移动角色；输入方向按自身 `orientation` 变换         |
| `box`        | 无                      | 可推动的箱子                                          |
| `flag`       | 无                      | 目标点；与实体的绑定由 `conditions` 表达              |
| `conveyor`   | `entrance`、`exit`      | 必填，取值是方向名；分别指入口和出口所在的那一侧      |
| `door`       | `signals`、`signalMode` | `signals` 必填且非空；开合由信号推导，不写在数据里    |
| `lamp`       | `signals`、`signalMode` | 与门相同，亮灭由信号推导                              |
| `portal`     | `a`、`b`                | 一对双向传送门；不占格，没有顶层 `position`/`map`     |
| `plate`      | 无                      | 压力板；被角色或物体压住时输出激活信号                |
| `switch`     | `active`                | 开关；`active` 可选，用于状态快照恢复锁存态，缺省关闭 |
| `keyhole`    | `key`                   | 配对钥匙的 id；一把钥匙最多被一个钥匙孔引用           |
| `key`        | 无                      | 可推动的钥匙；推入配对钥匙孔后锁存                    |
| `parabox`    | `target`                | 目标地图 id；每张地图至多有一个真 parabox 作为父箱    |
| `clone`      | `of`                    | 父 `parabox` 的 id；不能写 `target`，运行时从父箱继承 |

### 传送门

传送门不占格，也不会变成实体。一个 `portal` 对象就是**一对双向传送门**：`a`、`b` 两个端点各是一个表面，从任一表面进去，从另一个表面出来。每一对在画面上染一种颜色（按声明顺序从配色表取），颜色即传送门对的身份标识。

```jsonc
{
  "type": "portal",
  "id": "p1",
  "a": { "position": { "x": 2, "y": 2 }, "direction": "west" },
  "b": { "position": { "x": 6, "y": 2 }, "direction": "north" }
}
```

| 端点字段    | 类型   | 说明                                                     |
| ----------- | ------ | -------------------------------------------------------- |
| `mapId`     | 字符串 | 可选；端点所在地图，缺省为第一张地图；会校验地图存在     |
| `position`  | 对象   | 表面附着的格；通常是一堵墙，但当前允许是空地             |
| `direction` | 字符串 | 这一面的外法线，指向相邻的空地                           |

端点的**工作格**是 `position` 沿 `direction` 的相邻格。进入发生在工作格朝表面走的时候；出来后落在配对端点的工作格上，方向是配对端点的外法线。

一个表面（地图 + 格 + 法线方向）最多属于一对传送门——同一对的两端也不能是同一表面，加载期会拒绝。归一化后的传送门对放进 `LevelData.portalPairs`，再由 `GameRules` 建成静态的 `pairs` 表与「表面 → 配对端点」的双向索引。

传送门的其余几何校验尚未实现 [todo]：表面是否在墙上的约定、工作格是否在图内且非墙、跨图策略，目前都不会让加载失败。

### 信号绑定

门和灯通过 `signals` 绑定信号源；`signalMode` 取 `"any"`（或模式）或 `"all"`（且模式），缺省为 `"any"`。信号源和装置是自由绑定：一个信号源可以绑定多个装置，一个装置也可以绑定多个信号源。

```jsonc
// 门 d1 绑定压力板 p1 一个信号源
{ "type": "door", "id": "d1", "signals": ["p1"] }

// 灯 l1 绑定两个信号源，且模式：p1 与 k1 同时激活时才点亮
{ "type": "lamp", "id": "l1", "signals": ["p1", "k1"], "signalMode": "all" }
```

### 朝向与镜像

```jsonc
// 角色 B 顺时针转了 90°：玩家按「上」，B 实际向东走
{ "type": "player", "id": "B", "position": { "x": 3, "y": 1 }, "orientation": { "rotation": 1 } }

// 角色 C 被镜像：左右互换
{ "type": "player", "id": "C", "position": { "x": 5, "y": 1 }, "orientation": { "mirrored": true } }
```

`rotation` 是顺时针 90° 的次数，`mirrored` 是是否沿竖直轴镜像，应用顺序是先旋转后镜像。玩家输入按自身朝向变换；`parabox`/`clone` 的朝向会影响进入它们的落点与角色朝向组合，离开目标空间时使用父箱的朝向。

### Parabox 与克隆

```jsonc
{
  "maps": [
    { "id": "m", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
    { "id": "t", "tiles": ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
  ],
  "objects": [
    {
      "type": "parabox",
      "id": "p",
      "map": "m",
      "position": { "x": 1, "y": 1 },
      "target": "t",
    },
    {
      "type": "clone",
      "id": "c",
      "of": "p",
      "map": "m",
      "position": { "x": 2, "y": 2 },
    },
  ],
  "conditions": [],
}
```

`parabox` 的 `target` 必须是 `maps` 里已存在的地图（不能指向运行时 Oracle map）；每张地图至多有一个真 parabox 作为父箱。`clone` 的 `of` 必须指向 `parabox`，`target` 从父箱继承，不写在 JSON 里。父箱可以在自己的 target map 里（自指），这由运行时的位置关系推导；但父箱自身不能从这张地图的边界离开。其它实体从自指空间边界离开时，先算父箱外侧落点：落点是墙或无法落位则离开不成立，越界才是 infinity。

运行时的 Oracle map 不写在 `maps` 里；对象的 `map` 可以按 `oracle:<源地图id>:<kind>` 引用它（解析时校验源地图存在），传送门端点的 `mapId` 也可以指向它（同样校验存在）。

## 状态快照字段

以下字段只用于求解器导出的状态快照（`--state`），普通关卡可以省略：

```jsonc
{
  "maps": [/* 原地图 */],
  "objects": [/* 输出时的位置/朝向/锁存/cut */],
  "conditions": [/* 原通关条件 */],
  "cutMaps": ["m", "oracle:m:epsilon"],
  "looped": true
}
```

- `cutMaps`：已切掉的地图 id；可引用声明地图或运行时 Oracle map。地图上的对象仍保留在 `objects` 里，但运行时不可见。
- `objects[].cut`：状态快照中被切掉的可移动实体（角色/箱子/钥匙/parabox/clone）；保留 id 和位置，便于 `entity-cut` 等条件继续校验。
- `switch.active`：开关的锁存态。
- `looped`：当前状态由真循环产生；加载后 `loop` 条件在没有新回合上下文时视为已满足。
- 快照仍保留原地图、静态装置与 `conditions`，因此导出的 JSON 可以直接作为关卡文件打开。

## 通关条件

所有条件按「全部满足」判定；`conditions` 为空时 `isSolved()` 直接返回 `true`。`loop` 需要本回合结果（`isSolved(turn)`），初始状态、撤销后或 reset 后没有回合上下文，恒不满足。

### match

```jsonc
{ "type": "match", "player": "A", "flag": "a" }
```

`player` 指向的实体与 `flag` 指向的目标重合。`player` 是实体 id，不要求必须是角色，箱子等物体也可以；`flag` 必须是 `flag` 类型的对象。

### enter-oracle

```jsonc
{ "type": "enter-oracle", "player": "A", "source": "m", "kind": "epsilon" }
```

实体最终位于 `oracle:<source>:<kind>`。`source` 必须是关卡里声明的地图（不能是 oracle），`kind` 为 `epsilon` 或 `infinity`。

### lamps

```jsonc
{ "type": "lamps", "on": ["l1"], "off": ["l2"] }
```

`on` 中的灯必须亮，`off` 中的灯必须灭；未列出的灯不限。灯必须存在且所在地图未被切，被切的灯既不满足 on 也不满足 off。

### map-cut

```jsonc
{ "type": "map-cut", "map": "t" }
```

指定地图被切。`map` 可以是声明地图或运行时 oracle 地图 id。

### entity-cut

```jsonc
{ "type": "entity-cut", "player": "b" }
```

指定实体已被切掉。实体所在地图被切时同样视为不存在。

### self-contain

```jsonc
{ "type": "self-contain", "player": "p" }
```

真 parabox 位于自己的 target map 里。`player` 必须是 `parabox`，克隆不接受。

### loop

```jsonc
{ "type": "loop" }
```

产生当前状态的回合出现真循环：`states.length - loopFrom >= 2`。单帧自环（装置把物体顶住）不算。

## 加载期校验

`parseLevel` 会拒绝这些错误：

- 顶层不是对象；`maps` 不是非空数组；`objects`/`conditions` 不是数组。
- 地图不是对象；`id` 为空；`tiles` 为空或行宽不一致；宽高不是奇数（现状；按「地图」节的新规则此项将放开，偶数边长只限制 parabox 进入）。
- 对象不是对象；`id`/`type` 为空；对象 id 重复；`type` 未知；`map` 引用了不存在的地图（含不存在的 Oracle 引用）。
- `position` 不是 `{ x, y }`；方向名不是 `north`/`south`/`east`/`west`；`map`/`mapId` 为空字符串；`orientation` 不是对象，或 `rotation` 不是数字、`mirrored` 不是布尔值。
- `conveyor` 缺少入口或出口；`door`/`lamp` 的 `signals` 为空或不是非空字符串数组；`signalMode` 不是 `"any"`/`"all"`。
- `portal` 的 `a`/`b` 不是端点对象；端点引用了不存在的地图；一个表面被多对传送门（或同一对的两端）占用。
- `keyhole` 的 `key` 不是已存在的钥匙；同一把钥匙被多个钥匙孔引用。
- `parabox` 缺少 `target`，或 `target` 不是已存在的地图；同一张地图有多个父箱。
- `clone` 的 `of` 不是 `parabox`；`clone` 写了 `target`。
- `player`/`box`/`key`/`parabox`/`clone` 的初始位置越界或在墙上。
- 门所在的格子里只能有空气、钥匙孔、flag 或可移动物体（`player`/`box`/`key`/`parabox`/`clone`）；传送带、压力板、开关、灯、另一扇门等静态机关不能与门重合。
- 同一格最多一个占格对象：`player`/`box`/`key`/`parabox`/`clone`/`switch`/`lamp` 不能两两同格；`cut` 的对象与已锁存到配对钥匙孔的钥匙不参与此项检查。`flag`/`conveyor`/`plate`/`keyhole` 等非占格装置可以与一个占格对象同格；门格按上一条规则处理。
- 通关条件类型未知；`match` 的 `player`/`flag` 为空、`player` 引用的实体不存在，或 `flag` 引用的对象不是目标点。
- `enter-oracle` 的 `source` 不是声明地图，或 `kind` 不是 epsilon/infinity。
- `lamps` 的 `on`/`off` 都为空、引用了不存在的灯、引用了非 lamp，或同一盏灯重复出现。
- `map-cut` 引用了不存在的地图；`entity-cut` 引用了不存在的实体。
- `self-contain` 引用的不是真 parabox。

## 未校验与限制

以下情况当前不会让加载失败：

- 地图 id 重复。
- 静态装置（`flag`、`conveyor`、`door`、`plate`、`switch`、`keyhole`、`lamp`）的初始位置越界或在墙上。
- `position` 的坐标不是整数。
- 字符画里出现 `W`/`.` 之外的字符。
- `orientation.rotation` 超出 0–3（运行时取模）。
- 传送门几何：表面是否在墙上、工作格是否越界或在墙上、跨图策略。
- 条件 JSON 中的未知额外字段（目前只按类型读取已知字段）。

## 相关文档

- [玩法与机关](profile.md)
- [架构与开发计划](architecture.md)
- [关卡示例](../levels/1-1.json)
