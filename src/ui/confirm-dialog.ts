import { loadSettings } from "./store";

const CLOSE_ANIM_MS = 210;

export interface ConfirmStep {
  title: string;
  text: string;
  confirmLabel: string;
  danger?: boolean;
}

export interface ConfirmChainOptions {
  steps: ConfirmStep[];
  onComplete: () => void;
  onCancel: () => void;
}

/**
 * 连续多次确认弹窗（用于删除存档等不可撤销操作）：
 * - 尖角纯色块版式；初始焦点与每次推进后的焦点都回到「取消」，防连按空格误删；
 * - 键盘由宿主页面 onKey 转发（拦截期间吞掉所有按键，不操作背后的舞台角色）；
 *   Esc 取消整条确认，左右/Tab 切换两个按钮，Space/Enter 激活当前按钮；
 * - 点击弹窗外暗色遮罩视为取消整条确认。
 */
export class ConfirmChainModal {
  private readonly root: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly stepTagEl: HTMLDivElement;
  private readonly textEl: HTMLDivElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly confirmBtn: HTMLButtonElement;
  private stepIndex = 0;
  private focusIndex = 0;
  private closed = false;
  private closing = false;
  private closeTimer: number | null = null;
  private openRafId: number | null = null;

  constructor(private readonly opts: ConfirmChainOptions) {
    this.root = document.createElement("div");
    this.root.className = "confirm-modal";

    const panel = document.createElement("div");
    panel.className = "confirm-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "确认操作");

    const head = document.createElement("div");
    head.className = "confirm-head";
    this.titleEl = document.createElement("div");
    this.titleEl.className = "confirm-title";
    this.stepTagEl = document.createElement("div");
    this.stepTagEl.className = "confirm-step-tag";
    head.append(this.titleEl, this.stepTagEl);

    this.textEl = document.createElement("div");
    this.textEl.className = "confirm-text";

    const row = document.createElement("div");
    row.className = "confirm-btn-row";
    this.cancelBtn = document.createElement("button");
    this.cancelBtn.type = "button";
    this.cancelBtn.className = "confirm-btn cancel";
    this.cancelBtn.textContent = "取消";
    this.confirmBtn = document.createElement("button");
    this.confirmBtn.type = "button";
    this.confirmBtn.className = "confirm-btn confirm";
    row.append(this.cancelBtn, this.confirmBtn);

    panel.append(head, this.textEl, row);
    this.root.appendChild(panel);
    document.body.appendChild(this.root);

    this.cancelBtn.addEventListener("click", () => this.cancel());
    this.confirmBtn.addEventListener("click", () => this.confirm());
    this.cancelBtn.addEventListener("mouseenter", () => this.setFocus(0));
    this.confirmBtn.addEventListener("mouseenter", () => this.setFocus(1));
    this.root.addEventListener("pointerdown", (event) => {
      if (this.closing || this.closed) return;
      if (event.target === this.root) {
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
      }
    });

    this.renderStep();
    void this.root.offsetWidth;
    this.openRafId = window.requestAnimationFrame(() => {
      this.openRafId = null;
      if (!this.closed && !this.closing) this.root.classList.add("visible");
    });
  }

  private renderStep(): void {
    const step = this.opts.steps[this.stepIndex];
    if (!step) return;
    this.titleEl.textContent = step.title;
    this.stepTagEl.textContent = `确认 ${this.stepIndex + 1}/${this.opts.steps.length}`;
    this.textEl.textContent = step.text;
    this.confirmBtn.textContent = step.confirmLabel;
    this.confirmBtn.classList.toggle("danger", step.danger === true);
    this.focusIndex = 0;
    this.syncButtons();
  }

  private setFocus(index: number): void {
    this.focusIndex = index;
    this.syncButtons();
  }

  private syncButtons(): void {
    this.cancelBtn.classList.toggle("selected", this.focusIndex === 0);
    this.confirmBtn.classList.toggle("selected", this.focusIndex === 1);
  }

  private activateFocused(): void {
    if (this.focusIndex === 0) this.cancel();
    else this.confirm();
  }

  private confirm(): void {
    if (this.closed || this.closing) return;
    if (this.stepIndex >= this.opts.steps.length - 1) {
      this.finish(true);
      return;
    }
    this.stepIndex++;
    this.renderStep();
  }

  private cancel(): void {
    this.finish(false);
  }

  private finish(completed: boolean): void {
    if (this.closed || this.closing) return;
    this.closing = true;
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.root.classList.remove("visible");
    this.root.classList.add("closing");
    this.closeTimer = window.setTimeout(() => {
      this.closeTimer = null;
      if (this.closed) return;
      this.closed = true;
      this.root.remove();
      if (completed) this.opts.onComplete();
      else this.opts.onCancel();
    }, CLOSE_ANIM_MS);
  }

  /** 宿主页面离开时的静默清理（不触发 onCancel 回调/toast、不等动画）。 */
  disposeSilent(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing = false;
    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    if (this.openRafId !== null) {
      window.cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    this.root.remove();
  }

  get isClosed(): boolean {
    return this.closed || this.closing;
  }

  handleKey(event: KeyboardEvent): boolean {
    if (this.closed) return false;
    if (this.closing) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    event.preventDefault();
    event.stopPropagation();
    const key = event.key.toLowerCase();
    const km = loadSettings().keymap;
    if (key === km.back.toLowerCase() || key === "escape") {
      if (!event.repeat) this.cancel();
      return true;
    }
    if (
      key === "tab" ||
      key === km.left.toLowerCase() ||
      key === km.right.toLowerCase() ||
      key === "arrowleft" ||
      key === "arrowright"
    ) {
      this.setFocus(1 - this.focusIndex);
      return true;
    }
    if (key === km.confirm.toLowerCase() || key === "enter" || key === " ") {
      if (!event.repeat) this.activateFocused();
      return true;
    }
    return true;
  }
}
