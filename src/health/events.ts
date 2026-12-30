/**
 * 健康事件总线（零依赖纯模块，renderer 与 store 也可安全引用，无循环依赖）：
 * 底层模块发现异常时只派发事件，由 health/orchestrator 统一接收处理。
 */

export const HEALTH_EVENT_NAME = "parallel:health-event";

export interface HealthEventDetail {
  kind:
    | "loop-error"
    | "listener-circuit"
    | "save-write-error"
    | "save-corrupt"
    | "save-restored-from-backup"
    | "window-error"
    | "unhandled-rejection";
  message: string;
  stack?: string;
  count?: number;
}

export function emitHealthEvent(detail: HealthEventDetail): void {
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent<HealthEventDetail>(HEALTH_EVENT_NAME, { detail }));
    }
  } catch {
    /* 诊断事件分发本身绝不能影响游戏主流程 */
  }
}

export function errorText(err: unknown): { message: string; stack?: string } {
  try {
    if (err instanceof Error) return { message: `${err.name}: ${err.message}`, stack: err.stack };
    return { message: String(err) };
  } catch {
    return { message: "unknown error" };
  }
}
