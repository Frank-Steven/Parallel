import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteSaveSlot,
  keyNameForPlatform,
  loadSaves,
  markChapterCollectibleSeen,
  markChapterStamped,
  markCollectiblesRead,
  recordLevelCleared,
  recordLevelStarted,
} from "./store";

/**
 * 存档迁移回归：改名映射只在版本升级时跑一次。
 * 新旧文件名互相占用（如 4-1 既是 v2「铡刀开关」又是 v3 的第 4 章首关），
 * 每次读取都迁移会把新写入的 URL 再次映射走，导致章节永远无法解锁。
 */

const storage = new Map<string, string>();

vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, String(value)),
  removeItem: (key: string) => void storage.delete(key),
  clear: () => storage.clear(),
});

function seed(data: unknown): void {
  storage.set("parallel:saves", JSON.stringify(data));
}

beforeEach(() => storage.clear());

describe("存档迁移", () => {
  it("v3 存档：当前版本 URL 原样保留，不再套用改名映射", () => {
    seed({
      v: 3,
      active: 0,
      slots: [{ current: "/4-1.json", unlocked: ["/4-1.json"], cleared: ["/3-8.json"], updatedAt: 1 }],
    });
    const slot = loadSaves()[0];
    expect(slot?.current).toBe("/4-1.json");
    expect(slot?.unlocked).toContain("/4-1.json");
    expect(slot?.cleared).toContain("/3-8.json");
  });

  it("v2 存档：按流程位置顺移到新 64 关", () => {
    seed({
      v: 2,
      active: 0,
      // v2 流程第 16 关（0 起 15）→ v3 流程第 16 关 = 2-8
      slots: [{ current: "/4-1.json", unlocked: ["/4-1.json"], cleared: ["/3-8.json"], updatedAt: 1 }],
    });
    const slot = loadSaves()[0];
    expect(slot?.current).toBe("/2-8.json");
    expect(slot?.unlocked).toContain("/2-8.json");
    // v2 流程第 15 关（0 起 14）→ v3 的 2-7
    expect(slot?.cleared).toContain("/2-7.json");
  });

  it("无版本号旧档：v1 → v2 → v3 链式迁移只跑一次", () => {
    seed({
      active: 0,
      slots: [{ current: "/5-3.json", unlocked: ["/5-3.json"], cleared: [], updatedAt: 1 }],
    });
    // v1 5-3 → v2 4-5 → v3 流程第 20 关（0 起 19）= 3-4
    expect(loadSaves()[0]?.current).toBe("/3-4.json");
    // 迁移已写回（v3）：再次读取不能把 /3-4.json 继续按 v2 名映射成 /2-3.json
    expect(loadSaves()[0]?.current).toBe("/3-4.json");
    expect(loadSaves()[0]?.unlocked).toContain("/3-4.json");
  });

  it("通关第 3 章末关后，解锁的第 4 章首关在下次读取时仍然解锁", () => {
    seed({
      v: 3,
      active: 0,
      slots: [{ current: "/3-8.json", unlocked: ["/1-1.json", "/3-8.json"], cleared: [], updatedAt: 1 }],
    });
    recordLevelCleared("/3-8.json", "/4-1.json");
    const slot = loadSaves()[0];
    expect(slot?.current).toBe("/4-1.json");
    expect(slot?.unlocked).toContain("/4-1.json");
    expect(slot?.cleared).toContain("/3-8.json");
  });

  it("进入/通关下一关不清空已盖章与已入册标记", () => {
    seed({
      v: 3,
      active: 0,
      slots: [{ current: "/1-4.json", unlocked: ["/1-4.json"], cleared: [], updatedAt: 1 }],
    });
    markChapterStamped("1");
    markChapterCollectibleSeen("1");
    markChapterCollectibleSeen("2");
    recordLevelStarted("/2-1.json");
    recordLevelCleared("/2-1.json", "/2-2.json");
    const slot = loadSaves()[0];
    expect(slot?.stampedChapters).toEqual(["1"]);
    expect(slot?.collectibleSeen).toEqual(["1", "2"]);
  });

  it("收藏品已读标记持久化且进度写入不丢失", () => {
    seed({
      v: 3,
      active: 0,
      slots: [{ current: "/1-1.json", unlocked: ["/1-1.json"], cleared: [], updatedAt: 1 }],
    });
    markCollectiblesRead(["main:1", "special:1-1.json"]);
    markCollectiblesRead(["main:1"]);
    recordLevelCleared("/1-1.json", "/1-2.json");
    expect(loadSaves()[0]?.readCollectibles).toEqual(["main:1", "special:1-1.json"]);
  });

  it("删除存档置空目标槽；删活动槽切到最近剩余槽，全删光则 active 置 null", () => {
    seed({
      v: 3,
      active: 0,
      slots: [
        { current: "/1-2.json", unlocked: ["/1-1.json"], cleared: ["/1-1.json"], updatedAt: 10 },
        { current: "/3-1.json", unlocked: ["/3-1.json"], cleared: [], updatedAt: 30 },
        { current: "/2-1.json", unlocked: ["/2-1.json"], cleared: [], updatedAt: 20 },
      ],
    });
    deleteSaveSlot(2);
    expect(loadSaves()[2]).toBeNull();
    expect(loadSaves()[0]?.current).toBe("/1-2.json");
    expect(loadSaves()[1]?.current).toBe("/3-1.json");
    expect(JSON.parse(storage.get("parallel:saves")!).active).toBe(0);

    // 删当前活动槽 0：切到最近更新的槽 1
    deleteSaveSlot(0);
    expect(loadSaves()[0]).toBeNull();
    expect(JSON.parse(storage.get("parallel:saves")!).active).toBe(1);

    // 删除空槽幂等无副作用；删光后 active 为 null
    deleteSaveSlot(2);
    deleteSaveSlot(1);
    expect(loadSaves()).toEqual([null, null, null]);
    expect(JSON.parse(storage.get("parallel:saves")!).active).toBeNull();
  });
});

describe("键名显示平台", () => {
  it("Mac 与移动端保留图标", () => {
    for (const platform of ["mac", "mobile"] as const) {
      expect(keyNameForPlatform("Escape", platform)).toBe("⎋");
      expect(keyNameForPlatform("Shift", platform)).toBe("⇧");
      expect(keyNameForPlatform("Meta", platform)).toBe("⌘");
      expect(keyNameForPlatform("Alt", platform)).toBe("⌥");
      expect(keyNameForPlatform("Control", platform)).toBe("⌃");
    }
  });

  it("Windows 与 Linux 的修饰键改文字", () => {
    expect(keyNameForPlatform("Escape", "windows")).toBe("ESC");
    expect(keyNameForPlatform("Shift", "windows")).toBe("SHIFT");
    expect(keyNameForPlatform("Control", "windows")).toBe("CTRL");
    expect(keyNameForPlatform("Alt", "windows")).toBe("ALT");
    expect(keyNameForPlatform("Meta", "windows")).toBe("WIN");
    expect(keyNameForPlatform("Meta", "linux")).toBe("SUPER");
    expect(keyNameForPlatform("Escape", "linux")).toBe("ESC");
  });

  it("其他键不受平台影响", () => {
    expect(keyNameForPlatform("Enter", "windows")).toBe("↵");
    expect(keyNameForPlatform("F5", "linux")).toBe("F5");
    expect(keyNameForPlatform("a", "windows")).toBe("A");
  });
});
