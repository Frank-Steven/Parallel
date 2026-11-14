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
