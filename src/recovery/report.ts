import type { HealthLogRecord } from "../health/types";
import { collectSavesSummary } from "../health/blackbox";

export interface DiagnosticReport {
  reportVersion: 1;
  appVersion: string;
  gitSha: string;
  generatedAt: string;
  platform: string;
  userAgent: string;
  language: string;
  viewport: { width: number; height: number; devicePixelRatio: number };
  trigger: string;
  error?: { message: string; stack?: string };
  scene?: Record<string, unknown>;
  levelStateJson?: unknown;
  recentErrors: { t: number; text: string }[];
  recentInputs: { t: number; key: string }[];
  recentSelfHeals: HealthLogRecord[];
  savesSummary?: unknown;
  fullSavesRaw?: string;
}

declare const __APP_VERSION__: string | undefined;
declare const __GIT_SHA__: string | undefined;

export function appVersionString(): string {
  return typeof __APP_VERSION__ !== "undefined" && __APP_VERSION__ ? __APP_VERSION__ : "0.2.0";
}

export function gitShaString(): string {
  return typeof __GIT_SHA__ !== "undefined" && __GIT_SHA__ ? __GIT_SHA__ : "unknown";
}

export function detectPlatform(): string {
  const w = globalThis as unknown as { __TAURI__?: unknown };
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const os = /Android/i.test(ua)
    ? "android"
    : /iPhone|iPad|iPod/i.test(ua)
      ? "ios"
      : /Windows/i.test(ua)
        ? "windows"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "macos"
          : /Linux/i.test(ua)
            ? "linux"
            : "unknown";
  return w.__TAURI__ ? `${os}-tauri` : `${os}-web`;
}

function defaultEnv() {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return {
    appVersion: appVersionString(),
    gitSha: gitShaString(),
    generatedAt: new Date().toISOString(),
    platform: detectPlatform(),
    userAgent: nav?.userAgent ?? "",
    language: nav?.language ?? "",
    viewport: {
      width: typeof window !== "undefined" ? window.innerWidth : 0,
      height: typeof window !== "undefined" ? window.innerHeight : 0,
      devicePixelRatio: typeof window !== "undefined" ? window.devicePixelRatio : 1,
    },
  };
}

export function buildDiagnosticReport(
  partial: Pick<DiagnosticReport, "trigger"> & Partial<Omit<DiagnosticReport, "trigger">>,
): DiagnosticReport {
  return {
    ...defaultEnv(),
    reportVersion: 1,
    ...partial,
    recentErrors: partial.recentErrors ?? [],
    recentInputs: partial.recentInputs ?? [],
    recentSelfHeals: partial.recentSelfHeals ?? [],
    savesSummary: partial.savesSummary ?? collectSavesSummary() ?? undefined,
  };
}

function byteLen(s: string): number {
  try {
    return new TextEncoder().encode(s).length;
  } catch {
    return s.length * 2;
  }
}

/** 序列化报告并控制在 maxBytes 内：按优先级裁剪（输入/错误缓冲 → 历史快照 → 全量存档），绝不丢关键触发与错误栈。 */
export function serializeReportCapped(report: DiagnosticReport, maxBytes = 96_000): string {
  const full = JSON.stringify(report);
  if (byteLen(full) <= maxBytes) return full;

  const stage1: DiagnosticReport = {
    ...report,
    recentInputs: report.recentInputs.slice(-10),
    recentErrors: report.recentErrors.slice(-15),
    fullSavesRaw: undefined,
  };
  const s1 = JSON.stringify(stage1);
  if (byteLen(s1) <= maxBytes) return s1;

  const stage2: DiagnosticReport = {
    ...stage1,
    recentErrors: report.error ? stage1.recentErrors.slice(-5) : [],
    recentSelfHeals: report.recentSelfHeals.slice(-3).map((r) => ({ ...r, levelStateJson: undefined })),
    savesSummary: undefined,
  };
  const s2 = JSON.stringify(stage2);
  if (byteLen(s2) <= maxBytes) return s2;

  const stage3: DiagnosticReport = {
    ...stage2,
    recentSelfHeals: [],
    recentErrors: [],
    scene: report.scene ? { levelUrl: report.scene.levelUrl ?? null } : undefined,
  };
  const s3 = JSON.stringify(stage3);
  if (byteLen(s3) <= maxBytes) return s3;
  // 最后硬兜底：保证绝不超 maxBytes（防止超大棋盘 JSON 撑爆本地环形存储）
  return JSON.stringify({ ...stage3, levelStateJson: undefined });
}

const ISSUE_BASE = "https://github.com/Frank-Steven/Parallel/issues/new";

export function buildGitHubIssueUrl(reportOrJson: DiagnosticReport | string, maxUrlLen = 6_800): string {
  let report: Partial<DiagnosticReport> = {};
  try {
    report = typeof reportOrJson === "string" ? (JSON.parse(reportOrJson) as DiagnosticReport) : reportOrJson;
  } catch { /* 用默认值 */ }

  const sceneObj = (report.scene ?? {}) as Record<string, unknown>;
  const where = typeof sceneObj.levelUrl === "string" ? sceneObj.levelUrl : String(sceneObj.sceneName ?? "menu");
  const msg = report.error?.message ?? report.trigger ?? "运行异常";
  const title = `[自动诊断] ${report.platform ?? ""} ${where} - ${msg.slice(0, 40)}`.slice(0, 180);

  const fullBody = [
    "## 问题描述",
    "（请补充当时正在进行的操作）",
    "",
    "## 环境",
    `- 版本：${report.appVersion ?? "?"} (${report.gitSha ?? "?"})`,
    `- 平台：${report.platform ?? "?"} / ${report.userAgent ?? ""}`,
    `- 场景：${where}`,
    `- 触发：${report.trigger ?? "manual"}`,
    "",
    "## 错误摘要",
    "```",
    `${msg}\n${report.error?.stack ?? ""}`.slice(0, 1_800),
    "```",
    "",
    "> 完整 JSON 诊断报告已自动下载/可复制，请拖入或粘贴到本 issue 中（内含关卡现场状态，便于直接回读复现）。",
  ].join("\n");

  for (let cut = fullBody.length; cut >= 400; cut = Math.floor(cut * 0.7)) {
    const body = fullBody.slice(0, cut) + (cut < fullBody.length ? "\n…（正文超长已截断）" : "");
    const url = `${ISSUE_BASE}?${new URLSearchParams({ title, body }).toString()}`;
    if (url.length <= maxUrlLen) return url;
  }
  return `${ISSUE_BASE}?${new URLSearchParams({ title: title.slice(0, 60), body: "详见下载的诊断报告 JSON。" }).toString()}`;
}

export function reportFileName(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `parallel-report-${stamp}.json`;
}

export function downloadReportJson(json: string, filename = reportFileName()): boolean {
  try {
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
    return true;
  } catch {
    return false;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 走降级 */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function openExternalUrl(url: string): void {
  try {
    const w = window as unknown as { __TAURI__?: { core?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } } };
    const invoke = w.__TAURI__?.core?.invoke;
    if (invoke) {
      void invoke("plugin:opener|open_url", { url }).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
      return;
    }
  } catch { /* 走 window.open */ }
  window.open(url, "_blank", "noopener,noreferrer");
}
