# Parallel 状态空间可视化（开发模式）设计文档

- **日期**：2026-12-31
- **分支**：`core`
- **状态**：待评审（v2：大规模渲染与多尺度架构）

---

## 1. 意图与背景

Parallel 已具备完整的 C++20 求解器与 `--analyze` 关卡评分体系（`solver/src/analysis/metrics.cpp`），内部会构造 `FullStateGraph` 并计算全可达状态图、反向终局距离（`distToWin`）、Tarjan 活态强连通分量（SCC）、悬崖边、最优解骨架 DAG 与综合/误导评分。

本项目旨在为 Parallel 增加一套**开发模式（`import.meta.env.DEV`）内置的 3D 状态空间可视化器**，灵感来自 2swap 的状态空间可视化风格，用于：
1. 直观观察任意关卡（从几十状态到数十万状态）的状态空间拓扑形态（团块、咽喉、单向桥、死局悬崖与终局漏斗）。
2. 将 `--analyze` 评分指标映射到可视化图层上，辅助理解关卡为何高分、为何误导、为何存在逃课或泥潭。
3. 支持点击任意状态节点，**实时查看该状态对应的游戏盘面、还原从起点到该节点的步骤序列，并支持逐步播放与沿出边漫游**；同时支持在关卡游玩中途一键呼出并高亮当前所处状态节点。

---

## 2. 目标、非目标与反目标

### 目标
- **高规模流畅浏览**：支持最高 **30 万+ 状态** 的全量点云在浏览器中 60fps 流畅旋转缩放，同时通过**死海折叠**与 **SCC 宏观缩点 DAG** 让超大关也能秒级看清全局结构。
- **C++ 原生导出与布局**：`parallel_solver` 新增 `--export-graph`，在 C++ 端完成图构建、反向标距、Tarjan SCC、SCC 缩点图构建与多线程 3D 力导向布局，并以**紧凑二进制容器（`.psg`）**输出，避免大 JSON 序列化与浏览器主线程卡顿。
- **开发态无缝集成**：仅在 `import.meta.env.DEV` 下加载（通过动态 `import()` 彻底隔离，不影响 `yarn build` 正式包体积与行为）；通过 Vite 本地 dev 中间件按需调用 `parallel_solver` 并做文件 mtime 级缓存，实现“选关即看”。
- **多尺度与多维着色**：
  - **微观视图（3D 点云）**：基于 `THREE.Points` + 自定义 GLSL 点精灵 Shader + 边 LOD 渲染，支持「C++ 力导向 / 距起点分层 / 距终局漏斗」三种 3D 坐标视图，支持按「距终局距离 / 活死与悬崖 / Tarjan SCC / 距起点深度」着色。
  - **宏观视图（SCC 缩点 DAG）**：将每个活态 SCC 聚合成宏观节点（半径反映状态数），展示不可逆单向桥与悬崖流向，支持点击任意 SCC 团块查看代表盘面或**下钻高亮/筛选该团块及其邻域的微观状态**。
- **盘面与步骤联动**：右侧面板复用 `src/core` 与 `src/renderer/world.ts` 渲染选中节点的真实游戏盘面（含 parabox、传送门、门、灯、传送带、切割等全部机制），沿 `parent` 毫秒级还原最短步骤串，支持逐拍步进/播放，以及点击 `N / E / S / W` 出边在图与盘面间同步漫游。
- **游玩态当前位置定位**：在关卡中呼出可视化器时，沿玩家当前移动历史在图中追踪并高亮当前所处节点，提供「定位当前状态」按钮。

### 非目标
- 不向正式玩家开放（暂不做纯 TS 全量求解或构建期预烘焙静态资源）。
- 不做离线 4K 视频渲染管线（非 SwapTube 替代品）。
- 不新增第三方 npm 图形库依赖（直接基于项目现有 `three` 实现 3D 渲染、Shader 与相机控制）。
- 不在查看器内修改关卡文件或直接编辑盘面。

### 反目标（即便技术上跑通也算失败的情况）
- 正式构建产物 `dist/` 引入任何可视化器代码或中间件逻辑。
- 查看器打开后阻断或破坏主游戏场景的键盘输入、音频或 WebGL 上下文（关闭后必须完整恢复原游戏状态）。
- 面对 10 万~30 万状态关卡时因 JSON 解析、球体网格面数或 JS 力导向导致浏览器卡死或内存飙升。

---

## 3. 约束与边界

