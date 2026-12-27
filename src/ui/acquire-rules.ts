/** 获得新收藏品页纯判定规则（无 DOM 依赖，便于单测）。 */

export const ACQUIRE_AUTO_SCROLL_IDLE_MS = 1500;
export const ACQUIRE_AUTO_SCROLL_PX_PER_SEC = 44;
export const ACQUIRE_SCROLL_BOTTOM_EPS_PX = 2;

export function isTextScrolledToBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
): boolean {
  return scrollHeight - clientHeight - scrollTop <= ACQUIRE_SCROLL_BOTTOM_EPS_PX;
}

/** 「下一个 / 收集」按钮是否解锁：非必须品立即解锁；必须品须动画播完一遍且文案滚到底。 */
export function canAdvanceAcquire(
  item: { required: boolean } | undefined,
  animDone: boolean,
  textAtBottom: boolean,
): boolean {
  if (!item) return false;
  return item.required ? animDone && textAtBottom : true;
}

