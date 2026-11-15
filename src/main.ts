import { Direction, applyOrientation, sameCell } from "./core/direction";
import { loadLevel } from "./core/level";
import { GameState } from "./core/state";
import { LevelRenderer } from "./renderer/scene";
import { MenuController } from "./ui/menu";
import { recordLevelCleared, recordLevelStarted } from "./ui/store";

const KEY_TO_DIRECTION: Record<string, Direction> = {
  w: Direction.North,
  s: Direction.South,
  a: Direction.West,
  d: Direction.East,
  arrowup: Direction.North,
  arrowdown: Direction.South,
  arrowleft: Direction.West,
  arrowright: Direction.East,
};

/** 界面流转：主菜单 ↔ 关卡。同一时刻只有一个界面存活，切换前 leave() 清理。 */
function main(): void {
  const container = document.getElementById("app")!;
  const overlay = document.getElementById("overlay")!;

  let cleanupCurrent: (() => void) | null = null;
  const leave = (): void => {
    cleanupCurrent?.();
    cleanupCurrent = null;
    overlay.classList.remove("show");
  };

  const showMenu = (): void => {
    leave();
    const menu = new MenuController(container, {
      onStartLevel: (url) => void startLevel(url),
    });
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
      showMenu();
      return;
    }
    let state = GameState.fromLevel(level);
    const view = new LevelRenderer(container, level, state);
    const abort = new AbortController();
    cleanupCurrent = () => {
      abort.abort();
      view.dispose();
    };

    window.addEventListener(
      "keydown",
      (event) => {
        // 通关后按任意键返回菜单
        if (state.isSolved()) {
          showMenu();
          return;
        }
        if (event.key === "Escape") {
          showMenu();
          return;
        }
        const direction = KEY_TO_DIRECTION[event.key.toLowerCase()];
        if (!direction) return;
        event.preventDefault();
        const previous = state;
        state = state.step(direction);
        view.sync(state);
        // 即使移动被挡住，主动操作也要有反馈：朝尝试方向挤一下
        for (const entity of previous.entities) {
          if (entity.type !== "player") continue;
          const after = state.entity(entity.id)!;
          if (sameCell(after.position, entity.position)) {
            view.nudge(entity.id, applyOrientation(entity.orientation, direction));
          }
        }
        if (state.isSolved()) {
          recordLevelCleared(url);
          overlay.classList.add("show");
        }
      },
      { signal: abort.signal },
    );
    overlay.addEventListener("click", () => showMenu(), { signal: abort.signal });
  };

  showMenu();
}

main();
