import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Direction } from "./direction";
import { parseLevel } from "./level";
import type { LevelData } from "./level";
import {
  allPredecessors,
  diffFrame,
  predecessors,
  reverseTurnFrames,
} from "./reverse";
import { GameState } from "./state";
import { hasRealCycle, stateHash } from "./turn";

const ALL_DIRS = [
  Direction.North,
  Direction.East,
  Direction.South,
  Direction.West,
] as const;

function loadLevel(name: string): LevelData {
  const raw = readFileSync(resolve(process.cwd(), "levels", name), "utf8");
  return parseLevel(JSON.parse(raw));
}

function fromJson(raw: unknown): GameState {
  return GameState.fromLevel(parseLevel(raw));
}

/**
 * 双向完备性校验器：从初始状态跑限定规模正向 BFS，
 * 对每条「非切割、单帧」真实转移边 (S, d) -> S' 断言：
 * - Precision 100%：predecessors(S', d) 的每个结果正向走 d 均等于 S'
 * - Recall 100%：原前驱 S 必在 predecessors(S', d) 之中
 */
function assertPrecisionAndRecall(
  level: LevelData,
  maxForwardStates = 25,
  maxCheckedEdges = 40,
) {
  const start = GameState.fromLevel(level);
  const visited = new Map<string, GameState>([[stateHash(start), start]]);
  const queue: GameState[] = [start];
  const edges: { from: GameState; dir: Direction; to: GameState }[] = [];

  for (let head = 0; head < queue.length && edges.length < maxCheckedEdges; head++) {
    const cur = queue[head];
    for (const dir of ALL_DIRS) {
      const turn = cur.applyMovement(dir);
      if (turn.states.length === 0) continue;
      const next = turn.states[turn.states.length - 1];
      const noCut =
        next.cutMaps.size === cur.cutMaps.size &&
        next.statefulEntities().size === cur.statefulEntities().size;
      const singleFrame = turn.states.length === 1 && !hasRealCycle(turn);
      if (noCut && singleFrame && edges.length < maxCheckedEdges) {
        edges.push({ from: cur, dir, to: next });
      }
      const nh = stateHash(next);
      if (!visited.has(nh) && visited.size < maxForwardStates && !hasRealCycle(turn)) {
        visited.set(nh, next);
        queue.push(next);
      }
    }
  }

  expect(edges.length).toBeGreaterThan(0);

  for (const { from, dir, to } of edges) {
    const res = predecessors(to, dir);
    expect(res.truncated).toBe(false);

    const fromHash = stateHash(from);
    const toHash = stateHash(to);
    let recalled = false;
    for (const pred of res.predecessors) {
      const replay = pred.applyMovement(dir);
      expect(replay.states.length).toBeGreaterThan(0);
      expect(stateHash(replay.states[replay.states.length - 1])).toBe(toHash);
      if (stateHash(pred) === fromHash) recalled = true;
    }
    expect(recalled).toBe(true);
  }
}

