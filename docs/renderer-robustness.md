# 渲染层鲁棒性审查与降耦合方案

> 审查对象：`src/renderer/`（world 2143 / theme 802 / viewport-layout 495 /
> camera 272 / background 208 / effects 201 / geometry 108 / blackout 70 /
> map-view 62，共 4361 行）及 UI 层对它的 40+ 个调用点。
> 本文档记录发现的问题（附证据）、修复方案与实施阶段。
> 落地进度见文末「实施记录」。

## 一、发现的问题

### P0 —— 真实的潜在缺陷

#### 1.1 three.js layer 分配单调泄漏（最严重）

- **证据**：`world.ts` 的 `nextLayer` 只增不减（`placeTerrain` 里
  `mapLayers.set(mapId, mapLayers.get(mapId) ?? nextLayer++)`）；
  `setTerrains` 换关卡时删除旧图的 layer 记录，但计数器不回收。
  `core/rules.ts` 的 `fromLevel` 为每张源图生成 epsilon/infinity 两张
  Oracle 图——每关地形数 = 3×源图数（2 图源关卡 = 6 层，3 图 = 9 层）。
- **机理**：three.js 共 32 个 layer，`Layers.set(n)` 的掩码是 `1 << n`，
  JS 位移按 32 位回绕——layer 32 等价于 layer 0，layer 33 等价于 layer 1。
  连玩 4~5 个多图关卡后累计分配超过 31，新图内容会被录进错误的录制
  纹理、或在录制中不可见——表现为「玩久了画面错乱」，极难排查。
- **修法**：layer 池化回收（free-list）。地图撤下时归还 layer，新建时
  取最小空闲号；同时在线 layer 数有设计上界（槽位数 + parabox 目标链，
  远小于 31），池化后永不耗尽。耗尽时显式报错而非静默回绕。

#### 1.2 钻箱叠加层单例与多动画数据模型矛盾

- **证据**：`world.ts` 只有一面 `diveQuad`，而 `diveAnims` 是数组；
  `renderDiveOverlays` 循环里每个动画都改写同一面四边形，两个动画并发
  时只有最后遍历到的那个可见。
- **现状**：未出问题只是因为 LevelPage 的输入锁定保证同时至多一个
  变焦——这个不变量留在 UI 层的约定里，渲染层既不校验也不文档化。
  输入锁定一旦松动（连发、回放、脚本驱动），视觉上静默损坏。
- **修法**：叠加层与槽四边形同模式——按动画调和（每动画一面四边形，
  动画结束即回收）。

#### 1.3 ViewportLayout 成员键拼接无分隔符

- **证据**：`viewport-layout.ts` 的 `treeMembers = [...keys].sort().join("")`
  （`enumerate` 的 memo id 同构）。slotKey 形如 `slot:4-8:a` 且含冒号，
  `["a:b","c"]` 与 `["a","b:c"]` 拼出同一串——会错误命中 memo
  缓存、把不同成员集当成同一布局。
- **修法**：不可出现在键中的分隔符（`\0`）连接。

#### 1.4 `retarget` 求解失败时静默不更新

- **证据**：极小窗口下 `innerW/innerH` 被钳到 ≥1，多槽时
  `availW = 1 − gw·GAP_PX ≤ 0`，`evalTree` 返回 null → `solve` 返回
  null → `retarget` 直接 return，槽位停在过期状态且无任何日志。
- **修法**：兜底布局（间距让位：gap 缩减直至可解），并 dev 模式
  `console.warn`；同理 `mapViewFor` 的静默回落（找不到 mapId 时落到
  第一张图，机关会被挂错图）补 dev 警告。

### P1 —— 鲁棒性

#### 1.5 生命周期与环境适应

- `dispose()` 没有移除 `window` 的 resize 监听，也不销毁存活的
  RenderTarget（GPU 资源泄漏；WorldRenderer 重建即累积）。
- 没有 `webglcontextlost` 处理：移动端 GPU 压力下上下文丢失后永久黑屏。
- resize 只监听 window 事件：容器因 CSS/布局（非窗口事件）改变尺寸时
  布局过期。应改用 `ResizeObserver` 观察容器。
- `frameListeners` 回调异常会传播进 `setAnimationLoop`，一个出错的
  监听器让整个渲染循环每帧炸一次。应逐个 try/catch 隔离。

#### 1.6 `userData.pos` / `userData.target` 字符串协议

