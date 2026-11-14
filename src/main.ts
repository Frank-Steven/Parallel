import { Direction } from "./core/direction";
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
    state = state.step(direction);
    view.sync(state);
    if (state.isSolved()) overlay.classList.add("show");
  });
}

main().catch((error: unknown) => {
  console.error(error);
});
