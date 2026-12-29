<p align="center">
  <img src="docs/assets/logo.png" alt="Parallel" width="144">
</p>

<h1 align="center">Parallel</h1>

<p align="center"><strong>一次输入，所有角色同行。</strong></p>

<p align="center">
  <a href="https://github.com/Frank-Steven/parallel/actions/workflows/ci.yml"><img src="https://github.com/Frank-Steven/parallel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Frank-Steven/parallel/actions/workflows/solver.yml"><img src="https://github.com/Frank-Steven/parallel/actions/workflows/solver.yml/badge.svg" alt="Solver CI"></a>
</p>

黑暗退去时，暗蓝的方格里亮起两对眼睛。你按下一次方向，它们便在同一拍落脚。

**Parallel** 是一款**多角色同步操控**的极简几何解谜游戏。场上所有角色共享同一份输入，却可能带着各自的旋转或镜像朝向——你往右迈出半步，镜子背面的人正朝左退开。推箱、踩板、借门切割、穿过墙面光缝、步入装有整间屋子的悖论盒，甚至在首尾相接的传送带里造出永动之环：等待、让位、舍弃与汇合，都在每一次按键之间同时发生。

> 2026 年三教杯参赛作品，本届 gamejam 主题「**同行**」。

![Parallel 主菜单](docs/assets/main-menu.png)

## 亮点

- **10 章 67 关，层层递进**：37 关主线配 30 关不阻塞进度的挑战 ★，全量经求解器验证可解，已知最短解合计 **1514 步**。
- **一套规则，贯通万象**：移动、推箱、压力板、门、灯、传送门、传送带、切割与悖论空间共用同一套动量与状态结算。
- **不止「走到终点」**：点亮或熄灭指定的灯、切掉实体或整张地图、让箱子把自己装进窗里、踏入无穷小 ε 与无穷大 ∞ 的神谕空页、造出真循环。
- **同行收藏与成就册**：10 章《同行纪事》主线札记、51 条独立特殊事件与 **32 枚翡翠青绿成就章**，每张卡均配实机同源渲染的微缩动画与玩法注解。
- **一镜到底《终末之诗》**：通关最终主线关 `10-3 阁楼` 后无黑场切入，Albert 与 Kai 在呼吸与星尘氛围层中陪读诗文，内嵌 6 幕真实规则驱动的画框演出，并可在收藏册中随时重温。
- **贴手引导与多平台**：自带跟随自定义键位的新手引导与 3 槽独立存档；支持浏览器、桌面端（Windows / macOS / Linux）与移动端（Android / iOS，含虚拟按键）。
- **独立 C++20 求解器**：内置 BFS / A\* 求解器，支持最短解搜索、67 关见证校验、批量验证与终端 TUI 游玩。

## 玩法

所有角色共享同一份方向输入。携带旋转或镜像朝向的角色会先按自身朝向变换方向——「让 Albert 往前走一格」，往往意味着也要替 Kai 留好落脚之处。两条路线常常在同一个格子上相逢：抵墙停拍、错身让路、借同伴的肩膀卡位，本身就是解法的一部分。

所有位移由统一的**动量结算**驱动：一次输入可能触发多轮推进，直到物体静止或进入闭合循环。被两侧顶住的箱子无法推动后方物体，而被顶住的 `parabox` 则会敞开边界，让推手直接步入盒内世界。

| 机关             | 规则                                                                     |
| :--------------- | :----------------------------------------------------------------------- |
| 箱子 / 钥匙      | 可推动；钥匙推入同形钥匙孔后锁存，并成为稳定信号源                       |
| 压力板 / 开关    | 输出激活信号；压力板松开即断，开关按挤压次数奇偶切换                     |
| 门 / 灯          | 消费信号；串联灯带为「与」、并联灯带为「或」，门合拢时会永久切开格内物体 |
| 传送带           | 沿主入口至出口持续推送物体，首尾相接可构成无限循环                       |
| 传送门           | 成对附着在墙面的光缝；从一端踏入即从另一端穿出，改沿出口法线行进         |
| `parabox` / 克隆 | 箱面即目标地图的实时观测窗；可推、可进、可出，克隆体与父箱共享同一片内图 |

