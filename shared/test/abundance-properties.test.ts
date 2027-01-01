import { describe, expect, it } from "vitest";
import { ABUNDANCE, nextAbundance, stepAbundance } from "../src";

// Backlog B-12 (ADR-0355): the abundance step can never leave 0.1-2.0, and
// once a species is left alone it always climbs back to the base.

/** Small deterministic generator so a failure can be replayed from its seed. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const intBetween = (rand: () => number, lo: number, hi: number) =>
  lo + Math.floor(rand() * (hi - lo + 1));

describe("abundance bounds (property)", () => {
  it("never goes below 0.1 or above 2.0 for any input", () => {
    const rand = lcg(0x5eed_1234);
    for (let i = 0; i < 20_000; i += 1) {
      // Include the edges on purpose.
      const prev =
        i % 7 === 0
          ? i % 2 === 0
            ? ABUNDANCE.min
            : ABUNDANCE.max
          : intBetween(rand, ABUNDANCE.min, ABUNDANCE.max);
      const catches = i % 5 === 0 ? 0 : intBetween(rand, 0, 5000);
      const players = i % 5 === 0 ? 0 : intBetween(rand, 0, 500);
      const next = nextAbundance(prev, catches, players);
      expect(Number.isInteger(next)).toBe(true);
      expect(next).toBeGreaterThanOrEqual(ABUNDANCE.min);
      expect(next).toBeLessThanOrEqual(ABUNDANCE.max);
    }
  });

  it("never falls with more catches and never rises with fewer", () => {
    const rand = lcg(0x0bad_c0de);
    for (let i = 0; i < 5_000; i += 1) {
      const prev = intBetween(rand, ABUNDANCE.min, ABUNDANCE.max);
      const players = intBetween(rand, 0, 500);
      const fewer = intBetween(rand, 0, 50);
      const more = fewer + intBetween(rand, 1, 500);
      expect(nextAbundance(prev, more, players)).toBeLessThanOrEqual(
        nextAbundance(prev, fewer, players),
      );
    }
  });

  it("reaches the base again and drops out of the pulse once catching stops", () => {
    const rand = lcg(0x1234_5678);
    for (let i = 0; i < 500; i += 1) {
      const start = intBetween(rand, ABUNDANCE.min, ABUNDANCE.max);
      let table = stepAbundance(
        { swamp: { bognewt: start === ABUNDANCE.base ? ABUNDANCE.min : start } },
        { catches: {}, players: {} },
      );
      let steps = 0;
      while (table.swamp?.bognewt !== undefined && steps < 400) {
        table = stepAbundance(table, { catches: {}, players: {} });
        steps += 1;
      }
      expect(table.swamp?.bognewt).toBeUndefined();
      expect(steps).toBeLessThan(400);
    }
  });

  it("recovers upward while below the base and downward while above it", () => {
    const rand = lcg(0xfeed_beef);
    for (let i = 0; i < 5_000; i += 1) {
      const prev = intBetween(rand, ABUNDANCE.min, ABUNDANCE.max);
      if (prev === ABUNDANCE.base) {
        continue;
      }
      const next = nextAbundance(prev, 0, intBetween(rand, 0, 500));
      if (prev < ABUNDANCE.base) {
        expect(next).toBeGreaterThan(prev);
        expect(next).toBeLessThanOrEqual(ABUNDANCE.base);
      } else {
        expect(next).toBeLessThan(prev);
        expect(next).toBeGreaterThanOrEqual(ABUNDANCE.base);
      }
    }
  });
});
