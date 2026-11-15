import { loadLevel } from "./core/level";
import { LevelController } from "./ui/level";
import { MenuController } from "./ui/menu";
import { recordLevelStarted } from "./ui/store";

/**
 * 界面流转：主菜单 ↔ 关卡。同一时刻只有一个界面存活，切换前 leave() 清理。
 * 进关卡：菜单先淡入黑场再回调，关卡从黑场中亮起；出关卡：关卡先淡入
 * 黑场，菜单以 arrive 模式从黑场中出现——两次黑场相接，中间无闪白。
 */
function main(): void {
  const container = document.getElementById("app")!;
  const overlay = document.getElementById("overlay")!;

  let cleanupCurrent: (() => void) | null = null;
  const leave = (): void => {
    cleanupCurrent?.();
    cleanupCurrent = null;
    overlay.classList.remove("show");
  };

  const showMenu = (arrive = false): void => {
    leave();
    const menu = new MenuController(
      container,
      { onStartLevel: (url) => void startLevel(url) },
      { arrive },
    );
    cleanupCurrent = () => menu.dispose();
  };

  const startLevel = async (url: string): Promise<void> => {
    leave();
    recordLevelStarted(url);
    let level;
    try {
      level = await loadLevel(url);
    } catch (error) {
      console.error(error);
      showMenu(true);
      return;
    }
    const controller = new LevelController(container, level, url, {
      onExit: () => showMenu(true),
    });
    cleanupCurrent = () => controller.dispose();
  };

  showMenu();
}

main();
