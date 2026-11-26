import * as THREE from "three";
import type { Vec2 } from "../../core/direction";
import { rectAround } from "../../renderer/geometry";
import { ACCENT, PLATE_PAD, PLATE_PAD_HOVER, PLATE_PAD_PRESS, makePlate } from "../../renderer/theme";
import type { PlateMats } from "../../renderer/theme";
import type { Page } from "../page";
import type { KbItem } from "../page";
import type { ButtonBlock } from "./button";
import { Block } from "./block";
import { audio } from "../../audio";

/**
 * 控件组：一组满足绑定关系的控件——整组共享同一个「目标」，组内任意
 * 元素被直接交互时，改变的是这个组的目标（间接交互控件随目标就位）。
 * 例如音量条：一排踏板是直接交互元素，箱子是间接交互控件；又如成组
 * 出现的按钮：目标是要激活的那个按钮。
 *
 * 核心约束：组的状态未达稳定态前，目标在任何时候都只有一个——
 * 设定新目标即替换旧目标（包括执行中的：直接改向，见 retarget）；
 * 不同组的请求排队、先点的不会被遗忘（见 stage.enqueueJob）。
 */
export abstract class ControlGroup<T> {
  /** 组的唯一目标（排队中或执行中；null = 稳定态） */
  protected target: T | null = null;
  /** 组是否正在执行（执行中时新目标直接改向，否则排队等待执行） */
  protected executing = false;
  readonly blocks: Block[] = [];

  constructor(protected readonly page: Page) {}

  /** 直接交互：设定组目标。执行中的组立即改向，否则排队执行。 */
  protected request(target: T): void {
    this.target = target;
    if (this.executing) this.retarget();
    else this.page.stage.enqueueJob(() => this.run());
  }

  /** 丢弃目标（离开页面/转场时）。 */
  clearPending(): void {
    this.target = null;
  }

  /** 执行当前目标（从队列取出时调用）。 */
  protected abstract run(): void;

  /** 执行中改目标（默认无事发生；需要改向的组覆盖）。 */
  protected retarget(): void {}
}

/**
 * 按钮组：成组出现（并排或纵向列表）的按钮共享一个目标——同组同时只有
 * 一个按钮处于目标状态（闪烁圆环），新点击立即平息旧目标。按钮立即执行
 * （不排队）；跨组的取代由 stage.interact 的 onCancel 保证。
 */
export class ButtonGroup extends ControlGroup<ButtonBlock> {
  readonly buttons: ButtonBlock[] = [];

  /** 按钮构造时登记进组（按钮把自己的网格造型与目标状态交给组管理）。 */
  track(button: ButtonBlock): void {
    this.buttons.push(button);
    this.blocks.push(button);
  }

  /** 组内换新目标：旧目标的圆环立即平息。 */
  setTarget(button: ButtonBlock): void {
    if (this.target && this.target !== button) this.target.setTargeted(false);
    this.target = button;
  }

  /** 目标按钮完成或被取消后清除（仍是当前目标才清）。 */
  clearIfTarget(button: ButtonBlock): void {
    if (this.target === button) this.target = null;
  }

  override clearPending(): void {
    this.target?.setTargeted(false);
    super.clearPending();
  }

  protected run(): void {}
}

/**
 * 踏板块：方环 + 圆垫，可行走（非实心）。状态语言与按钮一致：
 * 悬停淡高亮（圆垫微亮）、按下高亮、松手恢复、成为目标显示闪烁圆环；
 * 另外圆垫常亮表示箱子正压在这个档位上（当前值）。
 */
class PlateBlock extends Block {
  readonly mats: PlateMats;
  private hovered = false;
  private pressed = false;
  /** 箱子压在本档位上（当前值） */
  lit = false;
  /** 键盘焦点选中了整条滑条：所有踏板浅高亮 */
  groupHl = false;

  constructor(
    page: Page,
    id: string,
    cell: Vec2,
    private readonly onClick: () => void,
    parent: HTMLElement,
  ) {
    super(page, id, rectAround(cell, 0));
    const made = makePlate();
    this.mats = made;
    this.object.add(made.group);
    page.catcher(cell, 1.1, {
      hover: () => {
        if (!page.active() || page.busyState()) return;
        page.mouseTakeover();
        this.hovered = true;
        audio.play("hover", { cooldown: 0.04 });
        this.refresh();
        page.stage.walkAround(this.rect);
      },
      leave: () => {
        this.hovered = false;
        this.pressed = false;
        this.refresh();
      },
      press: (on) => {
        this.pressed = on;
        this.refresh();
      },
      click: () => this.onClick(),
    }, parent);
  }