信号在**下一轮结算前统一重算**；门叶闭合时停在门格内的可移动物体会被永久切开，切掉父箱还会连带熄灭整张目标地图。撤销（`Z`）可随时退回上一拍，让试错没有负担。

通关条件除 `match`（抵达目标）外，还涵盖 `lamps`（亮灭灯）、`entity-cut` / `map-cut`（实体与地图切割）、`enter-oracle`（抵达 ε / ∞ 神谕空页）、`self-contain`（自指包含）与 `loop`（真循环内全帧满足其余条件）。同一关的全部条件须同时成立。

![第 3 章挑战 3-c3 · 合拍：门、灯、压力板与开关](docs/assets/gameplay-signals.png)

_第 3 章挑战 `3-c3 · 合拍`：压力板、开关、串联/并联门灯与多角色协作。_

## 章节与旅程

10 章从初识同步一路铺展至终局收束。每章主线 3–4 关，按序解锁下一关与下一章；带 ★ 标记的挑战关随所在章开放，不阻塞主线推进。

| 章  | 标题 | 规模            | 核心机制                                 | 条件重点                                           |
| :-: | :--- | :-------------- | :--------------------------------------- | :------------------------------------------------- |
|  1  | 同行 | 4 主线          | 共享输入、推箱、身体卡位                 | `match`                                            |
|  2  | 镜面 | 4 主线 + 4 挑战 | 旋转与镜像朝向                           | `match`                                            |
|  3  | 信号 | 4 主线 + 4 挑战 | 压力板、门、开关、钥匙、灯               | `match` + `lamps`                                  |
|  4  | 切割 | 3 主线 + 2 挑战 | 关门切割与主动取舍                       | `match` + `entity-cut`                             |
|  5  | 裂隙 | 4 主线 + 2 挑战 | 双向传送门与跨墙折页                     | `match` + `entity-cut`                             |
|  6  | 悖论 | 4 主线 + 5 挑战 | `parabox`、克隆体、自含与变向箱          | `match` + `self-contain`                           |
|  7  | 坍缩 | 4 主线 + 6 挑战 | 切父箱切图、克隆退化与连锁传播           | `map-cut` + `entity-cut` + `self-contain`          |
|  8  | 神谕 | 3 主线 + 2 挑战 | 无穷小 ε 与无穷大 ∞ 神谕空间             | `enter-oracle` + `match` + `map-cut`               |
|  9  | 永动 | 4 主线 + 3 挑战 | 传送带与真循环构造                       | `loop` + `self-contain` + `match`                  |
| 10  | 谢幕 | 3 主线 + 2 挑战 | 全机制汇合与终局收束（通关进入终末之诗） | `loop` + `self-contain` + `map-cut` + `entity-cut` |

关卡存放于 `levels/`，流程清单由 `levels/index.json` 定义。逐关最短步数、条件清单、已验证见证与难关设计标准见 [关卡总览与设计](docs/levels.md)。

![新版选关面板：10 章主线与挑战 ★](docs/assets/level-select.png)

_新版选关面板：左侧 10 章纵排栏、暖金主线格、紫罗兰 ★ 挑战格与收藏品未读白灯提示。_

![第 8 章 8-3 · 首尾：多地图平铺与神谕空间预览](docs/assets/gameplay-paradox.png)

_第 8 章 `8-3 · 首尾`：多地图投影平铺与 ∞ 神谕空间缩略放大预览。_

## 收藏品与终末之诗

- **三色收藏体系**：暖金色**主线《同行纪事》**（10 章，通关全章盖下朱红同行印）、紫罗兰**特殊事件**（51 条，散落于主线与挑战关，单条独立成篇）、翡翠青绿**成就章**（32 枚，涵盖菜单彩蛋、规则奇观与无悔通关，完整清单见 [成就列表](docs/achievements.md)）。
- **实机微缩演示**：收藏弹窗内嵌与正式关卡完全同源的渲染管线，直接在卡片上方循环演示对应机制与成就瞬间，不播静态视频。
- **《终末之诗》**：通关 `10-3 阁楼` 后无缝接入，Albert 与 Kai 在宇宙呼吸氛围层与双端淡入淡出的卷轴中回顾整段同行，并在诗段间嵌入 6 幕真实规则驱动的画框小剧场；通关后解锁「终末之诗」成就章，可随时在收藏册中重温。

