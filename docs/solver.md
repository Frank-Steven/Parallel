# 求解器命令行

`parallel_solver` 是 `solver/` 构建出的命令行求解器：读取关卡 JSON，求解、批量求解、校验走法或直接游玩。默认 BFS 求最短解；A\* 模式用启发式加速，其中 `--astar-safe` 仍保证最短。全屏界面单独见 [solver TUI](tui.md)。

产物路径为 `solver/build/parallel_solver`。

## 构建

```bash
cmake -S solver -B solver/build -DCMAKE_BUILD_TYPE=Release
cmake --build solver/build --parallel
ctest --test-dir solver/build --output-on-failure
```

- 未指定 `CMAKE_BUILD_TYPE` 时默认 Release。
- `-DSOLVER_LTO=ON`：Release 下开启过程间优化；默认关闭。
- `-DSOLVER_NATIVE=ON`：按本机 CPU 生成指令（Apple Silicon 用 `-mcpu=native`，其余用 `-march=native`）；默认关闭，产物不可跨机分发。
- `ctest` 运行 `parallel_solver_tests`。golden trace 对拍需要先按 [架构与开发计划](architecture.md) 生成 `solver/tests/traces/`，缺失时对拍用例自动跳过。

## 基本用法

```bash
# 单关
./solver/build/parallel_solver levels/1-1.json

# 整个目录（递归收集 *.json）
./solver/build/parallel_solver levels

# 多个文件或目录
./solver/build/parallel_solver levels/1-1.json levels/2-1.json levels/3-1.json
```

- 参数是关卡文件或目录，可以混传多个。目录递归收集 `*.json`，目录内按路径排序；重复路径只求解一次，保留首次出现的顺序。
- 目录扫描忽略 `index.json`。直接把 `levels/index.json` 当文件传入不会跳过，会按关卡解析并报错。
- 单文件时 `--json` 输出一个结果对象，多文件时输出数组；文本输出逐行列出每个文件。
- 单关专用选项（`--play`、`--tui`、`--verify`、`--out`、`--repeat > 1`、`--via`、`--state`、解收集模式）与多个文件或目录组合会报参数错误。

## 参数语法

- 布尔开关只写选项本身，例如 `--json`、`--astar-safe`。
- 带值参数支持两种写法：`--max-depth 40` 与 `--max-depth=40`。
- `--` 之后的参数全部当作路径，即使以 `-` 开头。
- 数值参数严格校验：必须是完整数字，`12abc`、空值、越界值都报参数错误，不做截断。`--weight` 接受小数，计数型参数（`--max-depth`、`--max-states`、`--repeat`、`--solution-at`、`--solution-under`、`--max-solutions`）接受整数。
- `--help` / `-h` 打印帮助并退出 0；不带任何参数时打印英文帮助并退出 0。
- `--ascii` 把 CLI 自身的帮助、错误、结果与棋盘文案切成英文纯 ASCII；关卡加载/解析层抛出的错误文本目前固定为中文。

## 求解模式

| 选项             | 行为                                                                     |
| ---------------- | ------------------------------------------------------------------------ |
| 默认             | BFS，最短解                                                              |
| `--astar`        | A\* 快速模式，静态捷径启发式；可能非最短                                 |
| `--astar-safe`   | A\* 保守模式，可采纳下界；解最短，并强制 `--weight 1.0`                  |
| `--astar-reopen` | 快速启发式 + 重开闭集（加权 A\*）；可能非最短                            |
| `--weight W`     | 启发式权重，`f = g + W·h`；默认 1.0，必须 ≥ 1.0；只对快速/重开模式生效   |
| `--max-depth N`  | 步数上限，默认 40                                                        |
| `--max-states N` | 状态数上限，默认 2000000                                                 |
| `--threads N`    | BFS 并行线程数，默认 0（按硬件核心自动选择）；1 表示强制单线程           |
| `--bidir`        | 基于 v2 精确反图的轻量双向 BFS（完备终局集 ≤ 64 时生效，不满足自动回退） |
| `--via <文件>`   | 两段求解，仅单关                                                         |
| `--repeat N`     | 单关重复求解 N 次，输出 min/median/mean                                  |
| `--timeout <秒>` | 搜索墙钟上限，默认 0 表示不限                                            |

