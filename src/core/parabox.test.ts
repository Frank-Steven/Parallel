import { describe, expect, it } from "vitest";
import { Direction } from "./direction";
import { isMovableEntity, occupiesCell } from "./entity";
import { parseLevel } from "./level";
import type { LevelData } from "./level";
import { compareArrivalKey } from "./momentum";
import { canMove, isParaboxLike, sealedEdges } from "./queries";
import { cutClosedDoors } from "./signals";
import { GameState } from "./state";

const ROOM = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];

function rawLevel(
  objects: unknown[],
  maps: unknown[] = [
    { id: "m", tiles: ROOM },
    { id: "t", tiles: ROOM },
  ],
) {
  return { maps, objects, conditions: [] };
}

function level(extra: unknown[] = []): LevelData {
  return parseLevel(
    rawLevel([
      {
        type: "parabox",
        id: "p",
        map: "m",
        position: { x: 1, y: 1 },
        target: "t",
      },
      {
        type: "clone",
        id: "c",
        of: "p",
        map: "m",
        position: { x: 2, y: 2 },
      },
      ...extra,
    ]),
  );
}

function behaviorLevel(): LevelData {
  return parseLevel(
    rawLevel([
      { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
      {
        type: "parabox",
        id: "p",
        map: "m",
        position: { x: 2, y: 2 },
        target: "t",
      },
    ]),
  );
}

describe("parabox 作为 movable", () => {
  it("可以被角色推动", () => {
    const state = GameState.fromLevel(behaviorLevel());
    const next = state.applyMovement(Direction.East).states.at(-1) ?? state;

    expect(next.entities.get("p")?.position).toEqual({ x: 3, y: 2 });
    expect(next.entities.get("A")?.position).toEqual({ x: 2, y: 2 });
  });

  it("玩家可以推动克隆，父箱留在原地", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel([
          { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 1, y: 1 },
            target: "t",
          },
          {
            type: "clone",
            id: "c",
            of: "p",
            map: "m",
            position: { x: 2, y: 2 },
          },
        ]),
      ),
    );
    const next = state.applyMovement(Direction.East).states.at(-1) ?? state;

    expect(next.entities.get("c")?.position).toEqual({ x: 3, y: 2 });
    expect(next.entities.get("A")?.position).toEqual({ x: 2, y: 2 });
    expect(next.entities.get("p")?.position).toEqual({ x: 1, y: 1 });
    expect(isMovableEntity(next.entities.get("c")!)).toBe(true);
    expect(occupiesCell(next.entities.get("c")!)).toBe(true);
  });
});

describe("via 颜色比较", () => {
  it("无 via 赢有 via", () => {
    expect(
      compareArrivalKey(
        { type: "insert" },
        { type: "blocked", via: "parabox" },
      ),
    ).toBeGreaterThan(0);
  });

  it("同为 via 时比基色", () => {
    expect(
      compareArrivalKey(
        { type: "operated", via: "parabox" },
        { type: "passive", via: "parabox" },
      ),
    ).toBeGreaterThan(0);
  });

  it("operated 与 pushed 在 via 组内平局", () => {
    expect(
      compareArrivalKey(
        { type: "operated", via: "parabox" },
        { type: "pushed", via: "parabox" },
      ),
    ).toBe(0);
  });
});