describe("reverseTurnFrames 与 diffFrame（纯函数撤销倒放）", () => {
  it("平地推箱与多帧传送带连动可完整反转为逐帧倒放序列", () => {
    const start = fromJson({
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "box", id: "B", map: "m", position: { x: 2, y: 1 } },
        {
          type: "conveyor",
          id: "c1",
          map: "m",
          position: { x: 3, y: 1 },
          entrance: "west",
          exit: "east",
        },
        {
          type: "conveyor",
          id: "c2",
          map: "m",
          position: { x: 4, y: 1 },
          entrance: "west",
          exit: "east",
        },
      ],
      conditions: [],
    });

    const turn = start.applyMovement(Direction.East);
    expect(turn.states.length).toBe(3);

    const reversed = reverseTurnFrames(start, turn.states);
    expect(reversed.length).toBe(3);
    // 第一帧倒放从最终态退回倒数第二帧，最后一帧倒放精确回到 start
    expect(stateHash(reversed[0].from)).toBe(
      stateHash(turn.states[turn.states.length - 1]),
    );
    expect(stateHash(reversed[reversed.length - 1].to)).toBe(stateHash(start));

    // 最后一帧倒放应同时记录 A 与 B 的相邻回退
    const lastDiff = reversed[reversed.length - 1];
    expect(lastDiff.entities.map((e) => `${e.id}:${e.kind}`)).toEqual([
      "A:move",
      "B:move",
    ]);
  });

  it("关门切割后倒放准确标记实体与地图 restore，开关翻转准确记录", () => {
    const start = fromJson({
      maps: [
        { id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
        { id: "t", tiles: ["WWW", "W.W", "WWW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        { type: "switch", id: "s", map: "m", position: { x: 2, y: 2 }, active: true },
        { type: "door", id: "d", map: "m", position: { x: 3, y: 1 }, signals: ["s"] },
        { type: "parabox", id: "P", map: "m", position: { x: 3, y: 1 }, target: "t" },
      ],
      conditions: [],
    });

    const turn = start.applyMovement(Direction.East);
    expect(turn.states.length).toBe(2);
    const reversed = reverseTurnFrames(start, turn.states);
    expect(reversed.length).toBe(2);
    // 倒放第 1 帧恢复被切的地图与父箱
    expect(reversed[0].restoredMaps).toEqual(["t"]);
    expect(reversed[0].entities.some((e) => e.id === "P" && e.kind === "restore")).toBe(true);
    // 倒放第 2 帧翻转回开关态
    expect(reversed[1].toggledSwitches).toEqual(["s"]);

    const forwardDiff = diffFrame(start, turn.states[0]);
    expect(forwardDiff.toggledSwitches).toEqual(["s"]);
  });

  it("跨容器转移在倒放中标记为 transfer 并保留朝向逆变换", () => {
    const start = fromJson({
      maps: [
        { id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] },
        { id: "t", tiles: ["W.W", "W.W", "WWW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        {
          type: "parabox",
          id: "P",
          map: "m",
          position: { x: 3, y: 2 },
          target: "t",
          orientation: { rotation: 1 },
        },
      ],
      conditions: [],
    });

    const turn = start.applyMovement(Direction.East);
    const reversed = reverseTurnFrames(start, turn.states);
    expect(reversed.length).toBe(1);
    const aTrans = reversed[0].entities.find((e) => e.id === "A");
    expect(aTrans?.kind).toBe("transfer");
    expect(aTrans?.from?.mapId).toBe("t");
    expect(aTrans?.to?.mapId).toBe("m");
    expect(aTrans?.fromOrientation?.rotation).toBe(1);
    expect(aTrans?.toOrientation?.rotation).toBe(0);
  });
});

describe("predecessors 反图原像（Precision 100% + Recall 100%）", () => {
  it("平地、碰撞抵消、传送门、开关与钥匙锁存均满足精确率与召回率 100%", () => {
    assertPrecisionAndRecall(loadLevel("1-1.json"), 20, 30);
    assertPrecisionAndRecall(loadLevel("2-3.json"), 20, 30);
    assertPrecisionAndRecall(loadLevel("3-1.json"), 20, 30);
    assertPrecisionAndRecall(loadLevel("5-1.json"), 20, 30);
    assertPrecisionAndRecall(loadLevel("5-3.json"), 20, 30);
  });

  it("Parabox 进出、旋转容器、克隆、出箱直穿门与神谕均满足 100% 召回", () => {
    assertPrecisionAndRecall(loadLevel("6-1.json"), 20, 30);
    assertPrecisionAndRecall(loadLevel("6-3.json"), 20, 30);
    assertPrecisionAndRecall(loadLevel("8-1.json"), 20, 30);
    assertPrecisionAndRecall(loadLevel("8-c2.json"), 15, 25);
  });

  it("单步传送带优先级抢格与离带均能精确反推前驱", () => {
    const start = fromJson({
      maps: [{ id: "m", tiles: ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 2, y: 2 },
          orientation: { rotation: 3 },
        },
        {
          type: "conveyor",
          id: "c",
          map: "m",
          position: { x: 2, y: 1 },
          entrance: "west",
          exit: "north",
        },
      ],
      conditions: [],
    });
    const turn = start.applyMovement(Direction.East);
    expect(turn.states.length).toBe(1);
    const next = turn.states[0];
    const res = predecessors(next, Direction.East);
    expect(res.truncated).toBe(false);
    expect(res.predecessors.some((p) => stateHash(p) === stateHash(start))).toBe(true);
    expect(allPredecessors(next).length).toBeGreaterThanOrEqual(res.predecessors.length);
  });

  it("出容器直穿传送门（5-4 统一边原语）可精确反推箱内边缘起点", () => {
    const start = fromJson({
      maps: [
        { id: "m", tiles: ["WWWWWWW", "W..W..W", "W..W..W", "W..W..W", "WWWWWWW"] },
        { id: "t", tiles: ["WWW", "W..", "WWW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "t", position: { x: 2, y: 1 } },
        { type: "parabox", id: "P", map: "m", position: { x: 2, y: 2 }, target: "t" },
        {
          type: "portal",
          id: "pt",
          a: { mapId: "m", position: { x: 3, y: 2 }, direction: "west" },
          b: { mapId: "m", position: { x: 3, y: 2 }, direction: "east" },
        },
      ],
      conditions: [],
    });
    const turn = start.applyMovement(Direction.East);
    expect(turn.states.length).toBe(1);
    const next = turn.states[0];
    // A 从 t 走出 P，直接经传送门落到 m(4,2)
    expect(next.entities.get("A")?.mapId).toBe("m");
    expect(next.entities.get("A")?.position).toEqual({ x: 4, y: 2 });

    const res = predecessors(next, Direction.East);
    expect(res.truncated).toBe(false);
    expect(res.predecessors.some((p) => stateHash(p) === stateHash(start))).toBe(true);
  });

  it("entity-cut 单实体关门切割（移入关门与留门被切）可精确反推前驱", () => {
    const dirMap: Record<string, Direction> = {
      N: Direction.North,
      S: Direction.South,
      E: Direction.East,
      W: Direction.West,
    };
    // 5-c2 末步：隔传送门推箱子 X 进关门格并触发切割
    let cur = GameState.fromLevel(loadLevel("5-c2.json"));
    const witness5c2 = "NEWNWSEENWNEESESNWWN";
    for (let i = 0; i < witness5c2.length - 1; i++) {
      const turn = cur.applyMovement(dirMap[witness5c2[i]]);
      cur = turn.states[turn.states.length - 1];
    }
    const lastDir = dirMap[witness5c2[witness5c2.length - 1]];
    const cutTurn = cur.applyMovement(lastDir);
    const afterCut = cutTurn.states[cutTurn.states.length - 1];
    expect(afterCut.entities.has("X")).toBe(false);

    const res = predecessors(afterCut, lastDir);
    expect(res.truncated).toBe(false);
    expect(res.predecessors.some((p) => stateHash(p) === stateHash(cur))).toBe(true);
    for (const p of res.predecessors) {
      const replay = p.applyMovement(lastDir);
      expect(stateHash(replay.states[replay.states.length - 1])).toBe(
        stateHash(afterCut),
      );
    }

    // 4-1 第 3 步：实体留门格时释放压力板关门被切
    let s41 = GameState.fromLevel(loadLevel("4-1.json"));
    for (const ch of "NN") {
      const t = s41.applyMovement(dirMap[ch]);
      s41 = t.states[t.states.length - 1];
    }
    const cut41 = s41.applyMovement(Direction.East);
    const after41 = cut41.states[cut41.states.length - 1];
    expect(after41.entities.has("o2")).toBe(false);
    const res41 = predecessors(after41, Direction.East);
    expect(res41.truncated).toBe(false);
    expect(res41.predecessors.some((p) => stateHash(p) === stateHash(s41))).toBe(true);
  });

  it("多帧传送带连动与真循环（9-1 环长 8）可精确反推点火前驱", () => {
    // 多帧非循环传送带连动（3 帧）
    const beltStart = fromJson({
      maps: [{ id: "m", tiles: ["WWWWWWW", "W.....W", "WWWWWWW"] }],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "box", id: "B", map: "m", position: { x: 2, y: 1 } },
        {
          type: "conveyor",
          id: "c1",
          map: "m",
          position: { x: 3, y: 1 },
          entrance: "west",
          exit: "east",
        },
        {
          type: "conveyor",
          id: "c2",
          map: "m",
          position: { x: 4, y: 1 },
          entrance: "west",
          exit: "east",
        },
      ],
      conditions: [],
    });
    const beltTurn = beltStart.applyMovement(Direction.East);
    expect(beltTurn.states.length).toBe(3);
    const beltEnd = beltTurn.states[beltTurn.states.length - 1];
    const beltRes = predecessors(beltEnd, Direction.East);
    expect(beltRes.truncated).toBe(false);
    expect(
      beltRes.predecessors.some((p) => stateHash(p) === stateHash(beltStart)),
    ).toBe(true);

    // 9-1 末步进入环长 8 真循环
    let s91 = GameState.fromLevel(loadLevel("9-1.json"));
    for (const d of [Direction.North, Direction.North, Direction.South]) {
      const t = s91.applyMovement(d);
      s91 = t.states[t.states.length - 1];
    }
    const loopTurn = s91.applyMovement(Direction.East);
    expect(hasRealCycle(loopTurn)).toBe(true);
    const loopFinal = GameState.fromParts(
      s91.rules,
      new Map(loopTurn.states[loopTurn.states.length - 1].statefulEntities()),
      new Map(loopTurn.states[loopTurn.states.length - 1].switchLatches()),
      loopTurn.states[loopTurn.states.length - 1].cutMaps,
      true,
    );
    const loopRes = predecessors(loopFinal, Direction.East);
    expect(loopRes.truncated).toBe(false);
    expect(
      loopRes.predecessors.some((p) => stateHash(p) === stateHash(s91)),
    ).toBe(true);

    // 9-c1 末步进入环长 28 真循环（含 4 箱多帧堆叠与开闸点火）
    const dirMap: Record<string, Direction> = {
      N: Direction.North,
      S: Direction.South,
      E: Direction.East,
      W: Direction.West,
    };
    let s9c1 = GameState.fromLevel(loadLevel("9-c1.json"));
    const witness9c1 = "EESNEEEESSNNWWSSNWNWSSNNWSWS";
    for (let i = 0; i < witness9c1.length - 1; i++) {
      const t = s9c1.applyMovement(dirMap[witness9c1[i]]);
      s9c1 = t.states[t.states.length - 1];
    }
    const lastDir9c1 = dirMap[witness9c1[witness9c1.length - 1]];
    const loopTurn9c1 = s9c1.applyMovement(lastDir9c1);
    expect(hasRealCycle(loopTurn9c1)).toBe(true);
    const loopFinal9c1 = GameState.fromParts(
      s9c1.rules,
      new Map(
        loopTurn9c1.states[loopTurn9c1.states.length - 1].statefulEntities(),
      ),
      new Map(
        loopTurn9c1.states[loopTurn9c1.states.length - 1].switchLatches(),
      ),
      loopTurn9c1.states[loopTurn9c1.states.length - 1].cutMaps,
      true,
    );
    const loopRes9c1 = predecessors(loopFinal9c1, lastDir9c1);
    expect(loopRes9c1.truncated).toBe(false);
    expect(
      loopRes9c1.predecessors.some((p) => stateHash(p) === stateHash(s9c1)),
    ).toBe(true);
  }, 30_000);
});
