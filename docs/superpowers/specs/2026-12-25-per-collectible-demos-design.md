# 每张收藏品专属微缩动画与轻量音效设计

## 1. 目标与背景

目前收藏品弹窗（`CollectibleModal`）共有 **10 张章节主线卡** 和 **47 张特殊事件卡**（`SPECIAL_EVENTS`）。主线卡各自有独立的微缩剧本（`CHAPTER_DEMOS`），但同章内的特殊事件卡全部共用该章主线卡的动画（按 `chapterId` 切换），且演示全程静音。

本次改造的目标：
1. 为 **全部 47 张特殊事件卡** 分别编写专属微缩剧本（5×5 / 7×7 小房间，2–7 步），使每张收藏卡的画面直接呼应下方剧情文案与等宽玩法提示小字（`note-seg`）。
2. 在收藏品弹窗内播放微缩演示时，同步播放对应的游戏内音效，响度控制在**音效总线（`sfx`）的 80%**，严格受设置页「音效」音量控制（调为 0 时完全静音）。

### 非目标
- 不改动收藏品弹窗现有 DOM 布局、样式或盖章仪式流程。
- 不改动 10 张章节主线卡既有的 `CHAPTER_DEMOS` 剧本内容（它们同样会受益于新增的 80% 演示音效）。
- 不为终末之诗（`EndPoem`）中复用的 `CollectibleDemo` 开启演示音效，保持终末之诗的纯音乐氛围。

## 2. 方案对比与决策

### 演示数据来源
- **备选 A：直接回放对应关卡的真实通关动画（`levels/*.json` + `witnesses.txt`）**
  - 优点：零手工编图成本。
  - 缺点：单调生硬，后期关卡地图大、步数多（20–40 步），在藏品小画框里缩得过小、节奏拖沓，无法与下方提示小字精准联动。
- **已选方案：为 47 张特殊事件卡逐一手工编写微缩剧本**
  - 优点：与 10 张主线卡质感完全统一，小房间干净利落，2–7 步即可直观演绎卡片文案与提示小字所讲的机制。

### 代码组织方式
- **已选方案 A：独立数据模块 `src/ui/collectible-special-demos.ts` + 统一查询函数 `collectibleDemo(item)`**
  - 保持 `collectible-data.ts` 聚焦于文案、列表组装与 10 章主线演示；47 套特殊事件剧本独立存放在 `src/ui/collectible-special-demos.ts`，按关卡文件名（如 `"1-1.json"`）索引。
  - `collectibleDemo(item)` 对 `kind === "main"` 返回 `CHAPTER_DEMOS[item.chapterId]`，对 `kind === "special"` 按文件名返回 `SPECIAL_DEMOS[file]`。
- **备选 B：将 47 套剧本直接内联进 `collectible-data.ts` 的 `SPECIAL_EVENTS`**
  - 放弃原因：`collectible-data.ts` 已超 500 行，内联 47 套地图+对象+步骤后将膨胀至 1400+ 行，读写与维护成本过高。

## 3. 详细设计

### 3.1 47 套特殊事件微缩剧本（`src/ui/collectible-special-demos.ts`）

- 导出 `SPECIAL_DEMOS: Readonly<Record<string, ChapterDemoSpec>>`，键集合与 `SPECIAL_EVENTS.map(e => e.file)` 严格一一对应（47 项，零缺漏）。
- 每套剧本遵循统一规范：
  - 房间尺寸紧凑（常规单图 5×5 或 7×7，双图/多图悖论盒或神谕以 5×5 为主），确保在小画框内视觉清晰、留白匀称。
  - 动作步数控制在 2–7 步（不含传送带自动动量帧），每个动作都有效推进或刻意展示被挡挤压（`nudge`）等核心现象。
  - 紧扣该卡的 `lore` 意象与 `note-seg` 机制点，例如：
    - 第 1 章：`1-1` 双角色同向起步落旗、`1-4` 推箱垫位错开步距；
    - 第 2 章：`2-1` 镜像反向相向而行、`2-4` 窄口借墙错拍让路、`2-c1` 一格夹道停拍错行、`2-c2` 镜像抵墙停顿造时间差、`2-c3` 旋转 90° 角色接力推箱过垂直通道、`2-c4` 旋转+镜像斜向双箱错位；
    - 第 3 章：`3-1` 踩踏板开门、`3-4` 关门前擦肩溜过、`3-c1` 隔墙双开关 AND 门、`3-c2` 移箱切灯、`3-c3` 双色串联 AND 灯带、`3-c4` 熄灭所有灯；
    - 第 4 章：`4-1` 扶住踏板让同伴过门后松脚关门、`4-3` 关门切箱与自动重置复原、`4-c1` 切掉挡路旧箱打通直路、`4-c2` 绕行开门切箱后回到出发格；
    - 第 5 章：`5-1` 墙面光缝穿出、`5-4` 进三面墙暗袋避让、`5-c1` 90° 拐向穿门保持自身朝向、`5-c2` 借门旁传送门绕开闭合门刃；
    - 第 6 章：`6-1` 推不动悖论盒后步入盒内、`6-4` 盒内外双人隔窗同步可见、`6-c1` 从盒内窄口出盒踩外部踏板开盒内门、`6-c2` 贴边走出盒外空地、`6-c3` 四面进入固定落中心格、`6-c4` 多地图平铺联动、`6-c5` 父箱与克隆体同入盒内；
    - 第 7 章：`7-1` 走出小图后切父箱隐去空房、`7-3` 自指父箱与进出、`7-c1` 单踏板双门同切普通箱与悖论盒、`7-c2` 切父箱后克隆体退化为普通箱并压踏板、`7-c3` 搬运父箱改变出口后走出、`7-c4` 切图令图内信号失效熄灯、`7-c5` 退回主屋关门切小图与多余箱、`7-c6` 先后顺序切门；
    - 第 8 章：`8-1` 进入 5×5 ε 神谕空间、`8-3` 同时展示 ε 与 ∞ 转移、`8-c1` 绕过神谕中心石柱、`8-c2` 同箱临界向内 ε / 向外 ∞；
    - 第 9 章：`9-1` 推箱上闭合传送带成环、`9-3` 父箱自含叠加传送带循环、`9-c1` 站在带外看箱子循环、`9-c2` 切掉旧开关小图但盒内 OR 开关保灯亮、`9-c3` 双箱接力上传送带；
    - 第 10 章：`10-1` 旋转克隆体送箱入传送带环、`10-2` 借关门切冗余箱后达成多条件、`10-3` 传门+切图+自含+传送带综合收束、`10-c1` 借克隆体将父箱推入自身目标图、`10-c2` 亮灯与熄灯并存同时达成。

