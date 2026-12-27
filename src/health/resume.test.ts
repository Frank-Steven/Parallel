import { describe, expect, it } from "vitest";
import {
  canAutoEnterLevel,
  canAutoReload,
  consumeResumeIntent,
  markBootComplete,
  markBootStart,
  recordAutoLevelAttempt,
  recordAutoReload,
  writeResumeIntent,
} from "./resume";
import type { KeyValueStore } from "./resume";

function memStore(): KeyValueStore {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

describe("health/resume 恢复意图与跨重载熔断账本", () => {
  it("resume 意图一次性消费、30 秒过期", () => {
    const s = memStore();
    writeResumeIntent(s, { kind: "level", url: "/7-5.json", ts: 10_000 });
    expect(consumeResumeIntent(s, 20_000)).toEqual({ kind: "level", url: "/7-5.json", ts: 10_000 });
    expect(consumeResumeIntent(s, 21_000)).toBeNull();

    writeResumeIntent(s, { kind: "menu", ts: 10_000 });
    expect(consumeResumeIntent(s, 10_000 + 31_000)).toBeNull();
  });

  it("5 分钟内最多自动 reload 2 次；同一关卡 10 分钟内最多自动重进 2 次（不影响其它关）", () => {
    const s = memStore();
    expect(canAutoReload(s, 1_000)).toBe(true);
    recordAutoReload(s, 1_000);
    recordAutoReload(s, 60_000);
    expect(canAutoReload(s, 61_000)).toBe(false);
    expect(canAutoReload(s, 5 * 60_000 + 1_001)).toBe(true); // 滑出窗口

    recordAutoLevelAttempt(s, 1_000, "/8-3.json");
    recordAutoLevelAttempt(s, 2_000, "/8-3.json");
    expect(canAutoEnterLevel(s, 3_000, "/8-3.json")).toBe(false);
    expect(canAutoEnterLevel(s, 3_000, "/8-4.json")).toBe(true);
    expect(canAutoEnterLevel(s, 11 * 60_000, "/8-3.json")).toBe(true);
  });

  it("markBootStart 不清除 resume 意图且能识别上次启动未完成", () => {
    const s = memStore();
    writeResumeIntent(s, { kind: "level", url: "/2-3.json", ts: 10 });
    expect(markBootStart(s, 100)).toBe(false);
    expect(consumeResumeIntent(s, 100)).toEqual({ kind: "level", url: "/2-3.json", ts: expect.any(Number) });

    markBootComplete(s);
    expect(markBootStart(s, 200)).toBe(false);
    expect(markBootStart(s, 300)).toBe(true); // 上次未 markBootComplete
  });
});
