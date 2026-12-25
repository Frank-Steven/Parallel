import { describe, expect, it } from "vitest";
import { settleTransferRestTarget, transferFacingPose, transferOrientationsFor } from "./world";
import { IDENTITY_ORIENTATION, composeOrientation, inverseOrientation } from "../core/direction";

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

  it("出旋转悖论箱：外图分身视朝向全程恒定（窗内朝左→出箱仍朝左，不额外从正立转过去）", () => {
    // 7-4 场景：boxO = rotation 1，窗内 prevO = rotation 0，规则出箱 toO = rotation 3
    const box = { mapId: "m", target: "t", orientation: O(1) };
    const prevO = O(0), toO = O(3);
    const spec = transferOrientationsFor(prevO, toO, "t", "m", box);
    // 外图分身：from = compose(prevO, inv(boxO)) = O(3)，to = O(3) → 全程 rotZ 不变、scaleX 恒为 1
    expect(spec.ghost.from).toEqual(O(3));
    expect(spec.ghost.to).toEqual(O(3));
    for (const e of [0, 0.25, 0.5, 0.75, 1]) {
      const p = transferFacingPose(spec.ghost.from, spec.ghost.to, e);
      expect(p.rotZ).toBeCloseTo(-3 * Math.PI / 2, 10); // -3π/2 与 setFacing(O(3)) 完全一致
      expect(p.scaleX).toBe(1);
    }
    // 内图原体：保持内图局部 prevO 常量
    expect(spec.mesh.from).toEqual(prevO);
    expect(spec.mesh.to).toEqual(prevO);
  });

  it("进旋转悖论箱：外图原体缩进窗时匹配窗内视朝向，内图分身保持内图 toO 常量", () => {
    const box = { mapId: "m", target: "t", orientation: O(1) };
    const spec = transferOrientationsFor(O(0), O(1), "m", "t", box);
    // mesh 在外图：prevO O(0) → 目标在窗内视朝向 compose(O(1), inv(O(1))) = O(0) → 同样无需额外转
    expect(spec.mesh.from).toEqual(O(0));
    expect(spec.mesh.to).toEqual(O(0));
    // ghost 在内图：内图局部 toO = O(1) 常量
    expect(spec.ghost.from).toEqual(O(1));
    expect(spec.ghost.to).toEqual(O(1));
  });

  it("传送门/非容器跨图回退 prev→to，IDENTITY 常量插值不动", () => {
    const s = transferOrientationsFor(O(1), O(1), "m", "m");
    expect(s.ghost.from).toEqual(O(1));
    expect(IDENTITY_ORIENTATION.rotation).toBe(0);
  });

  it("全部 8×8（含镜像）悖论箱进出：窗内视朝向与规则目标朝向一致，两侧均无需额外旋转或镜像翻转", () => {
    const allO: O[] = [0, 1, 2, 3].flatMap((r) => [
      O(r as 0 | 1 | 2 | 3, false),
      O(r as 0 | 1 | 2 | 3, true),
    ]);
    for (const boxO of allO) {
      const box = { mapId: "m", target: "t", orientation: boxO };
      for (const prevO of allO) {
        // 出箱：规则 exitOrientation = compose(prevO, inv(boxO))，与 ghost.from 严格相等 → 两端相等无插值
        const outSpec = transferOrientationsFor(prevO, composeOrientation(prevO, inverseOrientation(boxO)), "t", "m", box);
        expect(outSpec.ghost.from).toEqual(outSpec.ghost.to);
        expect(outSpec.mesh.from).toEqual(outSpec.mesh.to);
        // 进箱：规则 enterOrientation = compose(prevO, boxO)，mesh.to = compose(toO, inv(boxO)) = prevO → 无需翻转
        const toO = composeOrientation(prevO, boxO);
        const inSpec = transferOrientationsFor(prevO, toO, "m", "t", box);
        expect(inSpec.mesh.from).toEqual(inSpec.mesh.to);
        expect(inSpec.mesh.to).toEqual(prevO);
        expect(inSpec.ghost.from).toEqual(inSpec.ghost.to);
      }
    }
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
