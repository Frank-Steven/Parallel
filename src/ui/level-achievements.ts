import { entityCell } from "../core/cell";
import {
  DIRECTION_BY_NAME,
  DIRECTION_DELTAS,
  applyOrientation,
  opposite,
  sameCell,
} from "../core/direction";
import type { Direction } from "../core/direction";
import { isConveyor, isMovableEntity } from "../core/entity";
import type { Entity } from "../core/entity";
import type { Momentum } from "../core/momentum";
import { resolveMomentumChains } from "../core/momentum-chain";
import { canMove, getEntityAt } from "../core/queries";
import { openDoors } from "../core/signals";
import type { GameState } from "../core/state";
import { stepAutonomousFrame } from "../core/turn";
import { OPTIMAL_STEPS } from "./achievements-defs";
import type { AchievementId } from "./achievements-defs";
import { isAllLevelsCleared } from "./collectible-data";
import { transferBoxFor } from "./level-views";
import type { ChapterInfo } from "./levels";

/**
 * 关卡内成就纯状态机（零 DOM / 零存档 / 零 toast 副作用）：
 * 集中维护单关运行时连击计数与规则事件判定，方法只返回本次触发的 `AchievementId[]`，
 * 由宿主 `LevelPage` 统一交由 `awardAchievements` 落盘与提示。
 */
export class LevelAchievementTracker {
  private usedReset = false;
  private blockedStreak = 0;
  private lastMoveDir: Direction | null = null;
  private oscillateStreak = 0;
  private maxDepthReached = 0;
  private portalStreak = 0;
  private switchToggles = 0;

  /** 进入关卡时重置全部单关统计。 */
  resetAttempt(): void {
    this.usedReset = false;
    this.blockedStreak = 0;
    this.lastMoveDir = null;
    this.oscillateStreak = 0;
    this.maxDepthReached = 0;
    this.portalStreak = 0;
    this.switchToggles = 0;
  }

  /** 移动被完全阻挡（states.length === 0）：累加撞墙连击并中断往返/穿门连击。 */
  onBlocked(): AchievementId[] {
    this.blockedStreak++;
    this.lastMoveDir = null;
    this.oscillateStreak = 0;
    this.portalStreak = 0;
    return this.blockedStreak >= 8 ? ["wall-stubborn"] : [];
  }

  /** 空位落点冲突红叉（「狭路相逢」）。 */
  onConflict(emptyConflictCount: number): AchievementId[] {
    return emptyConflictCount > 0 ? ["head-on-clash"] : [];
  }

  /** 单次有效移动（states.length > 0）：判定往返横跳、连续穿门与最大步深。 */
  onMove(
    direction: Direction,
    previous: GameState,
    states: readonly GameState[],
    historyDepth: number,
  ): AchievementId[] {
    const earned: AchievementId[] = [];
    this.blockedStreak = 0;
    if (this.lastMoveDir !== null && opposite(this.lastMoveDir) === direction) {
      this.oscillateStreak++;
      if (this.oscillateStreak >= 5) earned.push("back-and-forth");
    } else {
      this.oscillateStreak = 0;
    }
    this.lastMoveDir = direction;

    if (turnHadPlayerPortalJump(previous, states)) {
      this.portalStreak++;
      if (this.portalStreak >= 4) earned.push("portal-dizzy");
    } else {
      this.portalStreak = 0;
    }

    if (checkConveyorBrake(direction, previous, states)) {
      earned.push("conveyor-brake");
    }

    this.maxDepthReached = Math.max(this.maxDepthReached, historyDepth);
    return earned;
  }

  /** 单帧机关跃变：检测角色刚离开开启门格且同一帧门立刻闭合（「门缝求生」）。 */
  onFrame(before: GameState, after: GameState): AchievementId[] {
    return checkDoorEscape(before, after) ? ["door-escape"] : [];
  }

  /** 回合全部帧播放完毕：检测自刃、连窝端了、无根之页、双切与三切。 */
  onTurnEnd(previous: GameState, states: readonly GameState[]): AchievementId[] {
    return checkTurnCuts(previous, states);
  }

  /** 开关状态切换计数（「开关蹦迪」）。 */
  onSwitchToggle(count = 1): AchievementId[] {
    if (count <= 0) return [];
    this.switchToggles += count;
    return this.switchToggles >= 10 ? ["switch-disco"] : [];
  }

  /** 真循环未通关锁定方向键（「电子仓鼠」）。 */
  onLoopLocked(): AchievementId[] {
    return ["hamster-wheel"];
  }

  /** 打开多图缩略卡放大预览（「凑近瞧瞧」）。 */
  onThumbOverlayOpen(): AchievementId[] {
    return ["closer-look"];
  }

