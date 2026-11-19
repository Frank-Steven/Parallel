import * as THREE from "three";
import { applyOrientation, sameCell } from "../../core/direction";
import { Direction } from "../../core/direction";
import type { Vec2 } from "../../core/direction";
import type { LevelData } from "../../core/level";
import { GameState, normalizeOrientation } from "../../core/state";
import { isConveyor } from "../../core/entity";
import { boundsOfTiles, solidCellsOfTiles } from "../tiles";
import type { Rect } from "../../renderer/geometry";
import { makeTerrain, PLAYER_COLORS } from "../../renderer/theme";
import type { CharacterSpec } from "../character";
import { Page, kbd } from "../page";
import type { SceneManager } from "../scene";
import type { Stage } from "../stage";
import { keyName, loadSettings, recordLevelCleared, activeSlot } from "../store";
import { nextLevel, sameChapter } from "../levels";
import type { KeyAction } from "../store";

/**
 * 关卡场景：与菜单一样是一座岛（关卡 tiles 搭地形），切换走 SceneManager
 * 的同一套转场——黑场盖满后换岛，角色在黑场中走到出生点，亮起后镜头
 * 缓慢就位到整图适配。到达后角色由游戏规则驱动（舞台游走/交互停摆），
 * 每步移动同步回舞台角色，退出转场从实际位置出发。
 * 关卡的玩家数量不限（一个或更多），舞台角色编制随之增减。
 * 顶部 HUD：关卡名 + 可直接点击的撤销/重置/选关按钮（标注快捷键）。
 * 有机械（传送带等）时，一次输入会经过动量循环的多个中间状态：逐帧播放
 * 呈现，播放期间不介入操作；状态进入无限循环时给出提示。
 */

const ARROW_TO_DIRECTION: Record<string, Direction> = {
  arrowup: Direction.North,
  arrowdown: Direction.South,
  arrowleft: Direction.West,
  arrowright: Direction.East,
};

