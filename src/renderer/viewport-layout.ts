import type { Vec2 } from "../core/direction";
import type { ViewportRect } from "./camera";

/**
 * 平铺布局器（ViewportLayout）：把「哪些地图需要视口」求解为「每个视口
 * 在屏幕上的有效框与取景」，供 CameraRig 逐槽驱动（设计方案见
 * docs/multiview-parabox.md 第六章，API 形态见第八章）。
 *
 * 空间分配采用切分树求解（docs 6.1/6.2）：
 * - 所有槽统一格宽 s*（px/格），目标是在互不重叠的约束下最大化 s*；
 * - 枚举全部二叉切分树（内部节点 = 一刀横切/竖切，叶子 = 一张图），
 *   子树需求尺寸（s = 1 时的 px 尺寸 + 固定间距）自底向上封闭计算，
 *   按叶子子集记忆化并做支配剪枝；取 s* 最大者，近阈值（0.5%）内改按
 *   枚举固定次序取先发射者；
 * - 目标布局是纯函数：同一成员集、同一有效区、同一稳定次序下必定得到
 *   同一树形（不做历史滞回，近阈值 tie-break 也不参考上一帧），动画只
 *   负责从前一布局补间到该目标；
 * - 重排与 resize 都走指数趋近补间（布局变化时地图平滑移动过渡）；
 * - 槽进出可视空间：新槽默认从最近的屏幕边缘滑入，可指定进入矩形
 *   （主图从缩略卡位置展开）；冷启动（关卡揭示，全部槽新建）直接落在
 *   最终布局；退出槽默认向最近的屏幕边缘滑出，可指定退出矩形
 *   （主图收向缩略卡位置）。
 */

/** 一个视口请求：这张地图需要在屏幕上占一个槽。 */
export interface ViewportRequest {
  /** 稳定槽标识：「同一槽换图」（单角色变焦钻箱）靠它与「剔除 + 新增」区分 */
  slotKey: string;
  mapId: string;
  /** 地图尺寸（格数） */
  cells: { w: number; h: number };
  /** 布局次序：小的优先排在左/上——与游玩历史无关的稳定次序（关卡声明
   *  顺序），保证同一成员集、同一有效区长宽比下排列方案（相对位置与
   *  相对尺寸）恒定 */
  order: number;
  /** 新建槽的起始矩形（归一化，y 自底向上）：主图从缩略卡位置展开。
   *  缺省时局内新槽从最近的屏幕边缘滑入；冷启动仍直接落最终布局。 */
  enterRect?: ViewportRect;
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
/**
 * 布局求解尺度不变：外边距与槽间距都是「有效区短边」的比例量，求解在
 * 归一化空间进行——同一有效区长宽比下，无论绝对尺寸多少，排列方案
 * （树形、相对位置与相对尺寸）都相同，只随比例变化。
 */
/** 槽间距（有效区短边比例） */
const GAP_RATIO = 0.02;
/** 布局外边距（有效区短边比例）——槽不顶到屏幕边缘，底部也避开按键提示区 */
const MARGIN_RATIO = 0.05;
/** 每个叶子子集保留的非支配候选上限（N ≤ 6 时远用不到，防御性截断） */
const CANDIDATE_CAP = 64;
/**
 * 近阈值 tie-break：候选格宽与最优相差不超过该比例时，改按枚举固定次序
 * 取先发射者（keys[0] 优先排在左/上）。阈值带内不会因格宽的微小变化改选，
 * 只有候选进出该带时才换树；结果只取决于输入，不参考上一帧/历史。
 * 初值 0.5%，可按实机拖拽手感调整。
 */
const NEAR_TIE_RATIO = 0.005;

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
  order: number;
  rect: ViewportRect;
  target: ViewportRect;
  scale: number;
  targetScale: number;
  /** 0 标记 = 退出中（向 exitRect 或最近的屏幕边缘滑出，到位后移除） */
  targetAlpha: number;
  /** 新建槽：等首次目标分配后决定起始位置（冷启动直接落位 / 指定进入矩形 / 屏幕边缘滑入） */
  fresh: boolean;
  /** 新建槽的指定起始矩形（setRequests 时来自请求） */
  enterRect?: ViewportRect;
  /** 退出槽的指定终点（主图收向缩略卡位置）；缺省向最近的屏幕边缘滑出 */
  exitRect?: ViewportRect;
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
   *  同源（外边距/切分树/槽位分配——无滞回，近阈值内按固定次序取解），
   *  供「把将平铺的关卡预先按最终槽位排布到世界里」用（docs 6.6）。 */
  static solve(
    entries: { key: string; cells: { w: number; h: number }; order: number }[],
    area: Area,
  ): { scale: number; rects: Map<string, { x: number; y: number; w: number; h: number }> } | null {
    // 布局次序小的优先：与 retarget 的枚举顺序一致（keys[0] 优先排在左/上）——
    // 次序与游玩历史无关，同一成员集同一长宽比下排列方案恒定
    const sorted = [...entries].sort((a, b) => a.order - b.order);
    if (sorted.length === 0) return null;
    // 外边距是有效区短边的比例量；求解在归一化空间（短边 = 1）进行——
    // 尺度不变：同一长宽比下排列方案与绝对尺寸无关
    const margin = Math.min(area.w, area.h) * MARGIN_RATIO;
    const innerW = Math.max(area.w - margin * 2, 1);
    const innerH = Math.max(area.h - margin * 2, 1);
    const unit = Math.max(Math.min(innerW, innerH), 1e-4);
    const keys = sorted.map((entry) => entry.key);
    const cellsOf = new Map(sorted.map((entry) => [entry.key, entry.cells]));
    const best = solve(keys, cellsOf, innerW / unit, innerH / unit, GAP_RATIO);
    if (!best) return null;
    const s = best.s * unit;
    const gap = best.gap * unit;
    const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
    place(best.tree, cellsOf, area.x + margin, area.y + margin, innerW, innerH, s, gap, rects);
    return { scale: s, rects };
  }

