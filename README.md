<p align="center">
  <img src="docs/assets/logo.png" alt="Parallel" width="144">
</p>

<h1 align="center">Parallel</h1>

<p align="center"><strong>一次输入，所有角色同行。</strong></p>

<p align="center">
  <a href="https://github.com/Frank-Steven/parallel/actions/workflows/ci.yml"><img src="https://github.com/Frank-Steven/parallel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Frank-Steven/parallel/actions/workflows/solver.yml"><img src="https://github.com/Frank-Steven/parallel/actions/workflows/solver.yml/badge.svg" alt="Solver CI"></a>
</p>

Parallel 是一款**多角色同步操控**的方格解谜游戏。你按下的每个方向会同时作用于场上所有角色；角色带着各自的朝向或镜像，同一次输入可能让它们走向不同方向。推动箱子、踩下压力板、打开门、穿过传送门，甚至进入一个箱子内部的世界，让所有路线最终在正确的位置汇合。

> 2026 年三教杯参赛作品，本届 gamejam 主题「**同行**」。

![Parallel 主菜单](docs/assets/main-menu.png)

## 亮点

- **8 章 × 8 关，共 64 关**：全部经求解器验证可解，已知最短解合计 1615 步。
- **一套规则，所有机关**：移动、推箱、传送带、门、开关、切割与悖论空间共用同一套动量与状态推进。
- **不止「走到终点」**：点燃或熄灭指定的灯、切掉一张地图、让箱子装进自己、造出永不停息的循环。
- **多平台**：可在浏览器中运行，也可打包为桌面（Windows / macOS / Linux）与移动端（Android / iOS）应用。
- **自带求解器**：独立 C++20 BFS / A\* 求解器，支持最短解、见证校验、批量求解与终端 TUI。

## 玩法

所有角色共享同一个方向输入。某些角色被旋转或镜像，输入会先按各自的朝向变换；因此「让 A 走一步」往往意味着「也要给 B 安排一步」。两条路线经常在同一个格子上撞车——等待、让位、交换位置，本身就是解法的一部分。

所有移动都经过统一的**动量结算**：一次输入可能经过多轮循环，直到没有动量，或状态开始循环。被两侧夹住的箱子不会推动背后的箱子，而被顶住的 parabox 会让推手进入它。

| 机关           | 规则                                                               |
| -------------- | ------------------------------------------------------------------ |
| 箱子 / 钥匙    | 可推动；钥匙推入配对钥匙孔后锁存，并成为信号源                     |
| 压力板 / 开关  | 输出「激活」信号；开关按被挤压次数的奇偶切换                       |
| 门 / 灯        | 消费信号；门关闭时等同墙，并会切开格内的物体                       |
| 传送带         | 有主入口与出口，把物体被动送往出口方向                             |
| 传送门         | 成对的双向表面；从一端进入，从另一端的工作格出来，方向改为出口法线 |
| parabox / 克隆 | 箱子内部就是一整张地图；可推、可进、可出，克隆共享父箱的目标空间   |

信号是**下一轮生效**的：压力板、开关、钥匙孔的激活状态在每轮循环开始时重新推导，门和灯据此响应。门关上时如果格子里有人或物体，它会被切开——切割是永久的。

通关条件不只有 `match`（实体抵达目标），还有 `lamps`（指定灯的亮灭）、`entity-cut` / `map-cut`（切掉实体或地图）、`enter-oracle`（进入 ε/∞ 神谕空间）、`self-contain`（父箱装进自己）和 `loop`（造出真正的无限循环）。一关的所有条件必须同时满足。

![第 2 章第 8 关：信号、门、灯与压力板](docs/assets/gameplay-signals.png)

_第 2 章 · 信号：门、灯、压力板与开关。_

## 关卡

8 章循序渐进：从共享输入与镜像，到信号、切割、悖论、循环，最后把所有条件混在一起考试。

| 章  | 标题 | 主题                             | 条件重点                            |
| --- | ---- | -------------------------------- | ----------------------------------- |
| 1   | 同行 | 共享输入、镜像、墙锚、身体障碍   | `match`                             |
| 2   | 信号 | 压力板、门、开关、灯             | `match` + `lamps`                   |
| 3   | 切割 | 钥匙、切箱、切图、牺牲           | `match` + `entity-cut` + `map-cut`  |
| 4   | 悖论 | 传送门、parabox、clone、oracle   | `match` + `enter-oracle`            |
| 5   | 循环 | loop、self-contain、map-cut      | `loop` + `self-contain` + `map-cut` |
| 6   | 合流 | 前面各章的条件汇合               | 多条件组合                          |
| 7   | 回响 | clone / parabox 回响、自含、互指 | `self-contain` + `loop` + `map-cut` |
| 8   | 试炼 | 高难混合，4–6 个条件/关          | 全部条件                            |

