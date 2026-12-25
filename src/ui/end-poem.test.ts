import { describe, expect, it } from "vitest";
import { computeLineOpacity, POEM, splitKeepTail } from "./end-poem";

describe("EndPoem 全篇双端淡入淡出与中文防孤字排版", () => {
  it("computeLineOpacity 同时支持底缘渐进淡入与顶缘渐进淡出", () => {
    const areaTop = 0;
    const areaHeight = 600;
    const cellPx = 40; // fadeRange = 2.6 * 40 = 104px

    expect(computeLineOpacity(610, 30, areaTop, areaHeight, cellPx, 1)).toBe(0);
    const bottomMid = computeLineOpacity(548, 30, areaTop, areaHeight, cellPx, 1);
    expect(bottomMid).toBeGreaterThan(0.35);
    expect(bottomMid).toBeLessThan(0.65);
    expect(computeLineOpacity(300, 30, areaTop, areaHeight, cellPx, 1)).toBe(1);
    const topMid = computeLineOpacity(22, 30, areaTop, areaHeight, cellPx, 1);
    expect(topMid).toBeGreaterThan(0.35);
    expect(topMid).toBeLessThan(0.65);
    expect(computeLineOpacity(-40, 30, areaTop, areaHeight, cellPx, 1)).toBe(0);
    expect(computeLineOpacity(300, 30, areaTop, areaHeight, cellPx, 0.38)).toBeCloseTo(0.38, 3);
  });

  it("splitKeepTail 为长句绑定句末至少 2 个汉字+标点，彻底杜绝单字+句号孤行", () => {
    expect(splitKeepTail("Albert：他只是在同一个格子上，反复练习告别。")).toEqual({
      head: "Albert：他只是在同一个格子上，反复练习",
      tail: "告别。",
    });
    expect(splitKeepTail("Kai：不。")).toEqual({
      head: "",
      tail: "Kai：不。",
    });
    expect(splitKeepTail("——献给每一个同时按下同一个方向的人")).toEqual({
      head: "——献给每一个同时按下同一个方向",
      tail: "的人",
    });

    // 遍历整首 POEM 的每一非空行：拼接还原无损，且不可拆尾段不会只剩单字+标点
    for (const raw of POEM.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const { head, tail } = splitKeepTail(line);
      expect(head + tail).toBe(line);
      const nonPunctTail = tail.replace(/[。！？，、；：…—」』）]/g, "");
      expect(Array.from(nonPunctTail).length, `孤字风险: ${line}`).toBeGreaterThanOrEqual(2);
    }
  });
});
