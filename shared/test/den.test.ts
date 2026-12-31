import { describe, expect, it } from "vitest";
import {
  BLIGHT_GUARD_DECAY_MULT,
  blightGuardShiftMs,
  DEN_DECAY_MS,
  DEN_SNAPSHOT_LIMIT,
  DEN_TIER_THRESHOLDS,
  denStrengthAt,
  denTierAt,
  guardContributionAt,
  isDenTier,
  isGuardExpired,
  SCOUT_EGG,
} from "../src/index";

const T0 = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

describe("guardContributionAt", () => {
  it("is the full guard stat at posting and half at 36h", () => {
    expect(guardContributionAt(6, T0, T0)).toBe(6);
    expect(guardContributionAt(6, T0, T0 + 36 * HOUR)).toBeCloseTo(3);
    expect(guardContributionAt(6, T0, T0 + DEN_DECAY_MS)).toBe(0);
    expect(guardContributionAt(6, T0, T0 + 10 * DEN_DECAY_MS)).toBe(0);
  });

  it("fades linearly (quarter at 54h) and never goes negative", () => {
    expect(guardContributionAt(8, T0, T0 + 54 * HOUR)).toBeCloseTo(2);
    expect(guardContributionAt(8, T0, T0 - HOUR)).toBe(8);
    expect(guardContributionAt(0, T0, T0)).toBe(0);
    expect(guardContributionAt(-3, T0, T0)).toBe(0);
  });
});

describe("denStrengthAt", () => {
  it("sums faded contributions across guards", () => {
    const posts = [
      { guardStat: 6, postedAt: T0 },
      { guardStat: 4, postedAt: T0 - 36 * HOUR },
    ];
    expect(denStrengthAt(posts, T0)).toBeCloseTo(8);
    expect(denStrengthAt([], T0)).toBe(0);
    expect(isGuardExpired(T0, T0 + DEN_DECAY_MS)).toBe(true);
    expect(isGuardExpired(T0, T0 + DEN_DECAY_MS - 1)).toBe(false);
  });
});

describe("denTierAt (ADR-0104)", () => {
  it("maps effective strength to tiers 0-3 at the shared thresholds", () => {
    expect(DEN_TIER_THRESHOLDS).toEqual([4, 9, 15]);
    expect(DEN_SNAPSHOT_LIMIT).toBe(1000);
    expect(denTierAt(0)).toBe(0);
    expect(denTierAt(3.99)).toBe(0);
    expect(denTierAt(4)).toBe(1);
    expect(denTierAt(8.99)).toBe(1);
    expect(denTierAt(9)).toBe(2);
    expect(denTierAt(14.99)).toBe(2);
    expect(denTierAt(15)).toBe(3);
    expect(denTierAt(100)).toBe(3);
    expect(denTierAt(Number.NaN)).toBe(0);
  });

  it("recognises only the four tier values", () => {
    for (const tier of [0, 1, 2, 3]) {
      expect(isDenTier(tier)).toBe(true);
    }
    for (const bad of [-1, 4, 1.5, "1", null, undefined]) {
      expect(isDenTier(bad)).toBe(false);
    }
  });
});

describe("SCOUT_EGG", () => {
  it("has a daily cap of one egg per player", () => {
    expect(SCOUT_EGG.dailyCapPerPlayer).toBe(1);
    expect(SCOUT_EGG.chance).toBeGreaterThan(0);
    expect(SCOUT_EGG.chance).toBeLessThan(1);
  });
});

describe("Blight guard decay (ADR-0110)", () => {
  it("shifts half the elapsed time, so the fade runs at 1.5x", () => {
    expect(BLIGHT_GUARD_DECAY_MULT).toBe(1.5);
    expect(blightGuardShiftMs(HOUR)).toBe(HOUR / 2);
    expect(blightGuardShiftMs(0)).toBe(0);
    expect(blightGuardShiftMs(-5)).toBe(0);
    expect(blightGuardShiftMs(Number.NaN)).toBe(0);
  });

  it("a guard shifted every hour expires after 48h instead of 72h", () => {
    let postedAt = T0;
    let hours = 0;
    while (!isGuardExpired(postedAt, T0 + hours * HOUR)) {
      hours += 1;
      postedAt -= blightGuardShiftMs(HOUR);
    }
    expect(hours).toBe(48);
  });
});
