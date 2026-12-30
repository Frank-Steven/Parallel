import { describe, expect, it } from "vitest";
import { buildDiagnosticReport, buildGitHubIssueUrl, reportFileName, serializeReportCapped } from "./report";

describe("recovery/report 诊断报告与 GitHub 链接", () => {
  it("报告体积超限时按优先级裁剪但保留触发原因、错误与棋盘现场", () => {
    const bigBoard = { tiles: "x".repeat(70_000) };
    const report = buildDiagnosticReport({
      trigger: "test-critical",
      error: { message: "CriticalFailure", stack: "stack-line-1" },
      levelStateJson: bigBoard,
      fullSavesRaw: "y".repeat(60_000),
      recentInputs: Array.from({ length: 40 }, (_, i) => ({ t: i, key: "w" })),
      recentErrors: Array.from({ length: 40 }, (_, i) => ({ t: i, text: `err ${i} ${"z".repeat(300)}` })),
    });
    const json90k = serializeReportCapped(report, 90_000);
    expect(new TextEncoder().encode(json90k).length).toBeLessThanOrEqual(90_000);
    const parsed = JSON.parse(json90k);
    expect(parsed.trigger).toBe("test-critical");
    expect(parsed.error.message).toBe("CriticalFailure");
    expect(parsed.fullSavesRaw).toBeUndefined();
    expect(parsed.levelStateJson.tiles.length).toBe(70_000);

    // 极限小预算下仍严格不超 maxBytes（启动最后一层兜底）
    const tiny = serializeReportCapped(report, 20_000);
    expect(new TextEncoder().encode(tiny).length).toBeLessThanOrEqual(20_000);
  });

  it("GitHub Issue 链接预填标题/正文且总长度封顶", () => {
    const report = buildDiagnosticReport({
      trigger: "loop-exception-rate",
      error: { message: "TypeError: boom", stack: "frame\n".repeat(2_000) },
      scene: { levelUrl: "/6-2.json" },
    });
    const url = buildGitHubIssueUrl(report, 6_800);
    expect(url.startsWith("https://github.com/Frank-Steven/Parallel/issues/new?")).toBe(true);
    expect(url.length).toBeLessThanOrEqual(6_800);
  });

  it("报告文件名格式稳定可读", () => {
    const name = reportFileName(new Date(2026, 11, 27, 13, 5, 9));
    expect(name).toBe("parallel-report-20261227-130509.json");
  });
});
