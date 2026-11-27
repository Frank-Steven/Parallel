import { describe, expect, it } from "vitest";
import { assignBoxColors, BOX_COLOR, PLAYER_COLORS } from "./theme";

describe("箱子身份配色", () => {
  it("唯一箱子与玩家、彼此不撞色", () => {
    const boxes = ["b0", "b1", "b2", "b3", "b4"];
    const colors = assignBoxColors(2, boxes, new Set(boxes));
    const values = boxes.map((id) => colors.get(id)!);
    expect(new Set(values).size).toBe(boxes.length);
    expect(values).not.toContain(PLAYER_COLORS[0]);
    expect(values).not.toContain(PLAYER_COLORS[1]);
  });

  it("无引用箱子使用中性色", () => {
    const colors = assignBoxColors(2, ["s1_X", "spare"], new Set(["s1_X"]));
    expect(colors.get("s1_X")).not.toBe(BOX_COLOR);
    expect(colors.get("spare")).toBe(BOX_COLOR);
  });

  it("唯一箱子优先保持原色位", () => {
    // 2 玩家 + 5 箱子，唯一箱子是前两个：原色位不变
    const boxes = ["s1_X", "s1_Y", "b0", "b1", "b2"];
    const colors = assignBoxColors(2, boxes, new Set(["s1_X", "s1_Y"]));
    expect(colors.get("s1_X")).toBe(PLAYER_COLORS[2]);
    expect(colors.get("s1_Y")).toBe(PLAYER_COLORS[3]);
    expect(colors.get("b2")).toBe(BOX_COLOR);
  });

  it("条件引用的 parabox/clone 也参与唯一箱子配色", () => {
    const colors = assignBoxColors(2, ["p", "c", "O1"], new Set(["p", "c"]));
    expect(colors.get("p")).not.toBe(BOX_COLOR);
    expect(colors.get("c")).not.toBe(BOX_COLOR);
    expect(colors.get("p")).not.toBe(colors.get("c"));
    expect(colors.get("O1")).toBe(BOX_COLOR);
  });

  it("色位绕回时退回未占用色，仍不撞色", () => {
    const boxes = Array.from({ length: 9 }, (_, i) => `b${i}`);
    const colors = assignBoxColors(2, boxes, new Set(boxes));
    const values = boxes.map((id) => colors.get(id)!);
    expect(new Set(values).size).toBe(boxes.length);
    expect(values).not.toContain(PLAYER_COLORS[0]);
    expect(values).not.toContain(PLAYER_COLORS[1]);
  });
});