- **零新增 npm 依赖**：`package.json` 已有 `three ^0.187.0`，3D 状态图（`Points` / `LineSegments` / Shader）与盘面预览均使用 `three`。
- **双 WebGL 上下文管理**：可视化器打开时新增 2 个轻量上下文（3D 图画布 + 右侧盘面预览画布），关闭时必须完整 `dispose()` 释放所有几何体、纹理、Shader 与上下文。
- **求解器二进制前提**：Vite dev 中间件依赖本地已编译的 `solver/build/parallel_solver`（Windows 兼容 `solver/build/parallel_solver.exe` / `solver/build-win/parallel_solver.exe`）；未找到时返回清晰错误并在 UI 中提示编译命令。
- **大关保护**：默认导出上限 `300000` 状态（工具栏可调，如 `50K / 300K / 1M`），并支持可选「死海折叠（`deadDepth`）」。达到上限时保留已展开子图并标注 `truncated: true`。
- **现有 CLI 与测试兼容**：`parallel_solver` 现有 `--analyze`、求解、校验与全部单元测试行为不得回归。

---

## 4. 方案对比与决策

| 方案 | 说明 | 取舍 |
| :--- | :--- | :--- |
| **方案 A（v2，已选）：游戏内开发模式覆盖层 + Vite dev 中间件 + C++ 原生布局与二进制 `.psg` 导出 + `Points` Shader & SCC 缩点双尺度视图** | `import.meta.env.DEV` + 动态 `import()` 挂入游戏；C++ 端完成图构建、死海折叠、SCC 缩点与多线程 3D 力导向布局，输出紧凑二进制给前端；前端用 `THREE.Points` 点精灵 Shader + 边 LOD 60fps 渲染，右侧复用 `src/core` + `WorldRenderer` 渲染盘面。 | 兼顾数十万节点流畅渲染、超大关宏观可读性与游玩中途无缝定位；零新增 npm 依赖、正式包零污染；依赖本地已编译的 `parallel_solver`。 |
| 方案 B：纯 JSON + 浏览器 JS Worker 力导向 + `InstancedMesh` 球体 | 求解器只吐 JSON，布局与球体网格全在前端算。 | 超过 3–5 万节点后 JSON 解析、JS 布局与 WebGL 三角形数同时成为瓶颈，无法顺畅观察大关。 |
| 方案 C：正式玩家功能（TS Web Worker 或构建期预烘焙） | 面向全平台玩家开放，无 C++ 求解器依赖。 | 需处理移动端性能、打包体积与美术包装，超出当前开发模式定位；未来若转向玩家向，方案 A 的前端渲染与双尺度视图组件可直接复用。 |

---

## 5. 详细设计

### 5.1 C++ 求解器：`--export-graph`

#### CLI 接口
- `--export-graph`：启用状态图导出，默认输出紧凑二进制格式（`.psg`），配合 `--out <file>` 写文件，未指定 `--out` 时输出二进制流到 stdout（Windows 下切换 stdout 为二进制模式 `_setmode(_fileno(stdout), _O_BINARY)`）。
- `--max-graph-states <N>`：最大导出状态数，默认 `300000`。
- `--dead-depth <K>`：死海折叠深度（可选，默认 `-1` 表示不折叠全量保留；设为 `K >= 0` 时，导出后裁剪掉距离最近活态超过 `K` 步的深层必死态，仅保留活态 + `K` 层悬崖入口，并在元数据中记录 `prunedDeadStates`）。
- `--no-layout`：可选跳过 C++ 3D 力导向计算（全 0 占位，仅使用前端距离分层布局，加速极速导出）。
- 仅支持单关卡文件输入；与 `--play` / `--tui` / `--replay` / `--bench` / `--all-solution` 等互斥。

#### 图优先导出管线（支持 WIP 无解关与超大截断关）
在 `solver/src/analysis/` 中新建 `graph-export.h/.cpp`（复用 `FullStateGraph` 核心展开/Tarjan 逻辑，不复制规则引擎），流程如下：
1. **有界正向 BFS 展开**：从初始状态展开至 `maxGraphStates`，每个节点记录：
   - `out[4]`（`[N, E, S, W]`；`-1` 无转移/撞墙/原地无变化，`-2` 真循环获胜终态 `kGraphWinTerminal`，`-3` 真循环非获胜死循环终态 `kGraphDeadLoopTerminal`，`-4` 截断或死海裁剪边界 `kGraphOutOfScope`）
   - `parent`（`int32_t`，根节点 `-1`）与 `parentMove`（`int8_t`，`0..3`，根节点 `-1`）
   - `distFromStart`（`uint16_t`）、`isWin`
   - 若达到 `maxGraphStates` 截断，**保留已展开子图**，指向未展开邻居的边记为 `-4`，标记 `truncated = true`。
