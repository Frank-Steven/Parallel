# 运行时自检、自愈与紧急恢复设计方案

> 设计文档（未实施）。目标：让 GUI / 场景状态机在发生未预料异常时具备
> **自动自检、原位自愈、自动带现场重载** 的能力，玩家无需理解或处理报错；
> 同时保留一条完全独立于游戏引擎与场景树的「救生艇」应急面板，作为自愈
> 全部失效时的最终保底，并自动留存可用于精确复现的诊断现场。
>
> 范围覆盖整个 UI/运行时层（`src/ui/`、`src/renderer/world.ts` 主循环、
> `localStorage` 持久化、Tauri 桌面/Android 原生桥）。渲染层内部解耦问题
> 见姊妹文档 `docs/renderer-robustness.md`。

## 一、现状与故障形态分析

### 1.1 代码现状中的脆弱点

- **主循环一抛错就可能永久停转**：`WorldRenderer` 使用 three 的
  `renderer.setAnimationLoop(this.animationLoop)`（`src/renderer/world.ts:604,669`），
  `animationLoop` 直接调用 `this.animate(false)` 而无外层 `try/catch`。
  three 的 `WebGLAnimation` 在回调返回后才排下一帧 rAF，回调内未被捕获的
  异常（镜头更新、`renderTiling`、GPU 录制合成、`rig.render` 等）会导致
  **后续帧不再调度，画面永久冻结**。
- **逐帧回调“带毒续命”**：`frameListeners` 逐个 `try/catch` 并
  `console.error` 后继续（`world.ts:3513`）。`SceneManager` 把可见场景的
  `scene.layout()` 挂进 `frameListeners`（`src/ui/scene.ts:167`），而关卡
  逻辑推进、终末之诗 `poem.tick`、部分转场状态都在 `layout()` 里。若某个
  `layout()` 每帧在同一位置抛错，它的后半段永远执行不到——表现为**渲染
  循环还活着，但转场锁 `transitioning` 永远为 true、黑场不撤、弹窗互锁
  吞键**，同时每帧刷错。
- **大量 GUI 异常不抛错**：引导镂空残留、重复引导、收藏品流程开着但 DOM
  已不在、`isTiling()` 与取景请求错位、角色卡键持续斜走等，均不会触发
  `window.onerror` / `unhandledrejection`。
- **按键分发可被游戏自身吞掉**：`LevelPage.onKey` 在收藏品流程打开等情况下
  会提前 `return` 并消费按键（`level.ts:2210` 起），场景 `locked()` 时
  输入也不进正常逻辑。因此**紧急手动入口必须走 window capture 阶段的原生
  事件**，不能依赖 `SceneManager` 分发。
- **存档写入无保护**：`saveData` 直接 `localStorage.setItem`
  （`src/ui/store.ts:439`）无 `try/catch`（配额满会抛异常打断通关/盖章）；
  `loadData` 捕获解析失败后静默返回空存档（`store.ts:405`），下一次写入
  直接覆盖原始字符串，丧失恢复可能。
- **release 版无原生日志落盘**：`src-tauri/src/lib.rs` 只在
  `cfg!(debug_assertions)` 下注册 `tauri-plugin-log`。
- **已有的好底子（复用，不重造）**：
  - `withGlobalTauri: true`，可直接用 `window.__TAURI__.core.invoke`；
  - `capabilities/default.json` 已含 `core:app:allow-exit`、`opener:allow-open-url`；
  - 已依赖 `tauri-plugin-log`、`tauri-plugin-opener`；
  - 已有外部浏览器打开封装 `src/ui/open-external.ts`；
  - 已有精确棋盘序列化 `LevelPage.stateJson()`（dev 的 `getStateJson()`
    即调它，格式与关卡 JSON / `solver --state` 一致）；
  - `main.ts` 已支持 `#level:<url>` 深链直达关卡；
  - 存档只持久化已通关、收藏、盖章等元进度（`parallel:saves`），不持久化
    关卡中途棋盘，因此重启进程不会丢失已通关成果。

### 1.2 故障分级（按自愈手段对应）

| 级别 | 故障形态 | 典型表现 |
| --- | --- | --- |
| F1 | 局部 DOM 孤儿/重复、状态与 DOM 脱节 | 引导镂空残留、弹窗关了又弹、隐形弹窗吞键 |
| F2 | 局部状态卡死但渲染循环活着 | 转场锁卡死、黑场残留、卡键持续移动、NaN 镜头冻结 |
| F3 | 关卡内运行时逻辑卡死 | 循环表现层死锁、撤销/重置无效、平铺状态错乱 |
| F4 | 渲染主循环停转 / WebGL 上下文不恢复 | 画面完全冻结、黑屏、切后台回来 GPU 挂死 |
| F5 | 特定关卡/存档数据一加载就崩 | 重启后重进同一关再次崩溃（自愈死循环风险） |
| F6 | 原生进程/WebView 崩溃、启动即白屏 | 玩家手动重开；下次启动需能恢复/留证 |

