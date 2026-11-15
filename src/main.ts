import { loadLevel } from "./core/level";
import { LevelController } from "./ui/level";
import { MenuController } from "./ui/menu";
import { recordLevelStarted } from "./ui/store";
import type { Handoff } from "./ui/transition";

/**
 * 界面流转：主菜单 ↔ 关卡。角色是跨场景的唯一线索，永不瞬移、不凭空
 * 消失或出现：黑场两端的是同两个角色，位置/大小连续（见 ui/transition.ts）。
 * 进关卡：菜单黑场盖满后交出角色衔接信息，关卡画布先藏在菜单画布下，
 * 菜单角色漂移到关卡出生点的投影位置，到位后关卡画布显现、场景亮起。
 * 出关卡：关卡镜头先对齐到菜单的角色大小，黑场盖满后菜单以「抵达」
 * 模式接管——新画布先压在旧画布上再销毁旧画布，中间无空隙帧。
 */
function main(): void {
  const container = document.getElementById("app")!;
  const overlay = document.getElementById("overlay")!;

  let cleanupCurrent: (() => void) | null = null;
  let activeMenu: MenuController | null = null;
  const leave = (): void => {
    cleanupCurrent?.();
    cleanupCurrent = null;
    overlay.classList.remove("show");
  };

  const showMenu = (arrive?: Handoff): void => {
    // 先构造菜单（新画布压在关卡画布上、黑场已盖满）再销毁关卡
    const menu = new MenuController(
      container,
      { onStartLevel: (url, handoff) => void startLevel(url, handoff) },
      arrive ? { arrive } : undefined,
    );
    leave();
    activeMenu = menu;
    cleanupCurrent = () => {
      menu.dispose();
      if (activeMenu === menu) activeMenu = null;
    };
  };

  const startLevel = async (url: string, handoff?: Handoff): Promise<void> => {
    // 菜单在黑场下等待角色交接（此刻不能销毁，角色还在它的画布上走）
    const menu = activeMenu;
    recordLevelStarted(url);
    let level;
    try {
      level = await loadLevel(url);
    } catch (error) {
      console.error(error);
      leave();
      showMenu();
      return;
    }
    const controller = new LevelController(
      container,
      level,
      url,
      { onExit: (exitHandoff) => showMenu(exitHandoff) },
      { enter: handoff },
    );
    controller.setCanvasHidden(true);
    const finish = (): void => {
      // 角色漂移到位：关卡画布显现，销毁菜单，场景亮起、镜头缓慢就位
      controller.setCanvasHidden(false);
      leave();
      cleanupCurrent = () => controller.dispose();
      controller.reveal();
    };
    if (menu && handoff) {
      menu.walkCharsToScreens(controller.playerSpawnScreens(), finish);
    } else {
      finish();
    }
  };

  showMenu();
}

main();