describe("parabox 关卡数据", () => {
  it("构建父箱、克隆与解析出的 target", () => {
    const state = GameState.fromLevel(level());

    const parent = state.entities.get("p");
    expect(parent?.type).toBe("parabox");
    if (parent?.type === "parabox") expect(parent.target).toBe("t");

    const clone = state.entities.get("c");
    expect(clone?.type).toBe("clone");
    if (clone?.type === "clone") {
      expect(clone.of).toBe("p");
      expect(clone.target).toBe("t");
    }

    expect(state.rules.parentOfMap("t")).toBe("p");
    expect(state.rules.targetOf("p")).toBe("t");
    expect(state.rules.cloneParent("c")).toBe("p");
  });

  it("每张源 map 生成 epsilon / infinity Oracle", () => {
    const state = GameState.fromLevel(level());
    const epsilonId = state.rules.oracleOf("m", "epsilon");
    const infinityId = state.rules.oracleOf("t", "infinity");

    expect(epsilonId).toBeDefined();
    expect(infinityId).toBeDefined();
    expect(epsilonId).not.toBe(infinityId);

    const epsilon = state.rules.maps.get(epsilonId!);
    expect(epsilon?.width).toBe(5);
    expect(epsilon?.height).toBe(5);
    expect(epsilon?.tiles[2][2]).toBe("W");
    expect(epsilon?.tiles[0][0]).toBe(".");

    expect(state.rules.parentOfMap(epsilonId!)).toBeUndefined();
  });

  it("拒绝缺少 target 的 parabox", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 1, y: 1 },
          },
        ]),
      ),
    ).toThrow();
  });

  it("拒绝偶数宽高的地图", () => {
    expect(() =>
      parseLevel(
        rawLevel([], [{ id: "m", tiles: ["WWWW", "W..W", "W..W", "WWWW"] }]),
      ),
    ).toThrow();
  });

  it("拒绝同一张地图有两个父箱", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          {
            type: "parabox",
            id: "p1",
            map: "m",
            position: { x: 1, y: 1 },
            target: "t",
          },
          {
            type: "parabox",
            id: "p2",
            map: "m",
            position: { x: 3, y: 1 },
            target: "t",
          },
        ]),
      ),
    ).toThrow();
  });

  it("拒绝引用普通箱子的克隆", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          { type: "box", id: "b", map: "m", position: { x: 3, y: 1 } },
          {
            type: "clone",
            id: "c",
            of: "b",
            map: "m",
            position: { x: 2, y: 2 },
          },
        ]),
      ),
    ).toThrow();
  });

  it("拒绝带 target 的克隆", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 1, y: 1 },
            target: "t",
          },
          {
            type: "clone",
            id: "c",
            of: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "t",
          },
        ]),
      ),
    ).toThrow();
  });

  it("拒绝不存在的 target map", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 1, y: 1 },
            target: "x",
          },
        ]),
      ),
    ).toThrow();
  });

  it("拒绝放在墙上的 parabox", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 0, y: 0 },
            target: "t",
          },
        ]),
      ),
    ).toThrow();
  });

  it("拒绝把玩家放在墙上", () => {
    expect(() =>
      parseLevel({
        maps: [{ id: "m", tiles: ["WWW", "WWW", "WWW"] }],
        objects: [
          { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        ],
        conditions: [],
      }),
    ).toThrow();
  });

  it("允许把物体配置到 Oracle 空间", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel([
          { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
          { type: "box", id: "b", map: "oracle:t:infinity", position: { x: 1, y: 1 } },
          { type: "flag", id: "f", map: "oracle:t:epsilon", position: { x: 0, y: 0 } },
        ]),
      ),
    );

    expect(state.entities.get("b")?.mapId).toBe("oracle:t:infinity");
    expect(state.entities.get("f")?.mapId).toBe("oracle:t:epsilon");
    expect(state.rules.maps.has("oracle:t:infinity")).toBe(true);
  });

  it("拒绝引用不存在的 Oracle 空间", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          { type: "box", id: "b", map: "oracle:x:infinity", position: { x: 1, y: 1 } },
        ]),
      ),
    ).toThrow(/不存在的地图/);
  });

  it("拒绝把物体放在 Oracle 空间的原 Map 箱上", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          { type: "box", id: "b", map: "oracle:t:infinity", position: { x: 2, y: 2 } },
        ]),
      ),
    ).toThrow(/不能放在墙上/);
  });

  it("parabox 的 target 不能指向 Oracle 空间", () => {
    expect(() =>
      parseLevel(
        rawLevel([
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 1, y: 1 },
            target: "oracle:t:infinity",
          },
        ]),
      ),
    ).toThrow(/target 不是已存在的地图/);
  });
});

const OPEN = [".....", ".....", ".....", ".....", "....."];
const WALL_EAST = [".....", ".....", "...W.", ".....", "....."];

function pushState(): GameState {
  return GameState.fromLevel(
    parseLevel(
      rawLevel(
        [
          { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "t",
          },
        ],
        [
          { id: "m", tiles: OPEN },
          { id: "t", tiles: OPEN },
        ],
      ),
    ),
  );
}