## 二、总体原则

1. **自动优先，零决策负担**：玩家不应当被要求阅读报错、选择修复方式。
   默认按 L1（原位静默修复）→ L2（本关/当前页原地重建）→ L3（带现场
   记忆的热重载 `location.reload()`）自动升级；L3 成功后直接把玩家送回原
   关卡/原页面，全程不需要点任何按钮。
2. **宁修局部，不全局重载；重载也不丢“位置”**：能用 DOM 清理解决的绝不
   重建场景；能用重建本关解决的绝不刷新页面；必须刷新页面时用
   `sessionStorage` 记录返回目标，刷新后直接回到原关卡并跳过开场动画。
3. **绝不无限自愈**：自愈动作按类型限频、指数退避；跨 reload 用
   `sessionStorage` 持久化熔断账本。熔断后停止自动重载，落入静态救生面板。
4. **前后台严格区分**：一切心跳/超时自检在 `document.hidden === true` 或
   `world.isPaused === true` 时冻结计时并清零累计。手机切后台回消息再切回
   绝不触发“假死误判”而自动重载。
5. **救生面板与游戏完全解耦**：最终保底的恢复 UI 不 import
   `WorldRenderer` / `Stage` / `SceneManager` / `collectibleFlow` / `guide`，
   直接挂 `document.body`、样式内联、最高 `z-index`，不依赖主 CSS 或 WebGL。
6. **自动留证，事后随缘上报**：自愈前自动抓取现场快照存本地环形缓冲与
   原生日志；玩家平时无感，想反馈时在设置页一键导出/复制。不把上报做成
   打断游戏的前置条件，也不在未经同意时自动联网上传。

## 三、总体架构与文件布局

新增目录 `src/health/`（自检与自愈调度）与 `src/recovery/`（独立救生面板与报告）：

```
src/
  health/
    checks.ts            # 纯函数自检规则：输入各模块快照 -> HealthIssue[]
    types.ts             # HealthIssue / HealthSnapshot / HealAction 等类型
    orchestrator.ts      # 500ms 调度、去抖、限频冷却、熔断账本、执行 L1-L3 自愈
    blackbox.ts          # 现场留证环形缓冲（localStorage 独立键）+ console.error 镜像捕获
    resume.ts            # 重载前写 resume-intent（sessionStorage）、启动后读回并跳转
  recovery/
    lifeboat.ts          # 独立纯 DOM 救生面板（内联样式、capture 拦截输入）
    report.ts            # 诊断报告组装、裁剪、下载/复制、GitHub Issue 预填链接
  ui/
    settings.ts (pages/settings.ts)  # 底部新增「故障诊断」低调入口与导出/上报界面
```

各业务子系统提供**显式的小型健康接口**（自检模块不直接乱改私有字段）：

- `SceneManager`（`src/ui/scene.ts`）：
  - `healthSnapshot(): SceneHealthSnapshot`（`currentName`、`transitioning`、
    `transitionElapsedMs`、可见 layer 列表、`heldKeys` 数量等）；
  - `forceSettleTransition(): void`（L1：强制落定 `current` 到目标场景、
    隐藏非当前 layer、撤黑场、`transitioning = false`、清空 `heldKeys/staleKeys`）；
  - `rebuildCurrentLevel(): boolean`（L2：若当前是 `LevelPage`，取其 `url`
    走内部安全重进本关，自动关闭目标卡 `introEl`）。
- `WorldRenderer`（`src/renderer/world.ts`）：
  - 主循环外层 `try/catch` 与帧回调熔断器（见 §4.1）；
  - `healthSnapshot()`（`isTiling`、`view` 参数 `cx/cy/h`、`hudFade`/黑场值、
    `lastFrameSeq` 帧序号）；
  - `kickAnimationLoop(): void`（L1 主循环停转时先尝试 `setPaused(false)` +
    重挂 `setAnimationLoop`）。
- `collectibleFlow`（`src/ui/collectible-flow.ts`）：
  - `healthSnapshot()`（`open`、`mode`、根节点是否 `isConnected`、活跃弹窗 DOM 数）；
  - `reconcile(): void`（状态开但 DOM 不在 → 安全关闭并 emit 状态变更；
    孤儿 DOM 在但状态关 → 移除孤儿 DOM）。
- `guide`（`src/ui/guide.ts`）：
  - 每个引导根节点及镂空/提示子节点统一打 `data-guide-token="<sessionToken>"`；
  - `healthSnapshot()`（`activeId`、`activeToken`、文档内 `.guide-overlay` 节点列表及各自 token）；
  - `reconcile(): void`（删除非当前活跃 token 的孤儿引导 DOM；无活跃引导但
    存在引导 DOM → 移除并释放键盘锁；清理引导结束后残留的 toast 镂空）。
- `LevelPage`：
  - 提供 `healthSnapshot()`（`url`、`isTiling` 期望与实际、`clearShown`、
    `poem` 是否激活、`loopTimer` 活跃状态、`hudFade` 是否有限值）。

