import type { Cell } from "./cell";
import { Direction, sameCell } from "./direction";
import type { Entity } from "./entity";
import {
  buildEntity,
  isClone,
  isKey,
  isKeyhole,
  isStaticEntity,
  isSwitch,
} from "./entity";
import { MergedEntities } from "./entity-view";
import type { EntityCollection } from "./entity-view";
import { GameRules, buildParaboxIndex } from "./rules";
import { openDoors as computeOpenDoors, litLamps } from "./signals";
import { hasRealCycle, runTurn } from "./turn";
import type { LevelData, WinCondition } from "./level";

/**
 * 由钥匙与钥匙孔的位置推导锁存钥匙
 * @description 配对钥匙与钥匙孔在地图和格子上重合时，钥匙视为锁存；状态不单独存储。
 * @param rules - 静态规则
 * @param dynamicEntities - 本帧的动态实体表
 * @param cutMaps - 本帧已被切掉的地图 id
 * @returns 已锁存的钥匙 id
 */
function computeLatchedKeys(
  rules: GameRules,
  dynamicEntities: ReadonlyMap<string, Entity>,
  cutMaps: ReadonlySet<string>,
): ReadonlySet<string> {
  const keyholes = new Map<string, Entity>();
  for (const entity of rules.staticEntities.values()) {
    if (!isKeyhole(entity) || cutMaps.has(entity.mapId)) continue;
    keyholes.set(entity.key, entity);
  }

  const latched = new Set<string>();
  for (const [id, entity] of dynamicEntities) {
    if (!isKey(entity) || cutMaps.has(entity.mapId)) continue;
    const keyhole = keyholes.get(id);
    if (!keyhole) continue;
    if (keyhole.mapId !== entity.mapId) continue;
    if (!sameCell(keyhole.position, entity.position)) continue;
    latched.add(id);
  }
  return latched;
}

/** 一次玩家输入推进后的帧序列与循环起点 */
export interface MovementResult {
  /** 每轮循环后的帧，不含起始帧 */
  states: GameState[];
  /**
   * 环在 `states` 里的起点；没有循环时为 `undefined`
   * @description 单帧自环（`loopFrom === states.length - 1`）表示装置把物体顶住，
   * 是否算无限循环由消费方判断
   */
  loopFrom: number | undefined;
  /**
   * 与 `states` 逐帧对应的冲突格
   * @description `conflicts[i]` 是产生 `states[i]` 的那一轮里，两个及以上占格
   * 实体的落点重合、且至少一方会移动的格子；同一帧内按首次触发的顺序去重。
   * 关门切开等不经过仲裁的帧为空数组。仲裁把输家退回原位，所以最终帧上通常
   * 只剩一个占格实体；进入容器等转移会改写落点，但触发了仲裁的格子仍会保留。
   */
  conflicts: Cell[][];
}

export class GameState {
  /** @internal 本关静态规则，所有帧共享 */
  readonly rules: GameRules;
  /** 本帧的动态实体表 */
  private readonly dynamicEntities: Map<string, Entity>;
  /** 有历史依赖的锁存态（目前是开关） */
  private readonly latchStates: Map<string, boolean>;
  /** 由钥匙位置推导出的锁存钥匙 id */
  private readonly latchedKeys: ReadonlySet<string>;
  /** 本帧已被切掉的地图 id */
  readonly cutMaps: ReadonlySet<string>;
  /** 前端看到的所有实体：静态 + 动态，只读 */
  readonly entities: EntityCollection;
  /** 本帧是否由真循环产生；用于 loop 条件与状态快照 */
  readonly looped: boolean;

  /**
   * @param rules - 静态规则
   * @param dynamicEntities - 本帧的动态实体表
   * @param latchStates - 有历史依赖的锁存态
   * @param cutMaps - 本帧已被切掉的地图 id
   * @param looped - 本帧是否由真循环产生
   */
  private constructor(
    rules: GameRules,
    dynamicEntities: Map<string, Entity>,
    latchStates: Map<string, boolean>,
    cutMaps: ReadonlySet<string>,
    looped: boolean,
  ) {
    this.rules = rules;
    this.dynamicEntities = dynamicEntities;
    this.latchStates = latchStates;
    this.cutMaps = cutMaps;
    this.looped = looped;
    this.latchedKeys = computeLatchedKeys(rules, dynamicEntities, cutMaps);
    this.entities = new MergedEntities(rules, dynamicEntities, cutMaps);
  }