  private slots = new Map<string, SlotState>();
  private canvasW = 1;
  private canvasH = 1;
  private area: Area = { x: 0, y: 0, w: 1, h: 1 };

  /**
   * 成员变化：按 slotKey 调和——存续槽保留连续性；新槽默认从最近的屏幕
   * 边缘滑入，也可从指定矩形开始（主图从缩略卡展开）；冷启动（全部槽
   * 新建，即关卡揭示）直接落在最终布局。退出槽默认向最近的屏幕边缘
   * 滑出，也可收向指定矩形（主图收向缩略卡），到位后移除。
   * @param requests - 仍留在主区的图
   * @param exits - 退出槽的指定终点（归一化，y 自底向上），按 slotKey
   */
  setRequests(
    requests: ViewportRequest[],
    exits?: ReadonlyMap<string, ViewportRect>,
  ): void {
    const cold = [...this.slots.values()].every((slot) => slot.targetAlpha === 0);
    const seen = new Set<string>();
    const fresh: SlotState[] = [];
    for (const request of requests) {
      seen.add(request.slotKey);
      const existing = this.slots.get(request.slotKey);
      if (existing) {
        existing.mapId = request.mapId;
        existing.cells = request.cells;
        existing.order = request.order;
        existing.targetAlpha = 1;
        existing.exitRect = undefined;
      } else {
        const slot: SlotState = {
          key: request.slotKey,
          mapId: request.mapId,
          cells: request.cells,
          order: request.order,
          rect: { x: 0, y: 0, w: 0, h: 0 },
          target: { x: 0, y: 0, w: 0, h: 0 },
          scale: 0,
          targetScale: 0,
          targetAlpha: 1,
          fresh: true,
          enterRect: request.enterRect,
        };
        this.slots.set(request.slotKey, slot);
        fresh.push(slot);
      }
    }
    for (const slot of this.slots.values()) {
      if (seen.has(slot.key)) continue;
      slot.targetAlpha = 0;
      // 交接只在降级那一帧提供 exitRect；后续 updateTiling 帧不重复提供，
      // 不能把它清空改回屏幕边缘，否则大图会中途改道/瞬移。
      const exit = exits?.get(slot.key);
      if (exit) slot.exitRect = exit;
    }
    this.retarget();
    // 新槽起始位置：指定了进入矩形（缩略卡）就从那里展开，优先于冷启动；
    // 冷启动（无卡可承接的关卡揭示）直接落在最终布局；否则从屏幕边缘滑入。
    for (const slot of fresh) {
      if (slot.enterRect) {
        slot.rect = { ...slot.enterRect };
        slot.scale = slot.targetScale;
      } else if (cold) {
        slot.rect = { ...slot.target };
        slot.scale = slot.targetScale;
      } else {
        slot.rect = offscreen(slot.target);
        slot.scale = slot.targetScale;
      }
      slot.enterRect = undefined;
      slot.fresh = false;
    }
  }

  /** 拆台（黑场掩护下退回直渲）：立即清空所有槽。槽的滑出回收只在平铺渲染
   *  中推进，拆台后 tick 停摆——不清空的话遗留槽会在下次开张时撞 slotKey
   *  撞名被当作存续槽、跳过冷启动直接落位，角色在揭示瞬间瞬移到旧槽位。 */
  clear(): void {
    this.slots.clear();
  }

