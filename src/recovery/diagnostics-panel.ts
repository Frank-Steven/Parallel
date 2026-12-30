import { appendHealthLog, loadHealthLog } from "../health/blackbox";
import { loadSettings } from "../ui/store";
import {
  buildDiagnosticReport,
  buildGitHubIssueUrl,
  copyTextToClipboard,
  downloadReportJson,
  openExternalUrl,
  reportFileName,
  serializeReportCapped,
} from "./report";

let openRoot: HTMLDivElement | null = null;

export function isDiagnosticsPanelOpen(): boolean {
  return openRoot !== null && openRoot.isConnected;
}

/** 打开设置页「故障诊断」弹窗（幂等）。 */
export function openDiagnosticsPanel(getCurrentReportJson?: () => string): void {
  if (isDiagnosticsPanelOpen()) return;

  const root = document.createElement("div");
  root.setAttribute("data-diagnostics-panel", "1");
  Object.assign(root.style, {
    position: "fixed",
    inset: "0",
    zIndex: "200000",
    background: "rgba(8, 10, 18, 0.72)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "16px",
    boxSizing: "border-box",
  } as Partial<CSSStyleDeclaration>);

  const box = document.createElement("div");
  Object.assign(box.style, {
    width: "min(94vw, 520px)",
    maxHeight: "90vh",
    overflowY: "auto",
    background: "#161c2e",
    color: "#eef2fa",
    fontFamily: "system-ui, -apple-system, sans-serif",
    padding: "20px",
    boxSizing: "border-box",
    borderLeft: "4px solid #5c7fb8",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  } as Partial<CSSStyleDeclaration>);

  const header = document.createElement("div");
  Object.assign(header.style, { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" });
  const title = document.createElement("div");
  title.textContent = "运行与故障诊断";
  Object.assign(title.style, { fontSize: "18px", fontWeight: "600" });

  const btnCss = (primary = false): Partial<CSSStyleDeclaration> => ({
    borderRadius: "0",
    border: "1px solid rgba(255,255,255,0.14)",
    background: primary ? "#35507c" : "#232d46",
    color: "#eef2fa",
    fontSize: "13px",
    fontFamily: "inherit",
    padding: "9px 12px",
    cursor: "pointer",
  });

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "关闭";
  Object.assign(closeBtn.style, btnCss());
  closeBtn.addEventListener("click", () => closeDiagnosticsPanel());
  header.appendChild(title);

  const summary = document.createElement("div");
  const records = loadHealthLog();
  const autoCount = records.filter((r) => r.level === "L1" || r.level === "L2" || r.level === "L3").length;
  summary.textContent = `游戏会自动检测并静默修复常见运行异常。本地留存最近 ${records.length} 条记录（其中自动恢复 ${autoCount} 次）。`;
  Object.assign(summary.style, { fontSize: "12px", color: "#b9c3d9", lineHeight: "1.6" });

  let fullSaves = false;
  const label = document.createElement("label");
  label.style.cssText = "display:flex;align-items:center;gap:8px;font-size:12px;color:#b9c3d9;cursor:pointer;";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.addEventListener("change", () => { fullSaves = cb.checked; });
  label.append(cb, document.createTextNode("导出时附带完整存档数据（默认不带）"));

  const status = document.createElement("div");
  Object.assign(status.style, { fontSize: "12px", color: "#9fd0b5", minHeight: "16px" });

  const makeCurrentJson = () => {
    if (getCurrentReportJson) return getCurrentReportJson();
    const r = buildDiagnosticReport({ trigger: "settings-diagnostics-panel" });
    if (fullSaves) {
      try { r.fullSavesRaw = localStorage.getItem("parallel:saves") ?? undefined; } catch { /* ignore */ }
    }
    return serializeReportCapped(r, 120_000);
  };

  const actionRow = document.createElement("div");
  Object.assign(actionRow.style, { display: "flex", flexWrap: "wrap", gap: "8px" });
  const mkAction = (text: string, fn: () => void, primary = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    Object.assign(b.style, btnCss(primary));
    b.addEventListener("click", fn);
    return b;
  };
  actionRow.append(
    mkAction("下载诊断报告", () => {
      const ok = downloadReportJson(makeCurrentJson());
      status.textContent = ok ? `已下载 ${reportFileName()}（浏览器下载目录）` : "下载失败，请尝试复制";
    }, true),
    mkAction("复制报告", () => {
      void copyTextToClipboard(makeCurrentJson()).then((ok) => {
        status.textContent = ok ? "已复制到剪贴板" : "复制失败，请改用下载";
      });
    }),
    mkAction("去 GitHub 反馈", () => {
      const json = makeCurrentJson();
      downloadReportJson(json);
      openExternalUrl(buildGitHubIssueUrl(json));
      status.textContent = "已下载 JSON 并打开外部浏览器，请把 JSON 文件拖进 issue";
    }),
  );

  const histTitle = document.createElement("div");
  histTitle.textContent = "最近自动恢复 / 救生记录（可单独导出该次发生时的关卡现场）";
  Object.assign(histTitle.style, { fontSize: "12px", color: "#9aa8c7", marginTop: "4px" });

  const list = document.createElement("div");
  Object.assign(list.style, { display: "flex", flexDirection: "column", gap: "6px", maxHeight: "180px", overflowY: "auto" });
  const reversed = records.slice().reverse().slice(0, 10);
  if (reversed.length === 0) {
    const empty = document.createElement("div");
    empty.textContent = "暂无异常记录。";
    empty.style.cssText = "font-size:12px;color:#6f7d9c;padding:8px 0;";
    list.appendChild(empty);
  }
  for (const rec of reversed) {
    const row = document.createElement("div");
    Object.assign(row.style, { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", background: "#1d253b", padding: "7px 9px" });
    const info = document.createElement("div");
    const time = new Date(rec.ts).toLocaleString();
    info.textContent = `${time} · ${rec.level ?? rec.kind} · ${rec.message.slice(0, 34)}`;
    Object.assign(info.style, { fontSize: "11px", color: "#c6d0e6", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });
    const exportOne = document.createElement("button");
    exportOne.type = "button";
    exportOne.textContent = "导出该次";
    Object.assign(exportOne.style, { ...btnCss(), padding: "5px 9px", fontSize: "11px", flexShrink: "0" } as Partial<CSSStyleDeclaration>);
    exportOne.addEventListener("click", () => {
      let board: unknown = undefined;
      if (rec.levelStateJson) {
        try { board = JSON.parse(rec.levelStateJson); } catch { board = rec.levelStateJson; }
      }
      const r = buildDiagnosticReport({
        trigger: `history-record:${rec.kind}:${rec.level ?? ""}`,
        scene: { sceneName: rec.sceneName ?? null, levelUrl: rec.levelUrl ?? null },
        error: { message: rec.message, stack: rec.stack },
        levelStateJson: board,
      });
      downloadReportJson(serializeReportCapped(r, 120_000), `parallel-incident-${rec.ts}.json`);
      status.textContent = `已导出该次记录现场（${time}）`;
    });
    row.append(info, exportOne);
    list.appendChild(row);
  }

  box.append(header, summary, label, actionRow, status, histTitle, list);
  root.appendChild(box);

  const closePanel = () => closeDiagnosticsPanel();
  void closePanel;

  const onKeyCapture = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    const back = loadSettings().keymap.back.toLowerCase();
    if (e.key.toLowerCase() === back) closeDiagnosticsPanel();
  };
  const onPointerCapture = (e: Event) => {
    if (typeof Node !== "undefined" && e.target instanceof Node && root.contains(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener("keydown", onKeyCapture, true);
  for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "click"]) {
    window.addEventListener(t, onPointerCapture, true);
  }
  root.addEventListener("click", (e) => {
    if (e.target === root) closeDiagnosticsPanel();
    e.stopPropagation();
  });
  root.addEventListener("pointerdown", (e) => e.stopPropagation());

  closeCallbacks = () => {
    window.removeEventListener("keydown", onKeyCapture, true);
    for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "click"]) {
      window.removeEventListener(t, onPointerCapture, true);
    }
  };

  document.body.appendChild(root);
  openRoot = root;
  appendHealthLog({ ts: Date.now(), kind: "diagnostics-panel-open", level: "info", message: "打开设置页诊断面板" });
}

let closeCallbacks: (() => void) | null = null;

export function closeDiagnosticsPanel(): void {
  if (!openRoot) return;
  closeCallbacks?.();
  closeCallbacks = null;
  openRoot.remove();
  openRoot = null;
}