- **证据**：实体的逻辑位置与补间目标存在 mesh 的 `userData` 上，
  animate 补间循环、`sync`、`moveEntity`、`teleportEntity`、
  `cancelTransfer`、`entityPosition`、`playTransfer` 共 7+ 处读写这个
  无类型、无封装的隐式结构。漏写一处（或写错一处）就是位置跳变，
  编译器完全无法发现。
- **修法**：实体登记表 `Map<string, EntityRecord>`——
  `{ object, pos, target }` 类型化收口，所有读写经记录进行；
  `userData` 不再承担协议。

### P2 —— 耦合

#### 1.7 WorldRenderer 上帝类

40+ 公共方法、20+ 个内部 Map，实体补间/机关动画/传送/钻箱/切割/录制/
投影/布局/像素比自适应全部在一个类里，每个新特性都撞这个文件。

#### 1.8 场景切换的时序不变量散落在三处

「冻结布局 → 黑场盖满 → setTerrains → arrangeMaps → 等 cameraSettled →
开平铺 → 解冻」这条链的正确性依赖 `ui/scene.ts`、`ui/pages/level.ts`、
`world.ts` 三处的调用顺序恰好拼对；顺序错一步就是视觉跳变，没有任何
机制能提前发现。这是最脆弱的一类耦合。

#### 1.9 子对象以 readonly 公开字段外露

`rig` / `blackout` / `effects` 公开，UI 直接操作 `rig.primary.padding`、
`blackout.set(...)`——内部结构成为事实上的 API，改动牵一发动全身。

## 二、修复方案

### 2.1 layer 池化（对应 1.1）

新增 `src/renderer/layer-pool.ts`（纯 TS，不依赖 three，可单测）：

```ts
/** three.js layer 池：1..31 循环分配，释放后可复用；耗尽显式报错。 */
export class LayerPool {
  acquire(key: string): number;   // 已持有则返回原值
  release(key: string): void;     // 未持有为空操作
  layerOf(key: string): number | undefined;
  keys(): string[];               // setTerrains  diff 用
  delete(key: string): void;      // release 的别名（mapLayers.delete 替换）
}
```

`world.ts` 删除 `nextLayer`/`mapLayers`，改持 `LayerPool`；
`layerOf` 未知图仍回落 layer 0（直渲恒可见的语义保留）。

### 2.2 实体登记表（对应 1.6）

```ts
interface EntityRecord {
  object: THREE.Object3D;
  /** 当前渲染位置（世界格，经补间后的实际画面位置） */
  pos: Vec2;
  /** 补间目标（无 = 静止在 pos） */
  target: Vec2 | undefined;
}
```

`entityMeshes: Map<string, EntityRecord>` 取代 `Map<string, Object3D>` +
`userData.pos/target`；`entityPosition`/`teleportEntity`/`moveEntity`/
补间循环/传送动画全部改经记录读写。`userData` 只保留 three 自身用途。

### 2.3 钻箱叠加层按动画调和（对应 1.2）

`diveQuad` 单例改为 `diveQuads = new Map<number, Mesh>`（动画下标为键，
动画对象在登记时获得稳定序号）；`renderDiveOverlays` 逐动画创建/更新，
动画收尾时回收对应四边形。与 `syncQuads` 的调和模式一致。

### 2.4 时序契约的 dev 断言（对应 1.8，过渡方案）

完全内化转场编排（渲染层状态机 API）是后续阶段；先给脆弱的不变量
装上「报警器」：

- `setTerrains`：非黑场掩护（`blackout.value() < 0.98`）时 `console.warn`；
- `arrangeMaps`：本帧未 `setTerrains`/`solveTiling` 先行时 warn；
- `playDive`：已有同类动画进行中时 warn（单并发契约显式化）；
- `setViewportRequests`：开张时镜头未就位（`cameraSettled() === false`）
  且非冻结期，warn。

断言只在开发构建生效（`import.meta.env.DEV`），生产零开销。

### 2.5 纯函数测试（对应可测试性）

`viewport-layout.ts` 的 solve/enumerate/place/offscreen 与近阈值次序是纯函数，
`Camera.fit/previewRect` 是纯数学，均不依赖 WebGL：

- `viewport-layout.test.ts`：统一格宽约束（所有槽同 s*）、槽不重叠、
  次序小的槽在左/上、排列与请求到达顺序无关（同一成员集同一比例恒同
  布局）、成员键含 `:` 不碰撞、近阈值内按固定次序取树、冷启动落位、
  offscreen 选最近边缘；
- `camera.test.ts`：fit 的留白/最小追踪范围/framing 偏移、previewRect
  与 fit 一致、settled 阈值行为。
- 需要从模块导出内部纯函数（`offscreen` 等，仅导出、不改逻辑）。