  /**
   * 从关卡数据构建初始状态
   * @description 静态数据与位置固定的实体进入 `GameRules`，只构建一次；非单态实体进入本帧的动态表，开关的锁存态初始化为未激活，钥匙孔激活态由初始位置推导。
   * 克隆的 target 在这里从父箱解析并写入实体；初始没有地图被切掉。
   * @param level - 关卡数据
   * @returns 初始状态
   */
  static fromLevel(level: LevelData): GameState {
    const defaultMap = level.maps[0].id;
    const parabox = buildParaboxIndex(level);
    const staticEntities = new Map<string, Entity>();
    const dynamicEntities = new Map<string, Entity>();
    const dynamicTemplates = new Map<string, Entity>();
    const order: string[] = [];

    const activeSwitches = new Set<string>();
    for (const object of level.objects) {
      if (object.type === "portal") continue;
      const entity = buildEntity(object, defaultMap);
      if (!entity) continue;
      if (!isStaticEntity(entity)) {
        if (isClone(entity)) {
          const target = parabox.targets.get(entity.of);
          if (target === undefined) {
            throw new Error(`克隆 ${entity.id} 的父箱不存在：${entity.of}`);
          }
          dynamicTemplates.set(entity.id, { ...entity, target });
        } else {
          dynamicTemplates.set(entity.id, entity);
        }
      }
      if (object.cut) continue;
      order.push(entity.id);
      if (object.type === "switch" && object.active) {
        activeSwitches.add(entity.id);
      }
      if (isStaticEntity(entity)) staticEntities.set(entity.id, entity);
      else dynamicEntities.set(entity.id, dynamicTemplates.get(entity.id)!);
    }

    const latchStates = new Map<string, boolean>();
    for (const entity of staticEntities.values()) {
      if (isSwitch(entity)) {
        latchStates.set(entity.id, activeSwitches.has(entity.id));
      }
    }

    const rules = GameRules.fromLevel(
      level,
      staticEntities,
      order,
      parabox,
      dynamicTemplates,
    );
    return new GameState(rules, dynamicEntities, latchStates,
      new Set(level.cutMaps ?? []), level.looped ?? false);
  }

  /**
   * 从已有规则与实体表构造状态
   * @internal 仅供 core 内部与测试使用
   * @param rules - 静态规则
   * @param dynamicEntities - 本帧的动态实体表
   * @param latchStates - 有历史依赖的锁存态
   * @param cutMaps - 本帧已被切掉的地图 id
   * @returns 新状态
   */
  static fromParts(
    rules: GameRules,
    dynamicEntities: Map<string, Entity>,
    latchStates: Map<string, boolean> = new Map(),
    cutMaps: ReadonlySet<string> = new Set(),
    looped = false,
  ): GameState {
    return new GameState(rules, dynamicEntities, latchStates, cutMaps, looped);
  }

  /**
   * 是否满足全部通关条件
   * @param turn - 产生当前状态的回合结果；`loop` 条件需要它，缺省时视为没有循环
   */
  isSolved(turn?: MovementResult): boolean {
    return this.rules.conditions.every((condition) =>
      this.isConditionMet(condition, turn),
    );
  }

