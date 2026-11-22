import type { Vec2 } from "../core/direction";
import type { ViewportRect } from "./camera";
import { devWarn } from "./dev-warn";

/**
 * 平铺布局器（ViewportLayout）：把「哪些地图需要视口」求解为「每个视口
 * 在屏幕上的有效框与取景」，供 CameraRig 逐槽驱动（设计方案见
 * docs/multiview-parabox.md 第六章，API 形态见第八章）。
 *
 * 空间分配采用切分树求解（docs 6.1/6.2）：
 * - 所有槽统一格宽 s*（px/格），目标是在互不重叠的约束下最大化 s*；
 * - 枚举全部二叉切分树（内部节点 = 一刀横切/竖切，叶子 = 一张图），
 *   子树需求尺寸（s = 1 时的 px 尺寸 + 固定间距）自底向上封闭计算，
 *   按叶子子集记忆化并做支配剪枝；取 s* 最大者；
 * - 滞回（docs 6.3）：成员没变且新树形 s* 提升不足阈值时保持原树形；
 * - 重排与 resize 都走指数趋近补间（布局变化时地图平滑移动过渡）；
 * - 槽进出可视空间：新槽从最近的屏幕边缘滑入；冷启动（关卡揭示，全部
 *   槽新建）直接落在最终布局——揭示在黑场掩护下进行，地图亮出时已排
 *   在最终位置，不做可见滑动；退出槽向最近的屏幕边缘滑出。
 */

/** 一个视口请求：这张地图需要在屏幕上占一个槽。 */
export interface ViewportRequest {
  /** 稳定槽标识：「同一槽换图」（单角色变焦钻箱）靠它与「剔除 + 新增」区分 */
  slotKey: string;
  mapId: string;
  /** 地图尺寸（格数） */
  cells: { w: number; h: number };
  /** 焦点槽：滞回与降级取舍的锚；布局上优先排在左/上 */
  focus?: boolean;
}

/** 一个槽的呈现方案：有效框 + 定向取景（投影位置；录制由 WorldRenderer 按图负责）。 */
export interface SlotPlan {
  /** 稳定槽标识（合成四边形的调和键） */
  key: string;
  mapId: string;
  /** 有效框（归一化，y 自底向上，与 WebGL 视口一致） */
  rect: ViewportRect;
  /** 统一格宽 s*（px/格）——全槽一致（docs 6.1 约束 2） */
  scale: number;
  /** 取景中心（图内坐标，格） */
  center: Vec2;
  /** 预留的淡入淡出（当前恒为 1：槽进出用屏幕边缘滑动表达） */
  alpha: number;
}

/** 槽矩形/透明度的趋近速度（指数趋近系数） */
const LAYOUT_SPEED = 6;
/** 槽间距（px） */
const GAP_PX = 12;
/** 布局外边距：有效区短边的比例与上下限（px）——槽不顶到屏幕边缘，
 *  底部也避开按键提示区 */
const MARGIN_RATIO = 0.05;
const MARGIN_MIN_PX = 14;
const MARGIN_MAX_PX = 72;
/** 滞回阈值：成员没变时，新树形 s* 提升不足该比例就保持原树形（docs 6.3） */
const HYSTERESIS = 1.08;
/** 每个叶子子集保留的非支配候选上限（N ≤ 6 时远用不到，防御性截断） */
const CANDIDATE_CAP = 64;

/** 切分树：内部节点 = 一刀竖切（v，左右并排）或横切（h，上下叠放），叶子 = 槽。 */
type Tree =
  | { kind: "leaf"; key: string }
  | { kind: "v" | "h"; a: Tree; b: Tree };

/** 子树需求尺寸：W = wc·s + gw·gap，H = hc·s + gh·gap（s 为格宽 px/格）。 */
interface Req {
  wc: number;
  hc: number;
  gw: number;
  gh: number;
}

