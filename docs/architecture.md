# Parallel 架构

## 技术栈

- **外壳**：Tauri 2（Rust 仅作桌面容器，不含游戏逻辑）
- **前端**：Vite + TypeScript
- **渲染**：three.js（WebGL，承担粒子、泛光等视效，见 vision.md）
- **音频**：Web Audio API（见 audio.md）
- **测试**：Vitest
- **包管理**：yarn

游戏核心（规则、动量系统、状态转移）全部在 TypeScript 前端实现，与渲染层解耦，可独立测试。仓库根目录下的 `LevelSolver/` 是早期的 C++ 规则原型，仅作设计参考，不参与构建。

## 目录结构

```
parallel/
├── docs/                  # 设计文档（profile / vision / audio / 本文档）
├── src/
│   ├── index.html         # Vite 入口
│   ├── main.ts            # 启动：常驻世界 + 常驻舞台 + 场景管理器，登记各场景
│   ├── core/              # 游戏核心，纯 TypeScript，不依赖渲染
│   │   ├── direction.ts   # 方向枚举与向量运算、角色朝向/镜像（Orientation）
│   │   ├── entity.ts      # 实体联合类型（角色/箱子/目标/传送带/门）与占用规则
│   │   ├── momentum.ts    # 动量与颜色仲裁（MoveType 的赢面优先级）
│   │   ├── level.ts       # 关卡数据类型与加载/校验
│   │   └── state.ts       # GameState：动量处理循环、状态转移、通关判定、循环检测
│   ├── renderer/          # three.js 显示层：统一的世界渲染与镜头
│   │   ├── geometry.ts    # Rect：格子空间的矩形——镜头追踪、块覆盖、走位范围的统一表达
│   │   ├── camera.ts      # 镜头：追踪一个矩形让它合适居中（整图/角色包围盒/角色附近同构）；
│   │   │                  # CameraRig 把多个镜头排列在画布上（分屏视图的后手）
│   │   ├── world.ts       # 常驻世界渲染器：实体（角色数量不限/箱子/目标）、地形、渲染循环
│   │   ├── effects.ts     # 显示特效：淡入淡出/闪烁/目标脉冲/滑动/临时指示器
│   │   ├── blackout.ts    # 全局唯一的黑场遮罩（每帧跟随镜头视野并集）
│   │   └── theme.ts       # 配色与网格造型（地形/块/踏板/铡刀/角色/目标圆环）
│   ├── audio/             # Web Audio 音乐分层与音效（按 audio.md 实现）
│   └── ui/                # 界面（按 vision.md 实现）
│       ├── stage.ts       # 舞台：常驻角色们（1 个或更多）、障碍、交互序列（走位/推箱/挤压）
│       ├── character.ts   # 角色编制（CharacterSpec）与角色状态（Character）
│       ├── way-finder.ts  # 寻路：阻挡谓词上的 BFS（到点/到区域/让位/块周站位）
│       ├── tiles.ts       # 字符画工具：所有场景的地图都是字符画（#/W = 实心）
│       ├── scene.ts       # Scene 接口 + SceneManager：全局唯一的场景切换（变焦转场）
│       ├── page.ts        # 页面基类：DOM 投影、点击区、键盘焦点导航（上下文 + 项）
│       ├── blocks/        # 控件块：地图上覆盖一个矩形的控件
│       │   ├── block.ts   # 块基类：网格造型 + DOM 投影 + 实心格 + 目标圆环
│       │   ├── button.ts  # 按钮块（点亮带框/悬停淡高亮/按下高亮，挤压后生效）；铡刀开关块
│       │   ├── text.ts    # 文本块：标题/普通/次要，叠放不占空间（游走不停留其上）
│       │   └── group.ts   # 控件组：组内目标唯一（按钮组、音量滑条 = 踏板 + 箱子）
│       ├── pages/         # 各场景，同一构造方式（一座岛 + 一层 DOM）
│       │   ├── main-menu.ts   # 主菜单岛
│       │   ├── saves.ts       # 存档岛（多槽位）
│       │   ├── settings.ts    # 设置岛（侧栏 + 音量/画面/键位子页面机关）
│       │   └── level.ts       # 关卡岛：HUD、历史栈、游戏规则驱动角色
│       ├── store.ts       # 设置（含键位映射）与多槽位存档的 localStorage 持久化
│       └── ui.css         # 极简线框界面样式（菜单/设置/存档/关卡 HUD 共用）
├── src-tauri/             # Tauri 配置与壳代码
├── levels/                # 关卡 JSON，经 Vite publicDir 挂载到 / 并随构建拷贝
└── .github/workflows/     # CI：前端类型检查/测试/构建 + Rust cargo check
```

