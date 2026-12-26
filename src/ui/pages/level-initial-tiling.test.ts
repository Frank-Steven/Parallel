import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLevel } from "../../core/level";
import { GameState } from "../../core/state";
import { LevelPage } from "./level";

const raw6c1 = JSON.parse(
  readFileSync(new URL("../../../levels/6-c1.json", import.meta.url), "utf8"),
);

describe("初始平铺焦点与槽位请求（与首次 updateTiling 一致）", () => {
  it("6-c1：玩家都在 t、声明首图 m 无角色时，初始请求与焦点只含 t，不把 m 排进主区预算", () => {
    const level = parseLevel(raw6c1);
    const state = GameState.fromLevel(level);
    const page = Object.create(LevelPage.prototype) as LevelPage;
    const mapOrder = new Map<string, number>();
    let i = 0;
    for (const mapId of state.rules.maps.keys()) mapOrder.set(mapId, i++);
    Object.assign(page, { level, state, mapOrder, focusMap: level.maps[0].id });

    const internals = page as unknown as {
      initialFocusMap(): string;
      initialRequests(): { mapId: string; slotKey: string }[];
      focusMap: string;
    };
    Object.assign(page, { focusMap: internals.initialFocusMap() });
    expect(internals.focusMap).toBe("t");
    expect(internals.initialRequests().map((r) => r.mapId)).toEqual(["t"]);
  });

  it("有角色时首角色所在图优先；无任何角色时才回退声明首图", () => {
    const level = parseLevel({
      maps: [
        { id: "a", tiles: ["WWW", "W.W", "WWW"] },
        { id: "b", tiles: ["WWW", "W.W", "WWW"] },
      ],
      objects: [{ type: "player", id: "P", map: "b", position: { x: 1, y: 1 } }],
      conditions: [],
    });
    const state = GameState.fromLevel(level);
    const page = Object.create(LevelPage.prototype) as LevelPage;
    Object.assign(page, { level, state });
    const internals = page as unknown as { initialFocusMap(): string };
    expect(internals.initialFocusMap()).toBe("b");

    const emptyLevel = parseLevel({
      maps: [{ id: "a", tiles: ["WWW", "W.W", "WWW"] }],
      objects: [{ type: "box", id: "B", map: "a", position: { x: 1, y: 1 } }],
      conditions: [],
    });
    const p2 = Object.create(LevelPage.prototype) as LevelPage;
    Object.assign(p2, { level: emptyLevel, state: GameState.fromLevel(emptyLevel) });
    expect((p2 as unknown as { initialFocusMap(): string }).initialFocusMap()).toBe("a");
  });
});