2. **反向 `distToWin`、Tarjan SCC 与 `summary.stateGraph` 统计**：直接对**裁剪前**的已展开图运行反向 BFS（以所有 `isWin` 节点与含 `-2` 出边的节点为源，计算 `distToWin`，不可达为 `-1`）与活态子图 Tarjan SCC（`scc >= 0` 仅分配给活态，必死态 `scc = -1`），并在此时结算 `summary.stateGraph`（确保 `liveRatio`、`deadStates`、`cliffEdgeRatio` 反映真实探索图而非裁剪后的失真比例）。
3. **可选死海折叠（`--dead-depth K`）**：
   - 若 `K >= 0` 且 `liveStates > 0`：从所有活态出发沿正向边做深度 `K` 的 BFS，仅保留活态与 `distFromLive <= K` 的悬崖入口死局节点；随后在保留子图上从节点 `0` 重跑一次轻量 BFS 以重建无断链的 `parent` / `parentMove` / `distFromStart`（并仅保留仍可从 `0` 到达的节点），指向被裁剪节点的出边统一改写为 `-4`，记录 `prunedDeadStates = prePruneCount - keptCount`。
   - 若 `liveStates == 0`（WIP 无解关或截断尚未触达终局）：自动跳过死海折叠（`prunedDeadStates = 0`），保留从起点展开的完整子图。
4. **最优解与骨架标记**：若 `distToWin[0] >= 0`，直接从图中提取一条最短解 `optimalMoves` 与 `optimalLength`，并标记所有满足 `distFromStart[u] + distToWin[u] == distToWin[0]` 的节点为 `onOptimal`；否则 `optimalMoves = ""`、`optimalLength = -1`。
5. **SCC 宏观缩点图（Condensation DAG）**：
   - 汇总每个活态 SCC 的 `size`、`minDistFromStart`、`minDistToWin`、`representativeNode`（该 SCC 内 `distFromStart` 最小的节点，便于点击宏观节点直接预览真实盘面）、`hasWin`、`onOptimal`、`cliffOutCount`（该 SCC 射向必死态的悬崖边数）。
   - 汇总不同活态 SCC 之间的有向去重边 `(fromScc, toScc, edgeCount)`。
6. **C++ 多线程 3D 力导向布局**：
   - 初始化坐标：按 `(distFromStart, sccAngle, localJitter)` 球面/圆柱分布，避免初始严重打结。
   - 使用多线程 **Barnes-Hut 3D 八叉树近似斥力**（`theta = 0.8`）+ 边弹簧引力 + 轻度 `distFromStart` 轴向引导 + 模拟退火阻尼，迭代固定步数（按规模自适应：`< 10K` 约 120 步，`10K–100K` 约 60 步，`> 100K` 约 35 步，控制在 ~0.2–2 秒内完成），同时为 SCC 宏观图单独算一份轻量 3D 力导向坐标（毫秒级）。
7. **限时附加 `--analyze` 评分摘要**：
   - **仅在未截断且图内存在解时**，调用一次有界 `analyzeLevel()`（关闭 `ablate` 与 `simulate`，设 `timeoutSeconds = 5.0`）填充 `summary.score`、`summary.misdirectionScore`、`summary.chokePoints`、`summary.chokeRatio`；无解、截断或超时则上述字段为 `null`，而 `summary.stateGraph` 始终严格对应当前导出图。

#### 紧凑二进制容器格式（`.psg` v1）
为避免 30 万节点的 JSON 解析开销，采用极简定长头部 + JSON 元数据 + 对齐 TypedArray 二进制段（全部小端序）：

