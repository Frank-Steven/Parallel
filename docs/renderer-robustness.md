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

**建议治理优先级（暂未实施，待排期）**：
1. 给 `WorldRenderer` 增加暂停/按需渲染接口：演示 `paused`/`completed` 时暂停其渲染；弹窗打开期间挂起或降频背后主世界的渲染循环。
2. 收敛演示世界成本：演示 `pixelRatioProvider` 上限从 3 降到原生 DPR（约 2），录制 `recorderMaxTexel` 从 384 调回 192–256；评估离屏录制 `samples: 4` 降为 2 或 0（texel 已 ≥ 屏幕像素，TBDR 上省 MSAA resolve 与切目标开销）。
3. 主循环限帧与闲置降帧：高刷屏（120Hz）限到 60fps；无动画/交互时进一步降帧。
4. 若 `WindowServer` 占用高：把 `.vpad-zone::before` 的 `backdrop-filter` 换成半透明纯色底或缩小模糊区域。
