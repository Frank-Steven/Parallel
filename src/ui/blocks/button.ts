import * as THREE from "three";
import { ACCENT, BLOCK_BG, BLOCK_BORDER, BLADE_OFF_Z, BLADE_ON_Z, HOVER_BG, KNOB_OFF, PRESS_BG, makeBlock, makeSwitch } from "../../renderer/theme";
import type { BlockMats, SwitchMats } from "../../renderer/theme";
import { rectAround } from "../../renderer/geometry";
import type { Rect } from "../../renderer/geometry";
import type { Vec2 } from "../../core/direction";
import type { Page } from "../page";
import type { KbItem } from "../page";
import type { ButtonGroup } from "./group";
import { Block } from "./block";
import { audio } from "../../audio";

/**
 * 按钮块：高度一格、宽度任意的控件，块上有文字（显示范围不超过块的范围）。
 * 按钮的两侧可以被角色推（挤压），挤压完成后才触发行为——
 * 一切生效都发生在角色交互完成之后（见 stage.interact）。
 *
 * 鼠标与键盘同一套逻辑。视觉状态统一为四种（所有可交互控件都一样）：
 * - 点亮：当前生效的页面/选项，带框（边框用强调色）
 * - 悬停：淡高亮（底色微亮），角色走到两侧
 * - 按下：高亮（底色更亮），松手后恢复
 * - 目标：点击后角色还没到位，块上闪烁圆环（见 block.setTargeted）
 */
/** 按钮自定义配色（选关主线/挑战分色、亮暗分通关态）；缺省走统一深色外观 */
export interface ButtonColorScheme {
  bg: number;
  border?: number;
  text?: string;
}

export interface ButtonDef {
  id: string;
  rect: Rect;
  text: string;
  /** 挤压完成后生效的行为 */
  action: () => void;
  /** 点亮状态（当前生效的页面/选项），缺省不点亮 */
  lit?: () => boolean;
  /** 自定义配色回调：返回配色时覆盖默认底色/边框/文字色，悬停/按下在该色上微提亮 */
  color?: () => ButtonColorScheme | undefined;
  /** 所属的按钮组：成组出现的按钮共享一个目标（见 group.ButtonGroup） */
  group?: ButtonGroup;
  /** 次要行（如存档槽的进度信息），onArrive 时随 refresh 更新 */
  detail?: () => string;
  /** 次要行排在名称右侧（存档槽：名称在左、进度小字在右同一行）；
   *  缺省 false = 名称下方两行（选关网格） */
  detailSide?: boolean;
  /** 悬停时回调（主菜单记住最后悬停位置用） */
  onHover?: () => void;
  /** 点击意图即刻回调（角色走位/挤压前），用于预取关卡与预建地形缓存 */
  onIntent?: () => void;
  /** 点击意图被取消（角色改去别处）时回调 */
  onCancelIntent?: () => void;
  /** 连续悬停满 150ms 才触发的轻量预取回调（鼠标扫过不停留不触发） */
  onHoverPrefetch?: () => void;
}

/** 悬停预取驻留阈值（毫秒） */
const HOVER_PREFETCH_MS = 150;

export class ButtonBlock extends Block {
  protected readonly mats: BlockMats;
  private readonly textEl: HTMLButtonElement;
  private unreadLampEl: HTMLSpanElement | null = null;
  private readonly textSpan: HTMLElement;
  private readonly detailEl: HTMLElement | null = null;
  private hovered = false;
  private pressed = false;
  private disabled = false;
  private hoverPrefetchTimer: number | null = null;

  constructor(
    page: Page,
    private readonly def: ButtonDef,
    parent: HTMLElement = page.layer,
  ) {
    super(page, def.id, def.rect);
    const made = makeBlock(this.width - 0.4, Math.max(this.height - 0.34, 0.5));
    this.mats = made;
    this.object.add(made.group);

    // 文字即点击区：覆盖整个块（块有多大，点哪里都行）
    const textEl = document.createElement("button");
    textEl.className = "menu-option";
    textEl.dataset.btnId = def.id;
    const textSpan = document.createElement("span");
    textSpan.textContent = def.text;
    textEl.appendChild(textSpan);
    this.textSpan = textSpan;
    if (def.detail) {
      textEl.classList.add(def.detailSide ? "detail-side" : "has-detail");
      const detail = document.createElement("div");
      detail.className = "option-detail";
      textEl.appendChild(detail);
      this.detailEl = detail;
    }
    const signal = page.abortSignal;
    textEl.addEventListener(
      "mouseenter",
      () => {
        if (!this.page.active() || this.page.busyState()) return;
        this.page.mouseTakeover();
        this.hover(true);
      },
      { signal },
    );
    textEl.addEventListener(
      "mouseleave",
      () => {
        this.setPressed(false);
        // 没有使用键盘时，鼠标移走相当于没有任何悬停
        if (!this.page.keyboardMode) this.hover(false);
      },
      { signal },
    );
    // 按下高亮、松手恢复
    textEl.addEventListener("mousedown", () => this.setPressed(true), { signal });
    textEl.addEventListener("mouseup", () => this.setPressed(false), { signal });
    textEl.addEventListener("click", () => this.click(), { signal });
    parent.appendChild(textEl);
    page.project(textEl, this.center, this.width, "center");
    this.textEl = textEl;
    def.group?.track(this);
    this.refresh();
  }