## 四、自检规则（不变量清单）

自检调度器以 **500ms** 周期在独立 `setInterval` 上运行（与 rAF 解耦）。
所有 DOM 检查只读 `isConnected`、`childElementCount`、class/attribute，
不调用 `getBoundingClientRect` / `getComputedStyle`（避免强制 Layout）。

| 规则 ID | 检查内容 | 判定条件（排除后台/暂停） | 默认处置级别 |
| --- | --- | --- | --- |
| `main-loop-stall` | 主循环心跳 | 前台且 `!world.isPaused` 时，`frameSeq` 连续 4s 未增长 | 先 L1 `kickAnimationLoop()`；10s 内再犯 → L3 |
| `loop-exception-rate` | 主循环连续异常 | `animate` 内捕获异常 10 帧内 ≥5 次 | L2（关卡内）或 L3（菜单内） |
| `listener-circuit` | 帧回调熔断 | 同一 `frameListener` 连续 3 帧抛错 | 熔断该回调并 L1/L2（见 §4.1） |
| `transition-stuck` | 转场锁卡死 | `manager.transitioning === true` 持续 >15s，且期间镜头目标与当前场景目标无变化（软渲染慢转场留足余量；后续可收紧为「超过期望转场时长 4 倍且无像素/DOM 进度变化」） | L1 `forceSettleTransition()` |
| `blackout-stuck` | 黑场残留 | 非转场、非切场演出中，黑场不透明度 >0.99 持续 >1.5s | L1 清黑场 / `forceSettleTransition()` |
| `collectible-flow-desync` | 收藏品流程状态↔DOM 不一致 | `collectibleFlow.isOpen()` 为真但活跃弹窗根节点 `!isConnected`，或反向存在无主弹窗 DOM | L1 `collectibleFlow.reconcile()` |
| `guide-orphan` | 孤儿/重复引导 DOM | 无活跃引导但文档存在 `.guide-overlay`；或存在多个不同 token 的引导根 | L1 `guide.reconcile()` |
| `tiling-mismatch` | 平铺期望与实际不符 | `world.isTiling()` 与当前取景请求期望不符且持续 >0.5s（排除主动收拢/展开动画中） | L1 重放 `setViewportRequests`；无效 → L2 |
| `camera-non-finite` | 相机数值 NaN/Infinity | `view.cx/cy/h` 或 `scene.layer.style.transform` 出现非有限数值 | L1 回滚 `lastKnownGoodView`（内存环形缓冲保留最近 10 次健康值）；复发 → L2 |
| `stale-held-keys` | 漏 `keyup` 卡键 | 窗口有焦点、`heldKeys` 非空，但持续 15s 无任何对应键的 `keydown`（含 repeat）事件 | L1 清空 `heldKeys/staleKeys` |
| `move-queue-stall` | 操作队列卡死 | 输入队列非空但角色位置/动画/循环均无推进持续 >5s | L1 清空队列；无效 → L2 |
| `save-corrupt` | 存档损坏 | `loadData` 解析失败或字段校验失败 | L1 原串备份到 `parallel:saves:corrupt` 后尝试从 `parallel:saves:backup` 恢复 |
| `save-write-error` | 存档写入异常 | `localStorage.setItem` 抛 `QuotaExceededError` 等 | 不写坏流程（吞掉并记日志），弹一次轻提示建议清理空间，不触发重载 |

全局 `window.onerror` / `unhandledrejection`：
- 单独一次不直接重载，只进环形缓冲；
- 3 秒内 ≥3 次未捕获异常，或同一未捕获异常连续出现 → 按 `loop-exception-rate`
  同级别进入 L2/L3 阶梯。

## 五、自愈阶梯细节（L0–L3 与熔断）

### L0：防扩散（源码加固，基础前提）

1. **`animationLoop` 总兜底**：
   ```ts
   private readonly animationLoop = (): void => {
     try {
       this.animate(false);
       this.loopErrorStreak = 0;
     } catch (error) {
       this.loopErrorStreak++;
       healthEvents.reportLoopError(error); // 内部自 try/catch
       if (this.loopErrorStreak >= 5) {
         // 停止 three 调度，避免每帧抛错风暴，交给 orchestrator 做 L2/L3
         this.renderer.setAnimationLoop(null);
       }
     }
   };
   ```
2. **帧回调熔断**：`frameListeners` 改为 `Map<callback, { failures: number; tripped: boolean }>`。
   单次失败仍按原逻辑 `console.error` 继续；连续失败 3 次则标记 `tripped = true`
   不再调用该回调，并通知 `orchestrator` 触发一次 L2（若该回调属于当前关卡布局）。
