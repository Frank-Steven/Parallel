import { describe, expect, it } from "vitest";
import { settleTransferRestTarget, transferFacingPose } from "./world";

type O = import("../core/direction").Orientation;
const O = (rotation: 0 | 1 | 2 | 3, mirrored = false): O => ({ rotation, mirrored });

describe("传送/悖论缩放朝向插值 transferFacingPose", () => {
  it("非镜像旋转首尾严格等于 setFacing 公式，中间平滑过渡", () => {
    const from = O(0, false), to = O(1, false);
    const start = transferFacingPose(from, to, 0);
    const end = transferFacingPose(from, to, 1);
    expect(start.rotZ).toBeCloseTo(0, 10);
    expect(start.scaleX).toBe(1);
    expect(end.rotZ).toBeCloseTo(-Math.PI / 2, 10); // 顺时针 1 次 → facing.rotation.z = -90°
    expect(end.scaleX).toBe(1);
    const mid = transferFacingPose(from, to, 0.5);
    expect(mid.rotZ).toBeCloseTo(-Math.PI / 4, 10);
  });

  it("镜像变化时 scale.x 平滑翻转且在终点精确到 ±1，角度取最短弧", () => {
    const from = O(0, false), to = O(2, true);
    expect(transferFacingPose(from, to, 0)).toEqual({ rotZ: 0, scaleX: 1 });
    const mid = transferFacingPose(from, to, 0.5);
    expect(mid.scaleX).toBeCloseTo(0, 10);
    const end = transferFacingPose(from, to, 1);
    // f1 mirrored: angle = +rotation*90° = +180°（或 -180° 同值），scaleX = -1
    expect(Math.abs(Math.cos(end.rotZ) + 1)).toBeLessThan(1e-10);
    expect(end.scaleX).toBe(-1);
  });

  it("parabox 容器朝向按其逆朝向公式插值，终点与 setOrientation 一致", () => {
    const from = O(1, false), to = O(3, false);
    const end = transferFacingPose(from, to, 1, true);
    // inverseOrientation(O(3)) = O(1)，非镜像 → rotZ = -1*PI/2
    expect(end.rotZ).toBeCloseTo(-Math.PI / 2, 10);
  });
});

describe("传送动画收尾目标结算", () => {
  it("无新目标或与落点一致时清目标停稳；有新目标时保留继续补间不卡死", () => {
    expect(settleTransferRestTarget(undefined, { x: 3, y: 4 })).toBeUndefined();
    expect(settleTransferRestTarget({ x: 3.0002, y: 4 }, { x: 3, y: 4 })).toBeUndefined();
    const newer = { x: 7, y: 4 };
    expect(settleTransferRestTarget(newer, { x: 3, y: 4 })).toBe(newer);
  });
});
