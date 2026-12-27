export type HealthRuleId =
  | "main-loop-stall"
  | "loop-exception-rate"
  | "listener-circuit"
  | "window-error-storm"
  | "transition-stuck"
  | "blackout-stuck"
  | "collectible-flow-desync"
  | "guide-orphan"
  | "tiling-mismatch"
  | "camera-non-finite"
  | "stale-held-keys"
  | "move-queue-stall";

export interface HealthIssue {
  rule: HealthRuleId;
  severity: "warn" | "critical";
  detail: string;
}

export interface HealthCheckInput {
  now: number;
  foreground: boolean;
  worldPaused: boolean;
  lifeboatOpen: boolean;
  loopBeat: number;
  loopErrorStreak: number;
  blackout: number;
  viewFinite: boolean;
  manager: {
    transitioning: boolean;
    lockedMs: number;
    sceneName: string | null;
    targetName: string | null;
    heldKeyCount: number;
  };
  lastKeyEventAt: number;
  flow: { desync: boolean; modalAttached: boolean; domModalCount: number };
  guide: { orphanOverlayCount: number };
  tiling: { actual: boolean; expected: boolean | null };
  level: null | {
    levelUrl: string;
    queueLength: number;
    playing: boolean;
    poemActive: boolean;
    clearShown: boolean;
  };
}

export interface CheckTracker {
  lastBeat: number;
  lastBeatChangeAt: number | null;
  blackoutHighSince: number | null;
  transitionSig: string;
  transitionSameSince: number | null;
  tilingMismatchSince: number | null;
  queueStallSig: string;
  queueStallSince: number | null;
}

export function createCheckTracker(now: number, loopBeat = 0): CheckTracker {
  return {
    lastBeat: loopBeat,
    lastBeatChangeAt: now,
    blackoutHighSince: null,
    transitionSig: "",
    transitionSameSince: null,
    tilingMismatchSince: null,
    queueStallSig: "",
    queueStallSince: null,
  };
}

export interface ResumeIntent {
  kind: "level" | "menu" | "levels";
  url?: string;
  ts: number;
}

export interface HealthLogRecord {
  ts: number;
  kind: string;
  level?: "L1" | "L2" | "L3" | "lifeboat" | "info";
  rule?: string;
  message: string;
  stack?: string;
  sceneName?: string | null;
  levelUrl?: string | null;
  version?: string;
  gitSha?: string;
  levelStateJson?: string;
  result?: string;
}