  /** 鼠标/键盘统一的悬停：淡高亮 + 角色走到两侧（不挤）。 */
  hover(on: boolean): void {
    if (on && this.disabled) return; // 禁用项不可选中
    if (this.hovered === on) return;
    this.hovered = on;
    this.refresh();
    this.clearHoverPrefetchTimer();
    if (on) {
      audio.play("hover", { cooldown: 0.04 });
      this.page.stage.walkAround(this.rect);
      this.def.onHover?.();
      if (this.def.onHoverPrefetch) {
        this.hoverPrefetchTimer = window.setTimeout(() => {
          this.hoverPrefetchTimer = null;
          this.def.onHoverPrefetch?.();
        }, HOVER_PREFETCH_MS);
      }
    }
  }

  private clearHoverPrefetchTimer(): void {
    if (this.hoverPrefetchTimer !== null) {
      window.clearTimeout(this.hoverPrefetchTimer);
      this.hoverPrefetchTimer = null;
    }
  }

  /** 按下高亮，松手后恢复。 */
  private setPressed(on: boolean): void {
    if (this.pressed === on) return;
    if (on && (!this.page.active() || this.page.busyState())) return;
    this.pressed = on;
    this.refresh();
  }

  /**
   * 点击：成为目标（闪烁圆环），角色到位挤压后生效、块闪一下。
   * 待交互阶段点击别处：本按钮的目标被取代（onCancel 平息圆环）。
   */
  click(): void {
    if (this.disabled || !this.page.canTarget()) return;
    this.clearHoverPrefetchTimer();
    this.def.onIntent?.();
    audio.play("select", { cooldown: 0.04 });
    this.setPressed(false);
    this.def.group?.setTarget(this);
    this.setTargeted(true);
    this.page.stage.interact(
      this.rect,
      () => {
        this.setTargeted(false);
        this.def.group?.clearIfTarget(this);
        this.def.action();
        // 先刷新状态再闪烁：闪烁以新状态的颜色为基底，结束后停在新状态
        this.refresh();
        this.page.stage.effects.flash(this.mats.bgMat);
      },
      () => {
        this.setTargeted(false);
        this.def.group?.clearIfTarget(this);
        this.def.onCancelIntent?.();
      },
    );
  }

  /** 更新主文字（存档槽名等动态文本）。 */
  setText(text: string): void {
    this.textSpan.textContent = text;
  }

  /** 占位/禁用态：文字置灰（如选关网格的空槽位）。 */
  setDimmed(dimmed: boolean): void {
    this.textEl.classList.toggle("dimmed", dimmed);
  }

  /** 在按钮右上角显示/隐藏一枚白色圆灯（绝对定位不占 flex 排版位，随设计空间缩放）。 */
  setUnreadLamp(on: boolean): void {
    if (!this.unreadLampEl) {
      if (!on) return;
      this.unreadLampEl = document.createElement("span");
      this.unreadLampEl.className = "collectible-btn-lamp";
      this.textEl.appendChild(this.unreadLampEl);
    }
    this.unreadLampEl.classList.toggle("on", on);
  }