### 显示逻辑的统一

重构后全游戏的显示围绕一个大分类展开——**矩形**（`renderer/geometry.ts` 的 Rect）：

- **镜头**（`camera.ts`）只做一件事：追踪一个矩形，让它合适地位于画面中央。追踪目标是每帧求值的矩形提供者，因此「适配整张地图」「跟随所有角色的包围盒」「聚焦某个角色附近」完全同构，只是矩形来源不同；地图大小不限，镜头负责适配。`CameraRig` 预留了多镜头排列（视口列表 + 分视口渲染/投影），后续按角色分屏时各自追踪不同的矩形即可。
- **场景**（`scene.ts`）都是一座岛（字符画地形 + 实心格）+ 一层 DOM + 角色编制（数量不限）。岛屿没有世界位置——黑场盖满后旧地形整组撤下、新地形换上（交换不可见），不需要多岛共存与设防/撤防台账。
- **转场**（`scene.ts` 的 `go`）利用镜头变焦：变焦拉近收到角色们的包围盒上（黑场同步淡入）→ 黑场中换岛、角色走位到新站位（转场中边界不构成阻挡，位置始终连续）→ 变焦拉远揭示新岛（黑场同步淡出）。角色是画面中唯一的线索，永不瞬移。
- **控件**（`blocks/`）都是覆盖一个矩形的块：网格造型 + DOM 投影 + 实心格；文本块不占空间（角色游走不停留其上，避免与文本重叠）。可交互控件共用一套状态语言：点亮 = 带框、悬停 = 淡高亮、按下 = 高亮（松手恢复）、目标 = 闪烁圆环。
- **控件组**（`blocks/group.ts`）共享一个目标：组的状态未达稳定态前，任何时刻目标只有一个——设定新目标即替换旧目标（执行中的直接改向，如推箱途中改档位）；不同组的请求排队执行。成组出现的按钮（并排或纵向列表）也是组。
- **障碍**（`stage.ts`）只有一种：不可进入的格子（边界之外 / 地形实心 / 动态机关 / 箱子），寻路在此基础上做 BFS。
- **焦点**（`page.ts`）让键盘用户始终知道「光标」在控制什么：键盘导航 = Tab 切换上下文（如设置页的侧栏 ↔ 内容区）+ 上下在上下文内选择 + 左右调整（沿用游戏键位映射，只多一个 Tab）。焦点态复用控件的悬停态（按钮淡高亮、整条滑条踏板浅高亮、角色走位）；焦点落在滑条上即进入调整——闪烁圆环落在箱子所在档位，左右键直接把目标从箱子位置开始移动，不用按确认。鼠标一接管，键盘焦点即退场；页面忙（内容切换中）时键盘导航整体忽略。游戏接管一切 DOM 键盘操作（`scene.ts` 窗口级拦截默认行为）。

## 关卡格式

关卡为 JSON 文件，放在 `levels/` 下，按「章节-序号」命名（如 `levels/1-1.json`）。以 `levels/1-1.json` 为例：

```jsonc
{
  "maps": [
    {
      "id": "1",              // 地图 id，一个关卡可含多张地图（配合 Parabox 的子空间）
      "tiles": ["WWWWW",      // 按行的字符画，W = 墙，. = 空地
                "W.W.W"]
    }
  ],
  "objects": [
    // position 为 (x, y)，x 向右、y 向下，以左上角为原点
    { "type": "player", "id": "A", "position": { "x": 1, "y": 1 } },
    { "type": "flag",   "id": "a", "position": { "x": 1, "y": 4 } }
  ],
  "conditions": [
    { "type": "match", "player": "A", "flag": "a" }  // A 到达 a 即满足
  ]
}
```

地图的 `width`/`height` 不写在 JSON 里，由 `tiles` 的列数/行数推导（`MapData` 上有这两个字段，供核心逻辑做边界判断）。

`objects[].type` 与 profile.md 中的机关一一对应：`player`、`box`、`flag`（目标）、`conveyor`（传送带）、`door`、`portal`、`plate`（压力板）、`switch`、`keyhole`、`key`、`lamp`、`parabox`。

每种对象只带自己该有的字段：

