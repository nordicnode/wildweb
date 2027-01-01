// Frame-budget governor for the living-villages folk layer (ADR-0529,
// people.md 4.1). While the layer is animating it watches the p95 of the last
// three seconds of frame deltas; when that stays over 22 ms for three seconds
// it steps the walker budget down (1500 → 800 → 300 → 0), and it steps back up
// one level after thirty seconds of headroom. It never goes below zero and it
// only ever sheds folk: no other layer or game feature is touched.
import { FOLK_CAP } from "./agents";

export type FolkTier = "high" | "low";

/** Walker budget at each level of the ladder (people.md 4.1). */
export const GOV_LADDER: Readonly<Record<FolkTier, readonly number[]>> = {
  high: [1500, 800, 300, 0],
  low: [500, 300, 150, 0],
};

/** Steady p95 frame time above which the governor sheds walkers. */
export const GOV_SLOW_MS = 22;
/** How long p95 must stay over the line before one step down. */
export const GOV_DOWN_HOLD_MS = 3000;
/** How long p95 must stay under the line before one step back up. */
export const GOV_UP_HOLD_MS = 30_000;
/** The window whose p95 is watched (one second of frames, not the hold time). */
export const GOV_WINDOW_MS = 1000;
const WINDOW_CAP = 512;

/** Start tier from the WebGL renderer name and core count (people.md 4.1). */
export function tierForDevice(renderer: string, hardwareConcurrency: number): FolkTier {
  const name = renderer.toLowerCase();
  if (name.includes("swiftshader") || name.includes("llvmpipe") || hardwareConcurrency <= 4)
    return "low";
  return "high";
}

export class FolkGovernor {
  private readonly frames: number[] = [];
  private readonly times: number[] = [];
  private slowSince: number | null = null;
  private fastSince: number | null = null;
  private step = 0;
  private lastP95 = 0;

  constructor(
    readonly tier: FolkTier = "high",
    private readonly slowMs = GOV_SLOW_MS,
  ) {}

  /** Current level index on the ladder (0 = full budget). */
  get level(): number {
    return this.step;
  }

  get walkers(): number {
    return GOV_LADDER[this.tier][this.step]!;
  }

  /** Throng budget at the current level: the tier cap scaled with the walker share. */
  get throngs(): number {
    const ladder = GOV_LADDER[this.tier];
    const full = ladder[0]!;
    if (full <= 0) return 0;
    return Math.round((FOLK_CAP[this.tier].throngs * this.walkers) / full);
  }

  get p95(): number {
    return this.lastP95;
  }

  /**
   * Records one frame delta (ms) at time `nowMs` and returns the walker
   * budget to use for the next frame. Deterministic: the same sequence of
   * (frameMs, nowMs) always gives the same ladder position.
   */
  observe(frameMs: number, nowMs: number): number {
    const frames = this.frames;
    const times = this.times;
    frames.push(frameMs);
    times.push(nowMs);
    while (frames.length > 1 && nowMs - (times[0] ?? nowMs) > GOV_WINDOW_MS) {
      frames.shift();
      times.shift();
    }
    if (frames.length > WINDOW_CAP) {
      frames.splice(0, frames.length - WINDOW_CAP);
      times.splice(0, times.length - WINDOW_CAP);
    }
    this.lastP95 = this.p95OfWindow();
    if (this.lastP95 > this.slowMs) {
      this.fastSince = null;
      if (this.slowSince === null) this.slowSince = nowMs;
      else if (nowMs - this.slowSince >= GOV_DOWN_HOLD_MS) {
        this.step = Math.min(GOV_LADDER[this.tier].length - 1, this.step + 1);
        this.slowSince = nowMs;
      }
    } else {
      this.slowSince = null;
      if (this.fastSince === null) this.fastSince = nowMs;
      else if (nowMs - this.fastSince >= GOV_UP_HOLD_MS) {
        this.step = Math.max(0, this.step - 1);
        this.fastSince = nowMs;
      }
    }
    return this.walkers;
  }

  /** Pins the ladder position (the playtest pins the full tier so budgets are measured at full load). */
  pinToMax(): void {
    this.step = 0;
    this.slowSince = null;
    this.fastSince = null;
  }

  reset(): void {
    this.frames.length = 0;
    this.times.length = 0;
    this.slowSince = null;
    this.fastSince = null;
    this.lastP95 = 0;
  }

  private p95OfWindow(): number {
    const n = this.frames.length;
    if (n === 0) return 0;
    const sorted = this.frames.slice().sort((a, b) => a - b);
    const idx = Math.min(n - 1, Math.max(0, Math.ceil(0.95 * n) - 1));
    return sorted[idx]!;
  }
}
