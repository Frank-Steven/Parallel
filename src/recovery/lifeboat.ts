import {
  buildGitHubIssueUrl,
  copyTextToClipboard,
  downloadReportJson,
  openExternalUrl,
  reportFileName,
} from "./report";

export interface LifeboatOptions {
  reason: string;
  getReportJson: () => string;
  onSoftRecover?: () => boolean;
  onReload?: () => void;
  onExitProcess?: () => Promise<unknown> | unknown;
  onOpen?: () => void;
  onClose?: () => void;
}

let activeRoot: HTMLDivElement | null = null;
let cleanupFns: (() => void)[] = [];
let closeCallback: (() => void) | undefined;

export function isLifeboatOpen(): boolean {
  return activeRoot !== null && activeRoot.isConnected;
}

export function closeLifeboat(): void {
  if (!activeRoot) return;
  for (const fn of cleanupFns.splice(0)) {
    try { fn(); } catch { /* ignore */ }
  }
  activeRoot.remove();
  activeRoot = null;
  try {
    delete document.body.dataset.lifeboatActive;
    const app = document.getElementById("app") as HTMLElement | null;
    if (app) app.style.pointerEvents = "";
  } catch { /* ignore */ }
  const cb = closeCallback;
  closeCallback = undefined;
  if (cb) { try { cb(); } catch { /* ignore */ } }
}

const BASE_BTN_STYLE: Partial<CSSStyleDeclaration> = {
  appearance: "none",
  border: "1px solid rgba(255,255,255,0.14)",
  borderRadius: "0",
  background: "#27324a",
  color: "#eef2fa",
  fontSize: "14px",
  fontFamily: "system-ui, -apple-system, sans-serif",
  padding: "11px 14px",
  minHeight: "44px",
  cursor: "pointer",
  textAlign: "center",
  lineHeight: "1.3",
};

function makeButton(label: string, onClick: () => void, primary = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  Object.assign(b.style, BASE_BTN_STYLE);
  if (primary) b.style.background = "#3c5a88";
  b.addEventListener("mouseenter", () => {
    b.style.background = primary ? "#4a6ea5" : "#33415f";
  });
  b.addEventListener("mouseleave", () => {
    b.style.background = primary ? "#3c5a88" : "#27324a";
  });
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return b;
}