| 类型 | 专有字段 |
| --- | --- |
| `player` | `orientation`（唯一真正生效的类型，见下） |
| `box`、`flag`、`plate`、`switch`、`key` | 无 |
| `conveyor` | `entrance`、`exit`（必填，取值 `north`/`south`/`east`/`west`，指入口/出口所在的那一侧，如 `{"entrance": "west", "exit": "east"}` 是西进东出） |
| `door` | `signals`（必填）、`signalMode`、`open`（缺省为关着） |
| `lamp` | `signals`（必填）、`signalMode` |
| `portal` | `pair`（配对的另一扇传送门的 id） |
| `keyhole` | `key`（配对钥匙的 id） |
| `parabox` | `target`（它指向的空间 id） |

`core/level.ts` 的 `parseLevel` 会在加载阶段拒绝这些错误：对象 id 重复、引用了不存在的地图、`conveyor` 缺少入口或出口、`door`/`lamp` 的 `signals` 为空、`match` 条件引用了不存在的实体、`match` 的 `flag` 指向的不是目标点。

信号绑定通过 `signals` 和 `signalMode` 字段表达（见 profile.md 的信号系统，自由绑定 + 或/且模式）：

```jsonc
// 门 d1 绑定压力板 p1 一个信号源
{ "type": "door", "id": "d1", "signals": ["p1"] }
// 灯 l1 绑定两个信号源，且模式：p1 与 k1 同时激活时才点亮
{ "type": "lamp", "id": "l1", "signals": ["p1", "k1"], "signalMode": "all" }
```

目标（`flag`）与角色的绑定关系由 `match` 通关条件表达，不需要在 flag 对象上重复声明：一个 flag 被多个 `match` 条件引用即绑定多个角色（例如要求 A、B 同时站上同一目标，就写两条 `match`）。渲染时目标圆环按绑定角色的颜色分段显示，未被任何条件绑定的目标为中性色。

`signalMode` 取 `"any"`（或模式）或 `"all"`（且模式），缺省为 `"any"`；只绑定一个信号源时无需指定。

角色可以带 `orientation` 字段配置朝向/镜像（仅 `player` 有效）：

```jsonc
// 角色 B 顺时针转了 90°：玩家按「上」，B 实际向东走
{ "type": "player", "id": "B", "position": { "x": 3, "y": 1 }, "orientation": { "rotation": 1 } }
// 角色 C 被镜像：左右互换
{ "type": "player", "id": "C", "position": { "x": 5, "y": 1 }, "orientation": { "mirrored": true } }
```

`rotation` 为顺时针 90° 的次数（0–3），`mirrored` 为是否沿竖直轴镜像，应用顺序是先旋转后镜像；缺省不旋转不镜像。玩家输入的方向按每个角色各自的 `orientation` 变换后再进入动量系统（`core/direction.ts` 的 `applyOrientation`）。悖论机关对角色朝向的旋转/镜像按相对关系用 `composeOrientation` 组合。

## 核心循环与代码的对应

profile.md 中的动量处理循环在 `core/state.ts` 中实现，`GameState.applyMovement(direction)` 执行一次玩家输入，按文档的四个阶段反复推进直到稳定，返回 `{ states, loopFrom }`——`states` 是每轮循环后的帧（不含起始帧，也不含回到旧状态的那一帧），`loopFrom` 指向环在 `states` 里的起点，没有循环时为 `undefined`：

1. **预处理**：动量沿接触链与特殊链条传递；
2. **抵消和仲裁**：反向动量抵消，主动/非主动物体按规则取舍；
3. **应用动量**：计算末位置、处理落点冲突（含传送带进入规则：从主入口那一侧进来记为 `passive`，其余方向记为 `insert`，出口那一侧进不去）；
4. **新动量产生**：传送带上的物体获得出口方向动量。

循环终止条件与文档一致：无动量残留，或状态出现循环（循环状态会被记录，供「构造无限循环」类通关条件判定）。信号在每次进入稳定状态时统一结算。

渲染层订阅状态变化做补间动画，不参与规则计算；规则变更只需要改 `core/` 并通过 Vitest 验证。

## 里程碑

1. **M0 框架**：Vite + TS + three 工程跑通，渲染 `intro/1` 并可 WASD 同步移动两名角色、判定通关（本次完成）。
2. **M1 核心规则**：完整动量循环，支持箱子、压力板、门、信号系统。
3. **M2 机关扩展**：传送带、传送门、开关、钥匙/钥匙孔、灯。
4. **M3 元游戏**：主菜单、关卡选择、设置界面、存档（主菜单、设置界面、存档界面与多槽位存档已完成；关卡选择待做）。
5. **M4 视效与音频**：粒子、泛光、分层音乐、全套音效。
6. **M5 Parabox**：多维空间与神谕空间。
