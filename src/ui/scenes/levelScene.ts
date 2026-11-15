import type * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { Direction, applyOrientation, sameCell } from "../../core/direction";
import type { LevelData } from "../../core/level";
import { GameState } from "../../core/state";
import { UiScene, kbd } from "../scene";
import type { SceneManager } from "../scene";
import type { Region, Stage } from "../stage";
import { makeTerrain } from "../theme";
import { keyName, loadSettings, recordLevelCleared } from "../store";
import type { KeyAction } from "../store";
import "../menu.css";

/**
 * 关卡场景：与菜单一样是一座岛（关卡 tiles 搭地形），切换走 SceneManager
 * 的同一套转场——黑场盖满后换岛，角色在黑场中走到出生点，亮起后镜头
 * 缓慢就位到自动适配。到达后角色由游戏规则驱动（舞台游走/交互停摆），
 * 每步移动同步回舞台角色，退出转场从实际位置出发。
 * 顶部 HUD：关卡名 + 可直接点击的撤销/重置/菜单按钮（标注快捷键）。
 */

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

export class LevelScene extends UiScene {
  readonly gameplay = true;
  readonly ephemeral = true;
  readonly view: { center: Vec2; h: number };
  readonly spawns: [Vec2, Vec2];
  readonly targets: [Region, Region];
  readonly regions: [Region, Region];

  private state: GameState;
  private history: GameState[] = [];
  private readonly cols: number;
  private readonly rows: number;
  private readonly wallCells: Vec2[] = [];
  private readonly hud: HTMLElement;

  constructor(
    private readonly level: LevelData,
    private readonly url: string,
    stage: Stage,
    manager: SceneManager,
  ) {
    super(stage, manager, `level:${url}`);
    const map = level.maps[0];
    this.rows = map.tiles.length;
    this.cols = map.tiles[0].length;
    map.tiles.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === "W") this.wallCells.push({ x, y });
      }
    });
    this.state = GameState.fromLevel(level);
    const fit = stage.view.fitFor(this.cols, this.rows);
    this.view = { center: { x: fit.cx, y: fit.cy }, h: fit.h };

    // 出生点即转场站位（单格范围）；不足两个玩家时另一角色停在地图内任意处
    const playerSpawns = level.objects
      .filter((o) => o.type === "player")
      .map((o) => o.position);
    const interior: Region = { minX: 0, minY: 0, maxX: this.cols - 1, maxY: this.rows - 1 };
    const spawnAt = (i: number): Vec2 => playerSpawns[i] ?? playerSpawns[0] ?? { x: 1, y: 1 };
    this.spawns = [spawnAt(0), spawnAt(1)];
    this.targets = [0, 1].map((i) => {
      const s = playerSpawns[i];
      return s
        ? { minX: s.x, minY: s.y, maxX: s.x, maxY: s.y }
        : interior;
    }) as [Region, Region];
    this.regions = [interior, interior];

    // HUD：关卡名 + 可点击按钮（标注快捷键）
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
      button.append(document.createTextNode(label), kbd(keyName(keymap[action])));
      button.addEventListener("click", run, { signal: this.abort.signal });
      buttons.appendChild(button);
    }
    hud.append(name, buttons);
    // 与转场一致：场景亮起后界面文字才淡入
    hud.style.transition = "opacity 0.3s";
    hud.style.opacity = "0";
    this.hud = hud;
    this.layer.append(hud);

    // 通关后点击画面返回菜单（#overlay 本身不接收指针事件）
    window.addEventListener(
      "click",
      () => {
        if (this.manager.isActive(this) && this.state.isSolved()) this.exit();
      },
      { signal: this.abort.signal },
    );
  }

  solidCells(): Vec2[] {
    return this.wallCells;
  }

  terrain(): THREE.Group {
    return makeTerrain(this.cols, this.rows, this.wallCells);
  }

  /** 黑场盖满后换入关卡岛：世界尺寸换为关卡大小，实体换为关卡实体。 */
  onSwapIn(stage: Stage): void {
    stage.view.setWorld(this.cols, this.rows);
    const boxIds = new Set(
      this.state.entities.filter((e) => e.type === "box").map((e) => e.id),
    );
    stage.view.removeBoxesExcept(boxIds);
    for (const entity of this.state.entities) {
      if (entity.type === "box") stage.view.ensureBox(entity.id, entity.position);
    }
    // 目标圆环按绑定角色的颜色分段
    stage.view.setFlags(
      this.state.flags.map((flag) => ({
        position: flag.position,
        colors: this.level.conditions
          .filter((c) => c.type === "match" && c.flag === flag.id)
          .map((c) => stage.view.playerColor(c.player)),
      })),
    );
  }

  /** 亮起后：角色位置同步回舞台（走位终点即出生点），朝向/镜像就位，镜头交还自动适配。 */
  onArrive(): void {
    this.stage.syncCharPositions(this.playerPositions());
    this.stage.view.sync(this.state);
    this.stage.view.releaseView();
    this.hud.style.opacity = "1";
  }

  onDepart(): void {
    this.hud.style.opacity = "0";
    document.getElementById("overlay")!.classList.remove("show");
  }

  private playerPositions(): Map<string, Vec2> {
    return new Map(
      this.state.entities
        .filter((e) => e.type === "player")
        .map((e) => [e.id, { ...e.position }]),
    );
  }

  onKey(event: KeyboardEvent): void {
    if (!this.manager.isActive(this)) return;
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
    this.stage.view.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    // 即使移动被挡住，主动操作也要有反馈：朝尝试方向挤一下
    for (const entity of previous.entities) {
      if (entity.type !== "player") continue;
      const after = this.state.entity(entity.id)!;
      if (sameCell(after.position, entity.position)) {
        this.stage.view.nudge(entity.id, applyOrientation(entity.orientation, direction));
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
    this.stage.view.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
  }

  private reset(): void {
    this.history.push(this.state);
    this.state = GameState.fromLevel(this.level);
    this.stage.view.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
  }

  /** 退出关卡：与菜单切换完全同一套转场（黑场 → 换岛 → 走位 → 亮起）。 */
  private exit(): void {
    this.manager.goTo("menu");
  }
}
