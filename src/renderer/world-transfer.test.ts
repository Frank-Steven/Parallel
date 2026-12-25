import { describe, expect, it } from "vitest";
import { settleTransferRestTarget } from "./world";

describe("传送动画收尾目标结算", () => {
  it("无新目标或与落点一致时清目标停稳；有新目标时保留继续补间不卡死", () => {
    expect(settleTransferRestTarget(undefined, { x: 3, y: 4 })).toBeUndefined();
    expect(settleTransferRestTarget({ x: 3.0002, y: 4 }, { x: 3, y: 4 })).toBeUndefined();
    const newer = { x: 7, y: 4 };
    expect(settleTransferRestTarget(newer, { x: 3, y: 4 })).toBe(newer);
  });
});