3. **存档保护（`src/ui/store.ts`）**：
   - `saveData` 包 `try/catch`，失败只上报 `healthEvents` 并返回 `false`，
     绝不让 `QuotaExceededError` 打断通关/盖章代码路径；
   - 正常写入前，先把当前合法旧值写入 `parallel:saves:backup`（若其本身非空）；
   - `loadData` 捕获解析/结构异常时，先把原始字符串复制到
     `parallel:saves:corrupt`（只留一份最新备份），再尝试读
     `parallel:saves:backup` 恢复，最后才回退默认空存档。

### L1：原位静默修复（玩家完全无感）

- 执行对应子系统的 `reconcile()` / `forceSettleTransition()` / 清卡键 /
  回滚健康镜头 / 重放取景请求。
- 单个规则冷却：同类 L1 至少间隔 5s；同一规则 30s 内触发 ≥3 次说明原位修不住，
  升级到 L2。
- **不弹 Toast、不改存档、不阻断输入**。

### L2：本关 / 当前场景原地重建（轻中断，保留在上下文里）

- 关卡内：重新进入当前 `levelUrl`（走 `SceneManager` 内部安全重建通道，清理
  旧层 DOM、循环定时器、临时监听器），**加载完成后自动调用 `closeIntro(false)`
  关掉目标卡**，玩家落地即可操作。
- 菜单/选关页内：重置场景内临时状态并重新进入当前菜单场景（保留当前选关章节）。
- 屏幕顶部显示一条**非阻塞、不吞键、6 秒自动消失**的小提示：
  「本关运行异常，已自动重置（通关与收藏进度不受影响）」。
- 冷却与熔断：同一关卡 60s 内最多 L2 一次；10 分钟内累计 L2 ≥3 次 → 升级到 L3
  （或若是同一关反复 L2，则 L3 后**不再自动回到这一关**，回主菜单并停止自动恢复）。

### L3：带现场记忆的热重载（`location.reload()`）

1. 重载前写入 `sessionStorage`：
   ```json
   {
     "resume": { "kind": "level", "url": "/7-5.json", "ts": 1798200000000 },
     "breakers": { "reloads": [1798199900000], "byUrl": { "/7-5.json": [1798199800000] } }
   }
   ```
   - `url` 使用项目实际的关卡 URL 形式（与 `LevelPage.url` 一致，深链时对齐
     `startLevel` 的入参格式）；
   - 菜单场景则记 `{ "kind": "menu" | "levels" | "settings", "chapter": 可选 }`；
   - 若当前处于手动救生面板里玩家选了「回主菜单」，则把 `resume` 覆写为菜单，
     保证下次不会再自动跳回坏现场。
2. `location.reload()`。
3. `main.ts` 启动早期（在开场动画之前）检查 `resume-intent`：
   - `now - ts < 30_000` 且未触发熔断 → 不走 `playOpening`、不写黑场长转场，
     直接 `manager.start("menu")` 后 `void manager.startLevel(url)`（或对应菜单）；
     关卡落地后自动 `closeIntro(false)`，清掉 `resume` 防重复消费。
   - 否则正常启动并清除过期 `resume`。
4. **硬熔断账本（存 `sessionStorage`，跨 reload 累计）**：
   - 5 分钟内 L3 自动 reload ≥2 次 → **禁止再次自动 reload**；
   - 同一关卡 URL 10 分钟内自动重进/L3 ≥2 次 → **拉黑该 URL 的自动跳回**，
     改回主菜单（防止 F5/F6 类「这关一加载就崩」造成死循环）；
   - 触发硬熔断或 L1/L2/L3 连续失败时，才弹出独立救生面板（见 §六）。

### WebGL 上下文丢失专项

现有 `world.ts` 已做 `webglcontextlost` `preventDefault` 与
`webglcontextrestored` 后 `applyPixelRatio`。补充：
- 监听丢失时记录时间戳；若 `webglcontextrestored` 在 **5s** 内到达 → 现有恢复
  逻辑即可，不打扰玩家；
- 若 **5s 未恢复** 且页面在前台可见 → 直接走 L3 带现场热重载（GPU 上下文
  挂死时局部重建 three 资源风险高、收益低，reload 最稳）。

## 六、最终保底：独立救生面板（Lifeboat）

只有自动自愈熔断、L3 被禁用后仍异常、玩家主动触发紧急手势、或启动早期
WebGL/渲染器构造失败时才出现。

### 6.1 手动紧急手势（绕过一切游戏输入分发）

在 `src/health/` 初始化时直接绑定到 `window` 的 **capture 阶段**：
- **桌面端**：长按 `Escape` 2.5s（`keydown` 启动计时，忽略 `event.repeat`，
  `keyup` 提前取消）；辅助速按组合键 `Ctrl/Cmd + Shift + F12`。
- **触屏端**：三指同时按住屏幕 2s（原生 `pointerdown` / `pointerup` /
  `pointercancel` 追踪 active pointers，`pointerType === "touch"` 计数 ≥3 才计时）。
- 触发后进入救生面板（若游戏仍可控，同时执行 `world.setPaused(true)` 与静音）。

### 6.2 面板实现约束

