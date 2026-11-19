import { Direction, sameCell } from "./direction";
import type { Cell } from "./cell";
import type { Entity } from "./entity";
import { buildEntity, isConveyor, isStaticEntity, isSwitch } from "./entity";
import { MergedEntities } from "./entity-view";
import type { EntityCollection } from "./entity-view";
import { GameRules } from "./rules";
import { openDoors as computeOpenDoors } from "./signals";
import { runTurn } from "./turn";
import type { LevelData, MapData, PortalUnitData, WinCondition } from "./level";

export { entityCell } from "./cell";
export type { Cell } from "./cell";
export { normalizeOrientation } from "./level";

export class GameState {
  /** 本关的静态规则，所有帧共享 */
  readonly rules: GameRules;
  /** 本帧的动态实体表 */
  private readonly dynamicEntities: Map<string, Entity>;
  /** 锁存型信号源的激活态 */
  private readonly latchStates: Map<string, boolean>;
  /** 前端看到的所有实体：静态 + 动态，只读 */
  readonly entities: EntityCollection;

  /**
   * @param rules - 静态规则
   * @param dynamicEntities - 本帧的动态实体表
   * @param latchStates - 锁存型信号源的激活态
   */
  constructor(
    rules: GameRules,
    dynamicEntities: Map<string, Entity>,
    latchStates: Map<string, boolean> = new Map(),
  ) {
    this.rules = rules;
    this.dynamicEntities = dynamicEntities;
    this.latchStates = latchStates;
    this.entities = new MergedEntities(rules, dynamicEntities);
  }

  /** 地图 id → 地图 */
  get maps(): ReadonlyMap<string, MapData> {
    return this.rules.maps;
  }

  /** 通关条件 */
  get conditions(): readonly WinCondition[] {
    return this.rules.conditions;
  }

  /** 传送门单元 id → 单元 */
  get units(): ReadonlyMap<string, PortalUnitData> {
    return this.rules.units;
  }

  /**
   * 从关卡数据构建初始状态
   * @description 静态数据与位置固定的实体进入 `GameRules`，只构建一次；非单态实体进入本帧的动态表，开关的锁存态初始化为未激活。
   */
  static fromLevel(level: LevelData): GameState {
    const defaultMap = level.maps[0].id;
    const staticEntities = new Map<string, Entity>();
    const dynamicEntities = new Map<string, Entity>();
    const order: string[] = [];

    for (const object of level.objects) {
      const entity = buildEntity(object, defaultMap);
      if (!entity) continue;
      order.push(entity.id);
      if (isStaticEntity(entity)) staticEntities.set(entity.id, entity);
      else dynamicEntities.set(entity.id, entity);
    }

    const latchStates = new Map<string, boolean>();
    for (const entity of staticEntities.values()) {
      if (isSwitch(entity)) latchStates.set(entity.id, false);
    }

    const rules = GameRules.fromLevel(level, staticEntities, order);
    return new GameState(rules, dynamicEntities, latchStates);
  }

  /**
   * 返回落在 `cell` 上的所有实体
   * @param cell - 目标格
   * @returns 该格上的静态与动态实体
   */
  getEntityAt(cell: Cell): Entity[] {
    return [...this.entities.values()].filter(
      (entity) =>
        entity.mapId === cell.mapId && sameCell(entity.position, cell.position),
    );
  }

  conveyorAt(cell: Cell) {
    return this.getEntityAt(cell).find(isConveyor);
  }

  /**
   * 走进 `cell`（朝 `direction`）时会命中的传送门单元
   * @param cell - 目标格
   * @param direction - 进入方向
   * @returns 命中的单元，没有则为 `undefined`
   */
  unitEntering(cell: Cell, direction: Direction): PortalUnitData | undefined {
    return this.rules.unitEntering(cell, direction);
  }

  isSolved(): boolean {
    return this.conditions.every((condition): boolean => {
      switch (condition.type) {
        case "match": {
          const subject = this.entities.get(condition.player);
          const flag = this.entities.get(condition.flag);
          return (
            subject !== undefined &&
            flag !== undefined &&
            subject.mapId === flag.mapId &&
            sameCell(subject.position, flag.position)
          );
        }
      }
    });
  }

  /**
   * 本帧的可移动实体表；静态实体在 `rules` 里
   * @internal
   */
  movableEntities(): ReadonlyMap<string, Entity> {
    return this.dynamicEntities;
  }

  /**
   * 读取锁存型信号源的激活态
   * @param id - 开关或后续锁存源的 id
   * @returns 当前是否激活；未记录的 id 视为未激活
   */
  latch(id: string): boolean {
    return this.latchStates.get(id) ?? false;
  }

  /**
   * 本帧的锁存态表
   * @internal 供状态哈希使用
   */
  latches(): ReadonlyMap<string, boolean> {
    return this.latchStates;
  }

  /**
   * 共享同一份规则与动态实体表，只换锁存态
   * @internal 仅供 core 内部应用开关切换使用
   */
  withLatches(latchStates: Map<string, boolean>): GameState {
    return new GameState(this.rules, this.dynamicEntities, latchStates);
  }

  /**
   * 共享同一份规则与锁存态，只换动态实体表
   * @internal 仅供 core 内部的信号结算与回合推进使用
   */
  withEntities(dynamicEntities: Map<string, Entity>): GameState {
    return new GameState(this.rules, dynamicEntities, this.latchStates);
  }

  /** 按当前本源推导「现在开着」的门（关联状态，不存储） */
  openDoors(): ReadonlySet<string> {
    return computeOpenDoors(this);
  }

  /**
   * 执行一次玩家输入，按动量处理循环反复推进直到稳定
   *
   * @param direction - 玩家输入方向
   * @returns `states`：每轮循环后的帧，不含起始帧，也不含「回到旧状态」的那一帧；
   * `loopFrom`：出现循环时，环在 `states` 里的起始下标（`states[loopFrom..]` 首尾相接），
   * 没有循环则为 `undefined`。
   */
  applyMovement(direction: Direction): {
    states: GameState[];
    loopFrom: number | undefined;
  } {
    return runTurn(this, direction);
  }
}
