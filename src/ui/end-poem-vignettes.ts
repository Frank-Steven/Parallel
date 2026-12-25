import { Direction } from "../core/direction";
import { parseLevel } from "../core/level";
import type { LevelData } from "../core/level";

export interface VignetteSpec {
  readonly id: string;
  readonly anchorLine: string;
  readonly level: LevelData;
  readonly inputs: readonly Direction[];
  readonly stepMs: number;
  readonly holdAfterMs: number;
  readonly primaryMapIds: readonly string[];
  readonly hiddenMapIds: readonly string[];
}

const N = Direction.North;
const S = Direction.South;
const W = Direction.West;
const E = Direction.East;

export const END_POEM_VIGNETTES: readonly VignetteSpec[] = [
  {
    id: "mirror",
    anchorLine: "Albert：后来他知道，那是镜子。",
    level: parseLevel({
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W.....W",
            "W..W..W",
            "W.....W",
            "WWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 2 } },
        {
          type: "player",
          id: "B",
          map: "m",
          position: { x: 5, y: 2 },
          orientation: { mirrored: true },
        },
      ],
      conditions: [],
    }),
    inputs: [N, E, S, S, W, N, E],
    stepMs: 360,
    holdAfterMs: 900,
    primaryMapIds: ["m"],
    hiddenMapIds: [],
  },
  {
    id: "door-cut",
    anchorLine: "Kai：门就会关。关上的门，会切掉还站在原地的人。",
    level: parseLevel({
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W..W..W",
            "W.....W",
            "W..W..W",
            "WWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 4, y: 1 } },
        { type: "plate", id: "p1", map: "m", position: { x: 1, y: 2 } },
        { type: "door", id: "d1", map: "m", position: { x: 3, y: 2 }, signals: ["p1"] },
      ],
      conditions: [],
    }),
    // S: A 踩上 p1 开门，B 走到门前 (4,2)；W: B 进门 (3,2)；S: A 离板关门切割 B
    inputs: [S, W, S],
    stepMs: 460,
    holdAfterMs: 1000,
    primaryMapIds: ["m"],
    hiddenMapIds: [],
  },
  {
    id: "map-cut",
    anchorLine: "Albert：这就是他学会的第一件事。",
    level: parseLevel({
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWW",
            "W...W",
            "W...W",
            "WW.WW",
            "W...W",
            "W...W",
            "WWWWW",
          ],
        },
        {
          id: "s",
          tiles: [
            "WWW",
            "W.W",
            "WWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 1, y: 5 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 1 } },
        { type: "parabox", id: "pb", map: "m", position: { x: 2, y: 2 }, target: "s" },
        { type: "plate", id: "p1", map: "m", position: { x: 1, y: 5 } },
        { type: "door", id: "d1", map: "m", position: { x: 2, y: 3 }, signals: ["p1"] },
      ],
      conditions: [],
    }),
    inputs: [S, E, E],
    stepMs: 480,
    holdAfterMs: 1100,
    primaryMapIds: ["m", "s"],
    hiddenMapIds: [],
  },
  {
    id: "parabox",
    anchorLine: "Kai：不。那是他在推他自己。",
    level: parseLevel({
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW",
          ],
        },
        {
          id: "inner",
          tiles: [
            "WWW",
            "...",
            "WWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "player", id: "B", map: "m", position: { x: 1, y: 3 } },
        { type: "parabox", id: "pb", map: "m", position: { x: 4, y: 2 }, target: "inner" },
      ],
      conditions: [],
    }),
    inputs: [E, E, E, E, E, W],
    stepMs: 420,
    holdAfterMs: 1000,
    primaryMapIds: ["m"],
    hiddenMapIds: ["inner"],
  },
  {
    id: "loop-echo",
    anchorLine: "Kai：所以他走到了最后。",
    level: parseLevel({
      maps: [
        {
          id: "m",
          tiles: [
            "WWWWWWW",
            "W.....W",
            "W.....W",
            "W.....W",
            "WWWWWWW",
          ],
        },
        {
          id: "t",
          tiles: [
            "WWW",
            "...",
            "WWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 1 } },
        { type: "player", id: "B", map: "m", position: { x: 2, y: 3 } },
        { type: "parabox", id: "p", map: "m", position: { x: 4, y: 1 }, target: "t" },
        { type: "clone", id: "c", map: "m", position: { x: 4, y: 3 }, of: "p" },
      ],
      conditions: [],
    }),
    inputs: [E, E, E, E, W, W],
    stepMs: 400,
    holdAfterMs: 950,
    primaryMapIds: ["m"],
    hiddenMapIds: ["t"],
  },
  {
    id: "first-level",
    anchorLine: "Kai：他们知道你会回来。",
    level: parseLevel({
      maps: [
        {
          id: "1",
          tiles: [
            "WWWWWWWWW",
            "W..W...WW",
            "W..W..W.W",
            "W.......W",
            "W..W....W",
            "W..W....W",
            "WWWWWWWWW",
          ],
        },
      ],
      objects: [
        { type: "player", id: "A", position: { x: 1, y: 1 } },
        { type: "player", id: "B", position: { x: 5, y: 4 } },
        { type: "flag", id: "a", position: { x: 7, y: 2 } },
        { type: "flag", id: "b", position: { x: 3, y: 3 } },
      ],
      conditions: [
        { type: "match", player: "A", flag: "a" },
        { type: "match", player: "B", flag: "b" },
      ],
    }),
    inputs: [S, S, E, E, E, E, E, E, N, W, W, W, N, W],
    stepMs: 280,
    holdAfterMs: 1200,
    primaryMapIds: ["1"],
    hiddenMapIds: [],
  },
];
