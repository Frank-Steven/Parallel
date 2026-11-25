import { describe, expect, it } from "vitest";
import type { Vec2 } from "../core/direction";
import { findPathToRegion } from "./way-finder";
import { matchGrid, planWalk, straightPath, taperPath } from "./grid-match";

/**
 * 地图与公共网格匹配的回归：黑场走位的两头（进入黑场分解起点、退出黑场
 * 分解终点）共用这一套构造。核心不变式：
 * - 落点 = BFS 验收过的终点格（+终点偏移），不是它前一格——终点格的
 *   避人/避墙验收才真正生效（错位一格 = 停墙/重叠的根源）；
 * - 收束点（逼近终点）距最后一步恰好一整步，且偏移已全量收敛；
 * - 偏移沿途线性收敛，全程无跳变。
 */

const close = (p: Vec2, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x, 10);
  expect(p.y).toBeCloseTo(y, 10);
};

describe("matchGrid", () => {
  it("整数位置：偏移为 0", () => {
    const m = matchGrid({ x: 3, y: 5 });
    expect(m.cell).toEqual({ x: 3, y: 5 });
    expect(m.offset).toEqual({ x: 0, y: 0 });
  });

  it("小数位置：最近格 + 残余偏移（cell + offset 恒等于原位置）", () => {
    const m = matchGrid({ x: 3.2, y: 4.7 });
    expect(m.cell).toEqual({ x: 3, y: 5 });
    close(m.offset, 0.2, -0.3);
    close({ x: m.cell.x + m.offset.x, y: m.cell.y + m.offset.y }, 3.2, 4.7);
  });

  it("负数坐标同样分解", () => {
    const m = matchGrid({ x: -2.4, y: -0.6 });
    close({ x: m.cell.x + m.offset.x, y: m.cell.y + m.offset.y }, -2.4, -0.6);
    expect(Math.abs(m.offset.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(m.offset.y)).toBeLessThanOrEqual(0.5);
  });
});

describe("taperPath", () => {
  it("起点偏移 → 终点偏移沿途线性收敛，末步偏移完全收敛", () => {
    const cells = [
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 3, y: 0 },
    ];
    const path = taperPath(cells, { x: 0.3, y: 0 }, { x: -0.2, y: 0.1 });
    close(path[0], 1 + 0.3 * (2 / 3) + -0.2 * (1 / 3), 0 + 0.1 / 3);
    close(path[2], 3 - 0.2, 0.1);
  });

  it("恒等收敛（startOff = endOff）：偏移恒定", () => {
    const path = taperPath(
      [
        { x: 1, y: 2 },
        { x: 2, y: 2 },
      ],
      { x: 0.2, y: -0.3 },
      { x: 0.2, y: -0.3 },
    );
    close(path[0], 1.2, 1.7);
    close(path[1], 2.2, 1.7);
  });
});