  /** 按下高亮 > 悬停淡高亮 > 当前值常亮 > 组焦点浅高亮 > 普通。 */
  refresh(): void {
    // 状态覆盖颜色时取消进行中的闪烁，避免闪烁结束把过期颜色写回（残留高亮）
    this.page.stage.effects.cancelFlash(this.mats.padMat);
    this.mats.padMat.color.copy(
      this.pressed
        ? PLATE_PAD_PRESS
        : this.hovered
          ? PLATE_PAD_HOVER
          : this.lit
            ? ACCENT
            : this.groupHl
              ? PLATE_PAD_HOVER
              : PLATE_PAD,
    );
  }

  /** 转场/页切换时层被隐藏，指针可能收不到 mouseleave：恢复悬停/按下态。 */
  resetHover(): void {
    this.hovered = false;
    this.pressed = false;
    this.refresh();
  }

  solids() {
    return [];
  }
}

export interface SliderDef {
  id: string;
  /** 踏板行（y）与各档位列（x，从左到右升档） */
  row: number;
  xs: number[];
  /** 间接交互控件：被角色推到目标档位的箱子 */
  boxId: string;
  /** 当前档位（下标） */
  value: () => number;
  /** 推到位后生效 */
  onChange: (index: number) => void;
}

/**
 * 滑条组：一排踏板 + 一个箱子。点击踏板 → 该踏板成为组的唯一目标
 * （闪烁圆环）→ 角色走过去把箱子逐格推到位，推到位后值才生效、圆垫闪一下。
 * 推箱途中点击新档位：目标替换，角色从箱子当前位置直接改向新目标。
 */
export class SliderGroup extends ControlGroup<number> {
  private readonly plates: PlateBlock[] = [];
  private readonly def: SliderDef;
  /** 正在推箱的角色（改向时替换其推箱步骤；换角色时先停下原角色） */
  private pushCharId: string | null = null;
  /** 键盘调整模式：焦点落在滑条上即进入，左右键移动目标圆环 */
  private editing = false;

  constructor(page: Page, def: SliderDef, parent: HTMLElement) {
    super(page);
    this.def = def;
    def.xs.forEach((x, i) => {
      const plate = new PlateBlock(page, `${def.id}-${i}`, { x, y: def.row }, () => this.clickPlate(i), parent);
      this.plates.push(plate);
      this.blocks.push(plate);
    });
    this.refresh();
  }

  /** 圆垫常亮指示当前档位。 */
  refresh(): void {
    const value = this.def.value();
    this.plates.forEach((plate, i) => {
      plate.lit = i === value;
      plate.refresh();
    });
  }

  /** 转场/页切换时恢复所有踏板的悬停/按下态。 */
  resetHovers(): void {
    for (const plate of this.plates) plate.resetHover();
  }

  /** 淡入淡出目标（踏板网格 + 箱子实体）。 */
  fadeTargets(): { objects: THREE.Object3D[]; entityIds: string[] } {
    return { objects: this.plates.map((p) => p.object), entityIds: [this.def.boxId] };
  }

  /**
   * 键盘项：焦点落在滑条上即进入调整（不用按确认）——整条踏板浅高亮、
   * 闪烁圆环落在箱子所在档位，左右键直接把目标从箱子位置开始移动，
   * 角色随即推箱追随；焦点移开（上下换条/鼠标接管）即退出调整。
   */
  kbItem(): KbItem {
    return {
      hover: () => this.setFocused(true),
      leave: () => this.setFocused(false),
      // 确认键无操作：焦点在滑条上时已经处于调整模式
      click: () => {},
      left: () => this.step(-1),
      right: () => this.step(1),
      pos: {
        x: (this.def.xs[0] + this.def.xs[this.def.xs.length - 1]) / 2,
        y: this.def.row,
      },
    };
  }

  /** 键盘焦点进出：整条踏板浅高亮；进入时角色走到当前档位附近并开始调整，离开时退出。 */
  setFocused(on: boolean): void {
    for (const plate of this.plates) {
      plate.groupHl = on;
      plate.refresh();
    }
    if (on) {
      this.page.stage.walkAround(rectAround({ x: this.def.xs[this.def.value()], y: this.def.row }, 0));
      this.enterEdit();
    } else {
      this.exitEdit();
    }
  }

  /** 进入调整（焦点即调整）：箱子没有推箱目标时，圆环从箱子当前档位起步。 */
  private enterEdit(): void {
    this.editing = true;
    if (this.target === null) {
      this.target = this.def.value();
      this.plates[this.target].setTargeted(true);
    }
  }

