import type { Vec2 } from "../core/direction";
import type { ViewportRect } from "./camera";

/**
 * 平铺布局器（ViewportLayout）：把「哪些地图需要视口」求解为「每个视口
 * 在屏幕上的有效框与取景」，供 CameraRig 逐槽驱动（设计方案见
 * docs/multiview-parabox.md 第六章，API 形态见第八章）。
 *
 * 当前为实施路线第 2 步的预备实现：
 * - 单请求（现状）精确求解：全屏有效框 + 整图适配；
 * - 多请求的切分树求解（统一格宽 s* 最大化、滞回、降级）尚未实现，
 *   暂以竖直均分占位——接口形状已经就位，求解器落地时调用方不变。
 */

/** 一个视口请求：这张地图需要在屏幕上占一个槽。 */
export interface ViewportRequest {
  /** 稳定槽标识：「同一槽换图」（单角色变焦钻箱）靠它与「剔除 + 新增」区分 */
  slotKey: string;
  mapId: string;
  /** 地图尺寸（格数） */
  cells: { w: number; h: number };
  /** 焦点槽：滞回与降级取舍的锚 */
  focus?: boolean;
}

/** 一个槽的呈现方案：有效框 + 定向取景（驱动 Camera.direct 模式）。 */
export interface SlotPlan {
  mapId: string;
  /** 有效框（归一化，y 自底向上，与 WebGL 视口一致） */
  rect: ViewportRect;
  /** 统一格宽 s*（px/格）；占位实现为逐槽各自适配 */
  scale: number;
  /** 取景中心（图内坐标，格） */
  center: Vec2;
  /** 合并/拆分转场中的淡入淡出（0–1） */
  alpha: number;
}

/** 槽矩形/透明度的趋近速度（指数趋近系数） */
const LAYOUT_SPEED = 6;
/** 槽间距（px，占位均分用；切分树求解落地后由其统一考虑） */
const GAP_PX = 8;

interface SlotState {
  key: string;
  mapId: string;
  cells: { w: number; h: number };
  focus: boolean;
  rect: ViewportRect;
  target: ViewportRect;
  alpha: number;
  targetAlpha: number;
}

export class ViewportLayout {
  private slots = new Map<string, SlotState>();
  private width = 1;
  private height = 1;

  /** 成员变化：按 slotKey 调和——存续槽保留连续性，新槽淡入，消失槽淡出后回收。 */
  setRequests(requests: ViewportRequest[]): void {
    const seen = new Set<string>();
    for (const request of requests) {
      seen.add(request.slotKey);
      const existing = this.slots.get(request.slotKey);
      if (existing) {
        existing.mapId = request.mapId;
        existing.cells = request.cells;
        existing.focus = request.focus ?? false;
        existing.targetAlpha = 1;
      } else {
        this.slots.set(request.slotKey, {
          key: request.slotKey,
          mapId: request.mapId,
          cells: request.cells,
          focus: request.focus ?? false,
          rect: { x: 0, y: 0, w: 0, h: 0 },
          target: { x: 0, y: 0, w: 0, h: 0 },
          alpha: 0,
          targetAlpha: 1,
        });
      }
    }
    for (const slot of this.slots.values()) {
      if (!seen.has(slot.key)) slot.targetAlpha = 0;
    }
    this.retarget();
  }

  /** 有效屏幕区（px）变化：目标矩形立即重算（resize 不补间，见 docs 6.5）。 */
  resize(width: number, height: number): void {
    this.width = Math.max(width, 1);
    this.height = Math.max(height, 1);
    this.retarget();
    // resize 直接就位：窗口拖动时槽矩形逐帧对齐，不留滞后
    for (const slot of this.slots.values()) slot.rect = { ...slot.target };
  }

  /** 每帧推进：槽矩形与透明度向目标趋近，返回当前方案（驱动渲染）。 */
  tick(dt: number): SlotPlan[] {
    const k = 1 - Math.exp(-LAYOUT_SPEED * dt);
    const plans: SlotPlan[] = [];
    for (const [key, slot] of this.slots) {
      slot.rect = approachRect(slot.rect, slot.target, k);
      slot.alpha += (slot.targetAlpha - slot.alpha) * k;
      if (slot.targetAlpha === 0 && slot.alpha < 0.01) {
        this.slots.delete(key);
        continue;
      }
      const pxW = slot.rect.w * this.width;
      const pxH = slot.rect.h * this.height;
      plans.push({
        mapId: slot.mapId,
        rect: slot.rect,
        scale: Math.min(pxW / slot.cells.w, pxH / slot.cells.h),
        center: { x: (slot.cells.w - 1) / 2, y: (slot.cells.h - 1) / 2 },
        alpha: slot.alpha,
      });
    }
    return plans;
  }

  /** 目标分配：单槽全屏；多槽暂以竖直均分占位（切分树求解见 docs 6.2）。 */
  private retarget(): void {
    const visible = [...this.slots.values()].filter((slot) => slot.targetAlpha > 0);
    const n = Math.max(visible.length, 1);
    const gap = GAP_PX / this.width;
    visible.forEach((slot, index) => {
      slot.target = {
        x: (index / n) * (1 + gap * (n - 1)),
        y: 0,
        w: 1 / n - (gap * (n - 1)) / n,
        h: 1,
      };
    });
  }
}

function approachRect(from: ViewportRect, to: ViewportRect, k: number): ViewportRect {
  return {
    x: from.x + (to.x - from.x) * k,
    y: from.y + (to.y - from.y) * k,
    w: from.w + (to.w - from.w) * k,
    h: from.h + (to.h - from.h) * k,
  };
}