![收藏品卡册与实机微缩演示](docs/assets/collectibles.png)

_收藏品卡册：暖金主线、紫罗兰特殊事件与翡翠青绿成就章同屏展示，上方为实机同源渲染的微缩演示。_

![《终末之诗》一镜到底与嵌入式画框演出](docs/assets/end-poem.png)

_《终末之诗》：双端淡入淡出的卷轴诗文、两侧陪读角色与嵌入式实时规则画框演出。_

## 开始游玩

### 操作

| 操作        | 默认键位        |
| :---------- | :-------------- |
| 移动        | `W` `A` `S` `D` |
| 撤销        | `Z`             |
| 重置        | `R`             |
| 返回 / 选关 | `Esc`           |
| 确认        | `Space`         |

所有按键均可在「设置 → 键位」中自定义，界面提示与新手引导里的按键小框会实时跟随当前绑定；方向键同时作为移动备选键生效。移动端默认开启虚拟按键，横竖屏自适应布局，并支持三档音量箱推拉调节。

### 构建与运行

需要 **Node.js 24+**、**Yarn 1.x**；构建桌面版还需 **Rust 1.90+** 与 Tauri 系统依赖（见 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)）。纯浏览器运行不需要 Rust。

```bash
yarn install       # 安装依赖
yarn dev           # 浏览器开发预览（Vite）
yarn tauri dev     # 桌面应用开发（Tauri）
```

打包命令：

| 目标                    | 命令                                                     |
| :---------------------- | :------------------------------------------------------- |
| 当前平台桌面版          | `yarn build`                                             |
| Windows / macOS / Linux | `yarn build:win` / `yarn build:mac` / `yarn build:linux` |
| Android                 | `yarn init:android`（首次）后 `yarn build:android`       |
| iOS                     | `yarn build:ios`（需要 Xcode）                           |
| 纯 Web 产物             | `yarn build web`（输出 `dist/`）                         |

构建工具 `htb`（hound-tauri-build）会将产物收集至 `release/<platform>/`，仓库本身不提交构建产物。Android 图标源使用预构建的 `icons/android-res`，`htb.config.json` 已将 `icon:android` 配置为先生成桌面图标再生成 Android 图标，确保 `src-tauri/icons/` 齐备。

### 发布

发布新版本需同步更新三处版本号：`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`，随后执行 `cargo check --manifest-path src-tauri/Cargo.toml` 更新 `Cargo.lock` 并推送至 `main`。

```bash
yarn release win win-portable web   # 构建指定平台并发布
yarn release mac-universal --draft  # 先发草稿，核对产物后再公开
yarn release win --skip-build       # 复用 release/ 现有产物重试上传
yarn release win --dry-run          # 仅打印发布计划
```

脚本会校验三处版本号与远端同步状态，调用 `htb ship` 构建至 `release/<platform>/`，推送 annotated tag `v<version>` 并通过 `gh release create --generate-notes` 创建 Release；`.app` 与 web 产物自动打包为 zip。

## 开发

```bash
yarn test                                         # Vitest：核心规则、渲染、UI
yarn tsc --noEmit                                 # TypeScript 类型检查
cargo check --manifest-path src-tauri/Cargo.toml  # Rust 外壳检查
ctest --test-dir solver/build --output-on-failure # C++ 求解器测试（需先构建 solver）
```

### 技术栈

| 层     | 技术                                                |
| :----- | :-------------------------------------------------- |
| 外壳   | Tauri 2（Rust 仅作原生容器，不含游戏逻辑）          |
| 前端   | Vite + TypeScript                                   |
| 渲染   | three.js（WebGL：正交相机、粒子、泛光、多视图平铺） |
| 音频   | Web Audio API（分层自适应氛围音乐 + 机关音效）      |
| 测试   | Vitest + CTest                                      |
| 求解器 | C++20 + CMake                                       |

游戏核心（规则、动量、信号、切割、悖论转移）位于纯 TypeScript 模块 `src/core/`，与渲染层解耦并可独立测试；渲染层仅订阅状态帧做补间与特效呈现。

### 项目结构

