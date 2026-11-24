# solver TUI

`--tui` 是求解器自带的全屏游玩界面，零第三方依赖，直接复用 `renderWorld` 的棋盘与颜色。

```bash
./solver/build/parallel_solver levels/5-5.json --tui
./solver/build/parallel_solver levels/5-5.json --tui --wide --notation vim
./solver/build/parallel_solver levels/5-5.json --tui --ascii --color never
./solver/build/parallel_solver levels/5-5.json --tui --replay
./solver/build/parallel_solver levels/5-5.json --tui --replay --step
```

## 终端约定

- 进入时切换到备用屏（`?1049h`）；退出时先在备用屏内把光标拉回行首，再恢复原屏，然后换行并打印一行摘要。即使终端不恢复光标位置，shell 也不会把上一行当成 partial line。
- 所有绘制都用绝对坐标，帧内不输出换行；每行恰好铺满终端宽度。因此即使终端不认备用屏，也不会往 scrollback 追加内容。
- 隐藏光标、关闭自动换行；退出、异常、`SIGTERM/SIGINT` 都会通过 RAII 恢复。
- 手动调整窗口大小会重排；小于 60×20 时只显示最小尺寸提示。
- 非 TTY 会直接报错并建议改用 `--play`。
- 需要回看历史时用界面内的 `g`，不要依赖终端滚动。
- 不开启鼠标上报，保留正常的文本选择；`?1007l` 关闭 alternate scroll。

## 键位

移动键由 `--notation` 决定，`--tui` 默认 `wasd`。全局操作严格按当前键位生效，不会串到其它键位：

| 操作 | nsew / wasd / arrows | vim | emacs | lrud |
| --- | --- | --- | --- | --- |
| 撤销 | `z` / `Backspace` | `u` / `Backspace` | `C-/` / `C-x u` / `Backspace` | `z` / `Backspace` |
| 重做 | `Ctrl-R` | `Ctrl-R` | `Ctrl-R` | `Ctrl-R` |
| 重置 | `r` | `r` | `r` | `x` |
| 提示 | `h` | `i` | `h` | `h` |
| 宽格 | `v` | `v` | `v` | `v` |
| 详情 | `m` | `m` | `m` | `m` |
| 历史 | `g` | `g` | `g` | `g` |
| 动画 | `c` | `c` | `c` | `c` |
| 退出 | `q` | `q` | `C-x C-c` | `q` |

Emacs 额外支持：`C-p` / `C-n` / `C-b` / `C-f` 移动，`C-g` 取消浮层/确认。Emacs 下 `z` 撤销和 `q` 退出不生效；其它键位下 `C-p` / `C-n` / `C-b` / `C-f` 等 Emacs 键不生效。

固定键：

| 键 | 作用 |
| --- | --- |
| `Tab` / `Shift-Tab` | 切换焦点地图 |
| `1`–`9` | 直达第 n 张可见地图 |
| `g` 打开的浮层里 `↑`/`↓` | 翻看历史，`g` 回到最新一步 |
| `Space` / `Esc` | 动画播放时跳过剩余帧 |
| `Ctrl-C` | 退出（emacs 键位除外，emacs 用 `C-x C-c`） |
| `?` | 帮助 |
| `:` | 命令面板 |

重置键会先要求确认：`Y` 确认，`N` 或 `Esc` 取消。

焦点地图默认跟随玩家，包括进入 parabox / Oracle 时；用 `Tab` / `Shift-Tab`、`1`–`9` 或 `:map [id]` 手动切图后保持手动选择，直到下一次移动。

## 命令

与 `--play` 对齐：

```text
:map [wide|compact] [id]   切换宽格或焦点地图
:detail                    打开详情浮层
:check                     立即跑一次 safe A*（同步）
:next [n|all]              显示接下来 n 步或完整剩余路径
:u [n]                     撤销 n 步
:r                         重置
:q                         退出
:help                      帮助
```

## 提示

- 默认关闭；按提示键（默认 `h`，vim 键位为 `i`）后，每次移动都会把当前状态交给后台 worker 跑 safe A*，结果按状态哈希缓存。
- 缓存为 LRU 且有上限，只保存可解、无解、预算内未知三种终态；`计算中…` 不入缓存。
- 搜索深度上限为 `--max-depth`，状态预算为 `min(--max-states, 200000)`；顶栏显示 `计算中…`、`可解 N 步`、`无解` 或 `预算内未知`（`--ascii` 下为 `thinking...`、`solvable in N steps`、`unsolvable`、`unknown within budget`）。
- 有解时顶栏直接给出下一步，例如 `下一步：k（剩余 14 步）`（`--ascii` 下为 `next: k (14 steps left)`）；`:next all` 可以查看完整剩余路径。
- `--timeout <秒>` 默认不限，约束的是单次搜索的墙钟时间，不是整局累计；TUI 中同样作用于后台提示搜索。
- 搜索在独立线程里进行，界面不会因提示卡住；退出时取消当前提示搜索并等待 worker 退出。
- `:check` / `:next` 是显式命令，仍然同步执行，返回后直接显示在提示行。

