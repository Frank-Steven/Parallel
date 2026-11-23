import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import type { Entity } from "./entity";
import { parseLevel } from "./level";
import { cutClosedDoors, openDoors } from "./signals";
import { GameState } from "./state";
import { settleClosedDoors, stateHash } from "./turn";

const HALL7 = ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"];
const OPEN5 = [".....", ".....", ".....", ".....", "....."];

function load(maps: unknown[], objects: unknown[]): GameState {
  return GameState.fromLevel(parseLevel({ maps, objects, conditions: [] }));
}

type BoxEntity = Extract<Entity, { type: "box" }>;
type PlayerEntity = Extract<Entity, { type: "player" }>;

function boxAt(state: GameState, id: string): BoxEntity {
  const entity = state.entities.get(id);
  if (entity?.type !== "box") throw new Error(`不是箱子：${id}`);
  return entity;
}

function playerAt(state: GameState, id: string): PlayerEntity {
  const entity = state.entities.get(id);
  if (entity?.type !== "player") throw new Error(`不是玩家：${id}`);
  return entity;
}

/** 关门切 parabox、切图让压力板失效、再关下一扇门的连锁场景 */
function chainedDoorState(): GameState {
  return load(
    [
      { id: "m", tiles: HALL7 },
      { id: "t", tiles: OPEN5 },
    ],
    [
      { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
      { type: "plate", id: "pl1", map: "m", position: { x: 1, y: 1 } },
      {
        type: "door",
        id: "d1",
        map: "m",
        position: { x: 2, y: 2 },
        signals: ["pl1"],
      },
      {
        type: "parabox",
        id: "P",
        map: "m",
        position: { x: 2, y: 2 },
        target: "t",
      },
      { type: "plate", id: "pl2", map: "t", position: { x: 2, y: 2 } },
      { type: "box", id: "C", map: "t", position: { x: 2, y: 2 } },
      {
        type: "door",
        id: "d2",
        map: "m",
        position: { x: 4, y: 2 },
        signals: ["pl2"],
      },
      { type: "box", id: "D", map: "m", position: { x: 4, y: 2 } },
    ],
  );
}

describe("settleClosedDoors", () => {
  it("连锁关门切到不再变化，每次切开各记一帧", () => {
    const state = chainedDoorState();
    expect(openDoors(state).has("d2")).toBe(true);

    const { state: settled, frames } = settleClosedDoors(state, new Map());

    expect(frames).toHaveLength(2);
    for (const id of ["P", "C", "D"]) {
      expect(settled.entities.get(id)).toBeUndefined();
    }
    expect(settled.entities.get("A")?.position).toEqual({ x: 1, y: 2 });
    expect(openDoors(settled).has("d1")).toBe(false);
    expect(openDoors(settled).has("d2")).toBe(false);
    expect(cutClosedDoors(settled)).toBe(settled);
  });

  it("切开后的状态再次结算不再变化", () => {
    const { state: settled } = settleClosedDoors(chainedDoorState(), new Map());

    const again = settleClosedDoors(settled, new Map());

    expect(again.frames).toHaveLength(0);
    expect(again.state).toBe(settled);
  });

  it("没有实体落在关门格里时不产生帧", () => {
    const state = load(
      [{ id: "m", tiles: HALL7 }],
      [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 1, y: 1 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 3, y: 2 },
          signals: ["pl"],
        },
      ],
    );

    const settled = settleClosedDoors(state, new Map());

    expect(settled.frames).toHaveLength(0);
    expect(settled.state).toBe(state);
    expect(cutClosedDoors(state)).toBe(state);
  });

  it("回合末已推导到不动点，下回合开始不再补切", () => {
    const state = load(
      [{ id: "m", tiles: HALL7 }],
      [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        {
          type: "door",
          id: "d",
          map: "m",
          position: { x: 4, y: 2 },
          signals: ["pl"],
        },
        { type: "box", id: "B", map: "m", position: { x: 4, y: 2 } },
      ],
    );
    expect(openDoors(state).has("d")).toBe(true);

    const result = state.applyMovement(Direction.East);
    const last = result.states.at(-1);
    if (!last) throw new Error("回合没有产生帧");

    expect(last.entities.get("B")).toBeUndefined();
    expect(openDoors(last).has("d")).toBe(false);

    const nextStart = settleClosedDoors(last, new Map());
    expect(nextStart.frames).toHaveLength(0);
    expect(nextStart.state).toBe(last);
    expect(openDoors(nextStart.state)).toEqual(openDoors(last));
  });
});