  /** 成功撤销一步：清连击并判定「临门反悔」与「退回原点」。 */
  onUndo(opts: {
    hadClearPending: boolean;
    remainingHistory: number;
  }): AchievementId[] {
    this.blockedStreak = 0;
    this.lastMoveDir = null;
    this.oscillateStreak = 0;
    this.portalStreak = 0;
    const earned: AchievementId[] = [];
    if (opts.hadClearPending) earned.push("last-second-undo");
    if (opts.remainingHistory === 0 && this.maxDepthReached >= 10 && !this.usedReset) {
      earned.push("back-to-zero");
    }
    return earned;
  }

  /** 重置关卡：标记 usedReset 并清连击。 */
  onReset(): void {
    this.usedReset = true;
    this.blockedStreak = 0;
    this.lastMoveDir = null;
    this.oscillateStreak = 0;
    this.portalStreak = 0;
  }

  /** 通关结算：返回本次达成的通关类成就与是否属于无悔通关（供外部记录连胜/十章无瑕）。 */
  onClear(opts: {
    url: string;
    steps: number;
    undos: number;
    chapters: readonly ChapterInfo[];
    clearedAfter: ReadonlySet<string>;
  }): { earned: AchievementId[]; flawless: boolean } {
    const file = decodeURIComponent(opts.url.split("/").pop() ?? opts.url);
    const chapterNum = Number.parseInt(file.split("-")[0] ?? "", 10);
    const flawless = opts.undos === 0 && !this.usedReset;
    const earned: AchievementId[] = [];

    if (opts.undos >= 15) earned.push("time-rewind");
    if (!this.usedReset && opts.steps >= 250) earned.push("thousand-steps");
    if (flawless) {
      if (chapterNum >= 4) earned.push("no-regret");
      const optimal = OPTIMAL_STEPS[file];
      if (chapterNum >= 6 && optimal !== undefined && opts.steps <= optimal) {
        earned.push("optimal-clear");
      }
      if (file === "10-3.json") earned.push("attic-flawless");
    }
    if (file === "10-3.json") earned.push("end-poem");
    if (isAllLevelsCleared(opts.chapters, opts.clearedAfter)) {
      earned.push("all-levels-cleared");
    }
    return { earned, flawless };
  }
}

function checkTurnCuts(previous: GameState, states: readonly GameState[]): AchievementId[] {
  const finalState = states[states.length - 1];
  if (!finalState) return [];
  const earned: AchievementId[] = [];
  let removedMovables = 0;
  let playerCut = false;
  for (const [id, entity] of previous.entities) {
    if (finalState.entities.has(id)) continue;
    if (!isMovableEntity(entity)) continue;
    removedMovables++;
    if (entity.type === "player") playerCut = true;
  }
  if (playerCut) earned.push("self-cut");

  let wholeRoomCut = false;
  let orphanOracle = false;
  for (let i = 0; i < states.length && (!wholeRoomCut || !orphanOracle); i++) {
    const before = i === 0 ? previous : states[i - 1];
    const after = states[i];
    for (const mapId of after.cutMaps) {
      if (before.cutMaps.has(mapId)) continue;
      if (!wholeRoomCut) {
        for (const entity of before.entities.values()) {
          if (entity.type === "player" && entity.mapId === mapId) {
            wholeRoomCut = true;
            break;
          }
        }
      }
      if (!orphanOracle) {
        for (const entity of after.entities.values()) {
          if (entity.type !== "player") continue;
          const oracleMap = after.rules.maps.get(entity.mapId);
          if (oracleMap?.oracle?.sourceMapId === mapId && !after.isMapCut(entity.mapId)) {
            orphanOracle = true;
            break;
          }
        }
      }
    }
  }
  if (wholeRoomCut) earned.push("whole-room-cut");
  if (orphanOracle) earned.push("orphan-oracle");
  if (removedMovables >= 2) earned.push("double-cut");
  if (removedMovables >= 3) earned.push("triple-cut");
  return earned;
}

function checkDoorEscape(before: GameState, after: GameState): boolean {
  const openBefore = openDoors(before);
  if (openBefore.size === 0) return false;
  const openAfter = openDoors(after);
  for (const doorId of openBefore) {
    if (openAfter.has(doorId)) continue;
    const door = before.entities.get(doorId);
    if (!door || door.type !== "door" || !after.entities.has(doorId)) continue;
    for (const entity of before.entities.values()) {
      if (entity.type !== "player") continue;
      if (entity.mapId !== door.mapId || !sameCell(entity.position, door.position)) continue;
      const next = after.entities.get(entity.id);
      if (!next) continue;
      if (next.mapId !== door.mapId || !sameCell(next.position, door.position)) {
        return true;
      }
    }
  }
  return false;
}

