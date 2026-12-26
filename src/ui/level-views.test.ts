import { describe, expect, it } from "vitest";
import {
  applyOrientation,
  DIRECTION_DELTAS,
  DIRECTIONS,
  inverseOrientation,
} from "../core/direction";
import type { Orientation } from "../core/direction";
import { parseLevel } from "../core/level";
import { GameState } from "../core/state";
import {
  demoThumbnailOverlayTarget,
  demoThumbnailPlans,
  displayMaps,
  echoBoxesFor,
  emptyConflictCells,
  hudModeFor,
  isEmptyOracle,
  layoutThumbnailCards,
  layoutThumbnailOverlayRect,
  mainMaps,
  pxRectToViewport,
  thumbMaps,
  transferBoxFor,
  visibleTilingMaps,
  windowPointFor,
} from "./level-views";

const TILES = ["WWWWW", "W...W", "W...W", "W...W", "WWWWW"];

function stateOf(objects: unknown[] = []): GameState {
  return GameState.fromLevel(
    parseLevel({
      maps: [{ id: "m", tiles: TILES }],
      objects,
      conditions: [],
    }),
  );
}

describe("无 HUD 平铺可见地图（收藏品演示）", () => {
  it("普通地图全部保留，无穷 Oracle 只在有角色时可见", () => {
    const state = stateOf([
      { type: "player", id: "A", position: { x: 1, y: 1 } },
      { type: "box", id: "b", map: "oracle:m:infinity", position: { x: 1, y: 1 } },
    ]);
    const maps = visibleTilingMaps(state.rules, state);
    expect(maps).toContain("m");
    expect(maps).not.toContain("oracle:m:epsilon");
    // 只有箱子、没有角色的无穷图仍不显示
    expect(maps).not.toContain("oracle:m:infinity");

    const withPlayer = stateOf([
      { type: "player", id: "A", position: { x: 1, y: 1 } },
      { type: "player", id: "B", map: "oracle:m:infinity", position: { x: 2, y: 1 } },
    ]);
    expect(visibleTilingMaps(withPlayer.rules, withPlayer)).toContain("oracle:m:infinity");
  });
});

describe("关卡视图集合", () => {
  it("空 Oracle 隐藏，非空 Oracle 与普通图保留", () => {
    const state = stateOf([
      { type: "player", id: "A", position: { x: 1, y: 1 } },
      { type: "flag", id: "f", map: "oracle:m:infinity", position: { x: 1, y: 1 } },
    ]);
    const maps = displayMaps(state.rules, state);
    expect(maps).toContain("m");
    expect(maps).toContain("oracle:m:infinity");
    expect(maps).not.toContain("oracle:m:epsilon");
  });

  it("Oracle 里有 portal 端点也算有内容", () => {
    const state = stateOf([
      { type: "player", id: "A", position: { x: 1, y: 1 } },
      {
        type: "portal",
        id: "p",
        a: { mapId: "m", position: { x: 0, y: 2 }, direction: "east" },
        b: { mapId: "oracle:m:epsilon", position: { x: 2, y: 2 }, direction: "east" },
      },
    ]);
    const map = state.rules.maps.get("oracle:m:epsilon")!;
    expect(isEmptyOracle(map, state, state.rules)).toBe(false);
  });

  it("被切掉的地图不显示", () => {
    const state = stateOf([{ type: "player", id: "A", position: { x: 1, y: 1 } }]);
    const cut = state.withCutMaps(new Set(["m"]));
    expect(displayMaps(cut.rules, cut)).not.toContain("m");
  });

  it("主区 = 有角色的图 ∪ 焦点图，缩略图按固定顺序", () => {
    const state = stateOf([]);
    const order = new Map(
      [...state.rules.maps.keys()].map((mapId, index) => [mapId, index]),
    );
    const display = ["m", "oracle:m:epsilon", "oracle:m:infinity"].filter((mapId) =>
      state.rules.maps.has(mapId),
    );
    const main = ["m"];
    const thumbs = thumbMaps(display, main, order);
    expect(thumbs).toEqual(["oracle:m:epsilon", "oracle:m:infinity"]);
  });

  it("有角色/焦点的图都进主区", () => {
    const state = stateOf([
      { type: "player", id: "A", position: { x: 1, y: 1 } },
      { type: "player", id: "B", map: "oracle:m:infinity", position: { x: 1, y: 1 } },
    ]);
    expect(new Set(mainMaps(state, "m", state.rules))).toEqual(
      new Set(["m", "oracle:m:infinity"]),
    );
  });
});