/** 一份可用于逐字段变异的本源状态 */
function identityState(): GameState {
  return load(
    [
      { id: "m", tiles: HALL7 },
      { id: "t", tiles: OPEN5 },
    ],
    [
      { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
      { type: "box", id: "B", map: "m", position: { x: 2, y: 2 } },
      { type: "switch", id: "s", map: "m", position: { x: 3, y: 2 } },
    ],
  );
}

/** 用 `fromParts` 只替换指定字段，其余保持原样 */
function parts(
  state: GameState,
  entities: Map<string, Entity> = new Map(state.statefulEntities()),
  latches: Map<string, boolean> = new Map(state.switchLatches()),
  cutMaps: ReadonlySet<string> = state.cutMaps,
  looped = false,
): GameState {
  return GameState.fromParts(state.rules, entities, latches, cutMaps, looped);
}

/**
 * GameState 的存储字段与哈希归属。新增字段时必须先分类：有记忆的进本源并
 * 同步 `stateHash`，可推导的才留在派生/元数据一侧。
 */
const FIELD_KINDS = {
  rules: "静态规则，关卡内共享",
  dynamicEntities: "本源：实体位置与朝向",
  latchStates: "本源：开关的滞后锁存",
  cutMaps: "本源：永久切割历史",
  latchedKeys: "派生：由钥匙与钥匙孔位置推导",
  entities: "视图：静态与动态实体的合并",
  looped: "回合元数据",
} as const;

describe("stateHash 的字段覆盖", () => {
  it("存储字段清单与哈希归属保持同步", () => {
    expect(Object.getOwnPropertyNames(identityState()).sort()).toEqual(
      Object.keys(FIELD_KINDS).sort(),
    );
  });

  it("可移动实体位置变化改变哈希", () => {
    const state = identityState();
    const entities = new Map(state.statefulEntities());
    entities.set("B", {
      ...boxAt(state, "B"),
      position: { x: 2, y: 3 },
    });

    expect(stateHash(parts(state, entities))).not.toBe(stateHash(state));
  });

  it("实体被切改变哈希", () => {
    const state = identityState();
    const entities = new Map(state.statefulEntities());
    entities.delete("B");

    expect(stateHash(parts(state, entities))).not.toBe(stateHash(state));
  });

  it("玩家朝向变化改变哈希", () => {
    const state = identityState();
    const entities = new Map(state.statefulEntities());
    entities.set("A", {
      ...playerAt(state, "A"),
      orientation: { rotation: 1, mirrored: true },
    });

    expect(stateHash(parts(state, entities))).not.toBe(stateHash(state));
  });

  it("开关锁存变化改变哈希", () => {
    const state = identityState();
    const latches = new Map(state.switchLatches());
    latches.set("s", true);

    expect(
      stateHash(parts(state, new Map(state.statefulEntities()), latches)),
    ).not.toBe(stateHash(state));
  });

  it("切图变化改变哈希", () => {
    const state = identityState();
    const cutMaps = new Set(state.cutMaps);
    cutMaps.add("t");

    expect(
      stateHash(
        parts(
          state,
          new Map(state.statefulEntities()),
          new Map(state.switchLatches()),
          cutMaps,
        ),
      ),
    ).not.toBe(stateHash(state));
  });

  it("looped 是回合元数据，不改变哈希", () => {
    const state = identityState();

    expect(
      stateHash(
        parts(
          state,
          new Map(state.statefulEntities()),
          new Map(state.switchLatches()),
          state.cutMaps,
          true,
        ),
      ),
    ).toBe(stateHash(state));
  });
});
