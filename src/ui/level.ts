/**
 * 关卡内界面：关卡地图 + 顶部 HUD（关卡名与可直接点击的撤销/重置/菜单
 * 按钮，按钮上标注快捷键）。移动与快捷键来自设置页的键位映射（方向键
 * 永远是移动的备选，Escape 永远是返回）。进入时从黑场亮起，离开时先淡
 * 入黑场再回菜单——菜单以「抵达」模式从黑场中出现，两次黑场间无闪白。
 * 即使移动被挡住，主动操作也有朝尝试方向挤一下的反馈。
 */
import { Direction, applyOrientation, sameCell } from "../core/direction";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import { LevelRenderer } from "../renderer/scene";
import { keyName, loadSettings, recordLevelCleared } from "./store";
import type { KeyAction } from "./store";
import "./menu.css";

const ARROW_TO_DIRECTION: Record<string, Direction> = {
  arrowup: Direction.North,
  arrowdown: Direction.South,
  arrowleft: Direction.West,
  arrowright: Direction.East,
};

const ACTION_TO_DIRECTION: Partial<Record<KeyAction, Direction>> = {
  up: Direction.North,
  down: Direction.South,
  left: Direction.West,
  right: Direction.East,
};

export class LevelController {
  private readonly root = document.createElement("div");
  private readonly blackout = document.createElement("div");
  private readonly abort = new AbortController();
  private readonly view: LevelRenderer;
  private state: GameState;
  private history: GameState[] = [];
  private exiting = false;

  constructor(
    container: HTMLElement,
    private readonly level: LevelData,
    private readonly url: string,
    private readonly callbacks: { onExit: () => void },
  ) {
    this.state = GameState.fromLevel(level);
    this.view = new LevelRenderer(container, level, this.state);

    this.root.className = "menu-ui level-ui";
    this.blackout.className = "menu-blackout on";

    const hud = document.createElement("div");
    hud.className = "level-hud";
    const name = document.createElement("span");
    name.className = "level-name";
    name.textContent = decodeURIComponent(url.split("/").pop() ?? url).replace(/\.json$/, "");
    const buttons = document.createElement("div");
    buttons.className = "level-buttons";
    const keymap = loadSettings().keymap;
    const actions: { label: string; action: KeyAction; run: () => void }[] = [
      { label: "撤销", action: "undo", run: () => this.undo() },
      { label: "重置", action: "reset", run: () => this.reset() },
      { label: "菜单", action: "back", run: () => this.exit() },
    ];
    for (const { label, action, run } of actions) {
      const button = document.createElement("button");
      button.className = "level-button";
      button.textContent = `${label} ${keyName(keymap[action])}`;
      button.addEventListener("click", run, { signal: this.abort.signal });
      buttons.appendChild(button);
    }
    hud.append(name, buttons);
    this.root.append(hud, this.blackout);
    container.appendChild(this.root);

    window.addEventListener("keydown", (event) => this.onKey(event), {
      signal: this.abort.signal,
    });
    // 通关后点击画面返回菜单（#overlay 本身不接收指针事件）
    window.addEventListener(
      "click",
      () => {
        if (this.state.isSolved()) this.exit();
      },
      { signal: this.abort.signal },
    );

    // 从黑场中进入：下一帧淡出，场景亮起
    requestAnimationFrame(() => this.blackout.classList.remove("on"));
  }

  dispose(): void {
    this.abort.abort();
    this.view.dispose();
    this.root.remove();
  }

  private onKey(event: KeyboardEvent): void {
    if (this.exiting) return;
    // 通关后按任意键返回菜单
    if (this.state.isSolved()) {
      this.exit();
      return;
    }
    if (event.key === "Escape") {
      this.exit();
      return;
    }
    const keymap = loadSettings().keymap;
    const key = event.key.toLowerCase();
    const is = (action: KeyAction): boolean => key === keymap[action].toLowerCase();
    if (is("undo")) {
      event.preventDefault();
      this.undo();
      return;
    }
    if (is("reset")) {
      event.preventDefault();
      this.reset();
      return;
    }
    if (is("back")) {
      this.exit();
      return;
    }
    let direction: Direction | undefined = ARROW_TO_DIRECTION[key];
    if (!direction) {
      for (const action of Object.keys(ACTION_TO_DIRECTION) as KeyAction[]) {
        if (is(action)) {
          direction = ACTION_TO_DIRECTION[action];
          break;
        }
      }
    }
    if (direction === undefined) return;
    event.preventDefault();
    this.move(direction);
  }

  private move(direction: Direction): void {
    const previous = this.state;
    this.history.push(previous);
    this.state = this.state.step(direction);
    this.view.sync(this.state);
    // 即使移动被挡住，主动操作也要有反馈：朝尝试方向挤一下
    for (const entity of previous.entities) {
      if (entity.type !== "player") continue;
      const after = this.state.entity(entity.id)!;
      if (sameCell(after.position, entity.position)) {
        this.view.nudge(entity.id, applyOrientation(entity.orientation, direction));
      }
    }
    if (this.state.isSolved()) {
      recordLevelCleared(this.url);
      document.getElementById("overlay")!.classList.add("show");
    }
  }

  private undo(): void {
    const previous = this.history.pop();
    if (!previous) return;
    this.state = previous;
    this.view.sync(this.state);
  }

  private reset(): void {
    this.history.push(this.state);
    this.state = GameState.fromLevel(this.level);
    this.view.sync(this.state);
  }

  private exit(): void {
    if (this.exiting) return;
    this.exiting = true;
    this.blackout.classList.add("on");
    window.setTimeout(() => this.callbacks.onExit(), 500);
  }
}
