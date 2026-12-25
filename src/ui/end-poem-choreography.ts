import type { Stage } from "./stage";

export type PoemChoreoSection = "default" | "watching" | "breath" | "stars" | "embrace" | "curtain";

export interface MarginStation {
  readonly fx: number;
  readonly fy: number;
}

const DEFAULT_STATIONS: readonly [MarginStation, MarginStation] = [
  { fx: 0.1, fy: 0.42 },
  { fx: 0.9, fy: 0.58 },
];

const WATCHING_STATIONS: readonly [MarginStation, MarginStation] = [
  { fx: 0.09, fy: 0.5 },
  { fx: 0.91, fy: 0.5 },
];

const EMBRACE_STATIONS: readonly [MarginStation, MarginStation] = [
  { fx: 0.14, fy: 0.46 },
  { fx: 0.86, fy: 0.54 },
];

const CURTAIN_STATIONS: readonly [MarginStation, MarginStation] = [
  { fx: 0.22, fy: 0.5 },
  { fx: 0.78, fy: 0.5 },
];

const BREATH_CYCLE_MS = 4200;
const BREATH_CLOSE_START = 1800;
const BREATH_CLOSE_END = 2850;
const CURTAIN_BLINK_START = 550;
const CURTAIN_BLINK_END = 950;

export class EndPoemChoreography {
  private lastSection: PoemChoreoSection = "default";
  private lastTickMs = 0;
  private sectionElapsedMs = 0;
  private eyesClosed = false;

  constructor(
    private readonly stage: Stage,
    private readonly chars: readonly string[],
  ) {}

  stationsForProgress(section: PoemChoreoSection): readonly [MarginStation, MarginStation] {
    if (section === "watching") return WATCHING_STATIONS;
    if (section === "embrace") return EMBRACE_STATIONS;
    if (section === "curtain") return CURTAIN_STATIONS;
    return DEFAULT_STATIONS;
  }

  tick(nowMs: number, section: PoemChoreoSection, speed: number): void {
    if (section !== this.lastSection) {
      if (this.eyesClosed) {
        for (const id of this.chars) this.stage.world.setEyeOpen(id, null);
        this.eyesClosed = false;
      }
      this.lastSection = section;
      this.sectionElapsedMs = 0;
      this.lastTickMs = nowMs;
    } else {
      const dtMs = Math.min(Math.max(nowMs - this.lastTickMs, 0), 100);
      this.lastTickMs = nowMs;
      this.sectionElapsedMs += dtMs * Math.max(speed, 1);
    }

    if (section === "watching" || section === "stars" || section === "embrace") {
      this.faceEachOther();
      return;
    }

    if (section === "breath") {
      this.faceEachOther();
      const phase = this.sectionElapsedMs % BREATH_CYCLE_MS;
      const shouldClose = phase >= BREATH_CLOSE_START && phase <= BREATH_CLOSE_END;
      this.setEyes(shouldClose);
      return;
    }

    if (section === "curtain") {
      this.faceEachOther();
      const shouldClose =
        this.sectionElapsedMs >= CURTAIN_BLINK_START && this.sectionElapsedMs <= CURTAIN_BLINK_END;
      this.setEyes(shouldClose);
    }
  }

  reset(): void {
    this.lastSection = "default";
    this.sectionElapsedMs = 0;
    this.eyesClosed = false;
    for (const id of this.chars) {
      this.stage.world.setEyeOpen(id, null, true);
    }
  }

  private faceEachOther(): void {
    if (this.chars[0] !== undefined) this.stage.world.lookToward(this.chars[0], 1, 0);
    if (this.chars[1] !== undefined) this.stage.world.lookToward(this.chars[1], -1, 0);
  }

  private setEyes(closed: boolean): void {
    if (closed === this.eyesClosed) return;
    this.eyesClosed = closed;
    for (const id of this.chars) {
      this.stage.world.setEyeOpen(id, closed ? 0 : null);
    }
  }
}
