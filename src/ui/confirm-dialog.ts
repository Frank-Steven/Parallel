import { loadSettings } from "./store";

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
      if (event.target === this.root) {
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
      }
    });

    this.renderStep();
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
    if (this.closed) return;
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
    if (this.closed) return;
    this.closed = true;
    this.root.remove();
    if (completed) this.opts.onComplete();
    else this.opts.onCancel();
  }

  /** 宿主页面离开时的静默清理（不触发 onCancel 回调/toast）。 */
  disposeSilent(): void {
    if (this.closed) return;
    this.closed = true;
    this.root.remove();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  handleKey(event: KeyboardEvent): boolean {
    if (this.closed) return false;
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