```
parallel/
├── docs/            # 设计、架构、关卡与成就文档
├── levels/          # 67 关 JSON + 关卡清单 index.json
├── src/
│   ├── core/        # 纯 TS 规则内核：动量、信号、切割、parabox…
│   ├── renderer/    # three.js 渲染：镜头、多视图平铺、粒子、黑场
│   ├── audio/       # Web Audio 分层音乐与音效层
│   └── ui/          # 场景、页面、收藏册、成就、新手引导、终末之诗
├── src-tauri/       # Tauri 2 桌面与移动端外壳
├── solver/          # 独立 C++20 求解器与对拍测试
└── .github/         # CI 工作流
```

## 求解器

`parallel_solver` 是独立的 C++20 命令行求解器，逐函数移植 `src/core/` 的状态转移，用于验证可解性、求最短解、批量校验与终端游玩。

```bash
cmake -S solver -B solver/build -DCMAKE_BUILD_TYPE=Release
cmake --build solver/build --parallel
ctest --test-dir solver/build --output-on-failure

./solver/build/parallel_solver levels/1-1.json        # BFS 最短解
./solver/build/parallel_solver levels --json          # 批量求解
./solver/build/parallel_solver levels/6-4.json --tui  # 全屏终端游玩
./solver/build/parallel_solver levels/1-1.json --verify NWWSWSEEEEENEN
```

- 默认 BFS 求最短解；`--astar` / `--astar-reopen` 用启发式加速，`--astar-safe` 仍保证最优。
- `--play` 行式游玩，`--tui` 全屏终端界面；`:check` / `:next` 可随时检查当前局势是否仍可通关。
- `--dump` / `--state` 可导出当前棋盘为标准关卡 JSON，便于复盘与关卡再设计。
- 完整参数见 [求解器命令行](docs/solver.md)，终端键位见 [求解器 TUI](docs/tui.md)。

## 测试与 CI

- `.github/workflows/ci.yml`：前端类型检查、Vitest、前端构建；Rust `fmt` / `check` / `clippy`。
- `.github/workflows/solver.yml`：生成 golden trace、构建求解器、逐关 `--verify` 全部 67 条见证解、CTest，以及 ASan/UBSan。
- 规则改动后，可用 `SOLVER_TRACE=1 yarn test src/core/solver-trace.test.ts` 重新生成 trace 与 C++ 侧对拍。

## 文档

| 文档                                          | 内容                                        |
| :-------------------------------------------- | :------------------------------------------ |
| [玩法与机关](docs/profile.md)                 | 角色、机关、动量与通关条件                  |
| [视效](docs/vision.md)                        | 画风、界面、场景转场、收藏册与角色动画      |
| [音效](docs/audio.md)                         | 分层音乐与机关音效设计                      |
| [成就列表](docs/achievements.md)              | 32 枚翡翠青绿成就章的触发条件与规则         |
| [架构与开发计划](docs/architecture.md)        | 技术栈、目录结构、核心循环与里程碑          |
| [关卡 JSON 格式](docs/level-format.md)        | 字段定义、校验规则与通关条件                |
| [关卡总览与设计](docs/levels.md)              | 10 章 67 关最短步数、条件清单与难关设计标准 |
| [多视图与 parabox](docs/multiview-parabox.md) | 平铺布局、实时观测窗与神谕空间              |
| [渲染层鲁棒性](docs/renderer-robustness.md)   | 渲染层审查、渲染器池与降耦合方案            |
| [求解器命令行](docs/solver.md)                | 全部参数、输出格式与示例                    |
| [求解器 TUI](docs/tui.md)                     | 终端界面键位与命令                          |
| [音效系统](src/audio/README.md)               | 音效资源、来源与许可                        |

## 致谢

- 制作：Zhou Chenyu、Frank Steven（HoundTek）
- 2026 年三教杯参赛作品，主题「同行」
- 音效素材来源与许可见 [音效系统](src/audio/README.md)

## 许可

- 项目整体遵循 **GPL-3.0-only**（见 [LICENSE](LICENSE)）
- `solver/` 以 **MIT** 发布（见 [solver/LICENSE](solver/LICENSE)）；对 solver 的贡献默认按 MIT 接收
- 音效等第三方素材的来源与许可见 [音效系统](src/audio/README.md)
