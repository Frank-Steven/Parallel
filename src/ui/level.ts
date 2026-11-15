/**
 * 关卡内界面：关卡地图 + 顶部 HUD（关卡名与可直接点击的撤销/重置/菜单
 * 按钮，按钮上标注快捷键）。移动与快捷键来自设置页的键位映射（方向键
 * 永远是移动的备选，Escape 永远是返回）。转场与菜单是同一套 3D 黑场
 * （ui/transition.ts）：场景彻底黑掉、角色在遮罩之上保持常亮；进出关卡
 * 时黑场两端的是同两个角色——按交接的屏幕位置/每格像素衔接，位置与
 * 大小连续，永不凭空消失或出现。即使移动被挡住，主动操作也有朝尝试
 * 方向挤一下的反馈。
 */
import { Direction, applyOrientation, sameCell } from "../core/direction";
import type { Vec2 } from "../core/direction";
import type { LevelData } from "../core/level";
import { GameState } from "../core/state";
import { LevelRenderer } from "../renderer/scene";
import { keyName, loadSettings, recordLevelCleared } from "./store";
import type { KeyAction } from "./store";
import { Blackout, MENU_VIEW_H } from "./transition";
import type { Handoff } from "./transition";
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
  private readonly abort = new AbortController();
  private readonly view: LevelRenderer;
  private state: GameState;
  private history: GameState[] = [];
  private exiting = false;
  private hud: HTMLElement = this.root;
  /** 3D 黑场（场景黑、角色不黑），与菜单岛屿间转场同一套（ui/transition.ts） */
  private blackout!: Blackout;

  constructor(
    container: HTMLElement,
    private readonly level: LevelData,
    private readonly url: string,
    private readonly callbacks: { onExit: (handoff: Handoff) => void },
    options?: { enter?: Handoff },
  ) {
    this.state = GameState.fromLevel(level);
    this.view = new LevelRenderer(container, level, this.state);

    // 黑场遮罩：高于地板/墙，低于角色（角色是跨场景的唯一线索）；初始彻底黑
    const map = level.maps[0];
    this.blackout = new Blackout(
      this.view.scene,
      map.tiles[0].length + 8,
      map.tiles.length + 8,
      true,
    );
    let lastFrame = performance.now();
    this.view.addFrameListener(() => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastFrame) / 1000);
      lastFrame = now;
      this.blackout.tick(dt);
    });

    this.root.className = "menu-ui level-ui";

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
    // 与菜单转场一致：场景亮起后界面文字才淡入
    hud.style.transition = "opacity 0.3s";
    hud.style.opacity = "0";
    this.hud = hud;
    this.root.append(hud);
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

    const enter = options?.enter;
    if (enter) {
      // 与菜单无缝衔接：过渡视野下，出生点的屏幕投影与菜单角色在黑场中
      // 的位置重合，每格像素也与菜单一致（角色大小不突变）。两个角色时间距
      // 也吻合（比值钳制在 0.8–1.25，避免关卡出生点过散时镜头失控）。
      const spawns = this.playerSpawns();
      const rect = this.view.canvasRect();
      const mid = (pts: { x: number; y: number }[]) => ({
        x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
        y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
      });
      const screenMid = mid(enter.playerScreens);
      const spawnMid = mid(spawns);
      let cellPx = enter.cellPx;
      if (spawns.length === 2 && enter.playerScreens.length === 2) {
        const dScreen = Math.hypot(
          enter.playerScreens[1].x - enter.playerScreens[0].x,
          enter.playerScreens[1].y - enter.playerScreens[0].y,
        );
        const dCell = Math.hypot(spawns[1].x - spawns[0].x, spawns[1].y - spawns[0].y);
        if (dScreen > 1 && dCell > 0.01) {
          cellPx = Math.min(enter.cellPx * 1.25, Math.max(enter.cellPx * 0.8, dScreen / dCell));
        }
      }
      this.view.focus(
        {
          x: spawnMid.x - (screenMid.x - (rect.left + rect.width / 2)) / cellPx,
          y: spawnMid.y - (screenMid.y - (rect.top + rect.height / 2)) / cellPx,
        },
        rect.height / (2 * cellPx),
        true,
      );
      // 黑场保持盖住，等菜单角色漂移到位后由外部 reveal()
    } else {
      // 无衔接（直接打开关卡）：角色已在出生点就位，场景从黑场中亮起
      this.reveal();
    }
  }

  /** 各角色的出生格（按实体顺序）。 */
  private playerSpawns(): Vec2[] {
    return this.state.entities
      .filter((e) => e.type === "player")
      .map((e) => ({ ...e.position }));
  }

  /** 出生格在当前取景下的屏幕像素位置（菜单侧据此漂移角色过来）。 */
  playerSpawnScreens(): { x: number; y: number }[] {
    return this.playerSpawns().map((cell) => this.view.cellToScreen(cell));
  }

  /** 画布显示/隐藏（衔接时先藏在菜单画布下，角色漂移到位后再显现）。 */
  setCanvasHidden(hidden: boolean): void {
    this.view.setCanvasHidden(hidden);
  }

  /** 从黑场中亮起：黑场淡出、HUD 淡入，镜头缓慢就位到自动适配。 */
  reveal(): void {
    this.view.releaseView();
    this.setBlackout(0, () => {
      this.hud.style.opacity = "1";
    });
  }

  dispose(): void {
    this.abort.abort();
    this.view.dispose();
    this.root.remove();
  }

  /** 黑场淡入（1 = 彻底黑掉）/淡出（0 = 亮起）；淡到位后回调一次。 */
  private setBlackout(target: 0 | 1, onSettled?: () => void): void {
    this.blackout.set(target, onSettled);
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
    // 界面文字先淡出；镜头对齐到菜单的角色大小（衔接两端每格像素一致），
    // 同时黑场淡入（角色保持常亮）。黑场彻底盖上且镜头到位后交出衔接信息：
    // 黑场两端的是同两个角色，位置/大小连续。
    this.hud.style.opacity = "0";
    const view = this.view.currentView();
    this.view.focus({ x: view.cx, y: view.cy }, MENU_VIEW_H);
    this.setBlackout(1, () => {
      const check = (): void => {
        if (!this.view.viewSettled()) return;
        this.view.removeFrameListener(check);
        this.callbacks.onExit({
          playerScreens: this.state.entities
            .filter((e) => e.type === "player")
            .map((e) => this.view.cellToScreen(this.view.entityPosition(e.id) ?? e.position)),
          cellPx: this.view.cellPx(),
        });
      };
      this.view.addFrameListener(check);
    });
  }
}