function entryState(orientation?: unknown): GameState {
  return GameState.fromLevel(
    parseLevel(
      rawLevel(
        [
          { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "t",
            orientation,
          },
        ],
        [
          { id: "m", tiles: WALL_EAST },
          { id: "t", tiles: OPEN },
        ],
      ),
    ),
  );
}

function exitState(orientation?: unknown): GameState {
  return GameState.fromLevel(
    parseLevel(
      rawLevel(
        [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "t",
            orientation,
          },
          { type: "player", id: "A", map: "t", position: { x: 0, y: 2 } },
        ],
        [
          { id: "m", tiles: OPEN },
          { id: "t", tiles: OPEN },
        ],
      ),
    ),
  );
}

describe("单跳进出", () => {
  it("容器静止时，角色进入目标空间", () => {
    const state = entryState();
    const next = state.applyMovement(Direction.East).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(player.mapId).toBe("t");
    expect(player.position).toEqual({ x: 0, y: 2 });
    expect(next.entities.get("p")?.position).toEqual({ x: 2, y: 2 });
  });

  it("容器被推走时，角色跟进而不进入", () => {
    const state = pushState();
    const next = state.applyMovement(Direction.East).states.at(-1) ?? state;

    expect(next.entities.get("p")?.position).toEqual({ x: 3, y: 2 });
    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(next.entities.get("A")?.position).toEqual({ x: 2, y: 2 });
  });

  it("进入时按容器朝向变换落点与玩家朝向", () => {
    const state = entryState({ rotation: 1 });
    const next = state.applyMovement(Direction.East).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(player.mapId).toBe("t");
    expect(player.position).toEqual({ x: 2, y: 0 });
    expect(player.orientation.rotation).toBe(1);
  });

  it("从内部边界向外走时离开父箱", () => {
    const state = exitState();
    const next = state.applyMovement(Direction.West).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(player.mapId).toBe("m");
    expect(player.position).toEqual({ x: 1, y: 2 });
  });

  it("离开时按父箱朝向的逆变换落点与玩家朝向", () => {
    const state = exitState({ rotation: 1 });
    const next = state.applyMovement(Direction.West).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(player.mapId).toBe("m");
    expect(player.position).toEqual({ x: 2, y: 3 });
    expect(player.orientation.rotation).toBe(3);
  });

  it("在目标空间里进入自指父箱：落点是入口侧的边中心", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [
          { id: "m", tiles: [".....", "..W..", ".....", ".....", "....."] },
        ],
        objects: [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "m",
          },
          { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
        ],
        conditions: [],
      }),
    );

    const next = state.applyMovement(Direction.North).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(player.mapId).toBe("m");
    expect(player.position).toEqual({ x: 2, y: 4 });
  });
});

const USER_MAP = ["WWWWW", "....W", ".W..W", "....W", "WWWWW"];

function infiniteEnterState(): GameState {
  return GameState.fromLevel(
    parseLevel({
      maps: [{ id: "m", tiles: USER_MAP }],
      objects: [
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 0, y: 2 },
          target: "m",
        },
        {
          type: "clone",
          id: "pc",
          of: "p",
          map: "m",
          position: { x: 3, y: 3 },
        },
        { type: "player", id: "A", map: "m", position: { x: 2, y: 3 } },
      ],
      conditions: [],
    }),
  );
}

function infiniteExitState(): GameState {
  return GameState.fromLevel(
    parseLevel({
      maps: [{ id: "m", tiles: USER_MAP }],
      objects: [
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 0, y: 2 },
          target: "m",
        },
        { type: "player", id: "A", map: "m", position: { x: 0, y: 3 } },
      ],
      conditions: [],
    }),
  );
}

function followLevel(): GameState {
  return GameState.fromLevel(
    parseLevel({
      maps: [
        { id: "m", tiles: [".W...", ".....", ".....", ".....", "....."] },
        { id: "t", tiles: OPEN },
      ],
      objects: [
        {
          type: "parabox",
          id: "p",
          map: "m",
          position: { x: 2, y: 0 },
          target: "t",
        },
        { type: "box", id: "B", map: "m", position: { x: 3, y: 0 } },
        { type: "player", id: "A", map: "m", position: { x: 4, y: 0 } },
      ],
      conditions: [],
    }),
  );
}