describe("冲突格红叉的落点", () => {
  const cell = (x: number, y: number) => ({ mapId: "m", position: { x, y } });
  const level = (withBox: boolean) =>
    parseLevel({
      maps: [{ id: "m", tiles: TILES }],
      objects: [
        { type: "switch", id: "sw", position: { x: 2, y: 1 } },
        { type: "flag", id: "fl", position: { x: 1, y: 2 } },
        { type: "plate", id: "pl", position: { x: 1, y: 1 } },
        {
          type: "door",
          id: "dr",
          position: { x: 3, y: 1 },
          signals: ["pl"],
        },
        ...(withBox ? [{ type: "box", id: "bx", position: { x: 1, y: 1 } }] : []),
      ],
      conditions: [],
    });

  it("实体占格不画叉：开关、目标环、箱子", () => {
    const state = GameState.fromLevel(level(true));
    expect(emptyConflictCells(state, [cell(2, 1)])).toEqual([]);
    expect(emptyConflictCells(state, [cell(1, 2)])).toEqual([]);
    expect(emptyConflictCells(state, [cell(1, 1)])).toEqual([]);
  });

  it("开着的门按空位处理，关着的门不画叉", () => {
    const open = GameState.fromLevel(level(true));
    expect(open.openDoors().has("dr")).toBe(true);
    expect(emptyConflictCells(open, [cell(3, 1)])).toEqual([cell(3, 1)]);

    const closed = GameState.fromLevel(level(false));
    expect(closed.openDoors().has("dr")).toBe(false);
    expect(emptyConflictCells(closed, [cell(3, 1)])).toEqual([]);
  });

  it("真空地保留红叉", () => {
    const state = GameState.fromLevel(level(false));
    expect(emptyConflictCells(state, [cell(2, 2)])).toEqual([cell(2, 2)]);
  });
});

