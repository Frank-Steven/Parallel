import type { Stage } from "./stage";

export type PoemChoreoSection = "default" | "breath" | "stars" | "embrace" | "curtain";

export interface MarginStation {
  readonly fx: number;
  readonly fy: number;
}

const DEFAULT_STATIONS: readonly [MarginStation, MarginStation] = [
  { fx: 0.1, fy: 0.42 },
  { fx: 0.9, fy: 0.58 },
];

const EMBRACE_STATIONS: readonly [MarginStation, MarginStation] = [
  { fx: 0.15, fy: 0.46 },
  { fx: 0.85, fy: 0.54 },
];

const CURTAIN_STATIONS: readonly [MarginStation, MarginStation] = [
  { fx: 0.22, fy: 0.5 },
  { fx: 0.78, fy: 0.5 },
];

const BREATH_CYCLE_MS = 3200;
const BREATH_CLOSE_START = 1600;
const BREATH_CLOSE_END = 2250;
const STAR_FLASH_INTERVAL_MS = 1800;
const CURTAIN_BLINK_START = 550;
const CURTAIN_BLINK_END = 950;

export class EndPoemChoreography {
  private lastSection: PoemChoreoSection = "default";
  private sectionStartMs = 0;
  private eyesClosed = false;
  private nextStarFlashAt = 0;
  private starIndex = 0;

  constructor(
    private readonly stage: Stage,
    private readonly chars: readonly string[],
  ) {}

  stationsForProgress(section: PoemChoreoSection): readonly [MarginStation, MarginStation] {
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
      this.sectionStartMs = nowMs;
      this.nextStarFlashAt = nowMs + STAR_FLASH_INTERVAL_MS / Math.max(speed, 1);
    }

    const elapsed = (nowMs - this.sectionStartMs) * Math.max(speed, 1);

    if (section === "breath") {
      this.faceEachOther();
      const phase = elapsed % BREATH_CYCLE_MS;
      const shouldClose = phase >= BREATH_CLOSE_START && phase <= BREATH_CLOSE_END;
      this.setEyes(shouldClose);
      return;
    }

    if (section === "stars") {
      this.faceEachOther();
      if (nowMs >= this.nextStarFlashAt && this.chars.length > 0) {
        const id = this.chars[this.starIndex % this.chars.length];
        this.starIndex += 1;
        for (const mat of this.stage.world.entityMaterials(id)) {
          this.stage.effects.flash(mat);
        }
        this.nextStarFlashAt = nowMs + STAR_FLASH_INTERVAL_MS / Math.max(speed, 1);
      }
      return;
    }

    if (section === "embrace") {
      this.faceEachOther();
      return;
    }

    if (section === "curtain") {
      this.faceEachOther();
      const shouldClose = elapsed >= CURTAIN_BLINK_START && elapsed <= CURTAIN_BLINK_END;
      this.setEyes(shouldClose);
    }
  }

  reset(): void {
    this.lastSection = "default";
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