关卡是 `levels/` 下的 JSON 文件，清单与流程顺序由 `levels/index.json` 给出；通关一关解锁下一关。逐关最短步数、通关条件、已验证见证与设计标准见 [关卡总览与设计](docs/levels.md)。

![第 4 章第 8 关：多地图平铺与 parabox](docs/assets/gameplay-paradox.png)

_第 4 章 · 悖论：多地图平铺与 parabox 观测窗。_

## 开始游玩

### 操作

| 操作        | 默认键位        |
| ----------- | --------------- |
| 移动        | `W` `A` `S` `D` |
| 撤销        | `Z`             |
| 重置        | `R`             |
| 返回 / 选关 | `Esc`           |
| 确认        | `Space`         |

所有按键都走键位映射，可在「设置 → 键位」中重绑；方向键要在游戏内生效，需要先自行绑定。移动端默认显示虚拟按键，横竖屏各有布局。

### 构建与运行

需要 **Node.js 24+**、**Yarn 1.x**；运行桌面版还需 **Rust 1.90+** 与 Tauri 对应的系统依赖（见 [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)）。浏览器版不需要 Rust。

```bash
yarn install       # 安装依赖
yarn dev           # 浏览器开发预览（Vite）
yarn tauri dev     # 桌面应用开发（Tauri）
```

打包：

| 目标                    | 命令                                                     |
| ----------------------- | -------------------------------------------------------- |
| 当前平台桌面版          | `yarn build`                                             |
| Windows / macOS / Linux | `yarn build:win` / `yarn build:mac` / `yarn build:linux` |
| Android                 | `yarn init:android`（首次）后 `yarn build:android`       |
| iOS                     | `yarn build:ios`（需要 Xcode）                           |
| 纯 Web 产物             | `yarn build web`（输出 `dist/`）                         |

构建成功后，构建工具 htb（hound-tauri-build）会把产物收集到 `release/<platform>/`。移动端构建需要对应的 Android SDK / Xcode 环境；仓库本身不包含构建产物。Android 图标源用的是预构建 `icons/android-res`（只有 mipmap 目录），htb 默认的 `icon:android` 不会生成 `tauri.conf.json` 的 `bundle.icon` 引用的桌面 PNG/ICO/ICNS，导致 `generate_context!` 宏报缺图标；仓库 `htb.config.json` 已将 `icon:android` 覆盖为先跑 desktop 再跑 android 图标生成，`yarn build:android` / `yarn dev:android` / `yarn icon:android` 会自动补齐 `src-tauri/icons/`。

### 发布

版本号需要同步修改三处：`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`；改完执行 `cargo check --manifest-path src-tauri/Cargo.toml` 让 `Cargo.lock` 跟上，然后提交并 push 到 `main`。

```bash
yarn release win win-portable web   # 构建指定平台并发布
yarn release mac-universal --draft  # 先发草稿，检查产物后再手动发布
yarn release win --skip-build       # 复用 release/ 现有产物，重试上传
yarn release win --dry-run          # 只打印计划，不构建也不发布
```

脚本会校验三处版本号、工作区与远端同步状态，调用 `htb ship` 构建到 `release/<platform>/`，打 annotated tag `v<version>` 并推送，最后用 `gh release create --generate-notes` 创建 Release。`.app` 和 web 产物会自动打成 zip。草稿和预发布分别用 `--draft`、`--prerelease`。

## 开发

```bash
yarn test                      # Vitest：核心规则、渲染、UI
yarn tsc --noEmit              # TypeScript 类型检查
cargo check --manifest-path src-tauri/Cargo.toml
ctest --test-dir solver/build --output-on-failure   # 需先按下文构建 solver
```

### 技术栈

| 层     | 技术                                                |
| ------ | --------------------------------------------------- |
| 外壳   | Tauri 2（Rust 仅作桌面容器，不含游戏逻辑）          |
| 前端   | Vite + TypeScript                                   |
| 渲染   | three.js（WebGL：正交相机、粒子、泛光、多视图平铺） |
| 音频   | Web Audio API                                       |
| 测试   | Vitest + CTest                                      |
| 求解器 | C++20 + CMake                                       |

