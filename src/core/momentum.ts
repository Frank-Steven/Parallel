import { Direction } from "./direction";

/**
 * 移动的类型，颜色仲裁系统中的颜色
 *
 * @description
 * 赢面：
 * blocked > operated = pushed > passive > in/out；
 * parabox 特殊处理。
 */
export type MoveType =
  | "operated"
  | "pushed"
  | "passive"
  | "blocked"
  | "parabox"
  | "in/out";

export function moveTypePriority(type: MoveType) {
  switch (type) {
    case "blocked":
      return 4;
    case "pushed":
    case "operated":
      return 3;
    case "passive":
      return 2;
    case "in/out":
      return 1;
    default:
      return -1;
  }
}

export interface Momentum {
  given: Direction | undefined;
  on: Map<Direction, MoveType>;
}

export function addMomentum(
  momentum: Momentum,
  direction: Direction,
  type: MoveType,
): boolean {
  const current = momentum.on.get(direction);
  if (
    current !== undefined &&
    moveTypePriority(current) >= moveTypePriority(type)
  ) {
    return false;
  }
  momentum.on.set(direction, type);
  return true;
}