function turnHadPlayerPortalJump(previous: GameState, states: readonly GameState[]): boolean {
  if (previous.rules.pairs.size === 0) return false;
  for (let i = 0; i < states.length; i++) {
    const before = i === 0 ? previous : states[i - 1];
    const after = states[i];
    for (const entity of after.entities.values()) {
      if (entity.type !== "player") continue;
      const prev = before.entities.get(entity.id);
      if (!prev) continue;
      for (const pair of previous.rules.pairs.values()) {
        const ends = [pair.a, pair.b] as const;
        for (let k = 0; k < 2; k++) {
          const enter = ends[k];
          const exit = ends[1 - k];
          const dIn = DIRECTION_DELTAS[DIRECTION_BY_NAME[enter.direction]];
          const dOut = DIRECTION_DELTAS[DIRECTION_BY_NAME[exit.direction]];
          const fromPos = { x: enter.position.x + dIn.x, y: enter.position.y + dIn.y };
          const toPos = { x: exit.position.x + dOut.x, y: exit.position.y + dOut.y };
          if (
            prev.mapId === enter.mapId &&
            entity.mapId === exit.mapId &&
            sameCell(prev.position, fromPos) &&
            sameCell(entity.position, toPos)
          ) {
            return true;
          }
        }
      }
      if (prev.mapId !== entity.mapId) {
        if (entity.mapId.startsWith("oracle:") || prev.mapId.startsWith("oracle:")) continue;
        if (!transferBoxFor(after, prev.mapId, entity.mapId, prev.position)) return true;
      } else {
        const jump = Math.max(
          Math.abs(entity.position.x - prev.position.x),
          Math.abs(entity.position.y - prev.position.y),
        );
        if (jump >= 2 && !transferBoxFor(after, prev.mapId, entity.mapId, prev.position)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * 判定「以静制动」：
 * 1. 本回合第 0 帧中，至少有一个站在传送带上的可移动实体成功移动，且在无玩家输入时该实体会被顶住原地不动；
 * 2. 同一帧中，存在某个可移动实体同时收到传送带（passive）动量与与其垂直的玩家推动（pushed/operated）动量，
 *    在动量仲裁中互相抵消清零并原地停住。
 */
function checkConveyorBrake(
  direction: Direction,
  previous: GameState,
  states: readonly GameState[],
): boolean {
  const firstFrame = states[0];
  if (!firstFrame) return false;

  const movedRiders: Entity[] = [];
  for (const staticEnt of previous.rules.staticEntities.values()) {
    if (!isConveyor(staticEnt)) continue;
    for (const rider of getEntityAt(previous, entityCell(staticEnt))) {
      if (!canMove(previous, rider)) continue;
      const next = firstFrame.entities.get(rider.id);
      if (next && (next.mapId !== rider.mapId || !sameCell(next.position, rider.position))) {
        movedRiders.push(rider);
      }
    }
  }
  if (movedRiders.length === 0) return false;

  const autoNext = stepAutonomousFrame(previous);
  if (!autoNext) return false;
  const freedRider = movedRiders.some((rider) => {
    const autoEnt = autoNext.entities.get(rider.id);
    return autoEnt !== undefined && autoEnt.mapId === rider.mapId && sameCell(autoEnt.position, rider.position);
  });
  if (!freedRider) return false;

  const momentums = new Map<Entity, Momentum>();
  for (const entity of previous.statefulEntities().values()) {
    momentums.set(entity, {
      given: entity.type === "player" ? applyOrientation(entity.orientation, direction) : undefined,
      on: new Map(),
      via: new Set(),
    });
  }
  const wave = resolveMomentumChains(previous, momentums);

  for (const entity of previous.statefulEntities().values()) {
    if (!canMove(previous, entity)) continue;
    const next = firstFrame.entities.get(entity.id);
    if (!next || next.mapId !== entity.mapId || !sameCell(next.position, entity.position)) continue;
    if ((wave.on.get(entity)?.size ?? 0) > 0) continue;

    const tokens = wave.delivered.get(entity);
    if (!tokens || tokens.length < 2) continue;
    const passiveDirs = tokens.filter((t) => t.type === "passive").map((t) => t.direction);
    if (passiveDirs.length === 0) continue;
    const hasPerpendicularPlayerPush = tokens.some(
      (t) =>
        (t.type === "pushed" || t.type === "operated") &&
        passiveDirs.some((pd) => t.direction !== pd && t.direction !== opposite(pd)),
    );
    if (hasPerpendicularPlayerPush) return true;
  }

  return false;
}
