import { Direction } from "./direction";

/**
 * 移动的类型，颜色仲裁系统中的颜色
 *
 * @description
 * 赢面：
 * blocked > operated = pushed > passive > insert。
 * 跨 parabox 边界的转移用 `via` 标记；比较时无 via 优先于有 via，同组内再比基色。
 */
export type MoveType = "operated" | "pushed" | "passive" | "blocked" | "insert";

export function moveTypePriority(type: MoveType) {
  switch (type) {
    case "blocked":
      return 4;
    case "pushed":
    case "operated":
      return 3;
    case "passive":
      return 2;
    case "insert":
      return 1;
  }
}

/**
 * 转移标记：这次移动跨过了 parabox 边界
 */
export type MoveVia = "parabox";

/**
 * 落点仲裁的比较键
 * @description 先比有无 via（无 via 优先），再比基色赢面；大的赢。
 * @param move - 移动的基色与转移标记
 * @returns `[无 via 为 1 / 有 via 为 0, 基色赢面]`
 */
function arrivalKey(move: {
  type: MoveType;
  via?: MoveVia;
}): [number, number] {
  return [move.via === "parabox" ? 0 : 1, moveTypePriority(move.type)];
}

/**
 * 比较两个落点仲裁键
 * @param a - 第一个移动
 * @param b - 第二个移动
 * @returns 正数表示 `a` 赢，负数表示 `b` 赢，0 表示平局
 */
export function compareArrivalKey(
  a: { type: MoveType; via?: MoveVia },
  b: { type: MoveType; via?: MoveVia },
): number {
  const [aVia, aPriority] = arrivalKey(a);
  const [bVia, bPriority] = arrivalKey(b);
  return aVia - bVia || aPriority - bPriority;
}

export interface Momentum {
  given: Direction | undefined;
  on: Map<Direction, MoveType>;
  /** 携带 `via: "parabox"` 的方向集合（跨过容器边界产生的动量） */
  via?: Set<Direction>;
}

export function addMomentum(
  momentum: Momentum,
  direction: Direction,
  type: MoveType,
  via?: MoveVia,
): boolean {
  const current = momentum.on.get(direction);
  if (current !== undefined) {
    const currentVia: MoveVia | undefined = momentum.via?.has(direction)
      ? "parabox"
      : undefined;
    if (
      compareArrivalKey({ type: current, via: currentVia }, { type, via }) >= 0
    ) {
      return false;
    }
  }
  momentum.on.set(direction, type);
  if (via === "parabox") {
    if (!momentum.via) momentum.via = new Set();
    momentum.via.add(direction);
  } else {
    momentum.via?.delete(direction);
  }
  return true;
}