### 2.6 生命周期加固（对应 1.5）

- `ResizeObserver` 观察容器（保留 window resize 兜底）；
- `webglcontextlost`：`event.preventDefault()` + 监听 `webglcontextrestored`
  后重建尺寸/像素比；
- `dispose()`：移除全部监听、断开 observer、销毁存活 RenderTarget 与
  合成场景资源；
- `frameListeners` 逐个 try/catch，出错 `console.error` 但不中断循环。

### 2.7 模块拆分（对应 1.7/1.8/1.9，后续阶段）

在 2.1–2.6 落地、回归验证后，再做物理拆分（避免一次改动过大失去
回归基准）：

1. `WorldScene`（地图视框/地形/机关/实体登记/layer 池）；
2. `RecorderPool`（录制器、录制内黑场、texel 重建）；
3. `TilingCompositor`（合成场景、槽四边形、钻箱叠加层、compositeBg）；
4. `SceneSwap`（转场编排状态机内化：UI 层只说「换场景」，渲染层自己
   保证冻结/捕获/排布/就位/开张/解冻的顺序）；
5. `rig`/`blackout`/`effects` 收敛为门面方法。

## 三、不变的既有契约（本次不改）

- 录制/投影架构、统一格宽切分树求解、确定性布局次序、槽滑动补间：不动；
- 黑场透明度打孔、星空 uDim、布局冻结/解冻、停放：不动；
- theme.ts 的造型函数与 LAYER 常量：不动。

## 四、实施记录

- [x] 2.1 layer 池化（`layer-pool.ts`，`world.ts` 的 `nextLayer`/`mapLayers`
  全部由 `LayerPool` 接管）+ `layer-pool.test.ts`（6 例：递增分配/复用空洞/
  跨关复玩不增长/耗尽报错回落 layer 0）
- [x] 2.2 实体登记表（`EntityEntry { object, pos, target }` 取代
  `userData.pos/target`；`entityMeshes` 更名 `entities`，全部读写收口）
- [x] 2.3 钻箱叠加层按动画调和（`diveQuad` 单例改为动画自带 `quad`，
  收尾/拆台时经 `disposeDiveQuad` 回收）+ 2.4 dev 断言
  （`dev-warn.ts`：`setTerrains` 非黑场掩护 / `arrangeMaps` 无地形 /
  `playDive` 并发 / 非冻结期镜头未就位开平铺 / `mapViewFor` 静默回落）
- [x] 1.3 键分隔符（`subsetId` 统一 `\0` 连接，成员键与枚举 memo
  同源）+ 1.4 兜底（`solve` 标准间距无解时间距让位到 0 重解并 dev 警告，
  返回值带实际间距，`place`/`evalTree` 沿用）与 `mapViewFor` 警告
- [x] 2.5 纯函数测试（`viewport-layout.test.ts` 10 例：统一格宽/不重叠/
  焦点优先/极小区域兜底/冷启动落位/滑入滑出/clear 后冷启动/subsetId；
  `camera.test.ts` 7 例：最小追踪/留白/settled/previewRect 一致/framing
  放大与偏移/平移限速/定向取景）
- [x] 2.6 生命周期加固（`ResizeObserver` 观察容器 + window resize 兜底；
  `webglcontextlost` preventDefault + restored 后重应用像素比；
  `dispose` 摘除全部监听/断开 observer/销毁存活 RenderTarget；
  `frameListeners` 逐个 try/catch 隔离）
- [ ] 2.7 模块拆分（WorldScene / RecorderPool / TilingCompositor /
  SceneSwap 编排内化、子对象门面化——另起阶段，需回归验证本次改动后
  再进行，避免一次改动过大失去回归基准）

## GPU 占用偏高问题记录（2026-12-26 实测存档，待治理）

用户反馈运行时 GPU 占用异常偏高。在无头 Chrome（ANGLE Metal，Apple M5，模拟 DPR=2，60Hz）下用 `EXT_disjoint_timer_query_webgl2` 整帧区间计时与实例插桩实测结果如下：

