import type { Vec2 } from "../core/direction";
import type { Rect } from "../renderer/geometry";

/**
 * 常驻角色：舞台上全程连续存在的「光之旅人」。数量不限（菜单常驻 A/B，
 * 关卡按关卡数据可以只有一个或更多——见 Scene.characters），角色在场景
 * 之间连续存在，永不瞬移、不凭空消失或出现（增删只发生在黑场掩护下）。
 */

/** 角色编制：场景声明自己需要哪些角色、站位与活动范围。 */
export interface CharacterSpec {
  id: string;
  /** 初始落点（仅启动直落用，画面尚未呈现） */
  spawn: Vec2;
  /** 转场站位：目标是一个范围而非点，走到范围内最近的格子即可 */
  target: Rect;
  /** 闲置游走的活动范围 */
  region: Rect;
  /** 脚步间隔（毫秒），缺省用默认值；场景可赋予个性（如设置岛的 B 更快） */
  stepInterval?: number;
}

/** 默认脚步间隔：按编制下标交替，使角色移动不同步 */
export const DEFAULT_STEP_INTERVALS = [180, 235];

export class Character {
  pos: Vec2;
  path: Vec2[] = [];
  region: Rect;
  stepInterval: number;
  lastStep = 0;
  idleSince = 0;
  /** 开始被其他角色挡住的时刻（用于绕行判定），未被挡为 null */
  blockedSince: number | null = null;
  /** 进行中的推箱：要推的箱子与后续每一步（角色格 + 箱子格） */
  pushBoxId: string | null = null;
  pushSteps: { char: Vec2; box: Vec2 }[] = [];
  onPushDone: (() => void) | null = null;

  constructor(
    readonly id: string,
    spec: CharacterSpec,
    index: number,
  ) {
    this.pos = { ...spec.spawn };
    this.region = spec.target;
    this.stepInterval = spec.stepInterval ?? DEFAULT_STEP_INTERVALS[index % DEFAULT_STEP_INTERVALS.length];
    this.idleSince = performance.now();
  }

  /** 是否正在行动（走位或推箱中）。 */
  get busy(): boolean {
    return this.path.length > 0 || this.pushSteps.length > 0;
  }

  /** 中断当前行动（转场/新交互开始时）。 */
  halt(): void {
    this.path = [];
    this.pushSteps = [];
    this.pushBoxId = null;
    this.onPushDone = null;
  }
}