describe("缩略卡布局", () => {
  const cells = (w: number, h: number) => ({ w, h });

  it("统一卡高、按宽高比取宽、整体居中", () => {
    const cards = layoutThumbnailCards(
      [
        { mapId: "a", cells: cells(10, 10) },
        { mapId: "b", cells: cells(20, 10) },
      ],
      { x: 0, y: 0, w: 400, h: 100 },
      { padding: 0, gap: 0 },
    );
    expect(cards.map((card) => card.mapId)).toEqual(["a", "b"]);
    expect(cards[0].rect).toEqual({ x: 50, y: 0, w: 100, h: 100 });
    expect(cards[1].rect).toEqual({ x: 150, y: 0, w: 200, h: 100 });
  });

  it("溢出时整组等比缩小，所有卡仍完整可见", () => {
    const cards = layoutThumbnailCards(
      [
        { mapId: "a", cells: cells(10, 10) },
        { mapId: "b", cells: cells(10, 10) },
      ],
      { x: 0, y: 0, w: 200, h: 100 },
      { padding: 0, gap: 10 },
    );
    expect(cards[0].rect.h).toBeCloseTo(95, 6);
    expect(cards[0].rect.w).toBeCloseTo(95, 6);
    expect(cards[1].rect.x).toBeCloseTo(105, 6);
    expect(cards[1].rect.x + cards[1].rect.w).toBeCloseTo(200, 6);
    expect(cards.every((card) => card.rect.y === 2.5)).toBe(true);
  });

  it("内边距与居中对齐", () => {
    const cards = layoutThumbnailCards(
      [{ mapId: "a", cells: cells(10, 10) }],
      { x: 10, y: 20, w: 100, h: 80 },
      { padding: 5, gap: 0 },
    );
    expect(cards[0].rect).toEqual({ x: 25, y: 25, w: 70, h: 70 });
  });

  it("没有图或没有可用区域时返回空", () => {
    expect(layoutThumbnailCards([], { x: 0, y: 0, w: 100, h: 100 })).toEqual([]);
    expect(
      layoutThumbnailCards([{ mapId: "a", cells: cells(5, 5) }], {
        x: 0,
        y: 0,
        w: 4,
        h: 100,
      }),
    ).toEqual([]);
  });

  it("宽屏/竖屏模式按有效区比例与最小宽度切换", () => {
    expect(hudModeFor(1280, 720)).toBe("wide");
    expect(hudModeFor(390, 844)).toBe("stacked");
    // 宽高比够但有效宽不足 640：小横屏走三行，不与缩略条互相挤压
    expect(hudModeFor(600, 400)).toBe("stacked");
    expect(hudModeFor(639, 500)).toBe("stacked");
    expect(hudModeFor(640, 500)).toBe("wide");
    // 有效宽够但宽高比不足：仍是竖屏三行
    expect(hudModeFor(640, 600)).toBe("stacked");
    // 最小宽度可覆盖（用于小屏专用布局）
    expect(hudModeFor(400, 200, 320)).toBe("wide");
    expect(hudModeFor(400, 200)).toBe("stacked");
  });
});

describe("缩略卡放大预览布局", () => {
  it("宽图受宽度上限约束且保持宽高比居中", () => {
    const rect = layoutThumbnailOverlayRect({ x: 0, y: 100, w: 1000, h: 800 }, { w: 10, h: 5 }, 0.65);
    expect(rect.w).toBeCloseTo(650);
    expect(rect.h).toBeCloseTo(325);
    expect(rect.x + rect.w / 2).toBeCloseTo(500);
    expect(rect.y + rect.h / 2).toBeCloseTo(500);
  });

  it("高图受高度上限约束且不超出可视区", () => {
    const area = { x: 40, y: 120, w: 600, h: 900 };
    const rect = layoutThumbnailOverlayRect(area, { w: 4, h: 8 }, 0.5);
    expect(rect.h).toBeCloseTo(450);
    expect(rect.w).toBeCloseTo(225);
    expect(rect.x).toBeGreaterThanOrEqual(area.x);
    expect(rect.y).toBeGreaterThanOrEqual(area.y);
    expect(rect.x + rect.w).toBeLessThanOrEqual(area.x + area.w);
    expect(rect.y + rect.h).toBeLessThanOrEqual(area.y + area.h);
  });
});

describe("旋转/镜像 parabox 观测窗映射与同族回声", () => {
  it("windowPointFor 对 8 种朝向将内图四边中心映射到对应的外箱边", () => {
    const cells = { w: 3, h: 3 };
    const boxPos = { x: 4, y: 3 };
    const sideCell = {
      NORTH: { x: 1, y: 0 },
      SOUTH: { x: 1, y: 2 },
      WEST: { x: 0, y: 1 },
      EAST: { x: 2, y: 1 },
    };

    for (const mirrored of [false, true]) {
      for (const rotation of [0, 1, 2, 3] as const) {
        const orientation: Orientation = { rotation, mirrored };
        const inv = inverseOrientation(orientation);
        for (const innerDir of DIRECTIONS) {
          const pt = windowPointFor(cells, boxPos, sideCell[innerDir], orientation);
          const expectedDir = applyOrientation(inv, innerDir);
          const delta = DIRECTION_DELTAS[expectedDir];
          const dx = pt.x - boxPos.x;
          const dy = pt.y - boxPos.y;
          expect(Math.sign(dx)).toBe(delta.x);
          expect(Math.sign(dy)).toBe(delta.y);
        }
      }
    }
  });

  it("echoBoxesFor 携带每个同族箱各自的朝向", () => {
    const state = GameState.fromLevel(
      parseLevel({
        maps: [
          { id: "m", tiles: TILES },
          { id: "t", tiles: ["W.W", "W.W", "WWW"] },
        ],
        objects: [
          { type: "parabox", id: "p", map: "m", position: { x: 1, y: 1 }, target: "t" },
          {
            type: "clone",
            id: "c",
            map: "m",
            position: { x: 2, y: 1 },
            of: "p",
            orientation: { rotation: 1 },
          },
        ],
        conditions: [],
      }),
    );
    const echoes = echoBoxesFor(state, state.entities.get("p")!, "m");
    expect(echoes).toEqual([
      { position: { x: 2, y: 1 }, mapId: "m", orientation: { rotation: 1, mirrored: false } },
    ]);
  });
});


