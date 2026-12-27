import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSaves, markCollectiblesRead, startNewGame } from "./store";

const m = new Map<string, string>();
const storeStub = {
  getItem: (k: string) => m.get(k) ?? null,
  setItem: (k: string, v: string) => void m.set(k, String(v)),
  removeItem: (k: string) => void m.delete(k),
  clear: () => m.clear(),
};

vi.stubGlobal("localStorage", storeStub);
vi.stubGlobal("window", { dispatchEvent: () => true });
vi.stubGlobal("CustomEvent", class { constructor(public type: string, public init?: unknown) {} });

describe("store 存档写入保护、备份轮换与损坏恢复", () => {
  beforeEach(() => m.clear());

  it("正常写入轮换上一份到 backup 键；主存档损坏时自动备份坏串并从 backup 恢复而非清空", () => {
    startNewGame(0, "/1-1.json");
    markCollectiblesRead(["c1"]);
    const primaryAfterSecond = m.get("parallel:saves")!;
    const backupAfterSecond = m.get("parallel:saves:backup");
    expect(backupAfterSecond).toBeTruthy();
    expect(backupAfterSecond).not.toBe(primaryAfterSecond);

    // 再写一次使 backup 等于上一次有效进度
    markCollectiblesRead(["c2"]);
    const lastGood = JSON.parse(m.get("parallel:saves")!) as { slots: { readCollectibles: string[] }[] };
    expect(lastGood.slots[0].readCollectibles).toEqual(["c1", "c2"]);

    // 人为损坏主键
    m.set("parallel:saves", "{broken-json!!!");
    const recovered = loadSaves();
    // 从上次正常写入前的 backup 恢复（backup 是 c2 写入前的状态，含 c1）
    expect(recovered[0]).toBeTruthy();
    expect(m.get("parallel:saves:corrupt")).toBe("{broken-json!!!");
    expect(m.get("parallel:saves")).not.toBe("{broken-json!!!");
  });

  it("localStorage 配额满抛错时写入函数不向上抛异常", () => {
    startNewGame(0, "/1-1.json");
    const originalSet = m.set.bind(m);
    const throwingProxy = new Proxy(storeStub, {
      get(target, prop) {
        if (prop === "setItem") {
          return (k: string, v: string) => {
            if (k === "parallel:saves") throw new DOMException("QuotaExceededError", "QuotaExceededError");
            target.setItem(k, v);
          };
        }
        return Reflect.get(target, prop);
      },
    });
    void originalSet;
    vi.stubGlobal("localStorage", throwingProxy);
    try {
      expect(() => markCollectiblesRead(["will-fail-to-save"])).not.toThrow();
    } finally {
      vi.stubGlobal("localStorage", storeStub);
    }
  });
});