- **整帧 WebGL GPU 耗时基线**：选关页静止闲置约 70–100 ms GPU/s（同时 rAF 内纯 JS 约 135 ms/s、约 110 次 draw/帧）；关卡内 `7-3`（多图+悖论盒+传送带）站着不动约 145–165 ms GPU/s。关掉离屏录制 `recordMaps` 消隐对照后降到约 86 ms/s——**离屏重录约占关卡内 WebGL GPU 的一半**（传送带条纹滚动与角色眼球/眨眼触发 `markMapActive`，主图 `1936×1584`、4×MSAA 目标每秒重录可达 40+ 次）。
- **弹窗打开时双世界并行且主世界空跑**：收藏品弹窗（0.8 暗背板）打开后，背后主 `WorldRenderer` 仍以原像素比满帧渲染（白耗约 70–80 ms GPU/s），同时 `CollectibleDemo` 自带独立 `WorldRenderer` 并行渲染。实测弹窗打开整帧 WebGL GPU 升至约 294 ms/s（60Hz 下）；若屏幕为 ProMotion 120Hz（`setAnimationLoop` 未限帧）直接翻倍，再叠加窗口合成开销容易顶满 GPU。
- **演示世界像素比与录制负载过重**：`CollectibleDemo` 的 `pixelRatioProvider` 为 `min(3, max(1.5, dpr * fitScale * 1.5))`，在 2x Retina 顶到 **3x 像素比**（小演示框实测缓冲达 `2436×876` ≈ 2.13M 像素），离屏录制上限 `recorderMaxTexel: 384` 且全部目标 `samples: 4` MSAA。实测演示世界单独占约 218 ms GPU/s（比闲置主关卡还高）。此外 `CollectibleDemo` 的 `paused` / `completed` 只停它的 `setInterval` 状态推进，**底层 `WorldRenderer` 的 rAF 照跑**（终末之诗边缘预挂载、`startPaused: true` 或透明度为 0 的演示实例也在全速渲染）。
- **虚拟按键毛玻璃走系统合成器**：`.vpad-zone::before` 在左右整高带（或竖屏底部带）使用 `backdrop-filter: blur(12px)` 且竖屏带 `mask-image` 渐变。开关虚拟按钮时 WebGL 内计时不变，说明开销落在 **CoreAnimation / `WindowServer` 合成层**：WebGL 画布每帧变化，合成器每帧截屏+模糊+mask。排查时请用户在活动监视器区分高占用记于应用/WebView 进程还是 `WindowServer`。
- **已排除项**：① WebGL 上下文泄漏与 `contextlost` 风暴——连续切卡累计建多上下文，但手动 GC 后存活上下文回落正常（弹窗 2 个、关窗 1 个），`webglcontextlost` 为 0，关窗后无残留 FBO 渲染；② mipmap 生成本身——单独计时每次约 0.127 ms（合计约 5 ms GPU/s，<1%），不是主因。

**已实施治理（2026-12-26 本轮落地）**：
1. **`WorldRenderer` 渲染循环控制**（`src/renderer/world.ts`）：新增 `setPaused(paused)`（幂等启停 `setAnimationLoop`；恢复时从 `clock.elapsedTime` 扣除暂停时长避免传送带/扫光时钟跳步）、`renderNow()`（强制补渲一帧）、`isPaused` 状态，`dispose()` 后拒绝重启；`onResize`/上下文恢复在暂停态下自动 `renderNow()` 防缓冲清黑。默认 **`maxFps: 60` 限帧**（`maxFps` 选项可调，阈值 `1000/maxFps - 2ms` 兼容 60Hz 边界），120Hz 高刷屏 rAF 不再双倍满帧渲染。`setPaused` 只用于真正离屏/隐藏的渲染器（摘下 DOM 闲置在池里的实例、未开播或播完定格的演示世界）；可见弹窗背板下的主世界**不挂起**（见下条说明）。
2. **演示世界生命周期与像素收敛**（`src/ui/collectible-demo.ts`）：`startPaused` 初始先 `renderNow` 画静态帧随即挂起世界循环，`start()` 恢复，`loop:false` 播完 `completed` 定格一帧后挂起——终末之诗边缘预挂载、未播或已播完的演示不再空转 GPU。`pixelRatioProvider` 上限从 3.0 收敛到 **2.5**（倍率 1.5→1.15，仍高于 Retina 2x 原生密度），`recorderMaxTexel` 从 384 降到 **256**（仍高于屏幕物理像素密度，保留 mipmap 三线性）。实测 `startPaused` 期间 0 渲染帧、`start()` 后恢复、播完后 0 渲染帧。`CollectibleModal` 或删除存档确认弹窗覆盖在原页面上时背板半透明、原页面仍可见（非离屏），主世界保持实时渲染且舞台游走/逻辑保持实时运行，保证渲染与逻辑坐标严格同步（此前只停渲染而逻辑照跑导致两者错位，已纠正；不设任何舞台 `setLogicPaused` 冻结）。
3. **掉帧与主线程样式开销优化**：演示推进从 50ms `setInterval` 改为 **rAF 驱动 + 绝对时间步进（`nextFrameAt += frameInterval`）+ 单拍最多追 3 帧**，消除 50ms 计时器量化抖动（50/50/100ms 不均帧间隔）与后台计时器节流拖慢。`Page.layout` 所有 `left/top/width/transform` 改为先比较内联样式再写入，并对屏幕坐标保留 2 位小数、缩放保留 4 位小数取整——静态/微抖动帧零内联样式写入，避免每帧无效样式失效。

