import { describe, expect, it } from "vitest";
import { settleTransferRestTarget, transferFacingPose, transferOrientationsFor } from "./world";
import { IDENTITY_ORIENTATION } from "../core/direction";

type O = import("../core/direction").Orientation;
const O = (rotation: 0 | 1 | 2 | 3, mirrored = false): O => ({ rotation, mirrored });

describe("传送动画收尾目标结算", () => {
  it("无新目标或与落点一致时清目标停稳；有新目标时保留继续补间不卡死", () => {
    expect(settleTransferRestTarget(undefined, { x: 3, y: 4 })).toBeUndefined();
    expect(settleTransferRestTarget({ x: 3.0002, y: 4 }, { x: 3, y: 4 })).toBeUndefined();
    const newer = { x: 7, y: 4 };
    expect(settleTransferRestTarget(newer, { x: 3, y: 4 })).toBe(newer);
  });
});

describe("传送/悖论/传送门统一朝向规则：两侧全程恒定，不做额外旋转或镜像翻转", () => {
  const allO: O[] = [0, 1, 2, 3].flatMap((r) => [
    O(r as 0 | 1 | 2 | 3, false),
    O(r as 0 | 1 | 2 | 3, true),
  ]);

  it("全部 8×8 首末朝向组合下：mesh 恒为 prevO、ghost 恒为 toO，全程 rotZ/scaleX 不变", () => {
    for (const prevO of allO) {
      for (const toO of allO) {
        const spec = transferOrientationsFor(prevO, toO);
        expect(spec.mesh.from).toEqual(prevO);
        expect(spec.mesh.to).toEqual(prevO);
        expect(spec.ghost.from).toEqual(toO);
        expect(spec.ghost.to).toEqual(toO);
        for (const e of [0, 0.25, 0.5, 0.75, 1]) {
          const mp = transferFacingPose(spec.mesh.from, spec.mesh.to, e);
          const gp = transferFacingPose(spec.ghost.from, spec.ghost.to, e);
          // 与 setFacing 公式完全一致且全程不变
          expect(mp.rotZ).toBeCloseTo((prevO.mirrored ? 1 : -1) * prevO.rotation * (Math.PI / 2), 10);
          expect(mp.scaleX).toBe(prevO.mirrored ? -1 : 1);
          expect(gp.rotZ).toBeCloseTo((toO.mirrored ? 1 : -1) * toO.rotation * (Math.PI / 2), 10);
          expect(gp.scaleX).toBe(toO.mirrored ? -1 : 1);
        }
      }
    }
  });

  it("parabox 容器朝向按逆朝向公式写入且全程恒定，与 setOrientation 一致", () => {
    const spec = transferOrientationsFor(O(1, false), O(3, false));
    const p0 = transferFacingPose(spec.ghost.from, spec.ghost.to, 0, true);
    const p1 = transferFacingPose(spec.ghost.from, spec.ghost.to, 1, true);
    expect(p0).toEqual(p1);
    // inverseOrientation(O(3)) = O(1)，非镜像 → setFacing rotZ = -PI/2
    expect(p1.rotZ).toBeCloseTo(-Math.PI / 2, 10);
  });

  it("IDENTITY 常量插值不动", () => {
    expect(IDENTITY_ORIENTATION).toEqual(O(0, false));
  });
});