describe("转移链与 Oracle", () => {
  it("自指容器 + 克隆：无限进入进 epsilon", () => {
    const state = infiniteEnterState();
    const oracle = state.rules.oracleOf("m", "epsilon");
    const next = state.applyMovement(Direction.East).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(oracle).toBeDefined();
    expect(player.mapId).toBe(oracle);
    expect(player.position).toEqual({ x: 0, y: 2 });
  });

  it("自指父箱：无限离开进 infinity", () => {
    const state = infiniteExitState();
    const oracle = state.rules.oracleOf("m", "infinity");
    const next = state.applyMovement(Direction.West).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(oracle).toBeDefined();
    expect(player.mapId).toBe(oracle);
    expect(player.position).toEqual({ x: 1, y: 2 });
  });

  it("自指父箱：外侧落点是墙时留在原地", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: USER_MAP }],
        objects: [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "m",
          },
          { type: "player", id: "A", map: "m", position: { x: 0, y: 3 } },
        ],
        conditions: [],
      }),
    );

    const next = state.applyMovement(Direction.West).states.at(-1) ?? state;
    const player = next.entities.get("A")!;
    expect(player.mapId).toBe("m");
    expect(player.position).toEqual({ x: 0, y: 3 });
  });

  it("自指父箱：外侧落点是空地时普通离开", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: USER_MAP }],
        objects: [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 3, y: 2 },
            target: "m",
          },
          { type: "player", id: "A", map: "m", position: { x: 0, y: 2 } },
        ],
        conditions: [],
      }),
    );

    const next = state.applyMovement(Direction.West).states.at(-1) ?? state;
    const player = next.entities.get("A")!;
    expect(player.mapId).toBe("m");
    expect(player.position).toEqual({ x: 2, y: 2 });
  });

  it("自指父箱不能被推出自己的空间", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: OPEN }],
        objects: [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 0, y: 2 },
            target: "m",
          },
          { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        ],
        conditions: [],
      }),
    );
    const oracle = state.rules.oracleOf("m", "infinity");

    const next = state.applyMovement(Direction.West).states.at(-1) ?? state;
    const parabox = next.entities.get("p")!;
    const player = next.entities.get("A")!;

    expect(oracle).toBeDefined();
    expect(parabox.mapId).toBe("m");
    expect(parabox.position).toEqual({ x: 0, y: 2 });
    // 推不动，按「推得动就推，推不动才进」改为进入父箱
    expect(player.mapId).toBe("m");
    expect(player.position).toEqual({ x: 4, y: 2 });
    expect(parabox.mapId).not.toBe(oracle);
  });

  it("在目标空间里进入旋转自指父箱：内部方向按容器朝向变换", () => {
    // p 位于西边界 (0,2) 且顺时针旋转 270°（rot=3）：
    // A 从 (0,1) 向南进入 p -> p 本轮已作为静止通道打开（严格遵守闸门：同轮被进入的容器不能同时移动），
    // 因此落点 (0,2) 再次经向东进入 p -> 落到南边中心 (2,4)，朝向累加为 rot=2；
    const selfState = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: [".....", ".....", ".....", "W....", "....."] }],
        objects: [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 0, y: 2 },
            target: "m",
            orientation: { rotation: 3 },
          },
          { type: "player", id: "A", map: "m", position: { x: 0, y: 1 } },
        ],
        conditions: [],
      }),
    );
    const selfEntered = selfState.applyMovement(Direction.South).states.at(-1) ?? selfState;
    expect(selfEntered.entities.get("A")?.mapId).toBe("m");
    expect(selfEntered.entities.get("A")?.position).toEqual({ x: 2, y: 4 });
    expect(selfEntered.entities.get("p")?.position).toEqual({ x: 0, y: 2 });
    expect(selfEntered.entities.get("A")?.orientation.rotation).toBe(2);

    // 若经克隆 c（rot=3，位于 (2,2) 且下方是墙）进入，p 本身未打开，落点 (0,2) 向东可正常推开 p 到 (1,2)
    const clonePushState = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: [".....", ".....", ".....", "..W..", "....."] }],
        objects: [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 0, y: 2 },
            target: "m",
            orientation: { rotation: 3 },
          },
          {
            type: "clone",
            id: "c",
            of: "p",
            map: "m",
            position: { x: 2, y: 2 },
            orientation: { rotation: 3 },
          },
          { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        ],
        conditions: [],
      }),
    );
    const pushed = clonePushState.applyMovement(Direction.South).states.at(-1) ?? clonePushState;
    expect(pushed.entities.get("A")?.mapId).toBe("m");
    expect(pushed.entities.get("A")?.position).toEqual({ x: 0, y: 2 });
    expect(pushed.entities.get("p")?.position).toEqual({ x: 1, y: 2 });
    expect(pushed.entities.get("A")?.orientation.rotation).toBe(3);

    // 若 (0,3) 和 (1,2) 都是墙：二次向东进入 p -> 落到南边中心 (2,4)，朝向累加为 rot=2
    const blockedState = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: [".....", ".....", ".W...", "W....", "....."] }],
        objects: [
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 0, y: 2 },
            target: "m",
            orientation: { rotation: 3 },
          },
          { type: "player", id: "A", map: "m", position: { x: 0, y: 1 } },
        ],
        conditions: [],
      }),
    );
    const entered = blockedState.applyMovement(Direction.South).states.at(-1) ?? blockedState;
    expect(entered.entities.get("A")?.mapId).toBe("m");
    expect(entered.entities.get("A")?.position).toEqual({ x: 2, y: 4 });
    expect(entered.entities.get("A")?.orientation.rotation).toBe(2);
  });

  it("在目标空间里经克隆进入自指父箱且落点是父箱自身被墙挡住：进 epsilon", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: [".....", "..W..", ".....", ".....", "..W.."] }],
        objects: [
          { type: "parabox", id: "p", map: "m", position: { x: 2, y: 0 }, target: "m" },
          { type: "clone", id: "c", of: "p", map: "m", position: { x: 2, y: 3 } },
          { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        ],
        conditions: [],
      }),
    );
    const oracle = state.rules.oracleOf("m", "epsilon");

    const next = state.applyMovement(Direction.South).states.at(-1) ?? state;
    const player = next.entities.get("A")!;

    expect(oracle).toBeDefined();
    expect(player.mapId).toBe(oracle);
    expect(player.position).toEqual({ x: 2, y: 0 });
  });

  it("箱子被推进静止容器后，推手跟进", () => {
    const state = followLevel();
    const next = state.applyMovement(Direction.West).states.at(-1) ?? state;

    expect(next.entities.get("B")?.mapId).toBe("t");
    expect(next.entities.get("B")?.position).toEqual({ x: 4, y: 2 });
    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(next.entities.get("A")?.position).toEqual({ x: 3, y: 0 });
  });
});

