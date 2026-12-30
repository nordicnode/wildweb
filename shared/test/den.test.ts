import { describe, expect, it } from "vitest";
import {
  DEN_DECAY_MS,
  denStrengthAt,
  guardContributionAt,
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

describe("SCOUT_EGG", () => {
  it("has a daily cap of one egg per player", () => {
    expect(SCOUT_EGG.dailyCapPerPlayer).toBe(1);
    expect(SCOUT_EGG.chance).toBeGreaterThan(0);
    expect(SCOUT_EGG.chance).toBeLessThan(1);
  });
});
