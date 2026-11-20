# Parallel 关卡格式

## 概述

关卡是 `levels/` 下的 JSON 文件，按「章节-序号」命名（如 `levels/1-1.json`）。`core/level.ts` 的 `parseLevel` 负责校验并规范化，`GameState.fromLevel` 负责构建运行时状态。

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

`LevelData.portalUnits` 是 `parseLevel` 从 `portal`/`portalUnit` 展开出的运行时字段，不写在 JSON 里。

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
| `id`          | 字符串 | 必填且非空；所有对象（包括 `portalUnit`）的 id 必须唯一                 |
| `type`        | 字符串 | 必填；取值见下方类型表                                                  |
| `position`    | 对象   | `{ "x": number, "y": number }`；除 `portalUnit` 外必填                  |
| `map`         | 字符串 | 可选；对象所在的地图 id，缺省为 `maps[0].id`。也可以引用运行时 Oracle 地图 `oracle:<源地图id>:<epsilon\|infinity>`，把物体直接配置进神谕空间。`portalUnit` 没有这个字段 |
| `orientation` | 对象   | 可选；`{ "rotation": number, "mirrored": boolean }`，缺省不旋转不镜像   |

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
| `portal`     | `pair` 或 `routes`      | 传送门块的简写，二选一；解析时展开成单向通道          |
| `portalUnit` | `from`、`to`            | 显式单向通道；不占格，没有顶层 `position`/`map`       |
| `plate`      | 无                      | 压力板；被角色或物体压住时输出激活信号                |
| `switch`     | 无                      | 开关；激活态是运行时的锁存状态，不写在数据里          |
| `keyhole`    | `key`                   | 配对钥匙的 id；一把钥匙最多被一个钥匙孔引用           |
| `key`        | 无                      | 可推动的钥匙；推入配对钥匙孔后锁存                    |
| `parabox`    | `target`                | 目标地图 id；每张地图至多有一个真 parabox 作为父箱    |
| `clone`      | `of`                    | 父 `parabox` 的 id；不能写 `target`，运行时从父箱继承 |

### 传送门

传送门不占格，也不会变成实体。它有两种写法：`portal` 是按格书写的简写，`portalUnit` 是通道本体。

`portal` 的 `position` 是传送门块所在的格，`pair` 指向另一个传送门块，四个面分别对穿到对方的反 face。也可以改用 `routes` 逐面指定出口：

```jsonc
// 一对直线对穿的传送门块
{ "type": "portal", "id": "p1", "position": { "x": 2, "y": 2 }, "pair": "p2" }
{ "type": "portal", "id": "p2", "position": { "x": 6, "y": 2 }, "pair": "p1" }

// 只指定部分面，且出口可以拐弯
{
  "type": "portal",
  "id": "p1",
  "position": { "x": 2, "y": 2 },
  "routes": { "west": { "block": "p2", "face": "north" } }
}
```

`portalUnit` 自己写两个端点：

```jsonc
{
  "type": "portalUnit",
  "id": "u1",
  "from": { "position": { "x": 2, "y": 2 }, "direction": "west" },
  "to": { "position": { "x": 6, "y": 2 }, "direction": "north" },
}
```

| 端点字段    | 类型   | 说明                                                                                         |
| ----------- | ------ | -------------------------------------------------------------------------------------------- |
| `mapId`     | 字符串 | 可选；端点所在地图。`portal` 缺省为所属块的地图；`portalUnit` 没有自身地图，缺省为第一张地图 |
| `position`  | 对象   | 表面附着的格；通常是一堵墙，但当前允许是空地                                                 |
| `direction` | 字符串 | 这一面的外法线，指向相邻的空地                                                               |

端点的**工作格**是 `position` 沿 `direction` 的相邻格。进入发生在工作格朝表面走的时候；出来后落在出口端点的工作格上，方向是出口的外法线。

`portal` 展开出的通道 id 形如 `p1:west`；显式 `portalUnit` 的 id 由作者指定。两者都放进 `LevelData.portalUnits`，再由 `GameRules` 建成静态的 `units` 表。

