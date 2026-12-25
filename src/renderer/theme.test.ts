import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  assignIdentityColors,
  BOX_COLOR,
  colorDistance,
  IDENTITY_MIN_COLOR_DIST,
  makeParabox,
  MAP_TINTS,
  PLAYER_COLORS,
  paraboxSeriesColor,
} from "./theme";
import {
  applyOrientation,
  DIRECTION_DELTAS,
  DIRECTIONS,
  inverseOrientation,
} from "../core/direction";
import type { Orientation } from "../core/direction";

const LEVELS_DIR = join(import.meta.dirname, "../../levels");
const IDENTITY_CONDITIONS = new Set(["match", "entity-cut", "enter-oracle"]);

function hueOf(color: number): number {
  const hsl = { h: 0, s: 0, l: 0 };
  new THREE.Color(color).getHSL(hsl, THREE.SRGBColorSpace);
  return hsl.h * 360;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

describe("身份颜色感知距离", () => {
  it("颜色距离对称且同一颜色为 0", () => {
    expect(colorDistance(0xffd166, 0xffd166)).toBe(0);
    expect(colorDistance(0xffd166, 0x64dfdf)).toBeCloseTo(
      colorDistance(0x64dfdf, 0xffd166),
      10,
    );
    expect(colorDistance(0xffd166, 0xf4a261)).toBeLessThan(
      IDENTITY_MIN_COLOR_DIST,
    );
  });

  it("不与玩家色相近的原色位仍优先沿用（1 玩家时第 2 箱色位取青）", () => {
    const colors = assignIdentityColors({
      playerColors: [PLAYER_COLORS[0]],
      boxIds: ["b0"],
      paraboxEntries: [],
      uniqueIds: new Set(["b0"]),
      mapTintOf: () => MAP_TINTS[0],
    });
    expect(colors.get("b0")).toBe(PLAYER_COLORS[1]);
  });

  it("黄玩家旁的默认橙色唯一箱会避开黄玩家（最小感知距离 ≥ 阈值）", () => {
    const colors = assignIdentityColors({
      playerColors: [0xffd166, 0x64dfdf],
      boxIds: ["O1"],
      paraboxEntries: [],
      uniqueIds: new Set(["O1"]),
      mapTintOf: () => MAP_TINTS[0],
    });
    const c = colors.get("O1")!;
    expect(c).not.toBe(PLAYER_COLORS[2]);
    expect(colorDistance(c, 0xffd166)).toBeGreaterThanOrEqual(
      IDENTITY_MIN_COLOR_DIST,
    );
  });

  it("青玩家与青绿地图悖论盒拉开感知距离，同时父箱与克隆仍同系列色相", () => {
    const colors = assignIdentityColors({
      playerColors: [0xffd166, 0x64dfdf],
      boxIds: [],
      paraboxEntries: [
        { id: "p", target: "t", clone: false },
        { id: "c", target: "t", clone: true },
      ],
      uniqueIds: new Set(["p", "c"]),
      mapTintOf: () => MAP_TINTS[1],
    });
    const p = colors.get("p")!;
    const c = colors.get("c")!;
    expect(colorDistance(p, 0x64dfdf)).toBeGreaterThanOrEqual(
      IDENTITY_MIN_COLOR_DIST,
    );
    expect(colorDistance(p, 0xffd166)).toBeGreaterThanOrEqual(
      IDENTITY_MIN_COLOR_DIST,
    );
    expect(hueDistance(hueOf(p), hueOf(c))).toBeLessThan(2);
  });

  it("paraboxSeriesColor 基础色相严格沿用地图染色（显式 sRGB），槽位互异", () => {
    for (const tint of MAP_TINTS) {
      const series = [0, 1, 2, 3].map((v) => paraboxSeriesColor(tint, v));
      expect(new Set(series).size).toBe(4);
      for (const c of series) {
        expect(hueDistance(hueOf(c), hueOf(tint))).toBeLessThan(2);
      }
    }
  });
});

describe("全部关卡的身份配色契约", () => {
  it("玩家/唯一普通箱/不同悖论盒系列两两色差 ≥ 阈值，同系列同色相，未引用普通箱中性色", () => {
    const manifest = JSON.parse(
      readFileSync(join(LEVELS_DIR, "index.json"), "utf8"),
    ) as { chapters: { levels: string[] }[] };
    const files = manifest.chapters.flatMap((chapter) => chapter.levels);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const level = JSON.parse(
        readFileSync(join(LEVELS_DIR, file), "utf8"),
      ) as {
        maps: { id: string }[];
        objects: {
          id: string;
          type: string;
          target?: string;
          of?: string;
          cut?: boolean;
        }[];
        conditions: { type: string; player?: string }[];
      };
      const objects = level.objects.filter((o) => o.cut !== true);
      const players = objects.filter((o) => o.type === "player");
      const playerColors = players.map(
        (_, i) => PLAYER_COLORS[i % PLAYER_COLORS.length],
      );
      const uniqueIds = new Set(
        level.conditions
          .filter((c) => IDENTITY_CONDITIONS.has(c.type) && c.player !== undefined)
          .map((c) => c.player!),
      );
      const parentTarget = new Map(
        objects
          .filter((o) => o.type === "parabox")
          .map((o) => [o.id, o.target!]),
      );
      const paraboxEntries = objects
        .filter((o) => o.type === "parabox" || o.type === "clone")
        .map((o) => ({
          id: o.id,
          target:
            o.type === "clone" ? parentTarget.get(o.of!)! : o.target!,
          clone: o.type === "clone",
        }));
      const mapTintOf = (mapId: string) => {
        const idx = level.maps.findIndex((m) => m.id === mapId);
        return MAP_TINTS[Math.max(0, idx) % MAP_TINTS.length];
      };

      const boxIds = objects.filter((o) => o.type === "box").map((o) => o.id);
      const colors = assignIdentityColors({
        playerColors,
        boxIds,
        paraboxEntries,
        uniqueIds,
        mapTintOf,
      });

      // 同族 hue 一致、族内被引用成员色值互异，且系列色相与地图染色相差不多
      const famHue = new Map<string, number>();
      for (const e of paraboxEntries) {
        const hex = colors.get(e.id)!;
        if (uniqueIds.has(e.id)) {
          const prev = famHue.get(e.target);
          if (prev !== undefined) {
            expect(hueDistance(hueOf(hex), prev)).toBeLessThan(2);
          } else {
            famHue.set(e.target, hueOf(hex));
          }
        }
      }
      for (const target of new Set(paraboxEntries.map((e) => e.target))) {
        const shown = paraboxEntries.filter(
          (e) => e.target === target && uniqueIds.has(e.id),
        );
        const hexes = new Set(shown.map((e) => colors.get(e.id)!));
        expect(hexes.size).toBe(shown.length);
        const tintH = hueOf(mapTintOf(target));
        for (const e of shown) {
          expect(hueDistance(hueOf(colors.get(e.id)!), tintH)).toBeLessThan(36);
        }
      }

      for (const id of boxIds) {
        if (!uniqueIds.has(id)) expect(colors.get(id)).toBe(BOX_COLOR);
      }

      // 收集身份持有者：玩家各自一族、每个唯一普通箱一族、每个目标 parabox 家族一族
      const holders: { hex: number; family: string; label: string }[] = [];
      players.forEach((p, i) =>
        holders.push({
          hex: playerColors[i],
          family: `player:${p.id}`,
          label: `player ${p.id}`,
        }),
      );
      for (const id of boxIds) {
        if (uniqueIds.has(id)) {
          holders.push({
            hex: colors.get(id)!,
            family: `box:${id}`,
            label: `box ${id}`,
          });
        }
      }
      for (const e of paraboxEntries) {
        if (uniqueIds.has(e.id)) {
          holders.push({
            hex: colors.get(e.id)!,
            family: `parabox:${e.target}`,
            label: `${e.clone ? "clone" : "parabox"} ${e.id}`,
          });
        }
      }

      for (let i = 0; i < holders.length; i++) {
        for (let j = i + 1; j < holders.length; j++) {
          if (holders[i].family === holders[j].family) continue;
          expect(
            colorDistance(holders[i].hex, holders[j].hex),
            `${file}: ${holders[i].label} 与 ${holders[j].label} 颜色过近`,
          ).toBeGreaterThanOrEqual(IDENTITY_MIN_COLOR_DIST - 1e-6);
        }
        // 唯一箱/悖论盒身份色也与中性灰杂箱保持区分
        if (holders[i].family !== "player:") {
          expect(
            colorDistance(holders[i].hex, BOX_COLOR),
            `${file}: ${holders[i].label} 与中性灰杂箱颜色过近`,
          ).toBeGreaterThanOrEqual(IDENTITY_MIN_COLOR_DIST - 1e-6);
        }
      }
    }
  });
});

