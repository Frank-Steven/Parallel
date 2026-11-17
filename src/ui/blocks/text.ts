import type { Rect } from "../../renderer/geometry";
import type { Page } from "../page";
import { Block } from "./block";

/**
 * 文本块：标题文本 / 普通文本 / 次要文本。
 * 文本块在地图上有覆盖范围，但可以随意叠放、不占具体空间（非实心、
 * 不可交互、不参与寻路）；文本本身在块内按对齐方式摆放，不得超过块的范围
 * （字号随格子缩放，超出裁切）。
 * 有文本的地方都放文本块：覆盖范围登记给页面，角色闲置游走不停留其上，
 * 避免角色与文本重叠（见 Page.noWanderCells）。
 */
export type TextStyle = "title" | "normal" | "secondary";

export class TextBlock extends Block {
  readonly el: HTMLElement;

  constructor(
    page: Page,
    id: string,
    rect: Rect,
    text: string,
    style: TextStyle = "normal",
    align: "center" | "left" | "right" = "center",
    parent: HTMLElement = page.layer,
  ) {
    super(page, id, rect);
    page.registerTextRect(rect);
    const el = document.createElement("div");
    el.className = `text-block text-${style}`;
    el.textContent = text;
    parent.appendChild(el);
    // 左对齐从块的左缘起排，右对齐收在右缘，居中锚在块中心
    const center = this.center;
    const anchor =
      align === "left"
        ? { x: this.rect.minX, y: center.y }
        : align === "right"
          ? { x: this.rect.maxX, y: center.y }
          : center;
    page.project(el, anchor, align === "center" ? this.width : 0, align);
    this.el = el;
  }

  /** 文本块不占空间。 */
  solids() {
    return [];
  }

  setText(text: string): void {
    this.el.textContent = text;
  }
}