达到 `--max-depth` 或 `--max-states` 仍未找到解时，结果标记 `limited`，退出码 2。`--astar` 与 `--astar-reopen` 可能给出非最短解；需要最短解时用默认 BFS 或 `--astar-safe`。

### 两段求解

`--via <文件>` 先解子目标，再从子目标状态解完整关卡：

- `<文件>` 可以是完整关卡 JSON，也可以是 `{"conditions": [...]}`。maps/objects 取自主关卡，只替换 `conditions`。
- 第一段在替换后的规则下求到子目标，第二段把第一段走法回放到主规则，从新状态继续求解。
- 两段各自受 `--max-depth` 限制，合并后的路径可能超过该值。
- 拼接结果会用完整规则再校验一次；不通过视为错误。
- 仅支持单个关卡文件，不能与 `--play`、`--tui`、`--state`、`--verify`、解收集模式、`--repeat > 1` 组合。
- JSON 输出多一个 `via` 对象：`{"firstLength":3,"secondLength":5}`；文本输出追加 `[via 3+5]`。

### 超时与中断

- `--timeout <秒>` 只约束搜索本身，不含关卡加载、棋盘渲染与结果输出；默认 0 表示不设上限，显式传 0 同样表示不限。
- 到达上限时立即停止搜索，结果按未解输出：`solved` 为 false，`timedOut` 为 true，退出码 2。正常完成的搜索不受影响。
- `cancelled` 由外部取消标志置位（TUI 的提示 worker 退出时使用）。CLI 不安装信号处理器，Ctrl-C 按系统默认方式终止进程。
- 批量求解时每个文件独立计时。

## 解收集

三个模式枚举全部解，只支持 BFS 与单个关卡文件：

| 选项                 | 内容                                     |
| -------------------- | ---------------------------------------- |
| `--all-solution`     | 全部最短解                               |
| `--solution-at N`    | 恰好 N 步的全部解；N 取 0–65535          |
| `--solution-under N` | 小于 N 步的全部解；N 取 1–65535          |
| `--max-solutions N`  | 最多输出 N 条解；默认 1000，0 表示不限制 |

约束：

- 三种模式互斥，只能指定一个。
- 不能与 `--astar`、`--astar-safe`、`--astar-reopen` 组合。
- 不能与 `--play`、`--tui`、`--replay`、`--verify`、`--dump`、`--dump-final`、`--step`、`--bench`、`--repeat > 1`、`--out` 组合。
- `--max-solutions` 只能与解收集模式一起使用。
- 收集过程保持精确计数，不按可互换箱子做对称去重。

输出达到 `--max-solutions` 时标记 `truncated`；因 `--max-states`（或 `--all-solution` 的 `--max-depth`）提前结束时标记 `limited`，结果可能不完整。文本输出先给一行汇总，再逐行列出解；`--solution-under` 会给每条解加步数前缀，空路径显示为 `（空路径）`。

## 输出

### 键位与格式

| 选项                                                | 行为                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `--notation <nsew\|vim\|emacs\|arrows\|wasd\|lrud>` | 解路径与输入的键位；默认 `nsew`，`--play`/`--tui` 默认 `wasd`，`npfb` 是 `emacs` 别名 |
| `--wide`                                            | 5×3 宽格，显示方向与传送门面                                                          |
| `--ascii`                                           | 英文 + 纯 ASCII 的帮助、错误、棋盘与游玩文案（CLI 自身文案）                          |
| `--color <auto\|always\|never>`                     | ANSI 颜色；默认 `auto`，只在 stdout 是 TTY 时着色                                     |

### 文本

单关结果形如：

```text
1-1.json: 14 步 NWWSWSEEEEENEN
```