describe("旋转/镜像 parabox 观测窗朝向变换", () => {
  it("makeParabox 使用 DoubleSide 材质并把观测窗挂在 tilt/facing 层次下，全 8 种朝向与 exitSide 严格对齐", () => {
    const rig = makeParabox(true, 0x64dfdf);
    expect(rig.windowMat.side).toBe(THREE.DoubleSide);
    expect(rig.windowMesh.parent).toBe(rig.facing);

    const orientations: Orientation[] = [];
    for (const mirrored of [false, true]) {
      for (const rotation of [0, 1, 2, 3] as const) {
        orientations.push({ rotation, mirrored });
      }
    }

    for (const orientation of orientations) {
      const inv = inverseOrientation(orientation);
      rig.facing.rotation.z = (inv.mirrored ? 1 : -1) * inv.rotation * (Math.PI / 2);
      rig.facing.scale.x = inv.mirrored ? -1 : 1;
      rig.group.updateMatrixWorld(true);

      for (const innerDir of DIRECTIONS) {
        // 平面局部坐标：+x 东，+y 北（-z 世界）
        const innerDelta = DIRECTION_DELTAS[innerDir];
        const localPoint = new THREE.Vector3(innerDelta.x, -innerDelta.y, 0);
        const worldPoint = localPoint.applyMatrix4(rig.windowMesh.matrixWorld);
        const expectedOuter = applyOrientation(inv, innerDir);
        const expectedDelta = DIRECTION_DELTAS[expectedOuter];
        expect(worldPoint.x).toBeCloseTo(expectedDelta.x, 5);
        expect(worldPoint.z).toBeCloseTo(expectedDelta.y, 5);
      }
    }
  });
});