- 模块 `src/recovery/lifeboat.ts` 零依赖游戏场景/渲染类。
- 根节点直接 `document.body.appendChild`，所有样式写内联，背景 `#10121a`，
  `position: fixed; inset: 0; z-index: 2147483647; pointer-events: auto`。
- 打开期间在 window **capture 阶段**拦截 `keydown` / `keyup` / `pointerdown` /
  `click` 并 `stopImmediatePropagation()`（仅放行面板内部按钮自身事件），
  并对 `#app` 设置 `inert`（若浏览器支持）或 `pointer-events: none`，彻底杜绝
  「点救生面板按钮，底下选关角色也走一步」的穿透。
- 文案明确告知：「已通关进度、收藏品与盖章已保存在本地，不会丢失」。

### 6.3 面板按钮（三档操作 + 报告）

1. **返回主菜单（软恢复，不重载）**：仅当场景管理器可响应时显示；执行
   强制清浮层 + `forceSettleTransition` + 回主菜单，关闭救生面板。
2. **重新加载游戏（推荐）**：`location.reload()`（Web/桌面/Android 通用；
   从手动面板进入时，`resume` 写为 `{ kind: "menu" }` 而非原关卡，避免跳回坏现场）。
3. **完全退出程序（保底）**：Tauri 下调用
   `window.__TAURI__.core.invoke("plugin:app|exit", { exitCode: 0 })`；
   Android 同样退出并提示从桌面图标重开。Web 端此按钮替换为提示
   「请关闭本标签页后重新打开」。
4. **诊断报告操作区**：「下载报告 JSON」「复制报告到剪贴板」「提交 GitHub Issue」
   （从上次自动留证的快照生成，无需当场重现错误）。

## 七、自动留证与诊断报告

### 7.1 自动黑匣子（blackbox）

- 常驻维护两个内存环形缓冲（开销极低）：
  - 最近 50 条 `console.error` / `console.warn` 文本（包装 console 方法，保留原行为）；
  - 最近 40 条玩家输入摘要（仅键名/动作类型与 `performance.now()` 时间戳，
    不记录任何文本内容）。
- 写入 `localStorage` 独立键 **`parallel:health-log`**（绝不写入 `parallel:saves`）：
  - 保留最近 **10 次**自愈/异常事件，每条包含：时间、commit sha、规则 ID、
    错误 message/stack（截断至 4KB）、场景/关卡 URL、`isTiling`、转场时长、
    关卡内快照（尝试 `scene.stateJson()`，失败则跳过）、执行的自愈级别与结果。
  - 每次写入包 `try/catch`（配额满时删最旧条目重试一次，仍失败则只留内存）。
- **下次启动提示（仅限严重中断）**：若上次记录了未恢复的致命中断且非玩家主动
  关闭，主菜单出现一条克制的可忽略横幅（不抢焦点、不劫持按键）：
  「上次运行曾异常中断，已自动恢复」，附「查看诊断」跳设置页诊断区；常规 L1/L2/L3
  成功自愈则**不弹启动横幅**，保持安静。

### 7.2 诊断报告内容（`report.ts` 纯函数可测）

| 分组 | 字段 |
| --- | --- |
| 版本与平台 | `appVersion`（读 package/注入常量）、`gitSha`（Vite `define` 注入 `__GIT_SHA__`）、`platform`（web/windows/macos/linux/android）、`userAgent`、`viewport`（宽高、DPR、`pixelRatio`）、语言 |
| 触发信息 | 生成时间、来源（自动规则 ID / 手动热键 / 看门狗）、异常堆栈、最近 console 错误摘要、最近输入摘要 |
| 现场状态 | 当前场景名、当前关卡 URL、steps/undos、是否平铺、打开中的弹窗/引导 ID、是否 poem、`transitioning` 时长 |
| 精确棋盘 | 关卡内且可序列化时的 `stateJson()`（与关卡 JSON 格式一致，开发者可直接回读复现） |
| 历史自愈 | 最近 N 次黑匣子事件摘要（不含超大字段时自动裁剪） |
| 可选附件 | 复选框「附带完整存档数据」（默认不勾，避免体积大/隐私顾虑；勾选则附 `parallel:saves` 原文） |

**体积控制**：默认单份报告目标 < 100KB；超限时按优先级裁剪（先砍历史输入与
console 缓冲，再砍历史自愈列表，`stateJson` 与堆栈最后保留）。

### 7.3 报告交付方式（零新增 npm 依赖）

1. **下载 JSON 文件**：
   - Web / Android WebView：Blob + `<a download="parallel-report-YYYYMMDD-HHmmss.json">`；
   - Tauri 桌面（第一期也可用纯前端 Blob 下载；第二期增强）：Rust 增加一个
     `export_diagnostic_report(contents: String)` 命令，用 Tauri 内置
     `app.path().download_dir()` 写入系统「下载」目录，返回完整路径字符串展示给玩家。
2. **一键复制**：`navigator.clipboard.writeText`，失败降级为选中只读 `<textarea>`
   提示手动 `Ctrl/Cmd+C`。