- 未解时显示 `无解`；达到搜索上限时显示 `未找到解（达到搜索上限）`；超时或中断另有标注。
- `--bench` 在文本输出中追加 `[expanded N, visited N, X.XXXs]`；多文件时再打印一行总计。与 `--json` 组合时总计不输出，统计已包含在各对象的字段里。
- `--repeat N` 追加 `repeat N: min …, median …, mean …`。
- `--via` 追加 `[via 第一段+第二段]`。
- `--emit-hash` 在结果前打印 `hash: …`。

### `--json`

单文件输出一个对象，多文件输出数组。字段：

| 字段                                           | 类型   | 说明                                       |
| ---------------------------------------------- | ------ | ------------------------------------------ |
| `level`                                        | 字符串 | 关卡文件名，不含目录                       |
| `solved`                                       | 布尔   | 是否找到解                                 |
| `limited`                                      | 布尔   | 是否达到 `--max-depth` 或 `--max-states`   |
| `timedOut`                                     | 布尔   | 是否因 `--timeout` 提前结束                |
| `cancelled`                                    | 布尔   | 是否被中断                                 |
| `length`                                       | 整数   | 步数；未解为 0                             |
| `moves`                                        | 字符串 | 规范方向串（`NSEW`）                       |
| `notation`                                     | 字符串 | 当前键位名                                 |
| `keys`                                         | 字符串 | 按 `--notation` 编码的解                   |
| `expanded`                                     | 整数   | 展开节点数                                 |
| `visited`                                      | 整数   | 访问状态数                                 |
| `seconds`                                      | 小数   | 搜索耗时，6 位小数；`--repeat` 时为中位数  |
| `via`                                          | 对象   | 仅 `--via`：`firstLength` / `secondLength` |
| `safe`                                         | 布尔   | 仅 A\*：是否 safe 模式                     |
| `weight`                                       | 小数   | 仅 A\*：启发式权重，3 位小数               |
| `repeat`                                       | 整数   | 仅 `--repeat N`（N > 1）                   |
| `minSeconds` / `medianSeconds` / `meanSeconds` | 小数   | 仅 `--repeat N`                            |
| `hash`                                         | 字符串 | 仅 `--emit-hash`：初始状态调试哈希         |
| `state`                                        | 字符串 | 仅 `--dump`：初始棋盘                      |
| `finalState`                                   | 字符串 | 仅 `--dump-final`：最终棋盘                |

`timedOut` 与 `cancelled` 正常完成时为 false。

### 批量 JSON

```json
[
  {
    "level": "1-1.json",
    "solved": true,
    "limited": false,
    "timedOut": false,
    "cancelled": false,
    "length": 14,
    "moves": "NWWSWSEEEEENEN",
    "notation": "nsew",
    "keys": "NWWSWSEEEEENEN",
    "expanded": 524,
    "visited": 599,
    "seconds": 0.000785
  },
  {
    "level": "1-2.json",
    "solved": true,
    "limited": false,
    "timedOut": false,
    "cancelled": false,
    "length": 22,
    "moves": "SSWWNNWWSESEEEEESSSESE",
    "notation": "nsew",
    "keys": "SSWWNNWWSESEEEEESSSESE",
    "expanded": 177564,
    "visited": 274922,
    "seconds": 0.269644
  }
]
```

单个文件读取或解析失败时，该位置输出错误对象，其余文件继续求解：

```json
{ "level": "bad.json", "error": "<消息>", "solved": false }
```

- 数组始终闭合，失败元素也占一个位置。
- 任何文件失败时退出码为 1。
- CLI 自身的错误文案跟随 `--ascii`；关卡加载/解析错误来自通用解析层，目前固定为中文。

### 解收集 JSON

```json
{
  "level": "1-1.json",
  "mode": "shortest",
  "solved": true,
  "limited": false,
  "timedOut": false,
  "cancelled": false,
  "length": 14,
  "truncated": true,
  "notation": "nsew",
  "solutions": ["NWWSWSEEEEEENE", "NWWSWSEEEEENEN", "WNWSWSEEEEENEN"]
}
```

