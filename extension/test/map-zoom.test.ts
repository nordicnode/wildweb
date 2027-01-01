import { describe, expect, it } from "vitest";
import { KeyedPool } from "../src/hub/atlas/keyed-pool";
import {
  CLOSE_FROM,
  LOD_HYSTERESIS,
  lodForZoom,
  lodWithHysteresis,
  MAX_ZOOM,
  REGION_FROM,
  restZoom,
  wheelFactor,
} from "../src/hub/atlas/lod";

const MIN = 6.44; // the whole world at 1920x1030

describe("wheel zoom (ADR-0075)", () => {
  it("one notch is a consistent factor either way, and lines/pages are normalised", () => {
    const zin = wheelFactor(-100);
    const zout = wheelFactor(100);
    expect(zin).toBeGreaterThan(1.1);
    expect(zin * zout).toBeCloseTo(1, 10);
    expect(wheelFactor(-3, 1)).toBeCloseTo(wheelFactor(-99), 10);
    // A runaway delta is capped, so one flick never jumps a whole level.
    expect(wheelFactor(-5000)).toBeCloseTo(wheelFactor(-300), 10);
    // Trackpad and pinch deltas are small, smooth steps.
    expect(wheelFactor(-4)).toBeGreaterThan(1);
    expect(wheelFactor(-4)).toBeLessThan(1.01);
  });

  it("a single notch never springs back to where it started, at any level", () => {
    for (const start of [MIN, 9, 11.5, 16, 24, 32, 45, 49, 52, 80, 120, 150]) {
      for (const delta of [-100, 100, -20, 20, -4, 4]) {
        const goal = Math.max(MIN, Math.min(MAX_ZOOM, start * wheelFactor(delta)));
        if (goal === start) continue;
        const lod = lodWithHysteresis(goal, lodForZoom(start));
        const rest = restZoom(goal, start, lod, MIN);
        // It stays on the far side of where the gesture began...
        expect(Math.sign(rest - start)).toBe(Math.sign(goal - start));
        // ...and only ever nudges a little, forward.
        expect(Math.abs(rest - goal) / goal).toBeLessThanOrEqual(0.06 + 1e-9);
        if (rest !== goal) expect(Math.sign(rest - goal)).toBe(Math.sign(goal - start));
      }
    }
  });

  it("the old snap case: 80 -> one notch in stays near 93, not back at 80", () => {
    const goal = 80 * wheelFactor(-100);
    expect(restZoom(goal, 80, 2, MIN)).toBeCloseTo(goal, 6);
    // Close to whole art pixels, it lands on them in the gesture's direction.
    expect(restZoom(118, 100, 2, MIN)).toBe(120);
    expect(restZoom(122, 140, 2, MIN)).toBe(120);
    expect(restZoom(118, 130, 2, MIN)).toBe(118); // would be a nudge back up: no
  });

  it("levels switch with hysteresis, so a zoom near a threshold never bounces", () => {
    expect(lodWithHysteresis(REGION_FROM, 0)).toBe(1);
    expect(lodWithHysteresis(REGION_FROM - 0.1, 1)).toBe(1);
    expect(lodWithHysteresis(REGION_FROM * LOD_HYSTERESIS - 0.01, 1)).toBe(0);
    expect(lodWithHysteresis(CLOSE_FROM, 1)).toBe(2);
    expect(lodWithHysteresis(CLOSE_FROM - 1, 2)).toBe(2);
    expect(lodWithHysteresis(CLOSE_FROM * LOD_HYSTERESIS - 0.01, 2)).toBe(1);
    expect(lodWithHysteresis(5, 2)).toBe(0);
    expect(lodWithHysteresis(100, 0)).toBe(2);
    // Wobbling around the Close threshold keeps one level.
    let lod = lodWithHysteresis(51, 1);
    const seen = new Set([lod]);
    for (const z of [49, 50.5, 48, 51, 47.5]) {
      lod = lodWithHysteresis(z, lod);
      seen.add(lod);
    }
    expect([...seen]).toEqual([2]);
  });
});

describe("keyed marker pool (ADR-0075)", () => {
  it("hands back what is still wanted and lists what left", () => {
    const pool = new KeyedPool<{ id: string }>();
    const a = { id: "a" };
    const b = { id: "b" };
    pool.begin([
      ["lm:youtube.com|2|-", a],
      ["den:x|1|-", b],
    ]);
    expect(pool.take("lm:youtube.com|2|-")).toBe(a);
    expect(pool.take("lm:youtube.com|2|-")).toBeUndefined();
    expect(pool.take("den:y|1|-")).toBeUndefined();
    expect(pool.reused).toBe(1);
    expect(pool.leftovers()).toEqual([b]);
    expect(pool.leftovers()).toEqual([]);
  });
});
