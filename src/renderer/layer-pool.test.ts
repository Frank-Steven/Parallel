import { describe, expect, it } from "vitest";
import { LayerPool, MAX_LAYER } from "./layer-pool";

describe("LayerPool", () => {
  it("分配从 1 开始递增，layer 0 保留", () => {
    const pool = new LayerPool();
    expect(pool.acquire("a")).toBe(1);
    expect(pool.acquire("b")).toBe(2);
    expect(pool.acquire("c")).toBe(3);
  });

  it("已持有的 key 重复分配返回原 layer，不占新位", () => {
    const pool = new LayerPool();
    pool.acquire("a");
    pool.acquire("b");
    expect(pool.acquire("a")).toBe(1);
    expect(pool.get("a")).toBe(1);
    expect(pool.acquire("c")).toBe(3);
  });

  it("释放后新 key 复用最小空闲号（修补空洞）", () => {
    const pool = new LayerPool();
    pool.acquire("a");
    pool.acquire("b");
    pool.acquire("c");
    pool.release("b");
    expect(pool.get("b")).toBeUndefined();
    expect(pool.acquire("d")).toBe(2);
    expect(pool.acquire("e")).toBe(4);
  });

  it("释放未持有的 key 是空操作", () => {
    const pool = new LayerPool();
    pool.acquire("a");
    pool.release("nope");
    expect(pool.acquire("b")).toBe(2);
  });

  it("全部释放后从头再来——跨关卡复玩 layer 数不增长", () => {
    const pool = new LayerPool();
    for (let round = 0; round < 40; round++) {
      const keys = ["m1", "m2", "oracle:m1:epsilon", "oracle:m1:infinity", "oracle:m2:epsilon", "oracle:m2:infinity"];
      for (const key of keys) pool.acquire(key);
      for (const key of keys) pool.release(key);
    }
    // 40 轮 × 6 图 = 240 次分配，若泄漏早已超过 31 层上限
    expect(pool.acquire("final")).toBe(1);
  });

  it("同时持有超过上限时报错并回落 layer 0（不掩码回绕）", () => {
    const pool = new LayerPool();
    for (let i = 0; i < MAX_LAYER; i++) pool.acquire(`k${i}`);
    const spy = console.error;
    let errors = 0;
    console.error = () => errors++;
    try {
      expect(pool.acquire("overflow")).toBe(0);
      expect(errors).toBe(1);
      // layer 0 不占用池位：归还溢出项后其余 layer 不受影响
      pool.release("overflow");
      expect(pool.get("k0")).toBe(1);
    } finally {
      console.error = spy;
    }
  });
});
