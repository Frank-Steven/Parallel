export interface PoemDwellInput {
  /** 驻留时镜头 cy（世界 Y） */
  readonly cy: number;
  /** 驻留时长（诗时间轴 T 毫秒，含收尾余量） */
  readonly dwellMs: number;
  /** 提前预挂载/预热的毫秒数（T 时钟，默认 DEFAULT_PREWARM_MS） */
  readonly prewarmMs?: number;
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
  /** 巡航参考速度（世界格/秒，用于由 smoothstep 峰值速度反推行程时长） */
  cruiseSpeed?: number;
  /** 两段之间最短平滑行程时长（毫秒），默认 1600 */
  minTravelMs?: number;
  /** 首段行程最短时长（毫秒，含开场缓入），默认 2400 */
  minFirstTravelMs?: number;
  prewarmMsDefault?: number;
}

export const DEFAULT_PREWARM_MS = 2200;

function smoothstep(u: number): number {
  const x = Math.min(Math.max(u, 0), 1);
  return x * x * (3 - 2 * x);
}

/** 由相邻锚点距离构造 smoothstep 位置插值行程：端点速度均为 0，与前后驻留段 C1 衔接。 */
function travelDurationMs(
  distance: number,
  cruiseSpeed: number,
  minMs: number,
): number {
  const vPeakCap = Math.max(cruiseSpeed, 0.05) * 1.45;
  const d = Math.max(0, distance);
  // smoothstep 位置曲线峰值速度 = 1.5*d/duration
  const bySpeed = ((1.5 * d) / vPeakCap) * 1000;
  return Math.max(minMs, bySpeed);
}

/**
 * 构建终末之诗统一时间轴的解析镜头曲线 cy(T)：
 * - 严格单调不减；驻留区间内恒为锚点 cy（速度精确为 0）；
 * - 行程区间 smoothstep 插值，两端速度为 0，与驻留段平滑加减速切换；
 * - 纯函数、无内部状态，任意时刻采样（含快进、跳帧恢复）结果一致。
 */
export function buildPoemScrollTimeline(opts: PoemTimelineBuildOptions): PoemScrollTimeline {
  const cruise = opts.cruiseSpeed ?? 0.9;
  const minTravel = opts.minTravelMs ?? 1600;
  const minFirst = opts.minFirstTravelMs ?? 2400;
  const prewarmDefault = opts.prewarmMsDefault ?? DEFAULT_PREWARM_MS;

  const points: number[] = [opts.startCy];
  for (const d of opts.dwells) {
    points.push(Math.max(points[points.length - 1], d.cy));
  }
  const outroCy = Math.max(points[points.length - 1], opts.outroCy);
  points.push(outroCy);

  const segments: PoemTimelineSegment[] = [];
  const dwells: PoemTimelineSegment[] = [];
  let t = 0;

  for (let i = 0; i < opts.dwells.length; i++) {
    const input = opts.dwells[i];
    const dwellCy = points[i + 1];
    const dur = travelDurationMs(
      Math.abs(dwellCy - points[i]),
      cruise,
      i === 0 ? minFirst : minTravel,
    );
    const prewarm = input.prewarmMs ?? prewarmDefault;
    const dwellStart = t + dur;
    const mountAtMs = Math.max(0, dwellStart - prewarm);
    const dwellEnd = dwellStart + Math.max(0, input.dwellMs);

    segments.push({
      kind: "travel",
      startMs: t,
      endMs: dwellStart,
      fromCy: points[i],
      toCy: dwellCy,
      mountAtMs,
    });
    const seg: PoemTimelineSegment = {
      kind: "dwell",
      startMs: dwellStart,
      endMs: dwellEnd,
      fromCy: dwellCy,
      toCy: dwellCy,
      vignetteIndex: i,
      mountAtMs,
    };
    segments.push(seg);
    dwells.push(seg);
    t = dwellEnd;
  }

  const lastIdx = opts.dwells.length;
  const finalDur = travelDurationMs(
    Math.abs(outroCy - points[lastIdx]),
    cruise,
    lastIdx === 0 ? minFirst : minTravel,
  );
  segments.push({
    kind: "travel",
    startMs: t,
    endMs: t + finalDur,
    fromCy: points[lastIdx],
    toCy: outroCy,
    mountAtMs: t,
  });
  t += finalDur;

  const scrollEndMs = t;

  const cyAt = (tMs: number): number => {
    if (tMs <= 0 || segments.length === 0) return points[0];
    if (tMs >= scrollEndMs) return outroCy;
    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = segments[mid];
      if (tMs < seg.startMs) hi = mid - 1;
      else if (tMs >= seg.endMs) lo = mid + 1;
      else {
        if (seg.kind === "dwell") return seg.toCy;
        const u = (tMs - seg.startMs) / Math.max(seg.endMs - seg.startMs, 1e-6);
        return seg.fromCy + (seg.toCy - seg.fromCy) * smoothstep(u);
      }
    }
    return outroCy;
  };

  return { startCy: opts.startCy, outroCy, scrollEndMs, segments, dwells, cyAt };
}

/** 保持原时间轴各段 startMs/endMs/duration/mountAt 不变，仅按新屏幕度量替换锚点 cy
 *  （anchors = [startCy, ...各驻留cy, outroCy]，长度 dwells.length + 2）。 */
export function withTimelineAnchors(
  tl: PoemScrollTimeline,
  anchors: readonly number[],
): PoemScrollTimeline {
  const segs: PoemTimelineSegment[] = [];
  const dwells: PoemTimelineSegment[] = [];
  let travelIdx = 0;
  for (const s of tl.segments) {
    if (s.kind === "dwell") {
      const i = s.vignetteIndex ?? 0;
      const cy = anchors[i + 1] ?? s.toCy;
      const seg: PoemTimelineSegment = { ...s, fromCy: cy, toCy: cy };
      segs.push(seg);
      dwells.push(seg);
    } else {
      const fromCy = anchors[travelIdx] ?? s.fromCy;
      const toCy = anchors[travelIdx + 1] ?? s.toCy;
      travelIdx++;
      segs.push({ ...s, fromCy, toCy });
    }
  }
  const outroCy = anchors[anchors.length - 1] ?? tl.outroCy;
  const cyAt = (tMs: number): number => {
    if (tMs <= 0 || segs.length === 0) return segs[0]?.fromCy ?? outroCy;
    const scrollEnd = tl.scrollEndMs;
    if (tMs >= scrollEnd) return outroCy;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = segs[mid];
      if (tMs < seg.startMs) hi = mid - 1;
      else if (tMs >= seg.endMs) lo = mid + 1;
      else {
        if (seg.kind === "dwell") return seg.toCy;
        const u = (tMs - seg.startMs) / Math.max(seg.endMs - seg.startMs, 1e-6);
        return seg.fromCy + (seg.toCy - seg.fromCy) * smoothstep(u);
      }
    }
    return outroCy;
  };
  return { ...tl, startCy: anchors[0] ?? tl.startCy, outroCy, segments: segs, dwells, cyAt };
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