| 字段                     | 说明                                      |
| ------------------------ | ----------------------------------------- |
| `mode`                   | `shortest` / `exact` / `under`            |
| `depth`                  | 仅 `exact` / `under`：设定的步数          |
| `length`                 | 仅 `shortest` / `exact`：解的长度         |
| `timedOut` / `cancelled` | 是否因超时或外部取消提前结束              |
| `truncated`              | 是否达到 `--max-solutions`                |
| `solutions`              | 解字符串数组，按 `--notation` 编码        |
| `lengths`                | 仅 `under`：与 `solutions` 对应的步数数组 |

未解时不输出 `solutions`。解收集模式下的 `--timeout` 同样生效；超时或取消时 `solved` 为 false，且不输出不完整的结果。

## 结构分析与评分

`--analyze` 结合正向求解、最短解 DAG、v2 精确反图漏斗、独立误导体检与可选废格消融，采用**双轴分离**输出：0–100 结构参考分（密度 / 咽喉 / 终局 / 复用 / 干净五项各 20 分）与 0–20 独立误导副分（`MIS` / JSON `misdirection`），以及告警、亮点与误导诊断标签。支持单关与多文件/目录，并兼容 `--json` 与 `--ascii`。

| 选项                 | 行为                                                                  |
| -------------------- | --------------------------------------------------------------------- |
| `--analyze`          | 启用结构分析、量化评分与独立误导体检                                  |
| `--ablate`           | 配合 `--analyze`，将未踏足地板格逐格临时封墙复算，定位零影响冗余废格  |
| `--simulate`         | 配合 `--analyze`，运行固定种子拟人试玩模拟（默认 128 局），覆盖超大关 |
| `--sim-runs N`       | 配合 `--analyze`，设置拟人试玩局数（1–2000，隐式开启 `--simulate`）   |
| `--reverse-depth N`  | 配合 `--analyze`，终局反图漏斗的反向 BFS 深度（0–12，默认 5）         |
| `--witness-file <f>` | 配合 `--analyze`，指定 `filename:MOVES` 格式回退解表，BFS 超限时回退  |
| `--verify <moves>`   | 配合单关 `--analyze`，跳过自动求解直接围绕给定解路径计算指标          |

- `--ablate`、`--simulate`、`--sim-runs`、`--reverse-depth`、`--witness-file` 必须与 `--analyze` 组合；`--analyze` 不能与 `--play`、`--tui`、`--replay`、`--state`、`--dump`、`--dump-final`、`--step`、`--bench`、`--repeat > 1`、`--out`、`--via` 或解收集模式组合。
- 真循环终局默认拆离传送带吸引域：先统计原始吸引域前驱数与玩家点火位置组合数，再以点火前态做单帧玩家决策漏斗，避免长循环相位滞后误判为终局漏风。
- 独立误导副分（0–20，不并入 0–100 结构总分）从均选自由度、反直觉开局与贪心诱饵深、延迟结算悬崖（含早切陷阱）以及近乎成功陷阱态四项评估，输出独立诊断标签：`TEMPTING_TRAP`（强第一眼诱饵陷阱）、`DELAYED_CLIFF`（多处延迟结算悬崖）、`NEAR_MISS_TRAP`（近乎成功假顶峰/死局）、`GREEDY_SOLVABLE`（纯贪心直觉可通关）、`LINEAR_TUBE`（单线窄管子）。
- 全状态图体检（默认上限 100,000 态，超限平稳回退）：一次性构建完整可达图并反向标定精确剩余距离，输出活态率（`活态`）、悬崖边占比、精确延迟死锁深度（`死深`）以及活态子图 Tarjan SCC 缩点 DAG 的全局必经阶段（`阶段`，带 `*` 表示存在绕过最优解某不可逆阶段的全局替代路线），同时让误导体检直接以 O(1) 查表替代零散探测。
- 非最优解玩家探索与次优逃课审计（默认随全状态图启用）：在不偷看 `distToWin`、不触发死锁短路的前提下，基于视觉直觉势能 `estimateVisual` 跑确定性直觉最佳优先探索，输出直觉试错倍率（`试错`）、死区展开占比、反直觉爬坡势垒与触及最大可逆泥潭（SCC）规模；同时按最优解实际触发的机制/传送门/容器/辅助箱子/离旗动作做逐项禁用 BFS 审计与精确 `<= L + 4` 容忍带稳健咽喉检查，低代价可绕过项（`+Δ <= 4`）触发 `SUBOPTIMAL_CHEESE`（`逃课`）告警并点名绕过对象。
- 可选拟人试玩模拟（`--simulate` / `--sim-runs`）：以固定种子模拟带短时防回头记忆与遇困按 `E` 重开的新手试玩，输出首通率（`首通`）、期望重开次数与胜局中位步数；全图完整时跑在内存图上，超 100,000 态大关自动降级为实时 `runTurn` 采样。
- 常见告警标签：`DEAD_SPACE`（冗余废格/低地板覆盖）、`UNUSED_MECHANISM`（未触发机关）、`HIGH_TEDIUM`（连续空走偏多）、`LOOSE_ENDGAME`（终局反图前驱偏松）、`WIDE_SOLUTIONS`（最短解路径过宽）、`LOW_DENSITY`（大而空）、`SUBOPTIMAL_CHEESE`（存在低代价次优绕过）、`SOLVER_FALLBACK`（未完成全量 BFS 而基于 witness 估算）。