/** 打开独立救生面板（幂等：已打开时只更新原因文案，不叠第二层）。 */
export function openLifeboat(opts: LifeboatOptions): void {
  if (isLifeboatOpen()) {
    const reasonEl = activeRoot!.querySelector<HTMLElement>("[data-lifeboat-reason]");
    if (reasonEl) reasonEl.textContent = `触发原因：${opts.reason}`;
    return;
  }

  closeCallback = opts.onClose;
  try { opts.onOpen?.(); } catch { /* ignore */ }

  const root = document.createElement("div");
  root.setAttribute("data-lifeboat", "1");
  Object.assign(root.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147483647",
    background: "rgba(10, 13, 22, 0.96)",
    color: "#eef2fa",
    fontFamily: "system-ui, -apple-system, sans-serif",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    padding: "20px",
    boxSizing: "border-box",
  } as Partial<CSSStyleDeclaration>);

  const box = document.createElement("div");
  Object.assign(box.style, {
    width: "min(94vw, 480px)",
    maxHeight: "92vh",
    overflowY: "auto",
    background: "#182033",
    borderRadius: "0",
    padding: "24px",
    boxSizing: "border-box",
    borderLeft: "4px solid #d8b35a",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  } as Partial<CSSStyleDeclaration>);

  const title = document.createElement("div");
  title.textContent = "游戏运行异常恢复";
  Object.assign(title.style, { fontSize: "20px", fontWeight: "600", letterSpacing: "0.5px" });

  const desc = document.createElement("div");
  desc.textContent = "已通关进度、收藏品与印章已保存在本地，不会丢失。你可以直接选择下方任一恢复方式，或先保存一份诊断报告帮助我们定位问题。";
  Object.assign(desc.style, { fontSize: "13px", lineHeight: "1.6", color: "#b9c3d9" });

  const reasonEl = document.createElement("div");
  reasonEl.setAttribute("data-lifeboat-reason", "1");
  reasonEl.textContent = `触发原因：${opts.reason}`;
  Object.assign(reasonEl.style, { fontSize: "11px", color: "#7f8ca8", wordBreak: "break-all" });

  const status = document.createElement("div");
  status.textContent = "";
  Object.assign(status.style, { fontSize: "12px", color: "#9fd0b5", minHeight: "16px", lineHeight: "1.4" });
  const setStatus = (text: string) => { status.textContent = text; };

  const softBtn = makeButton("尝试返回主菜单（不重载页面）", () => {
    let ok = false;
    try { ok = opts.onSoftRecover ? opts.onSoftRecover() : false; } catch (e) { console.error("[lifeboat] soft recover failed", e); }
    if (ok) closeLifeboat();
    else setStatus("软恢复未生效，请改用「重新加载游戏」或「完全退出程序」。");
  });
  if (!opts.onSoftRecover) softBtn.style.display = "none";

  const reloadBtn = makeButton("重新加载游戏（推荐）", () => {
    try {
      if (opts.onReload) opts.onReload();
      else location.reload();
    } catch { location.reload(); }
  }, true);

  const hasTauri = Boolean((window as unknown as { __TAURI__?: unknown }).__TAURI__);
  const exitBtn = makeButton("完全退出程序（手动重开）", () => {
    try {
      if (opts.onExitProcess) {
        void opts.onExitProcess();
      } else {
        void window.__TAURI__?.core?.invoke?.("plugin:app|exit", { exitCode: 0 });
      }
    } catch (e) { console.error("[lifeboat] exit failed", e); }
  });
  if (!hasTauri) exitBtn.style.display = "none";

  const actionGrid = document.createElement("div");
  Object.assign(actionGrid.style, { display: "grid", gridTemplateColumns: "1fr", gap: "9px", marginTop: "4px" });
  actionGrid.append(softBtn, reloadBtn, exitBtn);
  if (!hasTauri) {
    const webTip = document.createElement("div");
    webTip.textContent = "网页版如需彻底重启，也可直接关闭本标签页后重新打开。";
    Object.assign(webTip.style, { fontSize: "12px", color: "#8d99b5" });
    actionGrid.appendChild(webTip);
  }

  const sep = document.createElement("div");
  sep.textContent = "问题反馈（可选，完全在本地生成）";
  Object.assign(sep.style, { fontSize: "13px", color: "#b9c3d9", marginTop: "8px", fontWeight: "600" });

  const reportRow = document.createElement("div");
  Object.assign(reportRow.style, { display: "flex", flexDirection: "column", gap: "8px" });

  const dlBtn = makeButton("下载诊断报告 JSON", () => {
    try {
      const name = reportFileName();
      const ok = downloadReportJson(opts.getReportJson(), name);
      setStatus(ok ? `已下载 ${name}（浏览器「下载」目录）` : "下载失败，请尝试复制到剪贴板");
    } catch { setStatus("生成报告失败，请直接点击重新加载"); }
  });
  const copyBtn = makeButton("复制报告到剪贴板", () => {
    void copyTextToClipboard(opts.getReportJson()).then((ok) => {
      setStatus(ok ? "报告已复制到剪贴板，可直接粘贴发送" : "复制失败，请改用「下载诊断报告 JSON」");
    });
  });
  const issueBtn = makeButton("提交到 GitHub Issue", () => {
    try {
      const json = opts.getReportJson();
      downloadReportJson(json);
      openExternalUrl(buildGitHubIssueUrl(json));
      setStatus("已自动下载完整报告 JSON 并打开外部浏览器，请将 JSON 文件一并拖入 issue");
    } catch { setStatus("打开 GitHub 失败，请使用下载或复制按钮"); }
  });
  reportRow.append(dlBtn, copyBtn, issueBtn);

  box.append(title, desc, reasonEl, actionGrid, sep, reportRow, status);
  root.appendChild(box);
  // 面板内部空白处的冒泡事件在 root 截停，防止穿透触发 window 级游戏 click/pointer 监听
  for (const t of ["click", "pointerdown", "pointerup"]) {
    root.addEventListener(t, (e) => e.stopPropagation());
  }

  // 输入隔离：面板外所有指针/鼠标/滚轮事件直接拦截；面板内只放行目标按钮 click（其余按键在捕获阶段吞掉并自处理）
  const inRoot = (target: EventTarget | null): boolean =>
    typeof Node !== "undefined" && target instanceof Node && root.contains(target);

  const onCapturePointer = (e: Event) => {
    if (inRoot(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onCaptureKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (e.key === "Enter" || e.key === " ") {
      const active = document.activeElement;
      if (active && inRoot(active) && active.tagName === "BUTTON") (active as HTMLButtonElement).click();
      else {
        // 默认聚焦主推荐按钮：空格/回车直接重新加载
        reloadBtn.focus();
        reloadBtn.click();
      }
    }
  };
  const onCaptureContextMenu = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  const pointerTypes = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "wheel", "touchstart", "touchmove", "touchend"] as const;
  for (const t of pointerTypes) window.addEventListener(t, onCapturePointer, true);
  window.addEventListener("keydown", onCaptureKey, true);
  window.addEventListener("contextmenu", onCaptureContextMenu, true);
  cleanupFns.push(() => {
    for (const t of pointerTypes) window.removeEventListener(t, onCapturePointer, true);
    window.removeEventListener("keydown", onCaptureKey, true);
    window.removeEventListener("contextmenu", onCaptureContextMenu, true);
  });

  document.body.appendChild(root);
  document.body.dataset.lifeboatActive = "1";
  const app = document.getElementById("app") as HTMLElement | null;
  if (app) app.style.pointerEvents = "none";
  activeRoot = root;
  try { reloadBtn.focus(); } catch { /* ignore */ }
}

