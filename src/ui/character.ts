import type { Orientation, Vec2 } from "../core/direction";
import type { Rect } from "../renderer/geometry";
import { PLAYER_COLORS } from "../renderer/theme";

/**
 * 常驻角色：舞台上全程连续存在的「光之旅人」。数量不限（菜单常驻 A/B，
 * 关卡按关卡数据可以只有一个或更多——见 Scene.characters），角色在场景
 * 之间连续存在，永不瞬移、不凭空消失或出现：转场时不再需要/被取代的
 * 角色走出画面后才移除，新角色从画面外走进来（见 ui/roster.ts 的编制差分）。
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
  /**
   * 出生朝向/镜像（缺省不旋转不镜像）。朝向/镜像不同 = 镜中的另一个角色：
   * 转场时同 id 但朝向不同的角色不保留，旧角色走出画面、新角色从画面外走进来
   * （见 roster.planRoster 的「换角色」差分）。
   */
  orientation?: Orientation;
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
  /** 等待进场（旧角色走出画面后才从画面外走进来）；等待中不走位 */
  held = false;
  /** 尚未进场到站（等退场/走进来途中）；转场变焦的镜头追踪其站位而非实时位置 */
  offstage = false;
  /** 走位收束后保留的最后一步：转场走位先逼近到离目标一格，
   *  由 Stage.completeFinalSteps 统一落位进目标网格位置 */
  finalStep: Vec2 | null = null;
  /** 配色：按编制下标从配色表取；换角色时沿用旧角色配色（见 roster.planRoster） */
  color: number;

  constructor(
    readonly id: string,
    spec: CharacterSpec,
    index: number,
  ) {
    this.pos = { ...spec.spawn };
    this.region = spec.target;
    this.stepInterval = spec.stepInterval ?? DEFAULT_STEP_INTERVALS[index % DEFAULT_STEP_INTERVALS.length];
    this.color = PLAYER_COLORS[index % PLAYER_COLORS.length];
    this.idleSince = performance.now();
  }

  /** 是否正在行动（等进场/走位/推箱中）。 */
  get busy(): boolean {
    return this.held || this.path.length > 0 || this.pushSteps.length > 0;
  }

  /** 中断当前行动（转场/新交互开始时）。 */
  halt(): void {
    this.path = [];
    this.pushSteps = [];
    this.pushBoxId = null;
    this.onPushDone = null;
    this.finalStep = null;
  }
}