4. **预测与缓存体系（渲染器复用、分片预建、统一时间轴、走位预取、录制复用）**：
   - **数据与预算分片**：`loadLevel` LRU Promise 缓存（12 条，并发共享 Promise，失败自动剔除）+ `SliceScheduler`（默认 3.5ms/帧预算、优先级队列、分组取消）。`card-prebuild.ts` 分片预建卡片 `LevelData`/`DemoScriptPlan`/`makeTerrain` 单所有权地形组（LRU 10，已移交组由 `WorldRenderer` 接管、未消费组由缓存销毁，消费后自动补货）。
   - **渲染器池与跨卡零重建**：`DemoRendererPool`（全局容量 5）池化复用 `WorldRenderer` 与 WebGL2 上下文，`release` 时清理场景、挂起循环并摘下 canvas；`CollectibleModal` 跨卡原地复用同一 `WorldRenderer` 与 canvas DOM，按上次切换方向优先分片预建前后 1~3 张邻卡；`CollectibleDemo` 支持外部共享 `world`、`level`、`terrainProvider` 与 `nowProvider` 外部时钟。
   - **演示精确时间表**：`demo-script-plan.ts` 以虚拟 60Hz rAF 网格纯预模拟与 `CollectibleDemo.tick` 同构的状态机（含传送 `busyUntil`、钻箱变焦、循环段），精确给出 `durationMs` 与逐步起止窗口。
   - **终末之诗统一时间轴**：`poem-timeline.ts` 解析曲线 `cy(T)`（行程 smoothstep 插值 + 驻留段速度严格为 0，端点速度均为 0 保证 C1 连续与全程单调）+ `h(T)` 收敛曲线；`EndPoem` 统一时钟 `T` 同时驱动镜头、驻留窗口与内嵌演示（`nowProvider` 返回 `T`，内嵌演示 `speed` 恒为 1 避免重复乘速度），驻留时长取预模拟 `durationMs + 350ms` 替代拍脑袋公式，预挂载提前 2200ms 并池化复用渲染器。尺寸/旋转变化通过 `withTimelineAnchors` 只换锚点 cy 不换段时长/T，并反投影重锚 `textTopY` 保持文本屏幕位置连续。
   - **菜单按钮意图预取**：`ButtonDef` 新增 `onIntent`/`onCancelIntent`/`onHoverPrefetch`（150ms 悬停驻留才触发）；点击即刻（角色走位与挤压窗口内）预取 `loadLevel` 并用 `level-prewarm.ts` 分片预建关卡地形组，`LevelPage.terrains()` 优先消费移交的预建地形；选关到达/切章预取当前章已解锁关卡、主菜单预取「继续」存档关卡、通关 `showClear` 预取下一关。
   - **无缝转场与录制缓存**：`Stage` 的 `idleCallbacks`/`exitsDoneCallbacks` 改由 `world.addFrameListener` 帧级冲刷（保留 50ms 逻辑拍推进），`waitCameraSettled` 改帧级监听（保留代际守卫与超时兜底）；黑场盖满换岛后立即 `prewarmMaterials` 编译主场景与合成层着色器。`ensureRecorder` 改用就地 `target.setSize` 复用同一 `RenderTarget`/`Texture`（仅纯变色 `color.copy` 零重分配），新增 `setSize` 只复制 `rec.cells` 防止外部对象共享引用掩盖尺寸变化；不在主槽/缩略卡的次级观测窗限频 ~33Hz（p95 帧间隔超 22ms 时降 ~21Hz，不动主画布像素比）；窗口 resize 拖动后 120ms 内冻结录制 texel 重建、主画布像素比仍即时更新。

**遗留可选治理（未做）**：虚拟按键 `.vpad-zone::before` 的 `backdrop-filter`（若实机 `WindowServer` 占用仍高再换纯色底）；离屏录制 4×MSAA 降为 2/0（为保留清晰度暂未动 MSAA）；`recordMaps` 中传送带条纹持续滚动导致整图高频重录的细粒度局部重录（需按层拆录制目标，工程较大暂缓）。
