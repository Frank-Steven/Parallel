import { describe, expect, it, vi } from "vitest";
import { SliceScheduler } from "./slice-scheduler";

describe("SliceScheduler 预算分片调度", () => {
  it("按优先级执行、单帧预算内切片、句柄取消与分组取消生效", () => {
    let nowMs = 0;
    const s = new SliceScheduler(3, () => nowMs);
    const order: string[] = [];
    // 步进模拟耗时推进时钟：低优先级每步 2ms，高优先级每步 2ms
    const mkWork = (label: string, total: number, stepMs: number) => {
      let n = 0;
      return () => {
        nowMs += stepMs;
        order.push(`${label}${n}`);
        n++;
        return n >= total;
      };
    };
    s.schedule(mkWork("low", 3, 2), { priority: 1, group: "g1" });
    s.schedule(mkWork("high", 3, 2), { priority: 5, group: "g1" });
    s.pump(); // 首步必跑（high0 2ms），第二步看 elapsed=2<3 再跑 high1（elapsed 4>=3 停）
    expect(order).toEqual(["high0", "high1"]);

    // 取消 g1 组剩余全部任务后队列清空，再泵不再执行任何剩余步
    s.cancelGroup("g1");
    expect(s.size).toBe(0);
    s.pump();
    expect(order).toEqual(["high0", "high1"]);
  });

  it("取消句柄幂等且不执行已取消任务", () => {
    const s = new SliceScheduler(100, () => 0);
    const fn = vi.fn(() => true);
    const h = s.schedule(fn);
    h.cancel();
    h.cancel();
    s.pump();
    expect(fn).not.toHaveBeenCalled();
    expect(s.size).toBe(0);
  });
});