## 回放

- `--tui --replay`：先按当前搜索选项求出解，再在 TUI 里自动播放，约 350ms 一步。
- `--tui --replay --step`：每一步等待 `Enter` 或空格；自动模式下按 `Enter` 或空格也会立即走下一步。
- 回放过程中 `Esc` 停止回放并保留当前状态，之后可以正常手动游玩；非 emacs 键位下 `q` / `Q` 直接退出，emacs 用 `C-x C-c`。
- 回放结束后停留在最终局面，撤销/重做、详情、提示等常规操作都可继续使用。
- 通关后移动会锁定，避免破坏已完成的解；仍然可以按当前键位的撤销键、重置键或退出键继续操作。
- 退出摘要会区分状态：通关显示 `已通关：N 步`，未通关显示 `离开 TUI：N 步`；有撤销时追加 `，撤销 N 次`。
- `--play` 与 `--tui` 同时出现时按 `--tui` 处理（`--play` 是冗余的 no-op）。
- `--dump` / `--dump-final` 与 `--tui` 互斥（TUI 本身就显示棋盘）；`--state`、`--json`、`--bench`、`--verify`、`--out`、`--repeat`、`--via` 同样不能与 `--tui` 组合。`--replay` / `--step` 可以与 `--tui` 组合，且只接受单关文件。

## 动画

- 动画默认开启。一次输入可能推进多帧（传送带、动量、连锁推动），按 80/50/30ms（随帧数）播放，`Space` 或 `Esc` 跳过。
- 真循环回合会以约 80ms/帧循环播放环内帧，直到撤销、重置或退出；循环中移动会被忽略。
- 如果循环同时满足通关条件，仍显示 `[已通关]`（`--ascii` 下 `[solved]`）和 `已通关`，动画继续播放到撤销/重置/退出。
- 单帧自环（装置把物体顶住，`loopFrom == frames - 1`）不算真循环，不会播放循环动画，也不会锁定移动。
- 有限帧动画期间按下的其它键会排队，播放结束后照常处理；真循环动画中只响应撤销、重置和退出。
- 真循环回合会在提示行显示环长，并提示可用当前键位的撤销键（默认 `z`）撤销。

## 布局

- 地图优先全部显示：紧凑模式按 1×1 格从左到右排布，自动换行；宽格模式每格 5×3。
- 当前模式放不下时先退回紧凑模式；仍放不下则优先显示焦点地图，其余用 `+N 张地图` 标注，`Tab` 轮换。
- 终端宽度 ≥110 列且未打开浮层时右侧显示详情栏（实例、关联、逐条条件进度 `[x]` / `[ ]`）；更窄时隐藏，用 `M` 打开浮层。
- 侧栏不列传送带实例；按 `M` 打开的详情浮层才会显示传送带入口/出口。
- parabox 与 clone 的详情会显示朝向（`朝北` / `facing N`）和镜像状态，CLI 图例一致。
- 灯条件按盏拆行，例如 `[x] l1 亮`、`[ ] l2 亮`、`[x] l3 灭`。
- 颜色只表达「玩家/箱子/parabox ↔ 目标」的归属：玩家、有目标的箱子和 parabox/克隆共用一套归属色，先按声明顺序给玩家取色、再给有目标的箱子取色、最后给 parabox 取色，绑定了实体的目标与其实体同色（同一目标绑定多个实体时共用该目标的颜色）。没有目标的箱子统一用中性灰，不占配色槽。
- parabox 的目标地图墙体与 parabox 同色（地图标题里的 `parent:` 也用同色）；没有 parabox 父箱的地图墙体保持不着色。
- 灯、门、压力板、开关仍各自独立配色：颜色区分身份，`L/l`、`D/d`、`_/=`、`s/S` 等字形区分状态；详情栏/浮层与棋盘使用同一套颜色。传送带不上色。
- 紧凑 1×1 与宽格 5×3 共用同一套颜色；`--ascii` 下边框、文案与键位全部为纯 ASCII；`--color never` 关闭颜色。

## 已知限制

- iTerm2 的 “Save lines to scrollback in alternate screen mode” 若被手动打开，备用屏内容会进入 scrollback；TUI 保证不滚屏，因此最多只有当前一屏。
- Windows 输入层已实现（`ReadConsoleInputW` + VT 备用屏）并通过 mingw 交叉编译，实际终端手感需要在 Windows Terminal 里跑一次确认。
- 详情浮层不支持滚动；历史浮层只支持 `↑` / `↓` 翻看。两者都不支持跳转到某一历史状态等操作。
- 动画会短暂使用最后几帧的世界快照；极长回合会按 30ms/帧加速播放。