  /** 当前目标格宽 s*（px/格；任一在席槽的 targetScale，无槽为 null）：
   *  平铺拆回直渲时按等效取景框反投影用（世界排布镜像槽位布局，格宽连续）。 */
  targetScale(): number | null {
    for (const slot of this.slots.values()) {
      if (slot.targetAlpha > 0) return slot.targetScale;
    }
    return null;
  }

  /** 各在席槽的目标方案（mapId + 归一化目标矩形 + 目标格宽）：转场前把世界
   *  排布重新镜像到当前槽布局用（见 WorldRenderer.remirrorToSlots）。 */
  targetSlots(): { mapId: string; rect: ViewportRect; scale: number }[] {
    const out: { mapId: string; rect: ViewportRect; scale: number }[] = [];
    for (const slot of this.slots.values()) {
      if (slot.targetAlpha > 0) {
        out.push({ mapId: slot.mapId, rect: { ...slot.target }, scale: slot.targetScale });
      }
    }
    return out;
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

  /** 目标分配：切分树求解（统一格宽 s* 最大化 + 近阈值固定次序，纯函数），
   *  退出槽走向指定终点。 */
  private retarget(): void {
    // 布局次序小的优先：同级候选树形取 keys[0] 在左/上者（见 enumerate 的
    // 去重）；次序是稳定输入（关卡声明顺序），同一成员集同一长宽比下排列
    // 方案与到达顺序/游玩历史无关
    const visible = [...this.slots.values()]
      .filter((slot) => slot.targetAlpha > 0)
      .sort((a, b) => a.order - b.order);
    if (visible.length === 0) return;
    const { area } = this;
    // 外边距是有效区短边的比例量；求解在归一化空间（短边 = 1）进行——
    // 尺度不变：同一有效区长宽比下排列方案与绝对尺寸无关
    const margin = Math.min(area.w, area.h) * MARGIN_RATIO;
    const innerW = Math.max(area.w - margin * 2, 1);
    const innerH = Math.max(area.h - margin * 2, 1);
    const unit = Math.max(Math.min(innerW, innerH), 1e-4);

    const keys = visible.map((slot) => slot.key);
    const cellsOf = new Map(visible.map((slot) => [slot.key, slot.cells]));
    const best = solve(keys, cellsOf, innerW / unit, innerH / unit, GAP_RATIO);
    if (!best) return;

    // 自顶向下按 s* 与需求比例分配；槽内多余留白居中
    const s = best.s * unit;
    const gap = best.gap * unit;
    const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
    place(best.tree, cellsOf, area.x + margin, area.y + margin, innerW, innerH, s, gap, rects);
    for (const slot of visible) {
      const rect = rects.get(slot.key)!;
      slot.target = {
        x: rect.x / this.canvasW,
        y: 1 - (rect.y + rect.h) / this.canvasH,
        w: rect.w / this.canvasW,
        h: rect.h / this.canvasH,
      };
      slot.targetScale = s;
    }

    // 退出槽：收向指定矩形（缩略卡）或向最近的屏幕边缘滑出
    for (const slot of this.slots.values()) {
      if (slot.targetAlpha > 0) continue;
      slot.target = slot.exitRect ?? offscreen(slot.rect);
    }
  }
}

/** 成员集的稳定标识（memo 用）：\0 分隔——slotKey 含冒号，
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

/** 切分树求解：枚举全部树形，取统一格宽 s* 最大者；与最优相差不超过
 *  NEAR_TIE_RATIO 的候选按枚举固定次序取先发射者（见 NEAR_TIE_RATIO）。
 *  输入输出都在调用方的归一化空间（短边 = 1）：间距是比例量、格宽可以
 *  任意缩小，因此恒可解（求解尺度不变，见 GAP_RATIO 注释）。 */
function solve(
  keys: string[],
  cellsOf: Map<string, { w: number; h: number }>,
  w: number,
  h: number,
  gap: number,
): { tree: Tree; s: number; gap: number } | null {
  const candidates = enumerate(keys, cellsOf, new Map());
  // 先求最优格宽：阈值取相对量，归一化空间里仍是尺度不变的
  let maxS = 0;
  const feasible: { tree: Tree; s: number }[] = [];
  for (const candidate of candidates) {
    const s = evalTree(candidate.tree, cellsOf, w, h, gap);
    if (s === null) continue;
    feasible.push({ tree: candidate.tree, s });
    maxS = Math.max(maxS, s);
  }
  // 阈值带内取枚举先发射者：固定次序 = keys[0] 优先在左/上（见 enumerate）；
  // 带内不比较 s 的细微大小，换树只发生在候选进出该带时
  const cutoff = maxS * (1 - NEAR_TIE_RATIO);
  for (const candidate of feasible) {
    if (candidate.s >= cutoff) return { ...candidate, gap };
  }
  return null;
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
