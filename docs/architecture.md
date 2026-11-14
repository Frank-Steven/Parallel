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
│   ├── main.ts            # 启动：加载关卡、装配核心与渲染
│   ├── core/              # 游戏核心，纯 TypeScript，不依赖渲染
│   │   ├── direction.ts   # 方向枚举与向量运算
│   │   ├── level.ts       # 关卡数据类型与加载/校验
│   │   └── state.ts       # GameState：动量处理循环、状态转移、通关判定
│   ├── renderer/          # three.js 渲染层，把 GameState 画出来
│   ├── audio/             # Web Audio 音乐分层与音效（按 audio.md 实现）
│   └── ui/                # 主菜单、设置、关卡选择（按 vision.md 实现）
├── src-tauri/             # Tauri 配置与壳代码
├── levels/                # 关卡 JSON，经 Vite publicDir 挂载到 / 并随构建拷贝
└── .github/workflows/     # CI：前端类型检查/测试/构建 + Rust cargo check
```

## 关卡格式

关卡为 JSON 文件，按章节组织：`levels/<chapter>/<n>.json`。以 `levels/intro/1.json` 为例：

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

`objects[].type` 与 profile.md 中的机关一一对应：`player`、`box`、`flag`（目标）、`conveyor`（传送带）、`elevator`（电梯）、`door`、`portal`、`plate`（压力板）、`switch`、`keyhole`、`key`、`lamp`、`parabox`。

信号绑定通过 `signals` 和 `signalMode` 字段表达（见 profile.md 的信号系统，自由绑定 + 或/且模式）：

```jsonc
// 门 d1 绑定压力板 p1 一个信号源
{ "type": "door", "id": "d1", "signals": ["p1"] }
// 灯 l1 绑定两个信号源，且模式：p1 与 k1 同时激活时才点亮
{ "type": "lamp", "id": "l1", "signals": ["p1", "k1"], "signalMode": "all" }
```

`signalMode` 取 `"any"`（或模式）或 `"all"`（且模式），缺省为 `"any"`；只绑定一个信号源时无需指定。

## 核心循环与代码的对应

profile.md 中的动量处理循环在 `core/state.ts` 中实现，`GameState.step(direction)` 执行一次玩家输入并返回新的 `GameState`（不可变），内部按文档的四个阶段推进直到稳定：

1. **预处理**：动量沿接触链与特殊链条（电梯）传递；
2. **抵消和仲裁**：反向动量抵消，主动/非主动物体按规则取舍；
3. **应用动量**：计算末位置、处理落点冲突（含传送带入口优先规则）；
4. **新动量产生**：传送带上的物体获得出口方向动量。

循环终止条件与文档一致：无动量残留，或状态出现循环（循环状态会被记录，供「构造无限循环」类通关条件判定）。信号在每次进入稳定状态时统一结算。

渲染层订阅状态变化做补间动画，不参与规则计算；规则变更只需要改 `core/` 并通过 Vitest 验证。

## 里程碑

1. **M0 框架**：Vite + TS + three 工程跑通，渲染 `intro/1` 并可 WASD 同步移动两名角色、判定通关（本次完成）。
2. **M1 核心规则**：完整动量循环，支持箱子、压力板、门、信号系统。
3. **M2 机关扩展**：传送带、电梯、传送门、开关、钥匙/钥匙孔、灯。
4. **M3 元游戏**：主菜单、关卡选择、设置界面、存档。
5. **M4 视效与音频**：粒子、泛光、分层音乐、全套音效。
6. **M5 Parabox**：多维空间与神谕空间。
