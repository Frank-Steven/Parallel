import { Direction, applyOrientation, sameCell } from "./core/direction";
import { loadLevel } from "./core/level";
import { GameState } from "./core/state";
import { LevelRenderer } from "./renderer/scene";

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

async function main(): Promise<void> {
  const level = await loadLevel("/intro/1.json");
  let state = GameState.fromLevel(level);

  const container = document.getElementById("app")!;
  const overlay = document.getElementById("overlay")!;
  const view = new LevelRenderer(container, level, state);

  window.addEventListener("keydown", (event) => {
    const direction = KEY_TO_DIRECTION[event.key.toLowerCase()];
    if (!direction || state.isSolved()) return;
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
    if (state.isSolved()) overlay.classList.add("show");
  });
}

main().catch((error: unknown) => {
  console.error(error);
});