3. **提交 GitHub Issue**：走现成的 `src/ui/open-external.ts` 打开外部浏览器到
   `https://github.com/Frank-Steven/Parallel/issues/new`，URL query 预填：
   - `title`：`[自动诊断] <平台> <关卡/菜单> - <错误摘要前40字>`
   - `body`：精简 Markdown（版本 sha、平台、规则/错误栈前 1500 字、关卡 URL、
     说明「完整 JSON 报告已下载/请一并拖入本 issue」）。
   - URL 总长控制在 ~7000 字符以内，超长自动截断正文部分。
4. **原生日志增强（第二期）**：`src-tauri/src/lib.rs` 去掉 `debug_assertions`
   限制，release 也注册 `tauri-plugin-log`（级别 `Warn`，配置最大文件大小与轮转），
   把每次自愈事件 `log::warn!` 落盘；报告提供「打开日志所在目录」或随报告
   附带日志尾部若干 KB。

### 7.4 设置页入口

在设置页底部（版本号/关于附近）加一个不显眼的条目「运行与故障诊断」：
- 显示近 30 天自动恢复次数（读 `parallel:health-log`）；
- 列出最近几次自愈的时间、关卡、原因（一行一条，纯文本）；
- 按钮：「导出最近报告」「复制最近报告」「提交 GitHub Issue」，以及复选框
  「附带完整存档」「附带最近一次的关卡棋盘快照」；
- 手动测试入口（仅 dev 模式显示）：「模拟一次救生面板」。

## 八、启动期防护（覆盖「还没进游戏就白屏」）

`src/main.ts` 的 `main()` 是 async 且 `void main()`，若早期
（`loadLevelIndex()`、`new WorldRenderer()` 建 WebGL 失败、`audio.init()`）
抛错，页面直接白屏。补强：
- `void main().catch(err => ...)`：捕获启动失败，把错误写入 `parallel:health-log`，
  并调 `showLifeboat({ reason: "startup-failure", error })`（纯静态 DOM 不依赖 WebGL）；
- WebGL 创建失败时救生面板提示「图形加速初始化失败」，提供「重试加载」
  （`location.reload()`）与「退出程序」，不无限自动 reload；
- `sessionStorage` 中记录 `booting = true`（启动成功后改为 `false`）：若连续两次
  启动都在置 `false` 前异常中断（且非刷新打断），第二次启动不再自动跳回上次关卡，
  而是落主菜单并展示救生面板（防「启动即崩」循环）。

## 九、测试与验收方案

### 9.1 单元测试（vitest）

- `health/checks.test.ts`：各规则阈值、去抖时间窗、后台/暂停时不报警、
  `transitioning` 正常慢转场不误判、NaN 相机识别。
- `health/orchestrator.test.ts`（假定时器）：L1 冷却与升级 L2 条件、
  同关 L2 限频、跨「模拟 reload」的 `sessionStorage` 熔断账本累计、
  同 URL 黑名单不再跳回。
- `health/blackbox.test.ts` 与 `recovery/report.test.ts`：localStorage 配额异常
  时不抛错、损坏 JSON 自动从 backup 恢复且原串备份到 `corrupt` 键、
  报告体积超限时按优先级裁剪、GitHub Issue URL 长度封顶。
- `ui/open-external` 复用验证。

### 9.2 浏览器端到端实测（干净 Vite + 全新 Chrome profile + CDP）

注入真实故障验证自愈链路：
1. **抛错风暴**：让某可见场景 `layout()` 连续抛错 → 验证 `frameListeners` 3 次后
   熔断，触发 L2 自动重建本关并自动关掉目标卡，进度/收藏不变。
2. **渲染主循环冻结**：monkey-patch `animate` 抛出异常或手动
   `setAnimationLoop(null)` 模拟停转 → 验证 4s 心跳发现、先 `kickAnimationLoop`，
   无效后自动 L3 reload 并在 30s 内直接回到原关卡（无开场动画）。
3. **转场锁卡死**：强制置 `transitioning = true` 且无场景推进 → 15s 后
   `forceSettleTransition()` 落定，黑场消失，角色可正常移动。
4. **孤儿引导/弹窗**：手动往 body 塞一个非活跃 token 的 `.guide-overlay`、
   构造 `collectibleFlow` 开但 DOM 移除 → 500ms 内被静默清理，键盘输入恢复。
5. **防误报**：`document.hidden` / `world.setPaused(true)` 下等待 >20s →
   无任何自愈触发；恢复前台后正常计时。
6. **防死循环**：注入「每次进入某关 2 秒内必抛致命错」→ 验证最多自动 L3 两次后
   触发硬熔断，落在静态救生面板且不再自动 reload，报告含 `stateJson`（若能取到）与完整堆栈。
7. **穿透隔离**：救生面板打开时点击按钮与按空格/Esc，底下场景不收到任何事件。

## 十、实施路线图

### 第一期（纯 TS 核心，优先落地）