/** 中间状态的播放间隔（毫秒）：动量循环的每一帧都是一个合法的中间状态，逐帧呈现 */
const FRAME_MS = 140;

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
  /** 中间状态播放中（逐帧呈现动量循环）；播放期间不介入操作 */
  private playing = false;
  /** 本次尝试的统计：成功移动的步数与撤销次数（重置清零），通关时展示 */
  private steps = 0;
  private undos = 0;
  /** 通关结算后点击画面的去向：清单中的下一关（连跳），null = 返回选关 */
  private clearedNext: string | null = null;
  private readonly tiles: string[];
  private readonly hud: HTMLElement;
  /** 通关条件图标容器（onSwapIn 时按当前配色重建） */
  private condsEl: HTMLElement | null = null;
  /** 每组条件图标的根元素（与 level.conditions 同序，亮起/暗淡切换用） */
  private condEls: HTMLElement[] = [];

  constructor(
    private readonly level: LevelData,
    private readonly url: string,
    stage: Stage,
    manager: SceneManager,
  ) {
    super(stage, manager, `level:${url}`);
    this.tiles = level.maps[0].tiles;
    this.state = GameState.fromLevel(level);

    // HUD：关卡名 + 通关条件提示 + 可点击按钮（标注快捷键）
    const hud = document.createElement("div");
    hud.className = "level-hud";
    const center = document.createElement("div");
    center.className = "level-center";
    const name = document.createElement("span");
    name.className = "level-name";
    name.textContent = decodeURIComponent(url.split("/").pop() ?? url).replace(/\.json$/, "");
    center.appendChild(name);
    if (level.conditions.length > 0) {
      const conds = document.createElement("span");
      conds.className = "level-conds";
      center.appendChild(conds);
      this.condsEl = conds;
    }
    const buttons = document.createElement("div");
    buttons.className = "level-buttons";
    const keymap = loadSettings().keymap;
    const actions: { label: string; action: KeyAction; run: () => void }[] = [
      { label: "撤销", action: "undo", run: () => this.undo() },
      { label: "重置", action: "reset", run: () => this.reset() },
      { label: "选关", action: "back", run: () => this.exit() },
    ];
    for (const { label, action, run } of actions) {
      const button = document.createElement("button");
      button.className = "level-button";
      button.append(document.createTextNode(label), kbd(keyName(keymap[action])));
      button.addEventListener("click", run, { signal: this.abort.signal });
      buttons.appendChild(button);
    }
    hud.append(center, buttons);
    // 黑场掩护下淡入（onSwapIn 时置回 1），不等角色进场走完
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
      " 选关",
    ]);

    // 通关后点击画面：同章连跳下一关，跨章或没有下一关则返回选关
    // （#overlay 本身不接收指针事件）
    window.addEventListener(
      "click",
      () => {
        if (this.manager.isActive(this) && this.state.isSolved()) this.proceedAfterClear();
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
        target: { minX: o.position.x, minY: o.position.y, maxX: o.position.x, maxY: o.position.y },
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

  /** 黑场盖满后换入关卡岛：实体换为关卡实体，传送带按出口定向，目标圆环按绑定角色分段。 */
  onSwapIn(stage: Stage): void {
    const entities = [...this.state.entities.values()];
    // 箱子配色：紧接角色之后从配色表取，箱子与其目标圆环同色以区分归属
    const playerCount = entities.filter((e) => e.type === "player").length;
    const boxColors = new Map<string, number>();
    for (const entity of entities) {
      if (entity.type !== "box") continue;
      boxColors.set(
        entity.id,
        PLAYER_COLORS[(playerCount + boxColors.size) % PLAYER_COLORS.length],
      );
    }
    stage.world.removeBoxesExcept(new Set(boxColors.keys()));
    for (const entity of entities) {
      if (entity.type !== "box") continue;
      stage.world.ensureBox(entity.id, entity.position, boxColors.get(entity.id));
      // 同 id 箱子可能从上关保留在旧位置（连跳）：黑场掩护下立即就位，
      // 避免揭示后可见地滑向新位置（箱子应随地图一起出现，相对地图位置不变）
      stage.world.teleportEntity(entity.id, entity.position);
    }
    stage.world.setConveyors(
      entities
        .filter(isConveyor)
        .map((e) => ({ position: e.position, entrance: e.entrance, exit: e.exit })),
    );
    const flags = entities.filter((entity) => entity.type === "flag");
    stage.world.setFlags(
      flags.map((flag) => ({
        position: flag.position,
        colors: this.level.conditions
          .filter((c) => c.type === "match" && c.flag === flag.id)
          .map((c) => boxColors.get(c.player) ?? stage.charColor(c.player)),
      })),
    );
    // HUD 随揭示就位（黑场掩护下淡入，不等角色进场走完——否则揭示后长时间没有关卡名）
    this.renderConds(stage, boxColors);
    this.hud.style.opacity = "1";
  }

  /** 通关条件图标：绑定实体的小图形（角色=带眼睛的圆角方块、箱子=方块）→ 同色目标圆环。 */
  private renderConds(stage: Stage, boxColors: Map<string, number>): void {
    if (!this.condsEl) return;
    this.condsEl.replaceChildren();
    this.condEls = [];
    const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
    for (const condition of this.level.conditions) {
      const color = boxColors.get(condition.player) ?? stage.charColor(condition.player);
      const group = document.createElement("span");
      group.className = "cond";
      group.style.setProperty("--cond-color", hex(color));
      const entity = document.createElement("span");
      entity.className =
        this.state.entities.get(condition.player)?.type === "player"
          ? "cond-icon player"
          : "cond-icon box";
      entity.style.background = hex(color);
      const arrow = document.createElement("span");
      arrow.className = "cond-arrow";
      arrow.textContent = "→";
      const flag = document.createElement("span");
      flag.className = "cond-flag";
      flag.style.borderColor = hex(color);
      group.append(entity, arrow, flag);
      this.condsEl.append(group);
      this.condEls.push(group);
    }
    this.updateConds();
  }

  /** 按当前状态刷新每组条件的亮起（达成）/暗淡（未达成）。 */
  private updateConds(): void {
    this.level.conditions.forEach((condition, index) => {
      this.condEls[index]?.classList.toggle("met", this.state.isConditionMet(condition));
    });
  }

  /** 亮起后：角色位置同步回舞台（走位终点即出生点），朝向/镜像就位。 */
  onArrive(): void {
    this.stage.syncCharPositions(this.playerPositions());
    this.stage.world.sync(this.state);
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
    // 通关后按任意键继续：同章连跳下一关（跨章或没有下一关则返回选关）
    if (this.state.isSolved()) {
      this.proceedAfterClear();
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
    // 中间状态播放中：不能介入操作（动量循环的每帧都是合法中间状态，必须呈现完）
    if (this.playing) return;
    const previous = this.state;
    const { states, loopFrom } = previous.applyMovement(direction);
    if (states.length === 0) {
      // 一步都没动（含被装置顶住的原地循环）：主动操作也要有挤压反馈
      this.nudgeUnmoved(previous, direction);
      return;
    }
    this.history.push(previous);
    this.steps++;
    this.playStates(states, previous, direction, loopFrom !== undefined);
  }

  /** 逐帧播放中间状态，最后一帧落定后做反馈与通关判定。 */
  private playStates(
    states: GameState[],
    previous: GameState,
    direction: Direction,
    looped: boolean,
  ): void {
    this.playing = true;
    states.forEach((state, index) => {
      this.later(() => {
        this.state = state;
        this.stage.world.sync(state);
        this.stage.syncCharPositions(this.playerPositions());
        this.updateConds();
        if (index === states.length - 1) {
          this.playing = false;
          this.finishMove(previous, direction, looped);
        }
      }, FRAME_MS * (index + 1));
    });
  }

  private finishMove(previous: GameState, direction: Direction, looped: boolean): void {
    // 即使移动被挡住，主动操作也要有反馈：朝尝试方向挤一下
    this.nudgeUnmoved(previous, direction);
    // 状态进入无限循环（loopFrom 给出环的起点；「构造无限循环」类通关条件将消费它）
    if (looped) this.manager.toast("进入无限循环");
    if (this.state.isSolved()) {
      // 通关：写入进度并解锁清单中的下一关，结算展示本次尝试的统计。
      // 连跳只限「首次通关（解锁新关）且下一关同章」：重复通关已通关的关、
      // 跨章（或已是最后一关）都返回选关页
      const firstClear = !(activeSlot()?.slot.cleared.includes(this.url) ?? false);
      const next = nextLevel(this.url);
      recordLevelCleared(this.url, next);
      this.clearedNext = firstClear && next && sameChapter(this.url, next) ? next : null;
      const stats = document.getElementById("overlay-stats");
      if (stats) stats.textContent = `${this.steps} 步 · ${this.undos} 次撤销`;
      const hint = document.getElementById("overlay-hint");
      if (hint) {
        hint.textContent = this.clearedNext ? "点击或按任意键进入下一关" : "点击或按任意键返回选关";
      }
      document.getElementById("overlay")!.classList.add("show");
    }
  }

  /** 被挡住的玩家朝尝试方向挤一下（对比输入前后的位置）。 */
  private nudgeUnmoved(previous: GameState, direction: Direction): void {
    for (const entity of previous.entities.values()) {
      if (entity.type !== "player") continue;
      const after = this.state.entities.get(entity.id)!;
      if (sameCell(after.position, entity.position)) {
        this.stage.world.nudge(entity.id, applyOrientation(entity.orientation, direction));
      }
    }
  }

  private undo(): void {
    if (this.playing) return;
    const previous = this.history.pop();
    if (!previous) return;
    this.undos++;
    this.state = previous;
    this.clearedNext = null;
    document.getElementById("overlay")!.classList.remove("show");
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    this.updateConds();
  }

  private reset(): void {
    if (this.playing) return;
    this.history.push(this.state);
    this.state = GameState.fromLevel(this.level);
    this.steps = 0;
    this.undos = 0;
    this.clearedNext = null;
    document.getElementById("overlay")!.classList.remove("show");
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    this.updateConds();
  }

  /** 通关结算后的去向：同章还有下一关则连跳进入（不回选关页），否则返回选关。 */
  private proceedAfterClear(): void {
    if (this.clearedNext) void this.manager.startLevel(this.clearedNext);
    else this.exit();
  }

  /** 退出关卡回选关：与菜单切换完全同一套转场（黑场 → 换岛 → 走位 → 亮起）。 */
  private exit(): void {
    this.manager.goTo("levels");
  }
}
