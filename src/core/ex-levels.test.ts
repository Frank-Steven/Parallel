import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseLevel } from "./level";

interface ExChapter {
  id: string;
  title: string;
  levels: string[];
}

const exDir = resolve(process.cwd(), "levels/ex");

describe("EX 拓展关卡包（levels/ex，当前未接入主线选关 UI）", () => {
  const index = JSON.parse(readFileSync(resolve(exDir, "index.json"), "utf8")) as {
    chapters: ExChapter[];
    names: Record<string, string>;
  };

  it("EX-1 与 EX-2 索引完整、命名齐全，共 19 关且 ID 唯一", () => {
    expect(index.chapters.map((c) => c.id)).toEqual(["EX-1", "EX-2"]);
    const allFiles = index.chapters.flatMap((c) => c.levels);
    expect(allFiles).toHaveLength(19);
    expect(new Set(allFiles).size).toBe(19);
    for (const f of allFiles) {
      expect(index.names[f], `${f} 缺少中文名`).toBeTruthy();
    }
  });

  it("全部 19 关均可通过 parseLevel 解析，且含合法初始地图与通关条件", () => {
    for (const ch of index.chapters) {
      for (const f of ch.levels) {
        const raw = JSON.parse(readFileSync(resolve(exDir, f), "utf8"));
        const level = parseLevel(raw);
        expect(level.maps.length, `${f} 至少一张地图`).toBeGreaterThan(0);
        expect(level.conditions.length, `${f} 至少一个通关条件`).toBeGreaterThan(0);
      }
    }
  });
});
