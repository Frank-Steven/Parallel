import { describe, expect, it } from "vitest";
import {
  DIRECTIONS,
  Direction,
  IDENTITY_ORIENTATION,
  applyOrientation,
  composeOrientation,
} from "./direction";
import type { Orientation } from "./direction";

describe("applyOrientation", () => {
  it("恒等朝向不改变方向", () => {
    for (const d of DIRECTIONS) {
      expect(applyOrientation(IDENTITY_ORIENTATION, d)).toBe(d);
    }
  });

  it("顺时针旋转：北→东→南→西", () => {
    let d = Direction.North;
    for (let i = 0; i < 4; i++) {
      expect(applyOrientation({ rotation: 1, mirrored: false }, d)).toBe(
        [Direction.East, Direction.South, Direction.West, Direction.North][i],
      );
      d = applyOrientation({ rotation: 1, mirrored: false }, d);
    }
  });

  it("镜像：东西互换，南北不变", () => {
    const mirrored: Orientation = { rotation: 0, mirrored: true };
    expect(applyOrientation(mirrored, Direction.East)).toBe(Direction.West);
    expect(applyOrientation(mirrored, Direction.West)).toBe(Direction.East);
    expect(applyOrientation(mirrored, Direction.North)).toBe(Direction.North);
    expect(applyOrientation(mirrored, Direction.South)).toBe(Direction.South);
  });

  it("先旋转后镜像：旋转 90° 再镜像，北→西", () => {
    expect(applyOrientation({ rotation: 1, mirrored: true }, Direction.North)).toBe(
      Direction.West,
    );
  });
});

describe("composeOrientation", () => {
  const ALL: Orientation[] = [0, 1, 2, 3].flatMap((rotation) => [
    { rotation: rotation as Orientation["rotation"], mirrored: false },
    { rotation: rotation as Orientation["rotation"], mirrored: true },
  ]);

  it("组合等价于依次应用（对全部 8×8 朝向组合、4 个方向）", () => {
    for (const a of ALL) {
      for (const b of ALL) {
        const composed = composeOrientation(a, b);
        for (const d of DIRECTIONS) {
          expect(applyOrientation(composed, d)).toBe(applyOrientation(b, applyOrientation(a, d)));
        }
      }
    }
  });
});
