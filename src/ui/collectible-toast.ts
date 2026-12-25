import { audio } from "../audio";

let stackEl: HTMLDivElement | null = null;

/**
 * 解锁收藏品 / 盖章的全局 toast：挂在 document.body 最高层，避免被通关遮罩
 * 或收藏品弹窗盖住；多条同时解锁时纵向叠放，最老的多余 toast 提前退场。
 */
export function showCollectibleToast(title: string, kind: "collectible" | "stamp" = "collectible"): void {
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
  audio.play(kind === "stamp" ? "saveConfirm" : "toast", { cooldown: 0.08 });

  while (stackEl.children.length > 4) {
    stackEl.firstElementChild?.remove();
  }

  window.setTimeout(() => item.classList.add("show"), 20);
  window.setTimeout(() => {
    item.classList.remove("show");
    item.classList.add("hide");
  }, 3300);
  window.setTimeout(() => {
    item.remove();
    if (stackEl && stackEl.children.length === 0) {
      stackEl.remove();
      stackEl = null;
    }
  }, 3850);
}
