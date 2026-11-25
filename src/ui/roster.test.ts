import { describe, expect, it } from "vitest";
import { IDENTITY_ORIENTATION } from "../core/direction";
import type { Orientation } from "../core/direction";
import type { Rect } from "../renderer/geometry";
import { Character } from "./character";
import type { CharacterSpec } from "./character";
import { findEdgeEntry, pickStation, planRoster } from "./roster";

/**
 * 编制差分与进出场规划的回归：转场四步之二的全部决策（谁留任/谁退场/
 * 谁进场、进场落点与短路入口）都在这里，改动转场编排不应改变这些结论。
 */

function spec(id: string, target: Rect, orientation?: Orientation): CharacterSpec {
  return {
    id,
    spawn: { x: target.minX, y: target.minY },
    target,
    region: target,
    orientation,
  };
}

const point = (x: number, y: number): Rect => ({ minX: x, minY: y, maxX: x, maxY: y });

describe("planRoster", () => {
  const identity = () => IDENTITY_ORIENTATION;

  it("同 id 同朝向 = 留任：连续存在，范围/脚步就地更新", () => {
    const char = new Character("A", spec("A", point(0, 0)), 0);
    char.stepInterval = 90;
    const plan = planRoster([char], [spec("A", point(3, 3))], identity, () => 0);
    expect(plan.members.map((m) => m.char)).toEqual([char]);
    expect(plan.exits).toEqual([]);
    expect(plan.entrances).toEqual([]);
    expect(char.stepInterval).toBe(180); // 未指定恢复默认
    expect(char.region).toEqual(point(3, 3));
  });

  it("同 id 不同朝向 = 换角色：旧角色退场携带替代者，沿用旧配色", () => {
    const char = new Character("B", spec("B", point(0, 0)), 0);
    const mirrored: Orientation = { rotation: 0, mirrored: true };
    const plan = planRoster(
      [char],
      [spec("B", point(3, 3), mirrored)],
      identity,
      () => 0xaabbcc,
    );
    expect(plan.exits).toHaveLength(1);
    expect(plan.exits[0].char).toBe(char);
    expect(plan.exits[0].replacement).toBe(plan.entrances[0]);
    expect(plan.entrances[0].char.id).toBe("B");
    expect(plan.entrances[0].char.color).toBe(0xaabbcc);
    expect(plan.entrances[0].char.held).toBe(true);
    expect(plan.entrances[0].char.offstage).toBe(true);
    // 替代者也在新编制里（held，等旧实例走出画面后进场）
    expect(plan.members.map((m) => m.char)).toEqual([plan.entrances[0].char]);
  });

  it("纯删减 = 退场（无替代者）；编制外的新 id = 新进场", () => {
    const a = new Character("A", spec("A", point(0, 0)), 0);
    const b = new Character("B", spec("B", point(1, 1)), 1);
    const plan = planRoster([a, b], [spec("A", point(2, 2)), spec("C", point(4, 4))], identity, () => 0);
    expect(plan.exits).toEqual([{ char: b, replacement: null }]);
    expect(plan.entrances).toHaveLength(1);
    expect(plan.entrances[0].char.id).toBe("C");
    // members 保持编制顺序（走位按数组下标配对 spec）
    expect(plan.members.map((m) => m.char.id)).toEqual(["A", "C"]);
  });

  it("朝向未同步过的角色（orientationOf 无记录）按不旋转不镜像处理", () => {
    const char = new Character("A", spec("A", point(0, 0)), 0);
    const plan = planRoster([char], [spec("A", point(3, 3))], () => undefined, () => 0);
    expect(plan.exits).toEqual([]);
    expect(plan.members.map((m) => m.char)).toEqual([char]);
  });
});

describe("pickStation", () => {
  it("点站位：返回精确点（不做占位检查）", () => {
    const spot = pickStation(spec("A", { minX: 2.5, minY: 3.5, maxX: 2.5, maxY: 3.5 }), () => true);
    expect(spot).toEqual({ x: 2.5, y: 3.5 });
  });

  it("范围站位：取中心格；被占时取范围内离中心最近的空格", () => {
    const target = { minX: 0, minY: 0, maxX: 4, maxY: 4 };
    expect(pickStation(spec("A", target), () => false)).toEqual({ x: 2, y: 2 });
    expect(pickStation(spec("A", target), (c) => c.x === 2 && c.y === 2)).toEqual({ x: 1, y: 2 });
  });
});

describe("findEdgeEntry", () => {
  const open = () => false;
  const view: Rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  const query = (overrides: Partial<Parameters<typeof findEdgeEntry>[0]>) => ({
    blocked: open,
    view,
    station: { x: 3, y: 5 },
    target: point(3, 5),
    taken: () => false,
    others: [],
    preferredSide: -1 as const,
    maxSteps: 6,
    ...overrides,
  });

  it("首选侧短路可达：从视野边缘外一格直线走进来", () => {
    const found = findEdgeEntry(query({}));
    expect(found).not.toBeNull();
    expect(found!.entry).toEqual({ x: -1, y: 5 });
    expect(found!.path).toHaveLength(4);
  });

  it("首选侧太远时回退另一侧（换角色从右出、站位靠左）", () => {
    const found = findEdgeEntry(query({ preferredSide: 1 }));
    // 右缘入口 11 → 站位 3 需 8 步 > 6，回退左缘 4 步
    expect(found!.entry).toEqual({ x: -1, y: 5 });
  });

  it("两侧都超步数上限：仍取最短可行入口（入场必须从屏幕外走进来）", () => {
    const found = findEdgeEntry(query({ maxSteps: 2 }));
    expect(found).not.toBeNull();
    expect(found!.entry).toEqual({ x: -1, y: 5 });
    expect(found!.path).toHaveLength(4);
  });

  it("站位完全不可达：返回 null（调用方回退为随黑场淡入）", () => {
    expect(findEdgeEntry(query({ blocked: () => true }))).toBeNull();
  });

  it("最近的入口格被占：沿边缘取次近格", () => {
    const found = findEdgeEntry(query({ taken: (c) => c.x === -1 && c.y === 5 }));
    expect(found!.entry.x).toBe(-1);
    expect([4, 6]).toContain(found!.entry.y);
    expect(found!.path.length).toBeLessThanOrEqual(6);
  });

  it("站位贴近揭示视野顶/底时，入口扫描不越出边缘范围", () => {
    const found = findEdgeEntry(query({ station: { x: 3, y: 0 }, target: point(3, 0) }));
    expect(found!.entry).toEqual({ x: -1, y: 0 });
  });
});