interface SlotState {
  key: string;
  mapId: string;
  cells: { w: number; h: number };
  focus: boolean;
  rect: ViewportRect;
  target: ViewportRect;
  scale: number;
  targetScale: number;
  /** 0 标记 = 退出中（向最近的屏幕边缘滑出，到位后移除） */
  targetAlpha: number;
  /** 新建槽：等首次目标分配后决定起始位置（冷启动直接落位 / 局内新增从屏幕边缘滑入） */
  fresh: boolean;
}

/** 有效屏幕区（px，y 自顶向下）：全画布或 gameboy 取景有效区。 */
interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class ViewportLayout {
  /** 一次布局的静态解（px，y 自顶向下）：与 setRequests/resize 的求解完全
   *  同源（外边距/切分树/槽位分配——冷启动无滞回，树形必为最优解），
   *  供「把将平铺的关卡预先按最终槽位排布到世界里」用（docs 6.6）。 */
  static solve(
    entries: { key: string; cells: { w: number; h: number }; focus?: boolean }[],
    area: Area,
  ): { scale: number; rects: Map<string, { x: number; y: number; w: number; h: number }> } | null {
    // 焦点槽优先：与 retarget 的枚举顺序一致（keys[0] 优先排在左/上）
    const sorted = [...entries].sort((a, b) => Number(b.focus ?? false) - Number(a.focus ?? false));
    if (sorted.length === 0) return null;
    const margin = Math.min(
      Math.max(Math.min(area.w, area.h) * MARGIN_RATIO, MARGIN_MIN_PX),
      MARGIN_MAX_PX,
    );
    const innerW = Math.max(area.w - margin * 2, 1);
    const innerH = Math.max(area.h - margin * 2, 1);
    const keys = sorted.map((entry) => entry.key);
    const cellsOf = new Map(sorted.map((entry) => [entry.key, entry.cells]));
    const best = solve(keys, cellsOf, innerW, innerH, GAP_PX);
    if (!best) return null;
    const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
    place(best.tree, cellsOf, area.x + margin, area.y + margin, innerW, innerH, best.s, best.gap, rects);
    return { scale: best.s, rects };
  }

  private slots = new Map<string, SlotState>();
  private canvasW = 1;
  private canvasH = 1;
  private area: Area = { x: 0, y: 0, w: 1, h: 1 };
  /** 当前采用的树形与其成员（滞回用；成员没变时树形不轻易切换） */
  private tree: Tree | null = null;
  private treeMembers = "";

  /** 成员变化：按 slotKey 调和——存续槽保留连续性；新槽从最近的屏幕边缘滑入
   *  （冷启动——全部槽新建，即关卡揭示——直接落在最终布局，揭示时地图已在
   *  最终位置）；退出槽向最近的屏幕边缘滑出，到位后移除。 */
  setRequests(requests: ViewportRequest[]): void {
    const cold = [...this.slots.values()].every((slot) => slot.targetAlpha === 0);
    const seen = new Set<string>();
    const fresh: SlotState[] = [];
    for (const request of requests) {
      seen.add(request.slotKey);
      const existing = this.slots.get(request.slotKey);
      if (existing) {
        existing.mapId = request.mapId;
        existing.cells = request.cells;
        existing.focus = request.focus ?? false;
        existing.targetAlpha = 1;
      } else {
        const slot: SlotState = {
          key: request.slotKey,
          mapId: request.mapId,
          cells: request.cells,
          focus: request.focus ?? false,
          rect: { x: 0, y: 0, w: 0, h: 0 },
          target: { x: 0, y: 0, w: 0, h: 0 },
          scale: 0,
          targetScale: 0,
          targetAlpha: 1,
          fresh: true,
        };
        this.slots.set(request.slotKey, slot);
        fresh.push(slot);
      }
    }
    for (const slot of this.slots.values()) {
      if (!seen.has(slot.key)) slot.targetAlpha = 0;
    }
    this.retarget();
    // 新槽起始位置：冷启动（关卡揭示）直接落在最终布局——揭示全程黑场
    // 掩护，地图亮出时已排在最终位置（不做可见滑动）；局内新增的槽从
    // 最近的屏幕边缘滑入
    for (const slot of fresh) {
      if (cold) {
        slot.rect = { ...slot.target };
        slot.scale = slot.targetScale;
      } else {
        slot.rect = offscreen(slot.target);
        slot.scale = slot.targetScale;
      }
      slot.fresh = false;
    }
  }

  /** 拆台（黑场掩护下退回直渲）：立即清空所有槽。槽的滑出回收只在平铺渲染
   *  中推进，拆台后 tick 停摆——不清空的话遗留槽会在下次开张时撞 slotKey
   *  撞名被当作存续槽、跳过冷启动直接落位，角色在揭示瞬间瞬移到旧槽位。 */
  clear(): void {
    this.slots.clear();
    this.tree = null;
    this.treeMembers = "";
  }

  /** 当前目标格宽 s*（px/格；任一在席槽的 targetScale，无槽为 null）：
   *  平铺拆回直渲时按等效取景框反投影用（世界排布镜像槽位布局，格宽连续）。 */
  targetScale(): number | null {
    for (const slot of this.slots.values()) {
      if (slot.targetAlpha > 0) return slot.targetScale;
    }
    return null;
  }

  /** 画布尺寸（px）与有效屏幕区（px，y 自顶向下）变化：目标矩形立即重算，
   *  槽矩形/格宽由 tick 平滑趋近（布局变化时地图平滑移动过渡，含 resize
   *  与 gameboy 取景有效区切换）。 */
  resize(canvasW: number, canvasH: number, area?: Area): void {
    this.canvasW = Math.max(canvasW, 1);
    this.canvasH = Math.max(canvasH, 1);
    this.area = area ?? { x: 0, y: 0, w: this.canvasW, h: this.canvasH };
    this.retarget();
  }

  /** 每帧推进：槽矩形/格宽向目标趋近（投影位置平滑移动），返回当前方案。 */
  tick(dt: number): SlotPlan[] {
    const k = 1 - Math.exp(-LAYOUT_SPEED * dt);
    const plans: SlotPlan[] = [];
    for (const [key, slot] of this.slots) {
      slot.rect = approachRect(slot.rect, slot.target, k);
      slot.scale += (slot.targetScale - slot.scale) * k;
      // 退出中的槽滑出屏幕到位后移除
      if (
        slot.targetAlpha === 0 &&
        Math.abs(slot.rect.x - slot.target.x) +
          Math.abs(slot.rect.y - slot.target.y) +
          Math.abs(slot.rect.w - slot.target.w) +
          Math.abs(slot.rect.h - slot.target.h) <
          0.004
      ) {
        this.slots.delete(key);
        continue;
      }
      plans.push({
        key: slot.key,
        mapId: slot.mapId,
        rect: slot.rect,
        scale: slot.scale,
        center: { x: (slot.cells.w - 1) / 2, y: (slot.cells.h - 1) / 2 },
        alpha: 1,
      });
    }
    return plans;
  }

  /** 目标分配：切分树求解（统一格宽 s* 最大化 + 滞回），消失槽向焦点槽合并。 */
  private retarget(): void {
    // 焦点槽优先：同级候选树形取 keys[0] 在左/上者（见 enumerate 的去重），
    // 因此枚举顺序必须焦点在前（slots 的插入顺序只反映先来后到）
    const visible = [...this.slots.values()]
      .filter((slot) => slot.targetAlpha > 0)
      .sort((a, b) => Number(b.focus) - Number(a.focus));
    if (visible.length === 0) return;
    const { area } = this;
    // 外边距：槽群整体内缩，不顶到屏幕边缘（底部顺带避开按键提示区）
    const margin = Math.min(
      Math.max(Math.min(area.w, area.h) * MARGIN_RATIO, MARGIN_MIN_PX),
      MARGIN_MAX_PX,
    );
    const innerW = Math.max(area.w - margin * 2, 1);
    const innerH = Math.max(area.h - margin * 2, 1);

    const keys = visible.map((slot) => slot.key);
    const cellsOf = new Map(visible.map((slot) => [slot.key, slot.cells]));
    const best = solve(keys, cellsOf, innerW, innerH, GAP_PX);
    if (!best) return;

    // 滞回：成员没变且新树形提升不足阈值时保持原树形（s* 随 resize 连续重算）
    const members = subsetId(keys);
    let chosen = best;
    if (this.tree && members === this.treeMembers) {
      const kept = evalTree(this.tree, cellsOf, innerW, innerH, best.gap);
      if (kept !== null && best.s < kept * HYSTERESIS) {
        chosen = { tree: this.tree, s: kept, gap: best.gap };
      }
    }
    this.tree = chosen.tree;
    this.treeMembers = members;

    // 自顶向下按 s* 与需求比例分配；槽内多余留白居中
    const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
    place(chosen.tree, cellsOf, area.x + margin, area.y + margin, innerW, innerH, chosen.s, chosen.gap, rects);
    for (const slot of visible) {
      const rect = rects.get(slot.key)!;
      slot.target = {
        x: rect.x / this.canvasW,
        y: 1 - (rect.y + rect.h) / this.canvasH,
        w: rect.w / this.canvasW,
        h: rect.h / this.canvasH,
      };
      slot.targetScale = chosen.s;
    }

    // 退出槽：向最近的屏幕边缘滑出（目标矩形保持自身尺寸、移出画布）
    for (const slot of this.slots.values()) {
      if (slot.targetAlpha > 0) continue;
      slot.target = offscreen(slot.rect);
    }
  }
}

