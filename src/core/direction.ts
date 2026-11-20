export enum Direction {
  North = "NORTH",
  South = "SOUTH",
  West = "WEST",
  East = "EAST",
}

export const DIRECTIONS: readonly Direction[] = [
  Direction.North,
  Direction.South,
  Direction.West,
  Direction.East,
];

/** 关卡 JSON 里书写方向用的名字，与 `Direction` 一一对应。 */
export type DirectionName = (typeof DIRECTION_NAMES)[number];

export const DIRECTION_NAMES = ["north", "south", "east", "west"] as const;

/** 方向名 → `Direction`，加载关卡时把 JSON 里的方向转成运行时方向。 */
export const DIRECTION_BY_NAME: Record<DirectionName, Direction> = {
  north: Direction.North,
  south: Direction.South,
  east: Direction.East,
  west: Direction.West,
};

const NAME_BY_DIRECTION = Object.fromEntries(
  Object.entries(DIRECTION_BY_NAME).map(([name, direction]) => [direction, name]),
) as Record<Direction, DirectionName>;

export interface Vec2 {
  x: number;
  y: number;
}

export const DIRECTION_DELTAS: Record<Direction, Vec2> = {
  [Direction.North]: { x: 0, y: -1 },
  [Direction.South]: { x: 0, y: 1 },
  [Direction.West]: { x: -1, y: 0 },
  [Direction.East]: { x: 1, y: 0 },
};

export function opposite(direction: Direction): Direction {
  switch (direction) {
    case Direction.North:
      return Direction.South;
    case Direction.South:
      return Direction.North;
    case Direction.West:
      return Direction.East;
    case Direction.East:
      return Direction.West;
  }
}

export function oppositeName(name: DirectionName): DirectionName {
  return NAME_BY_DIRECTION[opposite(DIRECTION_BY_NAME[name])];
}

export function rotateDirectionCW(direction: Direction): Direction {
  switch (direction) {
    case Direction.North:
      return Direction.East;
    case Direction.East:
      return Direction.South;
    case Direction.South:
      return Direction.West;
    case Direction.West:
      return Direction.North;
  }
}

export function rotateDirectionCCW(direction: Direction): Direction {
  switch (direction) {
    case Direction.North:
      return Direction.West;
    case Direction.West:
      return Direction.South;
    case Direction.South:
      return Direction.East;
    case Direction.East:
      return Direction.North;
  }
}

export function step(position: Vec2, direction: Direction): Vec2 {
  const delta = DIRECTION_DELTAS[direction];
  return { x: position.x + delta.x, y: position.y + delta.y };
}

export function sameCell(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}

export function cellKey(position: Vec2): string {
  return `${position.x},${position.y}`;
}

/**
 * 角色的朝向/镜像状态。应用顺序：先顺时针旋转 rotation × 90°，
 * 再（若 mirrored）沿竖直轴镜像（东西互换）。8 种取值构成二面体群，
 * 悖论机关对角色的旋转/镜像按 composeOrientation 的相对关系组合。
 */
export interface Orientation {
  /** 顺时针 90° 的次数，0–3 */
  rotation: 0 | 1 | 2 | 3;
  mirrored: boolean;
}

export const IDENTITY_ORIENTATION: Orientation = { rotation: 0, mirrored: false };

function rotateCW(v: Vec2): Vec2 {
  // 屏幕坐标（y 向下）中的顺时针：北 (0,-1) → 东 (1,0)
  return { x: -v.y, y: v.x };
}

const VECTOR_TO_DIRECTION = new Map<string, Direction>(
  DIRECTIONS.map((d) => [cellKey(DIRECTION_DELTAS[d]), d]),
);

/** 把输入方向按角色朝向变换为实际移动方向。 */
export function applyOrientation(orientation: Orientation, direction: Direction): Direction {
  let v = DIRECTION_DELTAS[direction];
  for (let i = 0; i < orientation.rotation; i++) v = rotateCW(v);
  if (orientation.mirrored) v = { x: -v.x, y: v.y };
  return VECTOR_TO_DIRECTION.get(cellKey(v))!;
}

/** 两个朝向是否完全相同（旋转次数与镜像都一致）。 */
export function sameOrientation(a: Orientation, b: Orientation): boolean {
  return a.rotation === b.rotation && a.mirrored === b.mirrored;
}

/** 组合两个朝向：先应用 a 再应用 b，即 apply(compose(a, b), d) === apply(b, apply(a, d))。 */
export function composeOrientation(a: Orientation, b: Orientation): Orientation {
  const rotation = (((a.rotation + (a.mirrored ? -b.rotation : b.rotation)) % 4) + 4) % 4;
  return { rotation: rotation as Orientation["rotation"], mirrored: a.mirrored !== b.mirrored };
}

/**
 * 求朝向的逆
 * @param orientation - 朝向
 * @returns 与之组合后回到恒等的朝向
 */
export function inverseOrientation(orientation: Orientation): Orientation {
  const rotation = orientation.mirrored
    ? orientation.rotation
    : ((4 - orientation.rotation) % 4) as Orientation["rotation"];
  return { rotation, mirrored: orientation.mirrored };
}