describe("演示缩略图布局与退化克隆传送过滤", () => {
  it("pxRectToViewport 转换为底向上归一化矩形，且与 layoutThumbnailCards 坐标系一致", () => {
    const r = pxRectToViewport({ x: 10, y: 20, w: 100, h: 50 }, 200, 400);
    expect(r).toEqual({ x: 0.05, y: 0.825, w: 0.5, h: 0.125 });
  });

  it("demoThumbnailPlans 只为非主区图生成顶部条内卡片，放大目标在主区内居中且保持宽高比", () => {
    const { stripH, plans } = demoThumbnailPlans(
      ["t", "n"],
      (id) => (id === "t" ? { w: 5, h: 5 } : { w: 6, h: 4 }),
      400,
      300,
      () => 0x123456,
      new Set(["m"]),
    );
    expect(plans.map((p) => p.mapId)).toEqual(["t", "n"]);
    expect(stripH).toBeGreaterThan(0);
    for (const p of plans) {
      expect(p.rect.y + p.rect.h).toBeLessThanOrEqual(1);
      // 卡片落在顶部 stripH 像素带内（归一化底坐标大于 1 - stripH/300）
      expect(p.rect.y).toBeGreaterThanOrEqual(1 - stripH / 300 - 0.001);
    }
    const target = demoThumbnailOverlayTarget({ w: 5, h: 5 }, { x: 0, y: stripH, w: 400, h: 300 - stripH }, 400, 300);
    expect(Math.abs(target.w * 400 - target.h * 300)).toBeLessThan(1e-6);
    // 换算回顶向下 px 检查不侵入顶部缩略条
    const topPxY = (1 - (target.y + target.h)) * 300;
    expect(topPxY).toBeGreaterThanOrEqual(stripH - 0.01);
  });

  it("父箱被切后 transferBoxFor 不再把退化克隆当成跨图窗口容器", () => {
    const level = parseLevel({
      maps: [
        { id: "m", tiles: ["WWWWWWW", "W.....W", "W.....W", "W.....W", "WWWWWWW"] },
        { id: "t", tiles: ["WWW", "W.W", "WWW"] },
      ],
      objects: [
        { type: "player", id: "A", map: "m", position: { x: 2, y: 2 } },
        { type: "plate", id: "pl", map: "m", position: { x: 2, y: 2 } },
        { type: "door", id: "d", map: "m", position: { x: 5, y: 1 }, signals: ["pl"] },
        { type: "parabox", id: "p", map: "m", position: { x: 5, y: 1 }, target: "t" },
        { type: "clone", id: "c", of: "p", map: "m", position: { x: 4, y: 3 } },
      ],
      conditions: [],
    });
    const s0 = GameState.fromLevel(level);
    expect(transferBoxFor(s0, "m", "t")).toBeDefined();
    const s1 = s0.applyMovement("EAST" as never).states.at(-1) ?? s0;
    expect(s1.entities.has("p")).toBe(false);
    expect(transferBoxFor(s1, "m", "t")).toBeUndefined();
  });
});
