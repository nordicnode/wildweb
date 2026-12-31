import { describe, expect, it } from "vitest";
import { taperKeepsSpawn, utcDay, WILD_DAILY, wildOddsFactor } from "../src/index";

describe("soft daily cap (ADR-0043)", () => {
  it("gives full odds up to the cap, then tapers but never reaches zero", () => {
    expect(wildOddsFactor(1)).toBe(1);
    expect(wildOddsFactor(WILD_DAILY.fullOddsSites)).toBe(1);
    expect(wildOddsFactor(61)).toBeLessThan(1);
    expect(wildOddsFactor(120)).toBeCloseTo(0.5);
    expect(wildOddsFactor(10_000)).toBe(WILD_DAILY.minFactor);
    expect(WILD_DAILY.minFactor).toBeGreaterThan(0);
    let previous = 1;
    for (let n = 1; n < 1000; n++) {
      const factor = wildOddsFactor(n);
      expect(factor).toBeLessThanOrEqual(previous);
      expect(factor).toBeGreaterThan(0);
      previous = factor;
    }
  });

  it("keeps every spawn at full odds and roughly `factor` of them past the cap", () => {
    let kept = 0;
    for (let i = 0; i < 4000; i++) {
      expect(taperKeepsSpawn("player", `site-${i}`, 7, 1)).toBe(true);
      if (taperKeepsSpawn("player", `site-${i}`, 7, 0.25)) kept++;
    }
    expect(kept / 4000).toBeGreaterThan(0.21);
    expect(kept / 4000).toBeLessThan(0.29);
    // Stable within the hour.
    expect(taperKeepsSpawn("p", "s", 1, 0.5)).toBe(taperKeepsSpawn("p", "s", 1, 0.5));
  });

  it("names the UTC day", () => {
    expect(utcDay(Date.UTC(2026, 11, 30, 23, 59))).toBe("2026-12-30");
    expect(utcDay(Date.UTC(2026, 11, 31, 0, 0))).toBe("2026-12-31");
  });
});