1. `world.ts` 主循环外层 `try/catch` + `frameListeners` 熔断 + `frameSeq`/快照接口。
2. `store.ts` `saveData` 防抛、`backup` / `corrupt` 双备份与损坏恢复。
3. `src/health/`（`types` / `checks` / `blackbox` / `resume` / `orchestrator`）：
   - L1 全部原位修复（需给 `SceneManager` / `collectibleFlow` / `guide` / `LevelPage`
     补显式健康接口与 `reconcile` / `forceSettleTransition`）；
   - L2 原地重建（自动 `closeIntro`）+ L3 带现场重载与 `sessionStorage` 硬熔断。
4. `src/recovery/`（`lifeboat` / `report`）：手动紧急手势（长按 Esc / 三指长按）、
   三档按钮、下载 JSON / 复制剪贴板 / GitHub Issue 预填跳转。
5. `vite.config.ts` 注入 `__GIT_SHA__` 与 `__APP_VERSION__`；`main.ts` 启动
   `resume-intent` 消费与 `main().catch` 兜底、设置页「运行与故障诊断」区。
6. 完成 §9 全部单测与干净浏览器实测。

### 第二期（原生体验增强）

1. `tauri-plugin-log` release 启用与日志轮转；自愈事件写 Rust 日志。
2. Rust `export_diagnostic_report` 写入系统下载目录（及可选打开所在目录）。
3. 原生「一键重启进程」（桌面端 Rust 拉起自身再 `exit(0)`，仍不引新 npm 插件）。
4. 根据第一期 `health-log` 收集到的真实误报/漏报数据，收紧转场卡死阈值（如结合
   镜头位移方差或渲染像素指纹变化代替固定 15s 大余量）。

## 十一、待拍板项与本文默认取值

1. **L3 自动 reload 是否默认开启**：默认**开启**，但必须带原地送回关卡、
   30s 内有效、严格熔断与黑名单保护；不采用「先弹倒计时确认再重载」（违背
   玩家不想处理异常的初衷）。
2. **手动紧急手势**：默认采用「长按 Esc 2.5s + 桌面辅助组合键」与移动端
   「三指长按 2s」，不与现有移动/确认/返回键冲突。
3. **设置页诊断入口位置**：放在设置页底部版本信息附近，命名「运行与故障诊断」，
   不单独占一级主菜单。
4. **自动联网上报**：默认**不做**，全部本地留证，玩家主动点导出/复制/跳 issue 才外发。

---

## 十二、契合度评估与第一期实施记录（2026-12-27 已落地）

### 12.1 实现前代码核对与方案微调

按设计逐条核对现有实现后，第一期做了以下贴合现状的调整：

1. **`runTransition` 代际保护补齐**：原实现只在 `catch/finally` 和 `waitCameraSettled`
   检查 `transitionSeq`，`await` 正常 resolve 后未检查代际；补了每个关键 `await`
   后的 `if (seq !== this.transitionSeq) return;`，并记录 `pendingTarget` 与
   `transitionStartedAt`。强解（`forceSettleTransition`）与即时落地（`instantLand`）
   通过递增 `transitionSeq` 让旧转场所有迟到的续体直接失效。
2. **黑场与 NaN 镜头即时恢复**：
   - `Blackout.set` 是渐进趋近（约 1 秒），强解时若主循环慢则撤黑慢，新增
     `Blackout.forceClear()` 立即清零且不触发旧渐变回调；
   - `Camera.update` 累加 `view.cx += dcx` 一旦 NaN 会自锁，因此恢复时必须先
     `direct(null)` 清定向视野再用 `recoverFiniteView(aspect)` 重建 `view`。
3. **`collectibleFlow` 复用既有 `dispose()`**：`dispose()` 先将内部引用置空再销毁
   modal（因此 `handleModalClosed` 提前返回、不触发旧任务的 `onDones` 回调），天然
   适合作为「静默丢弃卡死任务、释放引导挂起」的对账修复动作。补 `reconcile()`
   同时处理「关态残留孤儿 `.acquisition-modal` DOM」与「无 modal 但有排队任务」。
4. **`guide.reconcile()` 直接比对叠层根实例**：比 token 更简单可靠——任何不等于
   当前 `GuideOverlay.rootElement` 的 `.guide-overlay` 节点都是孤儿/重复残留，直接移除；
   同时修复 `current` 引用已脱离文档叠层的悬挂状态。救生面板打开时以
   `document.body.dataset.lifeboatActive = "1"` 标记独占键盘鼠标，`guide`、
   `scene.ts`、`collectible-acquire` 键盘入口统一检查该标记放行给救生面板。
5. **启动完成标记时机修正（实测发现）**：原方案用 12 秒定时器标记启动完成，
   实测发现玩家若在启动后 12 秒内手动重载，会被误判「上次启动未完成」而丢弃
   `resume-intent`。改为 **`main()` 同步完成启动路由后立即标记启动完成**——只有
   启动代码自身在路由完成前抛错中断（进入 `main().catch` 救生面板）才保留未完成标记。