describe("切割", () => {
  it("切真 parabox 会切 target map，克隆退化为箱子", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [
          { id: "m", tiles: OPEN },
          { id: "t", tiles: OPEN },
        ],
        objects: [
          { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
          {
            type: "door",
            id: "d",
            map: "m",
            position: { x: 2, y: 2 },
            signals: ["s"],
          },
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "t",
          },
          {
            type: "clone",
            id: "pc",
            of: "p",
            map: "m",
            position: { x: 3, y: 2 },
          },
          { type: "box", id: "b", map: "t", position: { x: 1, y: 1 } },
        ],
        conditions: [],
      }),
    );

    const cut = cutClosedDoors(state);
    expect(cut.isMapCut("t")).toBe(true);
    expect(cut.entities.get("p")).toBeUndefined();
    expect(cut.entities.get("b")).toBeUndefined();

    const clone = cut.entities.get("pc")!;
    expect(clone.type).toBe("clone");
    if (clone.type === "clone") expect(clone.target).toBe("t");
    expect(isParaboxLike(cut, clone)).toBe(false);
    expect(canMove(cut, clone)).toBe(true);
  });

  it("切克隆只删克隆，不切 target map 与父箱", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [
          { id: "m", tiles: OPEN },
          { id: "t", tiles: OPEN },
        ],
        objects: [
          { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
          {
            type: "door",
            id: "d",
            map: "m",
            position: { x: 2, y: 2 },
            signals: ["s"],
          },
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 3, y: 2 },
            target: "t",
          },
          {
            type: "clone",
            id: "pc",
            of: "p",
            map: "m",
            position: { x: 2, y: 2 },
          },
          { type: "box", id: "b", map: "t", position: { x: 1, y: 1 } },
        ],
        conditions: [],
      }),
    );

    const cut = cutClosedDoors(state);
    expect(cut.entities.get("pc")).toBeUndefined();
    expect(cut.entities.get("p")).toBeDefined();
    expect(cut.isMapCut("t")).toBe(false);
    expect(cut.entities.get("b")).toBeDefined();
  });

  it("自指容器被切时，整张 map 与玩家一起被切", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [{ id: "m", tiles: OPEN }],
        objects: [
          { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
          {
            type: "door",
            id: "d",
            map: "m",
            position: { x: 2, y: 2 },
            signals: ["s"],
          },
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "m",
          },
          { type: "player", id: "A", map: "m", position: { x: 3, y: 3 } },
        ],
        conditions: [],
      }),
    );

    const cut = cutClosedDoors(state);
    expect(cut.isMapCut("m")).toBe(true);
    expect(cut.entities.get("A")).toBeUndefined();
    expect(cut.entities.get("p")).toBeUndefined();
  });

  it("切父箱会递归切 target map 里的子 parabox", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [
          { id: "m", tiles: OPEN },
          { id: "t", tiles: OPEN },
          { id: "u", tiles: OPEN },
        ],
        objects: [
          { type: "switch", id: "s", map: "m", position: { x: 1, y: 1 } },
          {
            type: "door",
            id: "d",
            map: "m",
            position: { x: 2, y: 2 },
            signals: ["s"],
          },
          {
            type: "parabox",
            id: "p",
            map: "m",
            position: { x: 2, y: 2 },
            target: "t",
          },
          {
            type: "parabox",
            id: "q",
            map: "t",
            position: { x: 1, y: 1 },
            target: "u",
          },
          { type: "box", id: "b", map: "t", position: { x: 2, y: 1 } },
          { type: "box", id: "c", map: "u", position: { x: 1, y: 1 } },
        ],
        conditions: [],
      }),
    );

    const cut = cutClosedDoors(state);
    expect(cut.isMapCut("t")).toBe(true);
    expect(cut.isMapCut("u")).toBe(true);
    expect(cut.entities.get("p")).toBeUndefined();
    expect(cut.entities.get("q")).toBeUndefined();
    expect(cut.entities.get("b")).toBeUndefined();
    expect(cut.entities.get("c")).toBeUndefined();
  });
});

