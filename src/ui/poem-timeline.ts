export interface PoemDwellInput {
  /** 驻留时镜头 cy（世界 Y） */
  readonly cy: number;
  /** 驻留时长（诗时间轴 T 毫秒，含收尾余量） */
  readonly dwellMs: number;
  /** 提前预挂载/预热的毫秒数（T 时钟，默认 DEFAULT_PREWARM_MS） */
  readonly prewarmMs?: number;
  /** 对应原 vignette 数组下标（重锚只保留剩余驻留段时透传原索引） */
  readonly index?: number;
}

export interface PoemTimelineSegment {
  readonly kind: "travel" | "dwell";
  readonly startMs: number;
  readonly endMs: number;
  readonly fromCy: number;
  readonly toCy: number;
  /** dwell 段对应的 vignette 下标 */
  readonly vignetteIndex?: number;
  /** 提前挂载时刻（T 毫秒） */
  readonly mountAtMs: number;
  /** travel 段加/减速斜坡时长（毫秒，smoothstep 速度斜坡） */
  readonly rampMs?: number;
  /** travel 段恒定巡航平台时长（毫秒） */
  readonly cruiseMs?: number;
}

export interface PoemScrollTimeline {
  readonly startCy: number;
  readonly outroCy: number;
  readonly scrollEndMs: number;
  readonly segments: readonly PoemTimelineSegment[];
  readonly dwells: readonly PoemTimelineSegment[];
  cyAt(tMs: number): number;
}

export interface PoemTimelineBuildOptions {
  startCy: number;
  outroCy: number;
  dwells: readonly PoemDwellInput[];
  /** 恒定巡航速度上限（世界格/秒，全程峰值严格等于它、不超它），默认 0.9 */
  cruiseSpeed?: number;
  /** 加减速斜坡时长上限（毫秒，默认 1500） */
  rampMs?: number;
  /** 首段加速斜坡时长（毫秒，开场更柔和，默认 2200） */
  firstRampMs?: number;
  prewarmMsDefault?: number;
  /** 时间轴起点（默认 0；重锚重建剩余段时传当前 T，曲线从当前 cy 原地接续） */
  startAtMs?: number;
}

export const DEFAULT_PREWARM_MS = 2200;

function smoothstep(u: number): number {
  const x = Math.min(Math.max(u, 0), 1);
  return x * x * (3 - 2 * x);
}

/** 速度梯形（smoothstep 加减速斜坡 + 恒定 v_c 平台）分段时长：
 *  峰值速度恒为 v_c、总位移精确为 d（斜坡均方根积分性质：单段位移 = 0.5*v*r）。 */
function travelTiming(
  distance: number,
  cruiseSpeed: number,
  maxRampMs: number,
): { rampMs: number; cruiseMs: number; durationMs: number } {
  const v = Math.max(cruiseSpeed, 0.05);
  const d = Math.max(0, distance);
  const rS = Math.min(maxRampMs / 1000, d / v);
  const cS = Math.max(0, d / v - rS);
  return { rampMs: rS * 1000, cruiseMs: cS * 1000, durationMs: (2 * rS + cS) * 1000 };
}

function sampleTravelCy(seg: PoemTimelineSegment, tMs: number): number {
  if (seg.kind === "dwell") return seg.toCy;
  const rMs = seg.rampMs ?? 0;
  const cMs = seg.cruiseMs ?? Math.max(seg.endMs - seg.startMs - 2 * rMs, 0);
  const spanSec = (rMs + cMs) / 1000;
  if (spanSec <= 1e-6 || tMs <= seg.startMs) return seg.fromCy;
  if (tMs >= seg.endMs) return seg.toCy;
  const v = (seg.toCy - seg.fromCy) / spanSec;
  const t = tMs - seg.startMs;
  if (rMs <= 1e-6) return seg.fromCy + v * (t / 1000);
  const rS = rMs / 1000;
  const rampDist = (u: number) => v * rS * (u * u * u - 0.5 * u * u * u * u);
  if (t < rMs) return seg.fromCy + rampDist(t / rMs);
  if (t < rMs + cMs) {
    return seg.fromCy + 0.5 * v * rS + v * ((t - rMs) / 1000);
  }
  const u = (t - rMs - cMs) / rMs;
  const decelDist = v * rS * (u - u * u * u + 0.5 * u * u * u * u);
  return seg.fromCy + 0.5 * v * rS + v * (cMs / 1000) + decelDist;
}

function makeCySampler(
  segments: readonly PoemTimelineSegment[],
  startCy: number,
  outroCy: number,
  scrollEndMs: number,
): (tMs: number) => number {
  const tStart = segments[0]?.startMs ?? 0;
  return (tMs: number): number => {
    if (tMs <= tStart || segments.length === 0) return startCy;
    if (tMs >= scrollEndMs) return outroCy;
    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = segments[mid];
      if (tMs < seg.startMs) hi = mid - 1;
      else if (tMs >= seg.endMs) lo = mid + 1;
      else return seg.kind === "dwell" ? seg.toCy : sampleTravelCy(seg, tMs);
    }
    return outroCy;
  };
}

