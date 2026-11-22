/**
 * dev-only 契约警告：时序/取值不变量被破坏时立即报出，而不是等画面静默
 * 错乱（docs/renderer-robustness.md 2.4）。生产构建 import.meta.env.DEV
 * 为字面量 false，调用整段被 tree-shake。
 */
export function devWarn(violated: boolean, message: string): void {
  if (import.meta.env.DEV && violated) console.warn(`[renderer] ${message}`);
}