```text
Offset  Size        Content
0       4 bytes     Magic: "PSG1"
4       4 bytes     uint32 headerJsonByteLength
8       headerLen   UTF-8 JSON 元数据（levelPath, levelJson, truncated, nodeCount, sccCount,
                    macroEdgeCount, prunedDeadStates, optimalMoves, optimalLength,
                    summary, layoutComputed；其中 levelJson 内嵌原始关卡 JSON 仅数 KB，
                    确保离线导入 .psg 时无需外部文件即可直接预览盘面与回放）
pad4    0..3 bytes  4 字节对齐填充（0x00）
--- Micro Node Arrays (长度 = nodeCount，连续存储，前端直接零拷贝构造 TypedArray) ---
        nodeCount * 12 bytes   float32[3] pos (x, y, z)
        nodeCount * 16 bytes   int32[4]   out ([N, E, S, W])
        nodeCount * 4 bytes    int32      parent
        nodeCount * 4 bytes    int32      distToWin (-1 = 必死态)
        nodeCount * 4 bytes    int32      scc (-1 = 必死态)
        nodeCount * 2 bytes    uint16     distFromStart
        nodeCount * 1 byte     int8       parentMove (-1 或 0..3)
        nodeCount * 1 byte     uint8      flags (bit0=isWin, bit1=onOptimal, bit2=hasWinLoopOut, bit3=isCliffEntry)
--- Macro SCC Arrays (长度 = sccCount / macroEdgeCount，4 字节对齐) ---
        sccCount * 12 bytes    float32[3] sccPos (x, y, z)
        sccCount * 4 bytes     uint32     sccSize
        sccCount * 4 bytes     int32      sccRepNode (代表微观节点 id)
        sccCount * 4 bytes     int32      sccMinDistToWin
        sccCount * 4 bytes     uint32     sccMinDistFromStart
        sccCount * 4 bytes     uint32     sccCliffOutCount
        sccCount * 4 bytes     uint32     sccFlags (bit0=hasWin, bit1=onOptimal)
        macroEdgeCount * 12 B  uint32[3]  macroEdges (fromScc, toScc, count)
```

体积测算：每微观节点仅 **44 字节**（`300,000` 节点 ≈ **13.2 MB**，前端 `ArrayBuffer` 零解析 < 10 ms 直接送入 GPU）。

### 5.2 Vite 本地 Dev 中间件

在 `vite.config.ts` 中通过 dev-only Vite 插件（仅 `configureServer` 生效，不进入 `build`）挂载两个接口：
1. `GET /__dev/state-space/levels`：读取 `levels/index.json` 与 `levels/ex/index.json`，返回可选关卡清单（章节、标题、相对路径）。
2. `GET /__dev/state-space/graph?level=<relPath>&maxStates=<N>&deadDepth=<K>`：
   - 严格校验 `level` 位于仓库 `levels/` 内且为 `.json`（防路径穿越）。
   - 自动定位 `solver/build/parallel_solver`（Windows 兼容 `.exe` 与 `build-win`）。
   - 按 `(resolvedPath, levelMtimeMs, solverMtimeMs, maxStates, deadDepth)` 做进程内 LRU 缓存（最多缓存 6 份 `Buffer`，总内存可控）。
   - 未命中时用 `child_process.execFile`（`encoding: "buffer"`, `maxBuffer: 128 * 1024 * 1024`, `timeout: 30000`）调用 `parallel_solver <absLevelPath> --export-graph --max-graph-states <N> [--dead-depth <K>]`，以 `application/octet-stream` 返回二进制 `.psg`；出错时返回 JSON 错误信息。

### 5.3 游戏内开发模式入口与生命周期隔离

所有前端代码置于 `src/dev/state-space/`，仅通过 `if (import.meta.env.DEV)` + 动态 `import("../dev/state-space/overlay")` 加载：
1. **关卡内呼出**：在 `LevelPage` 中，仅在 `import.meta.env.DEV` 下注册 `F9` 快捷键（不在捕获键位或弹窗打开时触发），呼出时传入当前 `levelUrl` 与 `moveHistory`（玩家从关卡起点走到当前的步序）。
2. **设置 → 开发页呼出**：在 `SettingsPage` 的 `dev` 子页新增「状态空间」按钮，打开覆盖层。
3. **输入与资源隔离**：覆盖层挂载于独立顶层 DOM（`z-index` 高于 HUD），打开时拦截键盘事件防透传；关闭（`Esc` 或按钮）时彻底 `dispose()` 两个辅助 WebGL 上下文与所有 Buffer，恢复背景游戏。

### 5.4 3D 双尺度渲染与交互（Three.js）

#### 视图层级切换
- **微观视图（3D 点云，默认用于中小关；大关可一键切换）**：
  - **节点**：单一 `THREE.Points` + 自定义 GLSL 点精灵 Shader（抗锯齿发光圆点 + 距离衰减大小 + 选中/悬停/起点/终局/当前游玩位置高亮叠加层），60fps 渲染 30 万+ 点。
  - **边 LOD**：
    - 全局默认绘制“重点边层”（最优解路径边金色、起点→选中点路径边青色、悬崖边暗红）；
    - 当可见节点数 `<= 15000` 时额外绘制低透明普通骨架边；更大规模下仅绘制选中节点 2 跳邻域内的全部出边，并允许用户手动切换「显示全部边（抽样上限 12 万条）」。
  - **高速拾取**：不走 CPU 球体射线检测，改用屏幕空间网格/投影最近点拾取（仅对可见点遍历，30 万点在 Float32Array 上单次点击投影扫描 < 5 ms，或仅在点击时执行，悬停做节流）。
