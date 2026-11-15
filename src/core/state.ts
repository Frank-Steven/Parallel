import { Direction, applyOrientation, cellKey, sameCell, step } from "./direction";
import type { Orientation, Vec2 } from "./direction";
import type { LevelData, WinCondition } from "./level";

export type EntityType = "player" | "box";

export interface Entity {
  id: string;
  type: EntityType;
  position: Vec2;
  map: string;
  /** 朝向/镜像，仅玩家输入按它变换；对箱子的接触传递无影响 */
  orientation: Orientation;
}

export interface Flag {
  id: string;
  position: Vec2;
  map: string;
}

/**
 * 游戏状态。不可变：step() 返回新状态。
 * 动量处理循环的四个阶段与 docs/profile.md「动量的应用」一一对应。
 * M0 范围：角色、箱子、墙、目标点；传送带/电梯/信号等在后续里程碑加入。
 */
export class GameState {
  private constructor(
    readonly walls: ReadonlyMap<string, ReadonlySet<string>>,
    readonly entities: readonly Entity[],
    readonly flags: readonly Flag[],
    readonly conditions: readonly WinCondition[],
  ) {}

  static fromLevel(level: LevelData): GameState {
    const defaultMap = level.maps[0].id;
    const walls = new Map<string, Set<string>>();
    for (const map of level.maps) {
      const cells = new Set<string>();
      map.tiles.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
          if (row[x] === "W") cells.add(cellKey({ x, y }));
        }
      });
      walls.set(map.id, cells);
    }
    const entities: Entity[] = [];
    const flags: Flag[] = [];
    for (const object of level.objects) {
      const map = object.map ?? defaultMap;
      if (object.type === "player" || object.type === "box") {
        const raw = object.orientation;
        const rotation = (((raw?.rotation ?? 0) % 4) + 4) % 4;
        entities.push({
          id: object.id,
          type: object.type,
          position: object.position,
          map,
          orientation: { rotation: rotation as Orientation["rotation"], mirrored: raw?.mirrored ?? false },
        });
      } else if (object.type === "flag") {
        flags.push({ id: object.id, position: object.position, map });
      }
    }
    return new GameState(walls, entities, flags, level.conditions);
  }

  entity(id: string): Entity | undefined {
    return this.entities.find((entity) => entity.id === id);
  }

  entityAt(map: string, position: Vec2): Entity | undefined {
    return this.entities.find(
      (entity) => entity.map === map && sameCell(entity.position, position),
    );
  }

  isWall(map: string, position: Vec2): boolean {
    const cells = this.walls.get(map);
    return !cells || cells.has(cellKey(position));
  }

  /** 应用一次玩家输入，返回稳定后的新状态。 */
  step(direction: Direction): GameState {
    // 阶段 1+2：预处理与仲裁。M0 中动量只来自玩家指令，
    // 输入方向按每个角色各自的朝向/镜像变换后作为主动动量，
    // 并沿接触链传递给箱子。
    const momentum = new Map<string, Direction>();
    for (const entity of this.entities) {
      if (entity.type === "player") {
        momentum.set(entity.id, applyOrientation(entity.orientation, direction));
      }
    }
    // 接触传递：有动量的物体把动量传给目标格上的可移动物体，直到收敛。
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, dir] of momentum) {
        const entity = this.entity(id)!;
        const target = this.entityAt(entity.map, step(entity.position, dir));
        if (target && !momentum.has(target.id)) {
          momentum.set(target.id, dir);
          changed = true;
        }
      }
    }

    // 阶段 3：应用动量。计算末位置并处理冲突：
    // 末位置是墙、被不动物体占据、或被多个物体同时指向时，该物体不移动。
    // 阻塞会沿链条反向传播，因此迭代到收敛。
    const moving = new Set(momentum.keys());
    changed = true;
    while (changed) {
      changed = false;
      const destinations = new Map<string, string[]>(); // cellKey -> 指向它的物体
      for (const id of moving) {
        const entity = this.entity(id)!;
        const destination = step(entity.position, momentum.get(id)!);
        const key = cellKey(destination);
        destinations.set(key, [...(destinations.get(key) ?? []), id]);
      }
      for (const id of [...moving]) {
        const entity = this.entity(id)!;
        const destination = step(entity.position, momentum.get(id)!);
        const blockedByWall = this.isWall(entity.map, destination);
        const occupiedByStiller = this.entities.some(
          (other) =>
            !moving.has(other.id) &&
            other.map === entity.map &&
            sameCell(other.position, destination),
        );
        const contested = (destinations.get(cellKey(destination)) ?? []).length > 1;
        if (blockedByWall || occupiedByStiller || contested) {
          moving.delete(id);
          changed = true;
        }
      }
    }

    // 阶段 4：M0 没有传送带等新动量来源，一轮即稳定。
    const entities = this.entities.map((entity) =>
      moving.has(entity.id)
        ? { ...entity, position: step(entity.position, momentum.get(entity.id)!) }
        : entity,
    );
    return new GameState(this.walls, entities, this.flags, this.conditions);
  }

  /** 所有通关条件是否满足。 */
  isSolved(): boolean {
    return this.conditions.every((condition) => {
      switch (condition.type) {
        case "match": {
          const player = this.entity(condition.player);
          const flag = this.flags.find((f) => f.id === condition.flag);
          return (
            !!player && !!flag && player.map === flag.map && sameCell(player.position, flag.position)
          );
        }
      }
    });
  }
}