  /** 退出调整模式：没按过左右（圆环还在箱子上、没在推箱）就撤掉起步圆环。 */
  private exitEdit(): void {
    this.editing = false;
    if (!this.executing && this.target !== null && this.target === this.def.value()) {
      this.plates[this.target].setTargeted(false);
      this.target = null;
    }
  }

  /** 调整模式中左右移动目标（基准是当前目标，连按连续升/降档）。 */
  private step(dir: number): void {
    if (!this.editing) return;
    this.clickPlate((this.target ?? this.def.value()) + dir);
  }

  /** 点击踏板：新目标替换旧目标（任何时刻只有一个），排队或改向由 request 决定。 */
  private clickPlate(index: number): void {
    if (this.page.manager.locked() || this.page.busyState()) return;
    if (index < 0 || index >= this.def.xs.length) return;
    if (index === (this.target ?? this.def.value())) return;
    audio.play("select", { cooldown: 0.04 });
    if (this.target !== null) this.plates[this.target].setTargeted(false);
    this.plates[index].setTargeted(true);
    this.request(index);
  }

  /** 丢弃目标并恢复其踏板样式（离开页面/转场时）。 */
  override clearPending(): void {
    this.editing = false;
    if (this.target !== null) this.plates[this.target].setTargeted(false);
    super.clearPending();
  }

  /** 从队列取出执行：把箱子从当前位置推向目标档位。 */
  protected run(): void {
    if (this.target !== null) this.pushBoxTo(this.target);
  }

  /** 执行中改目标：不重新排队，从箱子当前位置直接改向。 */
  protected retarget(): void {
    if (this.target !== null) this.pushBoxTo(this.target);
  }

  /** 以箱子当前位置为起点，计算推箱步骤并指派给能到达推箱侧的最近角色。 */
  private pushBoxTo(index: number): void {
    const { def } = this;
    const boxCell = this.page.stage.boxCell(def.boxId) ?? { x: def.xs[def.value()], y: def.row };
    const current = def.xs.indexOf(boxCell.x);
    if (current === index) {
      // 箱子已在目标档位（改目标追到一半即达成）：停下手上的推箱，直接就位
      this.haltPush();
      this.settle(index);
      return;
    }
    if (current < 0) {
      // 箱子不在档位格上（数据异常防护）：停下并丢弃目标
      this.haltPush();
      this.clearPending();
      return;
    }
    const dir = index > current ? 1 : -1;
    // 推箱侧（箱子的来向一侧）
    const pushSide = { x: boxCell.x - dir, y: def.row };
    const found = this.page.stage.pathForNearest(pushSide);
    if (!found) {
      // 站位不可达（布局错误防护）：停下并丢弃目标，不留下卡住的目标圆环
      this.haltPush();
      this.clearPending();
      return;
    }
    if (this.pushCharId && this.pushCharId !== found.id) this.page.stage.haltChar(this.pushCharId);
    this.pushCharId = found.id;
    this.executing = true;
    const steps: { char: Vec2; box: Vec2 }[] = [];
    for (let k = 1; k <= Math.abs(index - current); k++) {
      steps.push({
        char: { x: boxCell.x + (k - 1) * dir, y: def.row },
        box: { x: boxCell.x + k * dir, y: def.row },
      });
    }
    this.page.stage.effects.showIndicator({ x: def.xs[index], y: def.row });
    this.page.stage.startPush(found.id, def.boxId, found.path, steps, () => {
      this.executing = false;
      this.pushCharId = null;
      // 推到位：若目标在此期间又变了（保险；正常改向走 retarget），继续追新目标
      if (this.target !== null && this.target !== index) {
        this.pushBoxTo(this.target);
        return;
      }
      this.settle(index);
    });
  }

  /** 停下手上的推箱（箱子已在目标档位时）。 */
  private haltPush(): void {
    if (this.pushCharId) this.page.stage.haltChar(this.pushCharId);
    this.pushCharId = null;
    this.executing = false;
  }

  /** 目标达成：推到位后设置才生效，圆环平息、圆垫闪一下。 */
  private settle(index: number): void {
    this.target = null;
    this.executing = false;
    this.page.stage.effects.hideIndicator();
    this.plates[index].setTargeted(false);
    this.def.onChange(index);
    audio.sliderStep(index);
    window.setTimeout(() => audio.play("settle", { cooldown: 0.1 }), 60);
    this.refresh();
    this.page.stage.effects.flash(this.plates[index].mats.padMat);
    // 还在键盘调整模式中：圆环回到箱子就位后的档位，继续作为左右移动的起点
    if (this.editing && this.page.active()) {
      this.target = this.def.value();
      this.plates[this.target].setTargeted(true);
    }
  }
}
