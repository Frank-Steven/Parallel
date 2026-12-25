import { describe, expect, it } from "vitest";
import {
  charsClearedBottom,
  computeInterIslandPaddingPx,
  computeLineOpacity,
  HANDOFF_BUFFER_CELLS,
  POEM,
  sprintSpeedScale,
} from "./end-poem";

describe("EndPoem 全篇双端淡入淡出与单屏间距计算", () => {
  it("computeLineOpacity 同时支持底缘渐进淡入与顶缘渐进淡出", () => {
    const areaTop = 0;
    const areaHeight = 600;
    const cellPx = 40; // fadeRange = 2.6 * 40 = 104px

    // 刚进入底缘下方：完全透明
    expect(computeLineOpacity(610, 30, areaTop, areaHeight, cellPx, 1)).toBe(0);
    // 底缘渐进中点：半透明
    const bottomMid = computeLineOpacity(548, 30, areaTop, areaHeight, cellPx, 1);
    expect(bottomMid).toBeGreaterThan(0.35);
    expect(bottomMid).toBeLessThan(0.65);
    // 屏幕中央：全亮
    expect(computeLineOpacity(300, 30, areaTop, areaHeight, cellPx, 1)).toBe(1);
    // 接近顶缘渐进淡出：半透明
    const topMid = computeLineOpacity(22, 30, areaTop, areaHeight, cellPx, 1);
    expect(topMid).toBeGreaterThan(0.35);
    expect(topMid).toBeLessThan(0.65);
    // 完全滚出顶缘：透明
    expect(computeLineOpacity(-40, 30, areaTop, areaHeight, cellPx, 1)).toBe(0);
    // 居中演岛期间柔和压暗系数生效
    expect(computeLineOpacity(300, 30, areaTop, areaHeight, cellPx, 0.35)).toBeCloseTo(0.35, 3);
  });

  it("computeInterIslandPaddingPx 保证桌面与竖屏下相邻两岛边界间距均 ≥ 一屏高 + 赶场缓冲", () => {
    const cellPx = 40;
    const stanzaPx = 220; // 约 5.5 格文字

    // 桌面 16:9（视口 14 格 = 560px）
    const desktopPad = computeInterIslandPaddingPx(stanzaPx, 560, cellPx);
    expect(stanzaPx + desktopPad * 2).toBeGreaterThanOrEqual(560 + HANDOFF_BUFFER_CELLS * cellPx);

    // 竖屏移动端（视口 22 格 = 880px）
    const portraitPad = computeInterIslandPaddingPx(stanzaPx, 880, cellPx);
    expect(portraitPad).toBeGreaterThan(desktopPad);
    expect(stanzaPx + portraitPad * 2).toBeGreaterThanOrEqual(880 + HANDOFF_BUFFER_CELLS * cellPx);

    // 若两岛间诗段本身已超过视口+缓冲，不再额外硬拉留白
    expect(computeInterIslandPaddingPx(1200, 560, cellPx)).toBe(0);
  });

  it("sprintSpeedScale 遵循 Stage 节拍语义（越小越快），加速时更小", () => {
    const s1 = sprintSpeedScale(1);
    const s4 = sprintSpeedScale(4);
    expect(s1).toBeLessThan(1);
    expect(s4).toBeLessThan(s1);
    expect(s4).toBeGreaterThan(0);
  });

  it("charsClearedBottom 仅在全部角色越过屏幕底缘后返回 true", () => {
    expect(charsClearedBottom([{ x: 0, y: 12 }, { x: 8, y: 16 }], 14)).toBe(false);
    expect(charsClearedBottom([{ x: 0, y: 15 }, { x: 8, y: 16 }], 14)).toBe(true);
  });

  it("POEM 去除跳戏的 Minecraft 专有词并完整保留编排锚点与收尾结构", () => {
    expect(POEM).not.toMatch(/矿工|白色的方块|牛奶和爱|烧沸自己的行星|太阳之父|DNA/);
    expect(POEM).not.toMatch(/把光落在|森林叠在/);
    const lines = POEM.split("\n").map((l) => l.trim()).filter(Boolean);
    expect(lines[0]).toBe("终末之诗");
    expect(lines).toContain("（一起）");
    expect(lines).toContain("醒来。");
    expect(lines[lines.length - 1]).toContain("献");
    expect(lines.length).toBeGreaterThanOrEqual(150);
    expect(lines.length).toBeLessThanOrEqual(205);

    const choreoAnchors = [
      "Albert：现在，把手放回键盘。",
      "Kai：再往回走。",
      "Kai：宇宙说：我看见你。",
      "Kai：游戏结束了。",
    ];
    let prev = -1;
    for (const anchor of choreoAnchors) {
      const idx = lines.indexOf(anchor);
      expect(idx, `缺少编排锚点：${anchor}`).toBeGreaterThan(prev);
      prev = idx;
    }
  });
});
