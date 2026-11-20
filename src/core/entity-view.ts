import type { Entity } from "./entity";
import type { GameRules } from "./rules";

/** `GameState.entities` 暴露给外部的只读实体集合 */
export interface EntityCollection {
  readonly size: number;
  get(id: string): Entity | undefined;
  has(id: string): boolean;
  keys(): IterableIterator<string>;
  values(): IterableIterator<Entity>;
  entries(): IterableIterator<[string, Entity]>;
  [Symbol.iterator](): IterableIterator<[string, Entity]>;
  forEach(
    callbackfn: (
      value: Entity,
      key: string,
      collection: EntityCollection,
    ) => void,
    thisArg?: unknown,
  ): void;
}

/**
 * `GameState.entities` 的只读合并视图
 * @description 按关卡对象顺序输出静态与动态实体；已从动态表切掉的实体与被切掉地图上的实体在遍历时自动跳过。
 * @internal 仅由 `GameState` 构造
 */
export class MergedEntities implements EntityCollection {
  /** 静态规则 */
  private readonly rules: GameRules;
  /** 本帧的动态实体表 */
  private readonly dynamic: ReadonlyMap<string, Entity>;
  /** 本帧已被切掉的地图 id */
  private readonly cutMaps: ReadonlySet<string>;

  /**
   * @param rules - 静态规则
   * @param dynamic - 本帧的动态实体表
   * @param cutMaps - 本帧已被切掉的地图 id
   */
  constructor(
    rules: GameRules,
    dynamic: ReadonlyMap<string, Entity>,
    cutMaps: ReadonlySet<string> = new Set(),
  ) {
    this.rules = rules;
    this.dynamic = dynamic;
    this.cutMaps = cutMaps;
  }

  /** 可见的静态与动态实体总数 */
  get size(): number {
    let size = 0;
    for (const _ of this.keys()) size++;
    return size;
  }

  /** 按 id 取实体，动态表优先；被切掉地图上的实体视为不存在 */
  get(id: string): Entity | undefined {
    const dynamic = this.dynamic.get(id);
    if (dynamic && !this.cutMaps.has(dynamic.mapId)) return dynamic;
    const staticEntity = this.rules.staticEntities.get(id);
    if (staticEntity && !this.cutMaps.has(staticEntity.mapId)) {
      return staticEntity;
    }
    return undefined;
  }

  /** 是否存在该 id 的实体；被切掉地图上的实体视为不存在 */
  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  /** 按关卡对象顺序遍历实体 id */
  *keys(): IterableIterator<string> {
    for (const id of this.rules.order) {
      if (this.has(id)) yield id;
    }
  }

  /** 按关卡对象顺序遍历实体 */
  *values(): IterableIterator<Entity> {
    for (const id of this.rules.order) {
      const entity = this.get(id);
      if (entity) yield entity;
    }
  }

  /** 按关卡对象顺序遍历键值对 */
  *entries(): IterableIterator<[string, Entity]> {
    for (const id of this.rules.order) {
      const entity = this.get(id);
      if (entity) yield [id, entity];
    }
  }

  /** 按关卡对象顺序遍历键值对 */
  [Symbol.iterator](): IterableIterator<[string, Entity]> {
    return this.entries();
  }

  /**
   * 按关卡对象顺序遍历实体
   * @param callbackfn - 对每个实体调用
   * @param thisArg - 回调的 `this`
   */
  forEach(
    callbackfn: (
      value: Entity,
      key: string,
      collection: EntityCollection,
    ) => void,
    thisArg?: unknown,
  ): void {
    for (const [id, entity] of this.entries()) {
      callbackfn.call(thisArg, entity, id, this);
    }
  }
}
