import { audio } from "../audio";
import { guide } from "./guide";

let stackEl: HTMLDivElement | null = null;
let pins = 0;

interface ToastRecord {
  el: HTMLDivElement;
  hideTimer: number | null;
  removeTimer: number | null;
  hiding: boolean;
}

const records = new Set<ToastRecord>();

function removeRecord(rec: ToastRecord): void {
  if (rec.hideTimer !== null) window.clearTimeout(rec.hideTimer);
  if (rec.removeTimer !== null) window.clearTimeout(rec.removeTimer);
  records.delete(rec);
  rec.el.remove();
  if (stackEl && stackEl.children.length === 0) {
    stackEl.remove();
    stackEl = null;
  }
}

function scheduleFade(rec: ToastRecord, delayHideMs: number): void {
  if (rec.hiding || rec.hideTimer !== null) return;
  rec.hideTimer = window.setTimeout(() => {
    rec.hiding = true;
    rec.el.classList.remove("show");
    rec.el.classList.add("hide");
  }, delayHideMs);
  rec.removeTimer = window.setTimeout(() => removeRecord(rec), delayHideMs + 550);
}

/**
 * 钉住当前（及钉住期间新产生的）收藏 toast：暂停自动淡出消失，让引导能在镂空里展示。
 * 返回解钉函数（幂等，带 9s 自释放兜底防止 toast 与引导镂空长期停在原地）；全部解钉后存活 toast 立即开始淡出。
 */
export function pinCollectibleToasts(): () => void {
  pins++;
  if (pins > 0) {
    for (const rec of records) {
      if (rec.hiding) continue;
      if (rec.hideTimer !== null) window.clearTimeout(rec.hideTimer);
      if (rec.removeTimer !== null) window.clearTimeout(rec.removeTimer);
      rec.hideTimer = null;
      rec.removeTimer = null;
    }
  }
  let released = false;
  const safety = window.setTimeout(() => release(), 9000);
  const release = () => {
    if (released) return;
    released = true;
    window.clearTimeout(safety);
    pins = Math.max(0, pins - 1);
    if (pins === 0) {
      for (const rec of records) scheduleFade(rec, 0);
    }
  };
  return release;
}

/**
 * 解锁收藏品 / 盖章 / 成就章的全局 toast：挂在 document.body 最高层，避免被通关遮罩
 * 或收藏品弹窗盖住；多条同时解锁时纵向叠放，最老的多余 toast 提前退场。
 */
export function showCollectibleToast(
  title: string,
  kind: "collectible" | "stamp" | "achievement" = "collectible",
  opts?: { forceToastGuide?: boolean },
): void {
  if (typeof document === "undefined") return;
  if (!stackEl || !stackEl.isConnected) {
    stackEl = document.createElement("div");
    stackEl.className = "collectible-toast-stack";
    document.body.appendChild(stackEl);
  }
  const item = document.createElement("div");
  item.className = `collectible-toast ${kind}`;
  const mark = document.createElement("span");
  mark.className = "collectible-toast-mark";
  const text = document.createElement("span");
  text.className = "collectible-toast-text";
  text.textContent = title;
  item.append(mark, text);
  stackEl.appendChild(item);
  audio.play("collectibleToast", { cooldown: 0.15 });

  while (stackEl.children.length > 4) {
    stackEl.firstElementChild?.remove();
  }

  const rec: ToastRecord = { el: item, hideTimer: null, removeTimer: null, hiding: false };
  records.add(rec);
  window.setTimeout(() => item.classList.add("show"), 20);
  if (pins === 0) scheduleFade(rec, 3300);

  guide.notifyCollectibleToast(pinCollectibleToasts, opts?.forceToastGuide ?? false);
}
