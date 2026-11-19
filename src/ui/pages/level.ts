import * as THREE from "three";
import { applyOrientation, sameCell } from "../../core/direction";
import { Direction } from "../../core/direction";
import type { Vec2 } from "../../core/direction";
import type { LevelData } from "../../core/level";
import { normalizeOrientation } from "../../core/level";
import { GameState } from "../../core/state";
import { boundsOfTiles, solidCellsOfTiles } from "../tiles";
import type { Rect } from "../../renderer/geometry";
import { makeTerrain } from "../../renderer/theme";
import type { CharacterSpec } from "../character";
import { Page, kbd } from "../page";
import type { SceneManager } from "../scene";
import type { Stage } from "../stage";
import { keyName, loadSettings, recordLevelCleared } from "../store";
import type { KeyAction } from "../store";

/**
 * 关卡场景：与菜单一样是一座岛（关卡 tiles 搭地形），切换走 SceneManager
 * 的同一套转场——黑场盖满后换岛，角色在黑场中走到出生点，亮起后镜头
 * 缓慢就位到整图适配。到达后角色由游戏规则驱动（舞台游走/交互停摆），
 * 每步移动同步回舞台角色，退出转场从实际位置出发。
 * 关卡的玩家数量不限（一个或更多），舞台角色编制随之增减。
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

export class LevelPage extends Page {
  readonly gameplay = true;
  readonly ephemeral = true;

  private state: GameState;
  private history: GameState[] = [];
  private readonly tiles: string[];
  private readonly hud: HTMLElement;

  constructor(
    private readonly level: LevelData,
    private readonly url: string,
    stage: Stage,
    manager: SceneManager,
  ) {
    super(stage, manager, `level:${url}`);
    this.tiles = level.maps[0].tiles;
    this.state = GameState.fromLevel(level);

    // HUD：关卡名 + 可点击按钮（标注快捷键）
    const hud = document.createElement("div");
    hud.className = "level-hud";
    const name = document.createElement("span");
    name.className = "level-name";
    name.textContent = decodeURIComponent(url.split("/").pop() ?? url).replace(
      /\.json$/,
      "",
    );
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
      button.append(
        document.createTextNode(label),
        kbd(keyName(keymap[action])),
      );
      button.addEventListener("click", run, { signal: this.abort.signal });
      buttons.appendChild(button);
    }
    hud.append(name, buttons);
    // 与转场一致：场景亮起后界面文字才淡入
    hud.style.transition = "opacity 0.3s";
    hud.style.opacity = "0";
    this.hud = hud;
    this.layer.append(hud);

    this.addHint([
      kbd(keyName(keymap.up)),
      kbd(keyName(keymap.left)),
      kbd(keyName(keymap.down)),
      kbd(keyName(keymap.right)),
      " 移动 · ",
      kbd(keyName(keymap.undo)),
      " 撤销 · ",
      kbd(keyName(keymap.reset)),
      " 重置 · ",
      kbd(keyName(keymap.back)),
      " 菜单",
    ]);

    // 通关后点击画面返回菜单（#overlay 本身不接收指针事件）
    window.addEventListener(
      "click",
      () => {
        if (this.manager.isActive(this) && this.state.isSolved()) this.exit();
      },
      { signal: this.abort.signal },
    );
  }

  /** 镜头追踪整张地图（始终完整居中可见）。 */
  cameraTarget() {
    return () => boundsOfTiles(this.tiles);
  }

  /** 关卡玩家编制：出生点即转场站位（单格范围），数量为关卡玩家数；朝向/镜像随关卡数据。 */
  characters(): CharacterSpec[] {
    const interior = this.bounds();
    return this.level.objects
      .filter((o) => o.type === "player")
      .map((o) => ({
        id: o.id,
        spawn: o.position,
        target: {
          minX: o.position.x,
          minY: o.position.y,
          maxX: o.position.x,
          maxY: o.position.y,
        },
        region: interior,
        orientation: normalizeOrientation(o.orientation),
      }));
  }

  bounds(): Rect {
    return boundsOfTiles(this.tiles);
  }

  solidCells(): Vec2[] {
    return solidCellsOfTiles(this.tiles, "W");
  }

  terrain(): THREE.Group {
    return makeTerrain(this.tiles, "W");
  }

  /** 黑场盖满后换入关卡岛：实体换为关卡实体，目标圆环按绑定角色分段。 */
  onSwapIn(stage: Stage): void {
    const boxIds = new Set(
      [...this.state.entities.values()]
        .filter((e) => e.type === "box")
        .map((e) => e.id),
    );
    stage.world.removeBoxesExcept(boxIds);
    for (const entity of this.state.entities.values()) {
      if (entity.type === "box")
        stage.world.ensureBox(entity.id, entity.position);
    }
    const flags = [...this.state.entities.values()].filter(
      (entity) => entity.type === "flag",
    );
    stage.world.setFlags(
      flags.map((flag) => ({
        position: flag.position,
        colors: this.level.conditions
          .filter((c) => c.type === "match" && c.flag === flag.id)
          .map((c) => stage.world.playerColor(c.player)),
      })),
    );
  }

  /** 亮起后：角色位置同步回舞台（走位终点即出生点），朝向/镜像就位。 */
  onArrive(): void {
    this.stage.syncCharPositions(this.playerPositions());
    this.stage.world.sync(this.state);
    this.hud.style.opacity = "1";
  }

  onDepart(): void {
    this.hud.style.opacity = "0";
    document.getElementById("overlay")!.classList.remove("show");
  }

  private playerPositions(): Map<string, Vec2> {
    return new Map(
      [...this.state.entities.values()]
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
    const is = (action: KeyAction): boolean =>
      key === keymap[action].toLowerCase();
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
    // 一次输入可能推进多帧（装置在稳定前会继续产出动量），取最后一帧作为新的稳定状态
    this.state = previous.applyMovement(direction).states.at(-1) ?? previous;
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    // 即使移动被挡住，主动操作也要有反馈：朝尝试方向挤一下
    for (const entity of previous.entities.values()) {
      if (entity.type !== "player") continue;
      const after = this.state.entities.get(entity.id)!;
      if (sameCell(after.position, entity.position)) {
        this.stage.world.nudge(
          entity.id,
          applyOrientation(entity.orientation, direction),
        );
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
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
  }

  private reset(): void {
    this.history.push(this.state);
    this.state = GameState.fromLevel(this.level);
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
  }

  /** 退出关卡：与菜单切换完全同一套转场（黑场 → 换岛 → 走位 → 亮起）。 */
  private exit(): void {
    this.manager.goTo("menu");
  }
}