- **宏观视图（SCC 缩点 DAG，适合大关鸟瞰与下钻）**：
  - 每个活态 SCC 用 `THREE.InstancedMesh`（通常仅几十~几百个球体，半径 ∝ `log2(sccSize + 1)`），SCC 之间绘制带方向渐变的单向桥与悬崖指示。
  - 点击任意 SCC 宏观节点：右侧立即预览其 `representativeNode` 的真实盘面与步骤；点击「下钻此团块」切回微观视图并自动过滤/聚焦该 SCC 及其 1 跳相邻 SCC 内的微观状态。

#### 3D 坐标布局与着色
- **坐标模式（瞬切，零重算等待）**：
  1. `力导向 (3D)`：直接使用 C++ 算好的 `pos`。
  2. `距起点分层`：Y 轴 = `-distFromStart`，X-Z 平面按 SCC 分组同心排布。
  3. `终局漏斗`：Y 轴 = `distToWin`（终局在底、起点在上，死局单独排布在外环，一眼看清漏斗与悬崖跌落）。
- **配色方案**：
  1. `距终局距离`（默认）：活态暖金 → 青绿 → 深蓝渐变，必死态暗红。
  2. `活态 / 死局与悬崖`：活态青色、通关态金色、悬崖入口亮橙、必死态暗红。
  3. `Tarjan SCC`：活态按 SCC id 黄金角分散色相，死局暗灰。
  4. `距起点深度`：按 `distFromStart` 渐变。
- **过滤器**：`[✓] 隐藏必死态`、`[✓] 高亮最优解`、`[✓] 仅看当前选中 SCC / 邻域`、以及顶部「死海折叠（关 / 仅留 1 层 / 仅留 2 层）」与上限切换（`50K / 300K / 1M`）。

### 5.5 右侧盘面预览、步骤回放与评分面板

- **步骤还原与游玩位置追踪**：
  - 选中微观节点 `u`：沿 `parent` / `parentMove` 回溯到 `0` 并反转，得到最短步骤数组 `Direction[]`。
  - 游玩位置追踪：给定 `LevelPage` 的 `moveHistory`，从节点 `0` 起按 `out[cur][dir]` 步进（`-1` 原地无变化保持 `cur`；遇到 `-4` 截断/裁剪边界或 `-2/-3` 终态循环边时明确区分并提示状态），在图中标出 `◎`，支持「定位当前状态」飞过去聚焦。
- **实机盘面预览**：
  - 复用 `parseLevel`、`GameState`、`runTurn`（`src/core`）与 `WorldRenderer` + `level-views.ts`（静音无 HUD，参考 `CollectibleDemo`），选中节点时毫秒级缓存路径各拍状态并渲染当前拍盘面。
- **步骤控制器与漫游**：
  - 显示步骤串并高亮当前拍；支持 `[|<]` `[<]` `[▶/⏸]` `[>]` `[>|]` 逐拍回放，**回放时 3D 图上的高亮光标同步沿路径节点移动**。
  - 提供 `[N]` `[E]` `[S]` `[W]` 出边按钮（标明目标状态类型：活态 / 悬崖死局 / 通关 / 真循环 / 无变化），点击即同步切换选中节点与盘面。
- **评分摘要与离线加载**：
  - 展示 `summary`（总分/五维/MIS/活态率/悬崖比/SCC/咽喉比；无解或截断时清晰标注“未评分”，死海折叠开启时同时展示原始探索态数 `summary.stateGraph.totalStates`、已折叠死局数 `prunedDeadStates` 与当前渲染态数 `nodeCount`）。
  - 工具栏保留「导入 `.psg`」按钮支持加载命令行导出的离线二进制图文件（因 `.psg` 头部内嵌 `levelJson`，离线导入后直接支持完整盘面预览与步骤回放）。

---

## 6. 留给实现阶段决定的细节

以下细节在规划与实现阶段由实现者合理决定：
- 3D 轨道相机阻尼系数、缩放灵敏度与聚焦飞行动效参数。
- C++ Barnes-Hut 八叉树最大深度、斥力/弹簧系数与线程分片策略。
- GLSL 点精灵着色器的具体光晕衰减曲线与暗蓝主题 UI 配色细节。
- 单元测试覆盖拆分（需覆盖：`.psg` 二进制编码/解码往返、死海折叠与截断保底、真循环 `-2/-3`、SCC 缩点图正确性、C++ 布局无 NaN/Inf、前端路径还原与游玩位置追踪）。