### 3.2 演示切换机制（`src/ui/collectible.ts`）

- 将 `CollectibleModal` 内的状态字段 `demoChapterId: string | null` 替换为 `demoItemId: string | null`。
- 在 `applySelection` 中判断 `if (forceDemo || this.demoItemId !== item.id)`：
  - 销毁旧 `CollectibleDemo`，调用 `CollectibleDemo.fromSpec(this.stageBoxEl, collectibleDemo(item), { soundGain: 0.8 })`。
  - 更新 `this.demoItemId = item.id`。

### 3.3 演示轻量音效（`src/ui/collectible-demo.ts`）

- 在 `DemoOptions` 中新增可选参数 `soundGain?: number`（默认 `0`，即静音；`CollectibleModal` 传入 `0.8`，`EndPoem` 不传保持静音）。
- 当 `soundGain > 0` 且演示未销毁、未暂停时，在推进真实状态帧的过程中复刻 `LevelPage` 的一次性音效逻辑（所有调用乘以 `gain: soundGain`，走 `sfx` 总线）：
  - 玩家离带移动：`audio.play("step", { gain: soundGain, rate: ..., cooldown: 0.055 })`
  - 被挡挤压（`states.length === 0`）：`audio.play("blocked", { gain: soundGain, cooldown: 0.08 })`
  - 切割：`mapCut` / `characterCut` / `cut`
  - 跨图 / 传送门 / 钻箱 / 神谕：`portal` / `diveZoom` / `oracleEpsilon` / `oracleInfinity`
  - 机关状态变化：`doorOpen` / `doorClose` / `plateDown` / `plateUp` / `plateActivate` / `switch` / `keySlide`（或带 `gain` 缩放的 `keyInsert`）/ `lampOn` / `lampOff`
- **有意省略的音效（避免干扰浏览体验）**：
  - 不启动持续的 `conveyorLoop` 底噪（避免与菜单背景音乐叠加、切卡/关窗时产生突兀断音）；
  - 不播 `solve` 通关长和弦（演示每几秒自动循环一次，反复播通关大音效会过于喧宾夺主）。
- 暂停或销毁（`dispose()`）后不再触发任何延迟音效（通过 `this.timers` 统一清理）。
- 在 `AudioSystem`（`src/audio/index.ts`）中给 `step(gain?)`、`lampOn(index, gain?)`、`keyInsert(gain?)` 支持可选增益倍率参数，方便演示直接传入 `soundGain` 而无需复制底层细节。

## 4. 测试与验证计划

1. **全量剧本覆盖与执行测试**（`src/ui/collectible-data.test.ts`）：
   - 校验 `SPECIAL_EVENTS` 的 47 个文件 100% 在 `SPECIAL_DEMOS` 中存在对应剧本，无多余键、无缺失键。
   - 校验 47 套特殊剧本全部通过 `parseLevel` 校验，且逐步执行 `GameState.applyMovement` 均能产生有效状态推进（或明确的预期动作），无异常抛出。
   - 校验 `collectibleDemo(item)` 对主线卡与特殊卡返回各自独立的剧本对象（不混用）。
   - 按章抽检关键机制在特殊剧本中真实触发（如旋转接力、AND/OR 信号、切割、传送门、进出盒、切图导致克隆体退化、ε/∞ 神谕、传送带真循环、自含）。
2. **演示音效测试**（`src/audio/audio-lifecycle.test.ts`）：
   - 校验 `step(0.8)`、`lampOn(0, 0.8)`、`keyInsert(0.8)` 将增益倍率正确传给声部节点，且在 `sfx = 0` 时完全静音不创建声部。
3. **全量回归与类型检查**：
   - 运行 `./node_modules/.bin/vitest run` 与 `./node_modules/.bin/tsc --noEmit` 全部通过。