describe("被切掉的地图", () => {
  it("过滤地图上的实体，但保留其它地图", () => {
    const state = GameState.fromLevel(
      level([{ type: "box", id: "b", map: "t", position: { x: 1, y: 1 } }]),
    );
    const cut = GameState.fromParts(
      state.rules,
      new Map(state.statefulEntities()),
      new Map(),
      new Set(["t"]),
    );

    expect(state.entities.get("b")).toBeDefined();
    expect(cut.entities.get("b")).toBeUndefined();
    expect(cut.entities.get("p")).toBeDefined();
    expect(cut.isMapCut("t")).toBe(true);
    expect(cut.entities.size).toBeLessThan(state.entities.size);
  });
});

describe("sealedEdges 边缘警戒线", () => {
  it("不是 parabox 内图：返回 undefined", () => {
    expect(sealedEdges(exitState(), "m")).toBeUndefined();
  });

  it("四边开口且父箱外侧可落：没有封闭边", () => {
    expect(sealedEdges(exitState(), "t")).toEqual([]);
  });

  it("父箱外侧是墙的边封闭", () => {
    // entryState 的 m = WALL_EAST（(3,2) 是墙），父箱在 (2,2)：东侧出不去
    expect(sealedEdges(entryState(), "t")).toEqual([Direction.East]);
  });

  it("边缘整排是墙的边不报告（没有可站立的开口）", () => {
    // behaviorLevel 的 t = ROOM（四边全围墙）
    expect(sealedEdges(GameState.fromLevel(behaviorLevel()), "t")).toEqual([]);
  });

  it("自指父箱外侧越界进 infinity：不算封闭", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "p", map: "m", position: { x: 0, y: 2 }, target: "m" },
            { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
          ],
          [{ id: "m", tiles: OPEN }],
        ),
      ),
    );
    expect(sealedEdges(state, "m")).toEqual([]);
  });

  it("自指父箱外侧是墙：该边封闭", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "p", map: "m", position: { x: 1, y: 2 }, target: "m" },
            { type: "player", id: "A", map: "m", position: { x: 3, y: 2 } },
          ],
          [{ id: "m", tiles: [".....", ".....", "W....", ".....", "....."] }],
        ),
      ),
    );
    expect(sealedEdges(state, "m")).toEqual([Direction.West]);
  });

  it("落点被箱子占据且推格被墙堵住：该边封闭", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
            { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
            { type: "player", id: "A", map: "t", position: { x: 2, y: 2 } },
          ],
          [
            { id: "m", tiles: [".....", ".....", "....W", ".....", "....."] },
            { id: "t", tiles: OPEN },
          ],
        ),
      ),
    );
    expect(sealedEdges(state, "t")).toEqual([Direction.East]);
  });

  it("落点被箱子占据但推得动：不封闭", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
            { type: "box", id: "b", map: "m", position: { x: 3, y: 2 } },
            { type: "player", id: "A", map: "t", position: { x: 2, y: 2 } },
          ],
          [
            { id: "m", tiles: OPEN },
            { id: "t", tiles: OPEN },
          ],
        ),
      ),
    );
    expect(sealedEdges(state, "t")).toEqual([]);
  });

  it("落点被静态装置（不可推动）占据：该边封闭", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
            { type: "switch", id: "l", map: "m", position: { x: 3, y: 2 } },
            { type: "player", id: "A", map: "t", position: { x: 2, y: 2 } },
          ],
          [
            { id: "m", tiles: OPEN },
            { id: "t", tiles: OPEN },
          ],
        ),
      ),
    );
    expect(sealedEdges(state, "t")).toEqual([Direction.East]);
  });

  it("嵌套父箱位于外层边界且外层父箱外侧被墙封死：该边封闭；离边界一格有空地时不封闭", () => {
    // inner 位于 s:(0,2)（外层边界），向西离开直接越界走 outer 撞 m:(0,2) 的墙 -> 封闭
    const onEdge = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "outer", map: "m", position: { x: 1, y: 2 }, target: "s" },
            { type: "parabox", id: "inner", map: "s", position: { x: 0, y: 2 }, target: "t" },
            { type: "player", id: "A", map: "t", position: { x: 2, y: 2 } },
          ],
          [
            { id: "m", tiles: [".....", ".....", "W....", ".....", "....."] },
            { id: "s", tiles: OPEN },
            { id: "t", tiles: OPEN },
          ],
        ),
      ),
    );
    expect(sealedEdges(onEdge, "t")).toEqual([Direction.West]);

    // inner 位于 s:(1,2) 时，s:(0,2) 是 s 内真实空地，向西离开应落到 s:(0,2)，不封闭
    const oneStepInside = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "outer", map: "m", position: { x: 1, y: 2 }, target: "s" },
            { type: "parabox", id: "inner", map: "s", position: { x: 1, y: 2 }, target: "t" },
            { type: "player", id: "A", map: "t", position: { x: 2, y: 2 } },
          ],
          [
            { id: "m", tiles: [".....", ".....", "W....", ".....", "....."] },
            { id: "s", tiles: OPEN },
            { id: "t", tiles: OPEN },
          ],
        ),
      ),
    );
    expect(sealedEdges(oneStepInside, "t")).toEqual([]);
  });

  it("落点是不可推且入口被墙封死的容器：该边封闭", () => {
    const state = GameState.fromLevel(
      parseLevel(
        rawLevel(
          [
            { type: "parabox", id: "p", map: "m", position: { x: 2, y: 2 }, target: "t" },
            { type: "parabox", id: "q", map: "m", position: { x: 3, y: 2 }, target: "u" },
            { type: "player", id: "A", map: "t", position: { x: 2, y: 2 } },
          ],
          [
            { id: "m", tiles: [".....", ".....", "....W", ".....", "....."] },
            { id: "t", tiles: OPEN },
            { id: "u", tiles: ["WWWWW", "WWWWW", "W....", "WWWWW", "WWWWW"] },
          ],
        ),
      ),
    );
    expect(sealedEdges(state, "t")).toEqual([Direction.East]);
  });
});