/**
 * 构建终末之诗统一时间轴的解析镜头曲线 cy(T)：
 * - 严格单调不减；驻留区间内恒为锚点 cy（速度精确为 0）；
 * - 行程区间 smoothstep 插值，两端速度为 0，与驻留段平滑加减速切换；
 * - 纯函数、无内部状态，任意时刻采样（含快进、跳帧恢复）结果一致。
 */
export function buildPoemScrollTimeline(opts: PoemTimelineBuildOptions): PoemScrollTimeline {
  const cruise = opts.cruiseSpeed ?? 0.9;
  const rampDefault = opts.rampMs ?? 1500;
  const rampFirst = opts.firstRampMs ?? 2200;
  const prewarmDefault = opts.prewarmMsDefault ?? DEFAULT_PREWARM_MS;

  const points: number[] = [opts.startCy];
  for (const d of opts.dwells) {
    points.push(Math.max(points[points.length - 1], d.cy));
  }
  const outroCy = Math.max(points[points.length - 1], opts.outroCy);
  points.push(outroCy);

  const segments: PoemTimelineSegment[] = [];
  const dwells: PoemTimelineSegment[] = [];
  const t0 = opts.startAtMs ?? 0;
  let t = t0;

  for (let i = 0; i < opts.dwells.length; i++) {
    const input = opts.dwells[i];
    const dwellCy = points[i + 1];
    const timing = travelTiming(
      Math.abs(dwellCy - points[i]),
      cruise,
      i === 0 ? rampFirst : rampDefault,
    );
    const prewarm = input.prewarmMs ?? prewarmDefault;
    const dwellStart = t + timing.durationMs;
    const mountAtMs = Math.max(t0, dwellStart - prewarm);
    const dwellEnd = dwellStart + Math.max(0, input.dwellMs);

    segments.push({
      kind: "travel",
      startMs: t,
      endMs: dwellStart,
      fromCy: points[i],
      toCy: dwellCy,
      mountAtMs,
      rampMs: timing.rampMs,
      cruiseMs: timing.cruiseMs,
    });
    const seg: PoemTimelineSegment = {
      kind: "dwell",
      startMs: dwellStart,
      endMs: dwellEnd,
      fromCy: dwellCy,
      toCy: dwellCy,
      vignetteIndex: input.index ?? i,
      mountAtMs,
    };
    segments.push(seg);
    dwells.push(seg);
    t = dwellEnd;
  }

  const lastIdx = opts.dwells.length;
  const lastTiming = travelTiming(
    Math.abs(outroCy - points[lastIdx]),
    cruise,
    lastIdx === 0 ? rampFirst : rampDefault,
  );
  segments.push({
    kind: "travel",
    startMs: t,
    endMs: t + lastTiming.durationMs,
    fromCy: points[lastIdx],
    toCy: outroCy,
    mountAtMs: t,
    rampMs: lastTiming.rampMs,
    cruiseMs: lastTiming.cruiseMs,
  });
  t += lastTiming.durationMs;

  const scrollEndMs = t;
  const cyAt = makeCySampler(segments, points[0], outroCy, scrollEndMs);
  return { startCy: points[0], outroCy, scrollEndMs, segments, dwells, cyAt };
}

/** 直渲定向镜头下，镜头中心 cy、半高 h 时世界坐标 textTopY 对应的屏幕 client Y（与 applyTo 正交投影一致）。 */
export function screenYForWorldY(
  worldY: number,
  cy: number,
  h: number,
  rectTop: number,
  rectHeight: number,
): number {
  return rectTop + (0.5 + (worldY - cy) / (2 * Math.max(h, 1e-4))) * rectHeight;
}

/** 反解：要让世界 textTopY 在指定镜头半高 h（驻留时即 POEM_VIEW_H）下投影到目标屏幕 Y，镜头 cy 应取多少。 */
export function cameraCyForScreenY(
  worldY: number,
  targetScreenY: number,
  h: number,
  rectTop: number,
  rectHeight: number,
): number {
  const u = (targetScreenY - rectTop) / Math.max(rectHeight, 1e-4) - 0.5;
  return worldY - 2 * h * u;
}

/** 开场镜头半高平滑收敛曲线：在 T ∈ [0, zoomMs] 内由 startH 平滑过渡到 targetH。 */
export function poemViewHeightAt(
  tMs: number,
  startH: number,
  targetH: number,
  zoomMs = 2000,
): number {
  return startH + (targetH - startH) * smoothstep(tMs / Math.max(zoomMs, 1));
}
