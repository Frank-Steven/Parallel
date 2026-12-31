import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findSolverBinary,
  listAvailableLevels,
  resolveSafeLevelPath,
} from "./vite-plugin";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

describe("state-space vite dev plugin helpers", () => {
  it("resolveSafeLevelPath accepts levels inside levels/ and rejects traversal or non-json", () => {
    const p1 = resolveSafeLevelPath(REPO_ROOT, "levels/1-1.json");
    expect(p1).toBe(resolve(REPO_ROOT, "levels/1-1.json"));

    const p2 = resolveSafeLevelPath(REPO_ROOT, "levels/ex/ex1-1.json");
    expect(p2).toBe(resolve(REPO_ROOT, "levels/ex/ex1-1.json"));

    // 允许不带 levels/ 前缀的简写（与前端 levelUrl 习惯兼容）
    const p3 = resolveSafeLevelPath(REPO_ROOT, "1-1.json");
    expect(p3).toBe(resolve(REPO_ROOT, "levels/1-1.json"));

    expect(resolveSafeLevelPath(REPO_ROOT, "../package.json")).toBeNull();
    expect(resolveSafeLevelPath(REPO_ROOT, "levels/../package.json")).toBeNull();
    expect(resolveSafeLevelPath(REPO_ROOT, "/etc/passwd")).toBeNull();
    expect(resolveSafeLevelPath(REPO_ROOT, "levels/1-1.txt")).toBeNull();
    expect(resolveSafeLevelPath(REPO_ROOT, "")).toBeNull();
    // 目录路径即使被传入也不应作为合法关卡文件返回
    expect(resolveSafeLevelPath(REPO_ROOT, "levels/ex")).toBeNull();
  });

  it("listAvailableLevels returns main and EX chapters with path, id, title, chapter", () => {
    const list = listAvailableLevels(REPO_ROOT);
    expect(list.length).toBeGreaterThanOrEqual(80);
    const first = list.find((e) => e.path === "levels/1-1.json");
    expect(first).toBeDefined();
    expect(first?.chapter).toContain("第 1 章");

    const ex = list.find((e) => e.path === "levels/ex/ex1-1.json");
    expect(ex).toBeDefined();
    expect(ex?.chapter).toContain("EX-1");
    expect(ex?.title).toContain("让权");
  });

  it("findSolverBinary locates compiled solver binary in repo", () => {
    const bin = findSolverBinary(REPO_ROOT);
    expect(bin).not.toBeNull();
    expect(bin).toContain("parallel_solver");
  });
});