```bash
# 单关详细结构报告与废格消融
./solver/build/parallel_solver levels/2-c2.json --analyze --ablate

# 批量扫描整套 67 关（超大关自动回退 witness）
./solver/build/parallel_solver levels --analyze --ablate --witness-file solver/tests/witnesses.txt
```

## 退出码

| 码  | 含义                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------- |
| 0   | 所有待求解关卡都有解；`--verify` 通过；`--play` 正常退出；`--help`、无参数、`--state --dump`              |
| 1   | 参数错误、路径或 IO 错误、关卡解析失败；批量中任一文件失败                                                |
| 2   | 存在未解关卡、达到 `--max-depth`/`--max-states`、超时或中断；`--verify` 未通过；`--replay`/`--state` 无解 |

批量中同时出现失败文件与未解关卡时退出码为 1，失败优先。

## 游玩

```bash
./solver/build/parallel_solver levels/5-5.json --play
./solver/build/parallel_solver levels/5-5.json --tui
./solver/build/parallel_solver levels/1-1.json --replay
./solver/build/parallel_solver levels/1-1.json --replay --step
```

### `--play`

行式游玩，只支持单关。默认键位为 `wasd`；一行可以输入多步，例如 `ddss`。通关后移动锁定，仍可用撤销键继续操作；进入真循环同样锁定。

| 命令                        | 作用                             |
| --------------------------- | -------------------------------- |
| `:check`                    | 当前状态是否还能通关（同步搜索） |
| `:next [n\|all]`            | 接下来 n 步或完整剩余路径        |
| `:map [wide\|compact] [id]` | 只看指定地图                     |
| `:detail`                   | 只看图例与实例信息               |
| `:u [n]`                    | 撤销 n 步                        |
| `:r`                        | 重置                             |
| `:q`                        | 退出                             |
| `:help`                     | 帮助                             |

`:q` 或 stdin 结束即退出，`--play` 的退出码总是 0，不区分是否通关。

### `--tui`

全屏交互界面，只支持单关。可与 `--replay`、`--step`、`--wide`、`--ascii`、`--color`、`--notation`、`--max-depth`、`--max-states`、`--astar`、`--astar-safe`、`--weight` 组合；与 `--json`、`--bench`、`--verify`、`--out`、`--dump`、`--dump-final`、`--state`、`--repeat > 1` 互斥。键位、布局与提示行为见 [solver TUI](tui.md)。

### `--replay` / `--step`

- `--replay` 先求单关解，再逐步打印每个状态；无解时报错并退出 2。`--json` 不能与 `--replay` 组合。
- `--step` 每一步等待回车或空格，必须与 `--replay` 一起使用。
- 与 `--tui` 组合时交给 TUI 播放。

## 校验与调试