游戏核心（规则、动量、状态转移）是纯 TypeScript，位于 `src/core/`，不依赖渲染层，可独立测试；渲染层只订阅状态变化做补间动画。

### 项目结构

```
parallel/
├── docs/            # 设计、架构与验证文档
├── levels/          # 64 关 JSON + 关卡清单 index.json
├── src/
│   ├── core/        # 纯 TS 规则内核：动量、信号、切割、parabox…
│   ├── renderer/    # three.js 渲染：镜头、平铺、特效、黑场
│   ├── audio/       # Web Audio 音效层
│   └── ui/          # 场景、页面、控件
├── src-tauri/       # Tauri 2 外壳
├── solver/          # 独立 C++20 求解器与对拍测试
└── .github/         # CI 工作流
```

## 求解器

`parallel_solver` 是独立的 C++20 命令行求解器，逐函数移植 `src/core/` 的状态转移，用来验证关卡可解性、求最短解、批量跑关和终端游玩。

```bash
cmake -S solver -B solver/build -DCMAKE_BUILD_TYPE=Release
cmake --build solver/build --parallel
ctest --test-dir solver/build --output-on-failure

./solver/build/parallel_solver levels/1-1.json        # BFS 最短解
./solver/build/parallel_solver levels --json          # 批量求解
./solver/build/parallel_solver levels/5-5.json --tui  # 全屏游玩
./solver/build/parallel_solver levels/1-1.json --verify NWWSWSEEEEENEN
```

- 默认 BFS 求最短解；`--astar` / `--astar-reopen` 用启发式加速，`--astar-safe` 仍保证最短。
- `--play` 行式游玩，`--tui` 全屏界面；`:check` / `:next` 可以随时查询当前状态是否还能通关。
- `--dump` / `--state` 可以把棋盘状态导出为可回读的关卡 JSON，方便调试与二次设计。
- 完整参数见 [求解器命令行](docs/solver.md)，TUI 键位见 [求解器 TUI](docs/tui.md)。

## 测试与 CI

- `.github/workflows/ci.yml`：前端类型检查、Vitest、前端构建；Rust `fmt` / `check` / `clippy`。
- `.github/workflows/solver.yml`：生成 golden trace、构建求解器、逐关 `--verify` 64 条见证解、CTest，以及 ASan/UBSan。
- 规则改动后，可用 `SOLVER_TRACE=1 yarn test src/core/solver-trace.test.ts` 重新生成 trace，再与 C++ 侧对拍。

## 文档

| 文档                                          | 内容                                   |
| --------------------------------------------- | -------------------------------------- |
| [玩法与机关](docs/profile.md)                 | 角色、机关、动量与通关条件             |
| [视效](docs/vision.md)                        | 画风、界面、场景转场与角色动画         |
| [音效](docs/audio.md)                         | 音乐与音效设计                         |
| [架构与开发计划](docs/architecture.md)        | 技术栈、目录结构、核心循环、里程碑     |
| [关卡 JSON 格式](docs/level-format.md)        | 字段、校验与通关条件                   |
| [关卡总览与设计](docs/levels.md)              | 章节 brief、逐关最短步数、条件与设计标准 |
| [多视图与 parabox](docs/multiview-parabox.md) | 平铺布局、观测窗与神谕空间             |
| [渲染层鲁棒性](docs/renderer-robustness.md)   | 渲染层审查与降耦合方案                 |
| [求解器命令行](docs/solver.md)                | 全部参数、输出格式与示例               |
| [求解器 TUI](docs/tui.md)                     | 终端界面键位与命令                     |
| [音效系统](src/audio/README.md)               | 音效资源、来源与许可                   |

## 致谢

- 制作：Zhou Chenyu、Frank Steven（HoundTek）
- 2026 年三教杯参赛作品，主题「同行」。
- 音效素材来源与许可见 [音效系统](src/audio/README.md)。

## 许可

- 项目整体遵循 **GPL-3.0-only**（见 [LICENSE](LICENSE)）
- `solver/` 以 **MIT** 发布（见 [solver/LICENSE](solver/LICENSE)）；对 solver 的贡献默认按 MIT 接收
- 音效等第三方素材的来源与许可见 [音效系统](src/audio/README.md)