6. **转场卡死判定看 `lockedMs`**：由 `go()` 打点计算本次连续锁定时长，`lockedMs >
   18s` 且非后台/暂停即触发 L1 强解，避免额外再等一轮同签名计时。
7. **设置页诊断入口不进岛屿网格**：设置页侧栏格位固定（y3 开发/y4 音量/y5 画面/
   y6 键位/y7 返回），为避免影响角色推箱寻路与键盘焦点组，入口做成 `SettingsPage`
   活跃期间挂在 `document.body` 右下角的低调固定按钮「故障诊断」，`onDepart`/`dispose`
   自动摘除；点开独立弹窗（复用自定义 `keymap.back` 关闭，不硬编码 Esc）。

### 12.2 已落地清单（第一期）

- `src/health/`：`events.ts`（零依赖事件总线）、`types.ts`、`checks.ts`（纯函数不变量
  自检）、`resume.ts`（`sessionStorage` resume 意图与 L3/关卡双重限频熔断账本）、
  `blackbox.ts`（console.error/warn 与按键摘要环形缓冲、`parallel:health-log` 最近 10 条
  留证持久化）、`orchestrator.ts`（500ms 调度、L1→L2→L3 升级冷却与熔断、报告组装）。
- `src/recovery/`：`report.ts`（报告构建、按优先级+最终硬上限裁剪、GitHub Issue
  预填链接长度封顶、下载/剪贴板/外部浏览器打开）、`lifeboat.ts`（独立内联 DOM 救生
  面板、三档恢复 + 三项报告操作、输入隔离、长按 Esc 2.5s / Ctrl(Cmd)+Shift+F12 / 三指
  长按 2s 手势）、`diagnostics-panel.ts`（设置页诊断弹窗，支持单独导出某次历史自愈时的
  关卡棋盘快照）。
- 底层加固：`world.ts`（`animationLoop` 总 `try/catch` 与连续 5 次停调度、帧回调连续
  3 次失败熔断、心跳计数与 `kickAnimationLoop`）、`store.ts`（`saveData` 不抛异常、
  `parallel:saves:backup` 轮换、`parallel:saves:corrupt` 备份并从 backup 恢复）。
- 接线与元信息：`vite.config.ts` 注入 `__APP_VERSION__` 与 `__GIT_SHA__`；
  `main.ts` 接入自检启动、手动手势、启动恢复（跳过开场直接回原关卡并自动关目标卡）、
  `main().catch` 静态救生兜底；Web 非 Tauri 环境救生面板自动隐藏「完全退出程序」并
  给出关闭标签页提示（原生 `plugin:app|exit` 退出在 Tauri 桌面/Android 下提供）。

### 12.3 验证结果

- `tsc --noEmit`、`vitest`（**588 个通过**，新增 `checks` / `resume` / `orchestrator` /
  `report` / `store-save-safety` 共 5 组单测）与 `vite build` 全部通过。
- 干净 Vite（`--force`）+ 全新 Chrome profile 端到端故障注入实测全部通过：
  - 注入孤儿 `.guide-overlay` → 约 1s 内自动清除并写入 `health-log`（L1）；
  - 模拟 `transitioning` 卡死 25s 且黑场盖满 + layer 隐藏 → 自动 L1 强解落定原场景、
    解锁、黑场归零；
  - 长按 Esc 2.5s 打开救生面板 → 场景收不到按键（0 次）；点「重新加载游戏」→ 跳过
    开场动画约 **442ms** 直接回到主菜单；
  - 写入 level `resume-intent` 后重载 → 约 **551ms** 直接落到 `/1-1.json` 且目标卡自动关闭；
  - 破坏 `parallel:saves` JSON → 自动备份坏串到 `corrupt` 键并从 backup 恢复非空存档；
  - `manager.rebuildCurrentLevelForRecovery()`（L2）→ 原地重建当前关卡、`locked=false`、
    目标卡关闭、世界未暂停；
  - `Ctrl+Shift+F12` 打开救生面板后点「尝试返回主菜单」→ 面板关闭、世界解除暂停、
    直接落回主菜单；
  - 设置页「故障诊断」按钮挂载/点击打开弹窗/按自定义 back 键关闭全部正常，关闭后
    设置场景与入口按钮保持完好。

### 12.4 尚未实施（留待第二期）

- Rust 端：`tauri-plugin-log` 在 release 启用与日志轮转、自愈事件写原生日志、
  原生写诊断文件到系统下载目录命令、桌面原生「重启进程」按钮。
- 启动异常横幅：主菜单被动展示「上次曾异常中断」（目前留证已持久化在
  `parallel:health-log` 与设置页可见，自动恢复均保持安静不打扰）。
- 原生物理按键长按 Esc 在个别引导层已被引导消费的边界行为保持现状（Esc 本来就是
  引导 skipKeys，松开后再长按即可触发救生）。
