import { SceneManager } from "./ui/scene";
import { Stage } from "./ui/stage";
import { LoadMenuScene } from "./ui/scenes/loadMenu";
import { LevelScene } from "./ui/scenes/levelScene";
import { MainMenuScene } from "./ui/scenes/mainMenu";
import { SettingsMenuScene } from "./ui/scenes/settingsMenu";

/**
 * 启动：一个常驻舞台（角色 A/B 全程连续存在）+ 场景管理器。
 * 主菜单/设置/存档/关卡都是场景（一座岛 + 一层 DOM），任何 tiles 变化
 * 的切换统一走 SceneManager.go 的同一套黑场转场（见 ui/scene.ts）。
 * 开发深链：#settings / #load 直达对应界面（启动直落，无转场）。
 */
function main(): void {
  const container = document.getElementById("app")!;

  // 世界大小需容纳所有岛屿（菜单/存档 11×11 于 x5–15，设置 16×11 于 x4–19）
  const WORLD_W = 20;
  const WORLD_H = 11;

  const stage = new Stage(container, WORLD_W, WORLD_H, [
    { x: 7, y: 9 },
    { x: 13, y: 9 },
  ]);
  const manager = new SceneManager(
    container,
    stage,
    (level, url, s, m) => new LevelScene(level, url, s, m),
  );
  manager.register(new MainMenuScene(stage, manager));
  manager.register(new SettingsMenuScene(stage, manager));
  manager.register(new LoadMenuScene(stage, manager));

  const hash = location.hash.slice(1);
  manager.start(hash === "settings" || hash === "load" ? hash : "menu");
}

main();
