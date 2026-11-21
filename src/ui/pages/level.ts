import { applyOrientation, DIRECTION_BY_NAME, sameCell } from "../../core/direction";
import { Direction } from "../../core/direction";
import type { Vec2 } from "../../core/direction";
import type { LevelData } from "../../core/level";
import { GameState, normalizeOrientation } from "../../core/state";
import { isConveyor } from "../../core/entity";
import type { Entity } from "../../core/entity";
import type { ViewportRequest } from "../../renderer/viewport-layout";
import { activeSignalSources, litLamps, openDoors } from "../../core/signals";
import { boundsOfTiles, solidCellsOfTiles } from "../tiles";
import type { Rect } from "../../renderer/geometry";
import type { TerrainSpec } from "../../renderer/map-view";
import { KEY_COLORS, KEY_SHAPES, MAP_TINTS, makeTerrain, PLAYER_COLORS, PORTAL_COLORS } from "../../renderer/theme";
import type { KeyShape } from "../../renderer/theme";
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
 * 顶部 HUD：关卡名 + 通关条件图标；撤销/重置/选关走键位（见底部提示）。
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
  /** 焦点图：最近一次有角色跨图移动的目标图，初始为出生图（docs/multiview-parabox.md 5.2） */
  private focusMap: string;
  /** 槽分配：mapId → slotKey（「同一槽换图」沿用 slotKey 实现钻箱变焦，docs 7.3） */
  private slotOf = new Map<string, string>();
  /** 地图配色：按分配顺序从 MAP_TINTS 取色（低饱和，逐图可辨；parabox 观测窗与目标图同色） */
  private tints = new Map<string, number>();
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
    this.focusMap = level.maps[0].id;
    level.maps.forEach((map, index) => this.tints.set(map.id, MAP_TINTS[index % MAP_TINTS.length]));

    // HUD：关卡名 + 通关条件提示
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
    const keymap = loadSettings().keymap;
    hud.append(center);
    // 黑场掩护下淡入（onSwapIn 时置回 1），不等角色进场走完
    hud.style.transition = "opacity 0.3s";
    hud.style.opacity = "0";
    this.hud = hud;
    this.layer.append(hud);

    this.addHint(() => [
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

  /** 镜头追踪整张地图（始终完整居中可见）；零留白与平铺槽的精确取景一致，
   *  到达后切入录制/投影时画面无缝衔接。 */
  cameraTarget() {
    return () => boundsOfTiles(this.tiles);
  }

  /** 镜头留白：关卡内为零（与平铺槽取景一致，直渲 ↔ 录制/投影无缝切换）。 */
  cameraPadding(): number {
    return 0;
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

  terrains(): TerrainSpec[] {
    // 全部地图都建地形（沿 +x 排开的世界条带，见 WorldRenderer.setTerrains）；
    // 运行时生成的 Oracle map 首次进入平铺成员时由 updateTiling 补建
    return this.level.maps.map((map) => ({
      mapId: map.id,
      group: makeTerrain(map.tiles, "W", this.tints.get(map.id)),
      tint: this.tints.get(map.id),
    }));
  }

  /** 黑场盖满后换入关卡岛：实体换为关卡实体，传送带按出口定向，目标圆环按绑定角色分段。 */
  onSwapIn(stage: Stage): void {
    this.focusMap = this.level.maps[0].id;
    this.slotOf.clear();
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
    stage.world.setBoxes(
      entities
        .filter((e) => e.type === "box")
        .map((e) => ({ id: e.id, position: e.position, color: boxColors.get(e.id), mapId: e.mapId })),
    );
    stage.world.setConveyors(
      entities
        .filter(isConveyor)
        .map((e) => ({ position: e.position, entrance: e.entrance, exit: e.exit, mapId: e.mapId })),
    );
    const flags = entities.filter((entity) => entity.type === "flag");
    stage.world.setFlags(
      flags.map((flag) => ({
        id: flag.id,
        position: flag.position,
        mapId: flag.mapId,
        colors: this.level.conditions.flatMap((c) =>
          c.type === "match" && c.flag === flag.id
            ? [boxColors.get(c.player) ?? stage.charColor(c.player)]
            : [],
        ),
      })),
    );
    // 钥匙/钥匙孔：形状即配对标识，按钥匙声明顺序分配形状与配色（docs/vision.md）
    const keyStyles = this.keyStyles();
    stage.world.setKeys(
      entities
        .filter((e) => e.type === "key")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          shape: keyStyles.get(e.id)!.shape,
          color: keyStyles.get(e.id)!.color,
        })),
    );
    // parabox/克隆：边框 + 观测窗（观测窗贴目标地图的实时录制纹理，由渲染循环维护）
    stage.world.setParaboxes(
      entities
        .filter((e) => e.type === "parabox" || e.type === "clone")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          target: e.target,
          clone: e.type === "clone",
        })),
    );
    stage.world.setDevices({
      doors: entities
        .filter((e) => e.type === "door")
        .map((e) => ({
          id: e.id,
          position: e.position,
          rotation: e.orientation.rotation,
          mode: e.type === "door" ? e.signalMode : undefined,
          mapId: e.mapId,
        })),
      plates: entities
        .filter((e) => e.type === "plate")
        .map((e) => ({ id: e.id, position: e.position, mapId: e.mapId })),
      switches: entities
        .filter((e) => e.type === "switch")
        .map((e) => ({ id: e.id, position: e.position, mapId: e.mapId })),
      lamps: entities
        .filter((e) => e.type === "lamp")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mode: e.type === "lamp" ? e.signalMode : undefined,
          mapId: e.mapId,
        })),
      keyholes: entities
        .filter((e) => e.type === "keyhole")
        .map((e) => ({
          id: e.id,
          position: e.position,
          mapId: e.mapId,
          shape: keyStyles.get(e.key)!.shape,
          color: keyStyles.get(e.key)!.color,
        })),
    });
    stage.world.setPortals(this.portalSpec());
    // 信号绑定连线：每个门/灯的每个信号源到装置的一串地面虚点
    stage.world.setSignalLinks(
      entities
        .filter((e) => e.type === "door" || e.type === "lamp")
        .flatMap((e) =>
          e.signals.flatMap((source) => {
            const from = entities.find((s) => s.id === source);
            // 跨图的信号连线不画（虚点串只在同图内有意义）
            return from && from.mapId === e.mapId
              ? [{ from: from.position, to: e.position, source, mapId: e.mapId }]
              : [];
          }),
        ),
    );
    // 机关开合/激活与实体可见性在黑场掩护下立即就位
    this.applyDeviceState(this.state, true);
    // HUD 随揭示就位（黑场掩护下淡入，不等角色进场走完——否则揭示后长时间没有关卡名）
    this.renderConds(stage, boxColors);
    this.hud.style.opacity = "1";
  }

  /** 各钥匙的配对形状与配色：按关卡中钥匙的声明顺序从形状表/配色表取。 */
  private keyStyles(): Map<string, { shape: KeyShape; color: number }> {
    const styles = new Map<string, { shape: KeyShape; color: number }>();
    for (const object of this.level.objects) {
      if (object.type !== "key") continue;
      const index = styles.size;
      styles.set(object.id, {
        shape: KEY_SHAPES[index % KEY_SHAPES.length],
        color: KEY_COLORS[index % KEY_COLORS.length],
      });
    }
    return styles;
  }

  /** 传送门视觉数据：一对一种颜色，两端各画一条面标记。 */
  private portalSpec() {
    const ends: { id: string; position: Vec2; direction: Direction; color: number; mapId?: string }[] = [];
    this.level.portalPairs.forEach((pair, index) => {
      const color = PORTAL_COLORS[index % PORTAL_COLORS.length];
      for (const end of [pair.a, pair.b]) {
        ends.push({
          id: pair.id,
          position: end.position,
          direction: DIRECTION_BY_NAME[end.direction],
          color,
          mapId: end.mapId,
        });
      }
    });
    return { ends };
  }

  /** 机关的开合/激活状态 + 实体可见性（被切/被吃掉的隐藏，状态恢复时重新可见）。 */
  private applyDeviceState(state: GameState, snap = false): void {
    const sources = activeSignalSources(state);
    const statics = [...state.rules.staticEntities.values()];
    this.stage.world.updateDevices(
      {
        doorsOpen: openDoors(state),
        platesActive: new Set(statics.filter((e) => e.type === "plate" && sources.has(e.id)).map((e) => e.id)),
        switchesActive: new Set(statics.filter((e) => e.type === "switch" && state.switchActive(e.id)).map((e) => e.id)),
        lampsLit: litLamps(state),
        keyholesActive: new Set(
          statics.filter((e) => e.type === "keyhole" && state.keyholeActive(e.id)).map((e) => e.id),
        ),
        sourcesActive: sources,
      },
      snap,
    );
    for (const object of this.level.objects) {
      if (
        object.type !== "player" &&
        object.type !== "box" &&
        object.type !== "key" &&
        object.type !== "parabox" &&
        object.type !== "clone"
      )
        continue;
      const entity = state.entities.get(object.id);
      // 被切/被吃掉的隐藏；无槽地图的实体照常渲染进本图录制纹理（观测窗里可见）
      this.stage.world.setEntityVisible(
        object.id,
        entity !== undefined && !state.isKeyLatched(object.id),
      );
    }
  }

  /** 对比相邻两帧状态，消失的实体播放切割裂解（连锁切割按顺序错拍）。 */
  private playCuts(before: GameState, after: GameState): void {
    let order = 0;
    for (const id of before.entities.keys()) {
      if (!after.entities.has(id)) this.stage.world.playCut(id, order++ * 0.06);
    }
  }

  /** 传送（传送门/容器进出）：两帧间位置跳变超过一格或跨图的实体播钻入/钻出动画。
   *  普通移动/传送带每帧至多走一格，跳变只会来自传送。
   *  跨图转移（parabox 进出）锚定到箱格：进入时缩进箱格，离开时从箱格长出（docs 7.3）。 */
  private playTransfers(before: GameState, after: GameState): void {
    for (const entity of after.entities.values()) {
      const prev = before.entities.get(entity.id);
      if (!prev) continue;
      if (prev.mapId !== entity.mapId) {
        const box = this.transferBox(prev.mapId, entity.mapId);
        const entry = box !== undefined && box.mapId === prev.mapId;
        this.stage.world.playTransfer(
          entity.id,
          { position: entry ? box.position : prev.position, mapId: prev.mapId },
          {
            position: entry || !box ? entity.position : box.position,
            mapId: entity.mapId,
          },
        );
        continue;
      }
      const jump = Math.max(
        Math.abs(entity.position.x - prev.position.x),
        Math.abs(entity.position.y - prev.position.y),
      );
      if (jump >= 2) {
        this.stage.world.playTransfer(
          entity.id,
          { position: prev.position, mapId: prev.mapId },
          { position: entity.position, mapId: entity.mapId },
        );
      }
    }
  }

  /** 跨图转移涉及的容器箱：两图之一中的 parabox/克隆，其 target 指向另一图
   *  （自指箱的目标即本图，跨图对端是运行时 Oracle map）。 */
  private transferBox(fromMap: string, toMap: string): Entity | undefined {
    const links = (box: Entity & { target: string }, a: string, b: string) =>
      box.mapId === a && (box.target === b || (box.target === a && b.startsWith(`oracle:${a}:`)));
    for (const entity of this.state.entities.values()) {
      if (entity.type !== "parabox" && entity.type !== "clone") continue;
      if (links(entity, fromMap, toMap) || links(entity, toMap, fromMap)) return entity;
    }
    return undefined;
  }

  /** 地图尺寸（格数；含运行时生成的 Oracle map）。 */
  private mapCells(mapId: string): { w: number; h: number } {
    const tiles = this.state.rules.maps.get(mapId)?.tiles ?? [""];
    return { w: tiles[0]?.length ?? 1, h: tiles.length };
  }

  /** 地图配色（运行时生成的 Oracle map 首次出现时按序分配）。 */
  private tintOf(mapId: string): number {
    let tint = this.tints.get(mapId);
    if (tint === undefined) {
      tint = MAP_TINTS[this.tints.size % MAP_TINTS.length];
      this.tints.set(mapId, tint);
    }
    return tint;
  }

  /**
   * 多视角平铺驱动（docs/multiview-parabox.md 第五、七章）：
   * 成员 = 有角色的图 ∪ {焦点图}；焦点 = 最后有角色跨图移动的目标图
   * （焦点图被腾空且另有有角色的图时才让位）。槽按 slotKey 调和：
   * 来源图腾空的跨图移动沿用其 slotKey（同一槽换图 = 钻箱变焦），
   * 否则开新槽（从最近的屏幕边缘滑入）。
   */
  private updateTiling(state: GameState, previous?: GameState): void {
    const withPlayers = new Set<string>();
    for (const entity of state.entities.values()) {
      if (entity.type === "player") withPlayers.add(entity.mapId);
    }
    let crossed = false;
    if (previous) {
      for (const entity of state.entities.values()) {
        if (entity.type !== "player") continue;
        const before = previous.entities.get(entity.id);
        if (before && before.mapId !== entity.mapId) {
          this.focusMap = entity.mapId;
          crossed = true;
        }
      }
    }
    if (!crossed && !withPlayers.has(this.focusMap) && withPlayers.size > 0) {
      this.focusMap = [...withPlayers][0];
    }
    const membership = new Set([...withPlayers, this.focusMap]);

    // 运行时 Oracle map 首次进入成员：补建地形（排到世界条带末尾）
    for (const mapId of membership) {
      if (this.stage.world.mapView(mapId)) continue;
      const map = state.rules.maps.get(mapId);
      if (map) this.stage.world.addTerrain(mapId, makeTerrain(map.tiles, "W", this.tintOf(mapId)), this.tintOf(mapId));
    }

    // 槽分配：存续图沿用 slotKey；新图优先承接来源图（已腾空离席）的槽
    const requests: ViewportRequest[] = [];
    const taken = new Set<string>();
    for (const mapId of membership) {
      let slotKey = this.slotOf.get(mapId);
      if (!slotKey || taken.has(slotKey)) {
        slotKey = undefined;
        if (previous) {
          for (const entity of state.entities.values()) {
            if (entity.type !== "player" || entity.mapId !== mapId) continue;
            const before = previous.entities.get(entity.id);
            if (!before || before.mapId === entity.mapId) continue;
            const sourceSlot = this.slotOf.get(before.mapId);
            if (sourceSlot && !membership.has(before.mapId) && !taken.has(sourceSlot)) {
              slotKey = sourceSlot;
              break;
            }
          }
        }
        slotKey ??= `slot:${mapId}`;
        this.slotOf.set(mapId, slotKey);
      }
      taken.add(slotKey);
      requests.push({
        slotKey,
        mapId,
        cells: this.mapCells(mapId),
        focus: mapId === this.focusMap,
      });
    }
    // 离席图的槽若未被承接，回收登记（槽本身由布局器向屏幕边缘滑出回收）
    for (const [mapId, key] of [...this.slotOf]) {
      if (!membership.has(mapId) && !taken.has(key)) this.slotOf.delete(mapId);
    }
    // 焦点槽排最前：切分树布局上优先落在左/上
    requests.sort((a, b) => Number(b.focus ?? false) - Number(a.focus ?? false));
    this.stage.world.setViewportRequests(requests);
  }

  /** 通关条件图标：绑定实体的小图形（角色=带眼睛的圆角方块、箱子=方块）→ 同色目标圆环。 */
  private renderConds(stage: Stage, boxColors: Map<string, number>): void {
    if (!this.condsEl) return;
    this.condsEl.replaceChildren();
    this.condEls = [];
    const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
    for (const condition of this.level.conditions) {
      // 新条件类型的 HUD 展示尚未实现，先只渲染 match
      if (condition.type !== "match") continue;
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

  /** 亮起后：角色位置同步回舞台（走位终点即出生点），朝向/镜像就位，多视角平铺开张。 */
  onArrive(): void {
    this.stage.syncCharPositions(this.playerPositions());
    this.stage.world.sync(this.state);
    this.updateTiling(this.state);
    // 平铺成员就位后刷新机关与实体可见性（录制/投影自此接管呈现）
    this.applyDeviceState(this.state, true);
  }

  onDepart(): void {
    this.hud.style.opacity = "0";
    // 转场回到单镜头追踪（多槽合并/拆分编排随实施路线推进，docs/multiview-parabox.md 6.6）
    this.stage.world.setViewportRequests(null);
    document.getElementById("overlay")!.classList.remove("show");
    // 被切角色的网格只是隐藏（舞台角色常驻），离开时恢复可见，不影响后续场景
    for (const object of this.level.objects) {
      if (object.type === "player") this.stage.world.setEntityVisible(object.id, true);
    }
  }

  private playerPositions(): Map<string, Vec2> {
    // 世界坐标：角色可能在任意地图里（转场走位从实际画面位置出发）
    return new Map(
      [...this.state.entities.values()]
        .filter((e) => e.type === "player")
        .map((e) => [e.id, this.stage.world.mapToWorld(e.position, e.mapId)]),
    );
  }

  onKey(event: KeyboardEvent): void {
    if (!this.manager.isActive(this)) return;
    // 通关后按任意键继续：同章连跳下一关（跨章或没有下一关则返回选关）
    if (this.state.isSolved()) {
      this.proceedAfterClear();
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
        const before = index === 0 ? previous : states[index - 1];
        this.state = state;
        // 先更新平铺成员（必要时补建 Oracle 地形），传送动画与同步都需要视框就位
        this.updateTiling(state, before);
        this.playCuts(before, state);
        this.playTransfers(before, state);
        this.stage.world.sync(state);
        this.stage.syncCharPositions(this.playerPositions());
        this.applyDeviceState(state);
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
    const current = this.state;
    this.state = previous;
    this.clearedNext = null;
    document.getElementById("overlay")!.classList.remove("show");
    this.updateTiling(this.state, current);
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    this.applyDeviceState(this.state);
    this.updateConds();
  }

  private reset(): void {
    if (this.playing) return;
    this.history.push(this.state);
    const current = this.state;
    this.state = GameState.fromLevel(this.level);
    this.steps = 0;
    this.undos = 0;
    this.clearedNext = null;
    document.getElementById("overlay")!.classList.remove("show");
    this.updateTiling(this.state, current);
    this.stage.world.sync(this.state);
    this.stage.syncCharPositions(this.playerPositions());
    this.applyDeviceState(this.state);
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