/** 成员集的稳定标识（滞回/memo 用）：\0 分隔——slotKey 含冒号，
 *  空串拼接会把不同成员集（["a:b","c"] 与 ["a","b:c"]）拼成同一串。 */
export function subsetId(keys: string[]): string {
  return [...keys].sort().join("\0");
}

/** 把矩形平移到最近的屏幕边缘之外（归一化坐标，y 自底向上）：槽滑入/滑出的端点。 */
function offscreen(rect: ViewportRect): ViewportRect {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const left = cx;
  const right = 1 - cx;
  const bottom = cy;
  const top = 1 - cy;
  const min = Math.min(left, right, bottom, top);
  if (min === left) return { ...rect, x: -rect.w };
  if (min === right) return { ...rect, x: 1 };
  if (min === bottom) return { ...rect, y: -rect.h };
  return { ...rect, y: 1 };
}

/** 枚举子集的全部非支配（需求尺寸，树形）候选（按子集记忆化）。 */
function enumerate(
  keys: string[],
  cellsOf: Map<string, { w: number; h: number }>,
  memo: Map<string, { req: Req; tree: Tree }[]>,
): { req: Req; tree: Tree }[] {
  const id = subsetId(keys);
  const cached = memo.get(id);
  if (cached) return cached;
  let out: { req: Req; tree: Tree }[];
  if (keys.length === 1) {
    const cells = cellsOf.get(keys[0])!;
    out = [{ req: { wc: cells.w, hc: cells.h, gw: 0, gh: 0 }, tree: { kind: "leaf", key: keys[0] } }];
  } else {
    out = [];
    // 二元划分：A 恒含 keys[0]（避免重复划分）；左右/上下互换作为独立候选发出
    const first = keys[0];
    const rest = keys.slice(1);
    for (let mask = 0; mask < 1 << rest.length; mask++) {
      const aKeys = [first];
      const bKeys: string[] = [];
      rest.forEach((key, i) => ((mask & (1 << i)) !== 0 ? aKeys : bKeys).push(key));
      if (bKeys.length === 0) continue;
      for (const ta of enumerate(aKeys, cellsOf, memo)) {
        for (const tb of enumerate(bKeys, cellsOf, memo)) {
          const v: Req = {
            wc: ta.req.wc + tb.req.wc,
            hc: Math.max(ta.req.hc, tb.req.hc),
            gw: ta.req.gw + tb.req.gw + 1,
            gh: Math.max(ta.req.gh, tb.req.gh),
          };
          const h: Req = {
            wc: Math.max(ta.req.wc, tb.req.wc),
            hc: ta.req.hc + tb.req.hc,
            gw: Math.max(ta.req.gw, tb.req.gw),
            gh: ta.req.gh + tb.req.gh + 1,
          };
          out.push(
            { req: v, tree: { kind: "v", a: ta.tree, b: tb.tree } },
            { req: v, tree: { kind: "v", a: tb.tree, b: ta.tree } },
            { req: h, tree: { kind: "h", a: ta.tree, b: tb.tree } },
            { req: h, tree: { kind: "h", a: tb.tree, b: ta.tree } },
          );
        }
      }
    }
    // 支配剪枝：各维都不更差的候选只留一个
    out = out.filter(
      (c, i) =>
        !out.some(
          (o, j) =>
            j !== i &&
            o.req.wc <= c.req.wc &&
            o.req.hc <= c.req.hc &&
            o.req.gw <= c.req.gw &&
            o.req.gh <= c.req.gh &&
            (o.req.wc < c.req.wc || o.req.hc < c.req.hc || o.req.gw < c.req.gw || o.req.gh < c.req.gh),
        ),
    );
    // 去重（同需求尺寸只留先发出的——keys[0] 的子树优先在左/上）
    const seen = new Set<string>();
    out = out.filter((c) => {
      const key = `${c.req.wc},${c.req.hc},${c.req.gw},${c.req.gh}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (out.length > CANDIDATE_CAP) {
      out.sort(
        (a, b) => (a.req.wc + a.req.gw) * (a.req.hc + a.req.gh) - (b.req.wc + b.req.gw) * (b.req.hc + b.req.gh),
      );
      out.length = CANDIDATE_CAP;
    }
  }
  memo.set(id, out);
  return out;
}

/** 树形在 W×H（px）下的最高可行格宽；放不下为 null。 */
function evalTree(
  tree: Tree,
  cellsOf: Map<string, { w: number; h: number }>,
  w: number,
  h: number,
  gap: number,
): number | null {
  const req = reqOf(tree, cellsOf);
  const availW = w - req.gw * gap;
  const availH = h - req.gh * gap;
  if (availW <= 0 || availH <= 0) return null;
  return Math.min(availW / req.wc, availH / req.hc);
}

/** 切分树求解：枚举全部树形，取统一格宽 s* 最大者（平局取总占用面积大的）。
 *  返回实际使用的间距——极小区域下间距让位（间距是观感优化不是硬约束：
 *  标准间距无解时缩到 0 重解，gap=0 且可用区 ≥1px 时 evalTree 恒可解）。 */
function solve(
  keys: string[],
  cellsOf: Map<string, { w: number; h: number }>,
  w: number,
  h: number,
  gap: number,
): { tree: Tree; s: number; gap: number } | null {
  for (const g of gap > 0 ? [gap, 0] : [gap]) {
    const best = solveWithGap(keys, cellsOf, w, h, g);
    if (best) {
      devWarn(g < gap, `切分树在 ${Math.round(w)}×${Math.round(h)} 内按间距 ${gap}px 无解，间距让位为 ${g}px`);
      return { ...best, gap: g };
    }
  }
  return null;
}

/** 按给定间距求解（不可行为 null）。 */
function solveWithGap(
  keys: string[],
  cellsOf: Map<string, { w: number; h: number }>,
  w: number,
  h: number,
  gap: number,
): { tree: Tree; s: number } | null {
  const candidates = enumerate(keys, cellsOf, new Map());
  const leafCells = keys.reduce((sum, key) => {
    const cells = cellsOf.get(key)!;
    return sum + cells.w * cells.h;
  }, 0);
  let best: { tree: Tree; s: number; waste: number } | null = null;
  for (const candidate of candidates) {
    const s = evalTree(candidate.tree, cellsOf, w, h, gap);
    if (s === null) continue;
    const waste = w * h - s * s * leafCells;
    if (
      !best ||
      s > best.s + 1e-6 ||
      (Math.abs(s - best.s) <= 1e-6 && waste < best.waste)
    ) {
      best = { tree: candidate.tree, s, waste };
    }
  }
  return best;
}

/** 子树需求尺寸（自底向上；求解后每节点都会用到，直接重算，规模 ≤6 叶子）。 */
function reqOf(tree: Tree, cellsOf: Map<string, { w: number; h: number }>): Req {
  if (tree.kind === "leaf") {
    const cells = cellsOf.get(tree.key)!;
    return { wc: cells.w, hc: cells.h, gw: 0, gh: 0 };
  }
  const a = reqOf(tree.a, cellsOf);
  const b = reqOf(tree.b, cellsOf);
  return tree.kind === "v"
    ? { wc: a.wc + b.wc, hc: Math.max(a.hc, b.hc), gw: a.gw + b.gw + 1, gh: Math.max(a.gh, b.gh) }
    : { wc: Math.max(a.wc, b.wc), hc: a.hc + b.hc, gw: Math.max(a.gw, b.gw), gh: a.gh + b.gh + 1 };
}

/** 自顶向下分配槽矩形（px，y 自顶向下）：子树占其需求尺寸，成对居中；
 *  叶子槽收缩到地图本身的大小（槽内不留死区，相机对图中心取景）。 */
function place(
  tree: Tree,
  cellsOf: Map<string, { w: number; h: number }>,
  x: number,
  y: number,
  w: number,
  h: number,
  s: number,
  gap: number,
  out: Map<string, { x: number; y: number; w: number; h: number }>,
): void {
  if (tree.kind === "leaf") {
    const cells = cellsOf.get(tree.key)!;
    const mw = cells.w * s;
    const mh = cells.h * s;
    out.set(tree.key, { x: x + (w - mw) / 2, y: y + (h - mh) / 2, w: mw, h: mh });
    return;
  }
  const ra = reqOf(tree.a, cellsOf);
  const rb = reqOf(tree.b, cellsOf);
  if (tree.kind === "v") {
    const aw = ra.wc * s + ra.gw * gap;
    const bw = rb.wc * s + rb.gw * gap;
    const startX = x + (w - (aw + gap + bw)) / 2;
    const ah = ra.hc * s + ra.gh * gap;
    const bh = rb.hc * s + rb.gh * gap;
    place(tree.a, cellsOf, startX, y + (h - ah) / 2, aw, ah, s, gap, out);
    place(tree.b, cellsOf, startX + aw + gap, y + (h - bh) / 2, bw, bh, s, gap, out);
  } else {
    const ah = ra.hc * s + ra.gh * gap;
    const bh = rb.hc * s + rb.gh * gap;
    const startY = y + (h - (ah + gap + bh)) / 2;
    const aw = ra.wc * s + ra.gw * gap;
    const bw = rb.wc * s + rb.gw * gap;
    place(tree.a, cellsOf, x + (w - aw) / 2, startY, aw, ah, s, gap, out);
    place(tree.b, cellsOf, x + (w - bw) / 2, startY + ah + gap, bw, bh, s, gap, out);
  }
}

function approachRect(from: ViewportRect, to: ViewportRect, k: number): ViewportRect {
  return {
    x: from.x + (to.x - from.x) * k,
    y: from.y + (to.y - from.y) * k,
    w: from.w + (to.w - from.w) * k,
    h: from.h + (to.h - from.h) * k,
  };
}
