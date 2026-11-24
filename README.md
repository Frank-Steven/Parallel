# Parallel

## 游戏简介

该游戏是 2026 年三教杯参赛作品。本次三教杯 gamejam 的主题是“同行”。

玩家同时操作多个角色在方格地图上移动，解开机关谜题。详见设计文档：

- [玩法与机关](docs/profile.md)
- [视效](docs/vision.md)
- [音效](docs/audio.md)
- [架构与开发计划](docs/architecture.md)
- [关卡 JSON 格式](docs/level-format.md)
- [求解器命令行](docs/solver.md)

## 开发

```bash
yarn install     # 安装依赖
yarn dev         # 启动 Vite 开发服务器（浏览器预览）
yarn tauri dev   # 以桌面应用运行
yarn test        # 运行核心规则测试
yarn build       # 构建前端产物
```
