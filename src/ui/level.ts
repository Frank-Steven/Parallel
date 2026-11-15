/**
 * 关卡内界面：关卡地图 + 顶部 HUD（关卡名与可直接点击的撤销/重置/菜单
 * 按钮，按钮上标注快捷键）。移动与快捷键来自设置页的键位映射（方向键
 * 永远是移动的备选，Escape 永远是返回）。转场与菜单岛屿间转场是同一套
 * 3D 黑场：场景彻底黑掉、角色在遮罩之上保持常亮；进入时从黑场亮起，
 * 离开时黑场淡入后回菜单，菜单以「抵达」模式从黑场中出现——黑场相接，
 * 中间无闪白。即使移动被挡住，主动操作也有朝尝试方向挤一下的反馈。
 */
import * as THREE from "three";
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

/** 黑场颜色，与菜单世界一致 */
const DARK = 0x0b0e1a;

export class LevelController {
  private readonly root = document.createElement("div");
  private readonly abort = new AbortController();
  private readonly view: LevelRenderer;
  private state: GameState;
  private history: GameState[] = [];
  private exiting = false;
  private hud: HTMLElement = this.root;
  /** 3D 黑场（场景黑、角色不黑），与菜单岛屿间转场同一套 */
  private readonly blackoutMat: THREE.MeshBasicMaterial;
  private blackoutTarget: 0 | 1 = 1;
  private blackoutSettled: (() => void) | null = null;
  private lastFrame = performance.now();

  constructor(
    container: HTMLElement,
    private readonly level: LevelData,
    private readonly url: string,
    private readonly callbacks: { onExit: () => void },
  ) {
    this.state = GameState.fromLevel(level);
    this.view = new LevelRenderer(container, level, this.state);

    // 黑场遮罩：高于地板/墙，低于角色（角色是跨场景的唯一线索）
    const map = level.maps[0];
    this.blackoutMat = new THREE.MeshBasicMaterial({
      color: DARK,
      transparent: true,
      opacity: 1,
    });
    const cover = new THREE.Mesh(
      new THREE.PlaneGeometry(map.tiles[0].length + 8, map.tiles.length + 8),
      this.blackoutMat,
    );
    cover.rotation.x = -Math.PI / 2;
    cover.position.set(map.tiles[0].length / 2 - 0.5, 0.04, map.tiles.length / 2 - 0.5);
    this.view.scene.add(cover);
    this.view.addFrameListener(() => this.tickBlackout());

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

    // 角色已在出生点就位，场景从黑场中亮起，亮起后 HUD 淡入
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
    this.blackoutTarget = target;
    this.blackoutSettled = onSettled ?? null;
  }

  /** 与菜单 Stage 相同的趋近曲线（按帧间隔换算，约 0.5 秒淡到位）。 */
  private tickBlackout(): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const opacity = this.blackoutMat.opacity;
    const ease = 1 - Math.exp(-6 * dt);
    const next = opacity + (this.blackoutTarget - opacity) * ease;
    if (Math.abs(next - this.blackoutTarget) < 0.005) {
      this.blackoutMat.opacity = this.blackoutTarget;
      const cb = this.blackoutSettled;
      this.blackoutSettled = null;
      cb?.();
    } else {
      this.blackoutMat.opacity = next;
    }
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
    // 界面文字先淡出，黑场淡入（角色保持常亮），彻底黑掉后离开；菜单从黑场中亮起
    this.hud.style.opacity = "0";
    this.setBlackout(1, () => this.callbacks.onExit());
  }
}