  /** 禁用态：置灰、不可点击不可选中（无存档时的「继续」「关卡进度」）——
   *  原生 disabled 抑制鼠标事件，hover/click/键盘导航各有守卫（见 page.ts）。 */
  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
    this.textEl.disabled = disabled;
    this.setDimmed(disabled);
  }

  /** 状态刷新：点亮（带框）> 按下（高亮）> 悬停（淡高亮）> 普通。 */
  refresh(): void {
    // 状态刷新覆盖颜色：取消进行中的闪烁，否则闪烁结束后会把底色恢复成过期状态
    // （如点击后转场，resetHover 已刷回正常色，闪烁又把悬停色写回来，造成残留高亮）
    this.page.stage.effects.cancelFlash(this.mats.bgMat);
    const lit = this.def.lit?.() ?? false;
    const scheme = this.def.color?.();
    if (scheme) {
      this.mats.borderMat.color.setHex(lit ? ACCENT.getHex() : (scheme.border ?? scheme.bg));
      const bg = new THREE.Color(scheme.bg);
      if (this.pressed) bg.lerp(new THREE.Color(0xffffff), 0.24);
      else if (this.hovered) bg.lerp(new THREE.Color(0xffffff), 0.12);
      this.mats.bgMat.color.copy(bg);
      this.textEl.style.color = scheme.text ?? "";
    } else {
      this.mats.borderMat.color.copy(lit ? ACCENT : BLOCK_BORDER);
      this.mats.bgMat.color.copy(this.pressed ? PRESS_BG : this.hovered ? HOVER_BG : BLOCK_BG);
      this.textEl.style.color = "";
    }
    if (this.detailEl && this.def.detail) this.detailEl.textContent = this.def.detail();
  }

  /** 转场/页切换时层被隐藏，指针可能收不到 mouseleave：恢复悬停/按下态。 */
  resetHover(): void {
    this.hovered = false;
    this.pressed = false;
    this.clearHoverPrefetchTimer();
    this.refresh();
    this.textEl.classList.remove("kb-focus");
  }

  kbItem(): KbItem {
    return {
      hover: () => this.hover(true),
      leave: () => this.hover(false),
      click: () => this.click(),
      pos: this.center,
      el: this.textEl,
      disabled: () => this.disabled,
    };
  }
}

/**
 * 铡刀开关块：1×1 的开关（刀闸在底座中上下滑动）。状态语言与按钮一致——
 * 悬停淡高亮、按下高亮松手恢复、目标闪烁圆环、角色走到两侧、挤压后生效；
 * 不同的是它承载一个二态：从任意方向推动都会切换，刀闸滑向另一端
 * （推上 = 合闸 = 开）。
 */
export class SwitchBlock extends Block {
  readonly mats: SwitchMats;
  private hovered = false;
  private pressed = false;

  constructor(
    page: Page,
    id: string,
    cell: Vec2,
    private readonly on: () => boolean,
    private readonly action: () => void,
    parent: HTMLElement = page.layer,
  ) {
    super(page, id, rectAround(cell, 0));
    const made = makeSwitch(on());
    this.mats = made;
    this.object.add(made.group);

    page.catcher(cell, 1.2, {
      hover: () => {
        if (!page.active() || page.busyState()) return;
        page.mouseTakeover();
        this.hovered = true;
        audio.play("hover", { cooldown: 0.04 });
        this.refreshHover();
        page.stage.walkAround(this.rect);
      },
      leave: () => {
        this.hovered = false;
        this.pressed = false;
        this.refreshHover();
      },
      press: (on_) => {
        this.pressed = on_;
        this.refreshHover();
      },
      click: () => this.click(),
    }, parent);
  }

  click(): void {
    if (!this.page.canTarget()) return;
    audio.play("select", { cooldown: 0.04 });
    this.setTargeted(true);
    // 开关每次推动都切换：目标态在推动前就确定（动作可能是异步的，如全屏请求），
    // 视觉跟随目标态而非动作完成后的回读
    const next = !this.on();
    this.page.stage.interact(
      this.rect,
      () => {
        this.setTargeted(false);
        this.action();
        this.show(next);
        this.pressed = false;
        this.refreshHover();
        this.page.stage.effects.flash(this.mats.baseMat);
      },
      () => this.setTargeted(false),
    );
  }

  /** 刀闸就位到指定状态：合闸（开）位置亮起。 */
  show(on: boolean): void {
    this.page.stage.effects.slide(this.mats.blade, { z: on ? BLADE_ON_Z : BLADE_OFF_Z });
    this.mats.bladeMat.color.copy(on ? ACCENT : KNOB_OFF);
  }

  /** 从状态源回读刷新（外部状态变化时，如系统级退出全屏）。 */
  refresh(): void {
    this.show(this.on());
  }

  /** 悬停淡高亮 / 按下高亮 / 普通。 */
  private refreshHover(): void {
    // 同 ButtonBlock.refresh：状态覆盖颜色时取消进行中的闪烁，避免闪烁结束把过期颜色写回
    this.page.stage.effects.cancelFlash(this.mats.baseMat);
    this.mats.baseMat.color.copy(this.pressed ? PRESS_BG : this.hovered ? HOVER_BG : BLOCK_BG);
  }

  resetHover(): void {
    this.hovered = false;
    this.pressed = false;
    this.refreshHover();
  }

  kbItem(): KbItem {
    return {
      hover: () => {
        this.hovered = true;
        audio.play("hover", { cooldown: 0.04 });
        this.refreshHover();
        this.page.stage.walkAround(this.rect);
      },
      leave: () => {
        this.hovered = false;
        this.pressed = false;
        this.refreshHover();
      },
      click: () => this.click(),
      left: () => this.click(),
      right: () => this.click(),
      pos: this.center,
    };
  }
}