  /**
   * 单条通关条件是否在当前状态下达成
   * @param condition - 通关条件
   * @param turn - 产生当前状态的回合结果；`loop` 条件需要它
   * @returns 条件达成时为 `true`
   */
  isConditionMet(
    condition: WinCondition,
    turn?: MovementResult,
  ): boolean {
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
      case "enter-oracle": {
        const subject = this.entities.get(condition.player);
        const oracle = this.rules.oracleOf(condition.source, condition.kind);
        return (
          subject !== undefined &&
          oracle !== undefined &&
          subject.mapId === oracle
        );
      }
      case "lamps": {
        const lit = litLamps(this);
        for (const id of condition.on) {
          if (!this.entities.has(id) || !lit.has(id)) return false;
        }
        for (const id of condition.off) {
          if (!this.entities.has(id) || lit.has(id)) return false;
        }
        return true;
      }
      case "map-cut":
        return this.isMapCut(condition.map);
      case "entity-cut":
        return !this.entities.has(condition.player);
      case "self-contain": {
        const entity = this.entities.get(condition.player);
        return (
          entity !== undefined &&
          entity.type === "parabox" &&
          entity.mapId === entity.target
        );
      }
      case "loop":
        return turn !== undefined ? hasRealCycle(turn) : this.looped;
    }
    return false;
  }

  /**
   * 本帧的动态实体表；包含可移动实体与锁存后不可移动的钥匙
   * @internal
   */
  statefulEntities(): ReadonlyMap<string, Entity> {
    return this.dynamicEntities;
  }

  /**
   * 钥匙是否已锁存
   * @param id - 钥匙 id
   * @returns 配对钥匙孔与其重合时为 `true`
   */
  isKeyLatched(id: string): boolean {
    return this.latchedKeys.has(id);
  }

  /**
   * 钥匙孔是否处于激活态
   * @param id - 钥匙孔 id
   * @returns 配对钥匙与钥匙孔重合时为 `true`
   */
  keyholeActive(id: string): boolean {
    const keyhole = this.entities.get(id);
    if (!keyhole || !isKeyhole(keyhole)) return false;
    const key = this.entities.get(keyhole.key);
    return (
      key !== undefined &&
      isKey(key) &&
      key.mapId === keyhole.mapId &&
      sameCell(key.position, keyhole.position)
    );
  }

  /**
   * 开关是否处于激活态
   * @param id - 开关 id
   * @returns 当前是否激活；未记录的 id 视为未激活
   */
  switchActive(id: string): boolean {
    const entity = this.entities.get(id);
    if (!entity || !isSwitch(entity)) return false;
    return this.latchStates.get(id) ?? false;
  }

  /**
   * 本帧的开关锁存态表
   * @internal 供状态哈希使用
   */
  switchLatches(): ReadonlyMap<string, boolean> {
    return this.latchStates;
  }

  /**
   * 共享同一份规则与动态实体表，只换开关锁存态
   * @internal 仅供 core 内部应用开关切换使用
   */
  withLatches(latchStates: Map<string, boolean>): GameState {
    return new GameState(
      this.rules,
      this.dynamicEntities,
      latchStates,
      this.cutMaps,
      this.looped,
    );
  }

  /**
   * 共享同一份规则与实体表，只换被切掉的地图
   * @internal 仅供 core 内部的切割结算使用
   */
  withCutMaps(cutMaps: ReadonlySet<string>): GameState {
    return new GameState(
      this.rules,
      this.dynamicEntities,
      this.latchStates,
      cutMaps,
      this.looped,
    );
  }

  /**
   * 地图是否已被切掉
   * @param mapId - 地图 id
   * @returns 已被切掉时为 `true`
   */
  isMapCut(mapId: string): boolean {
    return this.cutMaps.has(mapId);
  }

  /**
   * 共享同一份规则与锁存态，只换动态实体表
   * @internal 仅供 core 内部的信号结算与回合推进使用
   */
  withEntities(dynamicEntities: Map<string, Entity>): GameState {
    return new GameState(
      this.rules,
      dynamicEntities,
      this.latchStates,
      this.cutMaps,
      this.looped,
    );
  }

  /**
   * 按当前本源推导「现在开着」的门
   * @returns 当前开着的门 id 集合
   */
  openDoors(): ReadonlySet<string> {
    return computeOpenDoors(this);
  }

  /**
   * 执行一次玩家输入，按动量处理循环反复推进直到稳定
   *
   * @param direction - 玩家输入方向
   * @returns `states`：每轮循环后的帧，不含起始帧，也不含「回到旧状态」的那一帧；
   * `loopFrom`：出现循环时，环在 `states` 里的起始下标（`states[loopFrom..]` 首尾相接），
   * 没有循环则为 `undefined`；单帧自环同样返回下标，由消费方判断是否为无限循环；
   * `conflicts`：与 `states` 等长、逐帧对应的冲突格。
   */
  applyMovement(direction: Direction): MovementResult {
    return runTurn(this, direction);
  }
}