/** 安装手动紧急手势（window capture，完全绕开游戏按键分发）：
 *  - 桌面：长按 Escape 2.5s（或 Ctrl/Cmd+Shift+F12）；
 *  - 触屏：三指同时按住屏幕 2s。 */
export function installEmergencyGestures(onTrigger: (reason: string) => void): () => void {
  if (typeof window === "undefined") return () => {};
  let escTimer: number | null = null;
  let escArmed = true;
  const touches = new Set<number>();
  let touchTimer: number | null = null;

  const clearEscTimer = () => {
    if (escTimer !== null) {
      window.clearTimeout(escTimer);
      escTimer = null;
    }
  };
  const clearTouchTimer = () => {
    if (touchTimer !== null) {
      window.clearTimeout(touchTimer);
      touchTimer = null;
    }
  };
  const canTrigger = () => !isLifeboatOpen() && document.body?.dataset.lifeboatActive !== "1";

  const onKeyDown = (e: KeyboardEvent) => {
    if (!canTrigger()) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "F12") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) onTrigger("hotkey-ctrl-shift-f12");
      return;
    }
    if (e.key !== "Escape" || e.repeat || !escArmed || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector(".key-binding.capturing")) return; // 正在设置页改键时不抢 Esc
    escArmed = false;
    clearEscTimer();
    escTimer = window.setTimeout(() => {
      escTimer = null;
      if (canTrigger()) onTrigger("hold-esc-2.5s");
    }, 2_500);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      clearEscTimer();
      escArmed = true;
    }
  };
  const onBlur = () => {
    clearEscTimer();
    clearTouchTimer();
    escArmed = true;
    touches.clear();
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType !== "touch" || !canTrigger()) return;
    touches.add(e.pointerId);
    if (touches.size >= 3 && touchTimer === null) {
      touchTimer = window.setTimeout(() => {
        touchTimer = null;
        if (canTrigger() && touches.size >= 3) onTrigger("three-finger-hold-2s");
      }, 2_000);
    }
  };
  const onPointerEnd = (e: PointerEvent) => {
    touches.delete(e.pointerId);
    if (touches.size < 3) clearTouchTimer();
  };

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", onPointerEnd, true);
  window.addEventListener("pointercancel", onPointerEnd, true);

  return () => {
    clearEscTimer();
    clearTouchTimer();
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("pointerup", onPointerEnd, true);
    window.removeEventListener("pointercancel", onPointerEnd, true);
  };
}