| 选项               | 行为                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `--verify <moves>` | 按 `--notation` 回放并校验给定解，仅单关；通过退出 0，未通过退出 2                            |
| `--dump`           | 求解时打印初始棋盘（`--json` 时写入 `state`）；与 `--verify` 组合时在文本输出中打印每一步状态 |
| `--dump-final`     | 求解时打印最终棋盘（`--json` 时写入 `finalState`）；与 `--verify` 组合时打印校验后的终态      |
| `--state`          | 配合 `--dump`/`--dump-final` 输出可回读的关卡 JSON 快照                                       |
| `--hash`           | 棋盘附带调试哈希                                                                              |
| `--emit-hash`      | 输出初始状态的调试哈希（文本 `hash:`，JSON `hash`）                                           |
| `--out <文件>`     | 把解按 `--notation` 写入文件；无解时不写                                                      |

`--verify` 的 JSON 输出包含 `level`、`solved`、`steps`、`noOps`、`notation`、`keys`；配合 `--dump` 或 `--dump-final` 时再带 `state` / `finalState`。不带 `--dump` / `--dump-final` 时，文本校验只打印一行：`验证通过：N 步` 或 `验证失败：未满足通关条件，N 步`；`--ascii` 为 `verified: N steps` / `not solved: win conditions unmet, N steps`。

`--state` 的约束：

- 必须且只能与 `--dump` 或 `--dump-final` 之一组合。
- 不能与 `--json`、`--bench`、`--play`、`--tui`、`--replay`、`--step`、`--repeat > 1`、`--out`、`--hash`、`--emit-hash`、解收集模式组合。
- `--state --dump` 直接输出初始状态快照，不求解。
- `--state --dump-final` 求解后输出终态快照；无解退出 2。
- 与 `--verify` 组合时只能使用 `--dump-final`。

状态快照的字段见 [关卡 JSON 格式](level-format.md)。

## 示例

```bash
# 整套关卡：逐关打印解
./solver/build/parallel_solver levels

# 单关，JSON 输出
./solver/build/parallel_solver levels/3-1.json --json

# 单关 witness：验证一条解
./solver/build/parallel_solver levels/1-1.json --verify NWWSWSEEEEENEN

# 单关，输出解到文件
./solver/build/parallel_solver levels/3-1.json --out /tmp/3-1.txt --notation vim

# 批量 JSON
./solver/build/parallel_solver levels --json --max-depth 60

# 限时搜索
./solver/build/parallel_solver levels/5-1.json --astar-safe --timeout 10

# 枚举小于 10 步的全部解
./solver/build/parallel_solver levels/1-1.json --solution-under 10 --max-solutions 0
```

## 设计约束

- 默认 BFS 与全解枚举内置完备死锁剪枝（`DeadlockPruner`：静态不可达 + 无容器无传送带关卡的无限推力不动点冻结剥离），严格不误杀可解态、保持最短解与精确解数不变；`--bidir` 开启基于精确反图的轻量双向 BFS，仅在完备终局态集合可控且反向层无截断时生效。
- 默认 BFS 支持确定性按层多线程并行（前沿 ≥ 2048 自动启用，可用 `--threads N` 显式指定或 `--threads 1` 关闭）；A\* 与解收集模式为单线程。
- `--max-states` 的内存开销随状态数增长；上限调高时 visited 表同步变大，大规模批量求解需要关注内存。
- `--timeout` 只覆盖搜索阶段；关卡解析、渲染与文件输出不计入。
- 解收集模式用多父 BFS 记录前驱；`--max-solutions` 达到上限后停止输出并标记 `truncated`。
- `--solution-at` / `--solution-under` 的搜索深度由各自步数决定；`--max-depth` 只约束 `--all-solution` 的最短解搜索。
- `--via` 的两段各自受 `--max-depth` 限制，不保证合并路径不超过该值。
- `--tui` 退出时取消后台提示搜索并等待 worker 退出；提示搜索预算为 `min(--max-states, 200000)`，单次搜索仍受 `--timeout` 限制。
- `--repeat` 只统计搜索耗时，不含关卡加载。

## 相关文档

- [solver TUI](tui.md)
- [关卡 JSON 格式](level-format.md)
- [架构与开发计划](architecture.md)