describe("planWalk", () => {
  const at = (x: number, y: number) => matchGrid({ x, y });

  it("空路径 + 整数位置 + 范围站位：原地不动", () => {
    const plan = planWalk([], at(2, 3), null);
    expect(plan.path).toEqual([]);
    expect(plan.finalStep).toBeNull();
    expect(plan.destination).toEqual({ x: 2, y: 3 });
    expect(plan.waiting).toEqual({ x: 2, y: 3 });
  });

  it("空路径 + 点站位：滑步修正扣留为最后一步", () => {
    const plan = planWalk([], at(2.3, 3), matchGrid({ x: 2.5, y: 3.5 }));
    expect(plan.path).toEqual([]);
    close(plan.finalStep!, 2.5, 3.5);
    close(plan.destination, 2.5, 3.5);
  });

  it("空路径 + 已在精确点：不动", () => {
    const plan = planWalk([], at(2.5, 3.5), matchGrid({ x: 2.5, y: 3.5 }));
    expect(plan.finalStep).toBeNull();
  });

  it("单步路径：整步扣留（走位阶段原地等待）", () => {
    const plan = planWalk([{ x: 3, y: 0 }], at(2, 0), null);
    expect(plan.path).toEqual([]);
    expect(plan.finalStep).toEqual({ x: 3, y: 0 });
    expect(plan.destination).toEqual({ x: 3, y: 0 });
    expect(plan.waiting).toEqual({ x: 2, y: 0 });
  });

  it("多步路径（整数终点）：落点是 BFS 终点格本身，收束点差一整步", () => {
    const cells = [
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 3, y: 0 },
    ];
    const plan = planWalk(cells, at(0, 0), null);
    // 落点 = BFS 验收过的终点格（不是它前一格——错位一格的回归）
    expect(plan.finalStep).toEqual({ x: 3, y: 0 });
    expect(plan.destination).toEqual({ x: 3, y: 0 });
    // 收束点 = 倒数第二格，距最后一步恰好一整步
    expect(plan.waiting).toEqual({ x: 2, y: 0 });
    expect(plan.path[plan.path.length - 1]).toEqual({ x: 2, y: 0 });
    expect(plan.path).toHaveLength(2);
  });

  it("多步路径（小数精确终点）：收束点偏移全量收敛，最后一步整齐一整步", () => {
    const cells = [
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 3, y: 0 },
    ];
    const plan = planWalk(cells, at(0.2, 0), matchGrid({ x: 3.4, y: 0.2 }));
    // 落点 = 精确目标
    close(plan.finalStep!, 3.4, 0.2);
    close(plan.destination, 3.4, 0.2);
    // 收束点 = 倒数第二格 + 终点偏移（偏移全量收敛）
    const waiting = plan.path[plan.path.length - 1];
    close(waiting, 2.4, 0.2);
    // 最后一步恰好一整步（而非带残余偏移的微步）
    close(
      { x: plan.finalStep!.x - waiting.x, y: plan.finalStep!.y - waiting.y },
      1,
      0,
    );
  });

  it("终点偏移：BFS 终点格 + 偏移 = 精确目标（点站位落位逐像素对齐）", () => {
    // 模拟世界排布镜像槽位布局：出生点带小数（地图网格与公共网格错位）
    const spawn = { x: 10.3, y: 7.6 };
    const open = () => false;
    const region = {
      minX: Math.round(spawn.x),
      minY: Math.round(spawn.y),
      maxX: Math.round(spawn.x),
      maxY: Math.round(spawn.y),
    };
    const cells = findPathToRegion(open, { x: 5, y: 8 }, region, []);
    const plan = planWalk(cells, matchGrid({ x: 5, y: 8 }), matchGrid(spawn));
    close(plan.destination, spawn.x, spawn.y);
    close(plan.finalStep!, spawn.x, spawn.y);
  });
});

describe("straightPath", () => {
  it("恒等收敛：偏移恒定，角色留在原网格线上直出", () => {
    const path = straightPath({ x: 3.2, y: 5.7 }, { x: 8, y: 5.7 });
    expect(path.map((p) => p.y)).toEqual([5.7, 5.7, 5.7, 5.7, 5.7].map((y) => y));
    path.forEach((p, i) => close(p, 4.2 + i, 5.7));
  });

  it("向左直出", () => {
    const path = straightPath({ x: 5, y: 2 }, { x: 1, y: 2 });
    expect(path).toEqual([
      { x: 4, y: 2 },
      { x: 3, y: 2 },
      { x: 2, y: 2 },
      { x: 1, y: 2 },
    ]);
  });

  it("已在终点列：空路径", () => {
    expect(straightPath({ x: 3, y: 1 }, { x: 3, y: 1 })).toEqual([]);
  });
});

describe("两人互换站位的顺序预留（重叠回归）", () => {
  it("后规划者绕开先规划者的落点与收束等待位，落点/等待位互不重叠", () => {
    const target = (x: number) => ({ minX: x, minY: 0, maxX: x, maxY: 0 });
    const plans: { destination: Vec2; waiting: Vec2 }[] = [];
    const reserved = new Set<string>();
    const key = (p: Vec2) => `${Math.round(p.x)},${Math.round(p.y)}`;
    // A 在 (0,0) → (2,0)，B 在 (2,0) → (0,0)：按编制顺序先计划先占
    for (const [from, to] of [
      [{ x: 0, y: 0 }, { x: 2, y: 0 }],
      [{ x: 2, y: 0 }, { x: 0, y: 0 }],
    ] as const) {
      const blocked = (x: number, y: number) => reserved.has(`${x},${y}`);
      const cells = findPathToRegion(blocked, from, target(to.x), []);
      const plan = planWalk(cells, matchGrid(from), matchGrid(to));
      plans.push(plan);
      reserved.add(key(plan.destination));
      reserved.add(key(plan.waiting));
    }
    const [a, b] = plans;
    // 落点互不重叠
    expect(key(a.destination)).not.toBe(key(b.destination));
    // B 的收束等待位不占 A 的落点（A 落位时 B 不在那里等着）
    expect(key(b.waiting)).not.toBe(key(a.destination));
    expect(key(b.destination)).not.toBe(key(a.waiting));
    // 各自落点就是自己的目标
    close(a.destination, 2, 0);
    close(b.destination, 0, 0);
  });
});