传送门的几何校验尚未实现 [todo]：表面是否在墙上的约定、工作格是否在图内且非墙、同一表面的入口是否唯一、跨图策略、`portalUnit.mapId` 是否存在、`from`/`to` 是否同一表面，目前都不会让加载失败。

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

`parabox` 的 `target` 必须是 `maps` 里已存在的地图（不能指向运行时 Oracle map）；每张地图至多有一个真 parabox 作为父箱。`clone` 的 `of` 必须指向 `parabox`，`target` 从父箱继承，不写在 JSON 里。父箱可以在自己的 target map 里（自指），这由运行时的位置关系推导。

运行时的 Oracle map 不写在 `maps` 里；对象的 `map` 可以按 `oracle:<源地图id>:<kind>` 引用它（解析时校验源地图存在），显式 `portalUnit` 的 `mapId` 目前也可以指向它，但这项引用不做校验。

## 通关条件

```jsonc
{
  "type": "match",
  "player": "A",
  "flag": "a",
}
```

`match` 表示 `player` 指向的实体与 `flag` 指向的目标重合。`player` 是实体 id，不要求必须是角色，箱子等物体也可以作为主体；`flag` 必须是 `flag` 类型的对象。多条条件全部满足时才通关；`conditions` 为空时 `isSolved()` 直接返回 `true`。

扩展通关条件尚未实现 [todo]：无限循环、进入 epsilon 空间、灯的组合状态等目前都没有对应的条件类型。

## 加载期校验

`parseLevel` 会拒绝这些错误：

- 顶层不是对象；`maps` 不是非空数组；`objects`/`conditions` 不是数组。
- 地图不是对象；`id` 为空；`tiles` 为空或行宽不一致；宽高不是奇数（现状；按「地图」节的新规则此项将放开，偶数边长只限制 parabox 进入）。
- 对象不是对象；`id`/`type` 为空；对象 id 重复；`type` 未知；`map` 引用了不存在的地图（含不存在的 Oracle 引用）。
- `position` 不是 `{ x, y }`；方向名不是 `north`/`south`/`east`/`west`；`map`/`mapId` 为空字符串；`orientation` 不是对象，或 `rotation` 不是数字、`mirrored` 不是布尔值。
- `conveyor` 缺少入口或出口；`door`/`lamp` 的 `signals` 为空或不是非空字符串数组；`signalMode` 不是 `"any"`/`"all"`。
- `portal` 同时给出或同时缺少 `pair` 与 `routes`；`routes` 为空、键不是方向名、出口不是 `{ block, face }`；`pair`/`routes` 指向的不是已存在的传送门块。
- `portalUnit` 的 `from`/`to` 不是端点对象；展开出的通道 id 与显式 id 撞名。
- `keyhole` 的 `key` 不是已存在的钥匙；同一把钥匙被多个钥匙孔引用。
- `parabox` 缺少 `target`，或 `target` 不是已存在的地图；同一张地图有多个父箱。
- `clone` 的 `of` 不是 `parabox`；`clone` 写了 `target`。
- `player`/`box`/`key`/`parabox`/`clone` 的初始位置越界或在墙上。
- `match` 的 `type` 不是 `match`；`player`/`flag` 为空；`player` 引用的实体不存在；`flag` 引用的对象不是目标点。

## 未校验与限制

以下情况当前不会让加载失败：

- 地图 id 重复。
- 静态装置（`flag`、`conveyor`、`door`、`plate`、`switch`、`keyhole`、`lamp`、`portal`）的初始位置越界或在墙上。
- 两个对象的初始位置重叠。
- `position` 的坐标不是整数。
- 字符画里出现 `W`/`.` 之外的字符。
- `orientation.rotation` 超出 0–3（运行时取模）。
- 传送门几何：表面是否在墙上、工作格是否越界或在墙上、同一表面的入口是否唯一、跨图策略。
- 显式 `portalUnit` 的 `mapId` 是否存在，包括运行时 Oracle map。
- `portalUnit` 的 `from`/`to` 是否是同一表面。
- 除了 `match` 之外的扩展通关条件。

## 相关文档

- [玩法与机关](profile.md)
- [架构与开发计划](architecture.md)
- [关卡示例](../levels/1-1.json)
