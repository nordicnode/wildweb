import { describe, expect, it } from "vitest";
import { createLegacyRng, createRng, hashSeedString, seedState } from "../src/index";

function sequence(seed: number | string, length: number): number[] {
  const rng = createRng(seed);
  return Array.from({ length }, () => rng.nextFloat());
}

describe("createRng", () => {
  it("gives the same sequence for the same numeric seed", () => {
    expect(sequence(42, 10)).toEqual(sequence(42, 10));
  });

  it("gives the same sequence for the same string seed", () => {
    expect(sequence("wildweb-battle-1", 10)).toEqual(sequence("wildweb-battle-1", 10));
  });

  it("gives different sequences for different seeds", () => {
    expect(sequence(1, 10)).not.toEqual(sequence(2, 10));
    expect(sequence("seed-a", 10)).not.toEqual(sequence("seed-b", 10));
    expect(sequence(1, 10)).not.toEqual(sequence("1", 10));
    expect(new Set(sequence(7, 10)).size).toBeGreaterThan(1);
  });

  it("returns floats in [0, 1)", () => {
    const rng = createRng(12345);
    for (let i = 0; i < 1000; i++) {
      const value = rng.nextFloat();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it("returns integers in [min, max)", () => {
    const rng = createRng(99);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const value = rng.nextInt(3, 7);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(3);
      expect(value).toBeLessThan(7);
      seen.add(value);
    }
    expect(seen).toEqual(new Set([3, 4, 5, 6]));
  });

  it("rejects invalid bounds and non-finite seeds", () => {
    const rng = createRng(1);
    expect(() => rng.nextInt(5, 5)).toThrow(RangeError);
    expect(() => rng.nextInt(5, 2)).toThrow(RangeError);
    expect(() => rng.nextInt(0.5, 2)).toThrow(RangeError);
    expect(() => createRng(Number.NaN)).toThrow(RangeError);
    expect(() => createRng(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

// --- statistics (ADR-0038) -----------------------------------------------------

function popcount(x: number): number {
  let v = x >>> 0;
  let c = 0;
  while (v) {
    c += v & 1;
    v >>>= 1;
  }
  return c;
}

function firstUint32(seed: number | string): number {
  return Math.floor(createRng(seed).nextFloat() * 2 ** 32) >>> 0;
}

/** Chi-square statistic of `values` in [0,1) over `bins` equal bins. */
function chiSquare(values: number[], bins: number): number {
  const counts = new Array<number>(bins).fill(0);
  for (const v of values) counts[Math.floor(v * bins)] = (counts[Math.floor(v * bins)] ?? 0) + 1;
  const expected = values.length / bins;
  return counts.reduce((sum, c) => sum + (c - expected) ** 2 / expected, 0);
}

function pearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] as number) - mx;
    const dy = (ys[i] as number) - my;
    sxy += dx * dy;
    sx += dx * dx;
    sy += dy * dy;
  }
  return sxy / Math.sqrt(sx * sy);
}

describe("createRng seed mixing (ADR-0038)", () => {
  // 64 bins -> 63 degrees of freedom; 110 is beyond the 99.99th percentile.
  const CHI_LIMIT = 110;

  it("spreads first values uniformly for sequential string seeds (last character differs)", () => {
    for (const prefix of ["spawn:v3:pulse:player:github.com:", "egg:", "den:v2:wildweb:caverns:"]) {
      const firsts = Array.from({ length: 20_000 }, (_, i) =>
        createRng(`${prefix}${i}`).nextFloat(),
      );
      expect(chiSquare(firsts, 64), prefix).toBeLessThan(CHI_LIMIT);
      // Neighbouring seeds are unrelated: correlation of seed i with seed i+1.
      expect(Math.abs(pearson(firsts.slice(0, -1), firsts.slice(1))), prefix).toBeLessThan(0.03);
    }
  });

  it("spreads first values uniformly for sequential numeric seeds", () => {
    const firsts = Array.from({ length: 20_000 }, (_, i) => createRng(i).nextFloat());
    expect(chiSquare(firsts, 64)).toBeLessThan(CHI_LIMIT);
    expect(Math.abs(pearson(firsts.slice(0, -1), firsts.slice(1)))).toBeLessThan(0.03);
  });

  it("does not leave long same-outcome runs across sequential slot seeds", () => {
    // A 30% event over consecutive hourly slots: the longest run of misses in
    // 5,000 slots should be near log(5000)/log(1/0.7) ~ 24, never far beyond.
    let run = 0;
    let longest = 0;
    for (let slot = 490_000; slot < 495_000; slot++) {
      const hit = createRng(`spawn:v3:p:player:github.com:${slot}`).nextFloat() < 0.3;
      run = hit ? 0 : run + 1;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeLessThan(45);
  });

  it("avalanches: flipping one input bit flips each state bit about half the time", () => {
    const flips = new Array<number>(32).fill(0);
    let trials = 0;
    let total = 0;
    for (let i = 0; i < 4_000; i++) {
      const base = `seed-${i}-x`;
      const ref = seedState(base);
      const last = base.charCodeAt(base.length - 1);
      for (let bit = 0; bit < 7; bit++) {
        const flipped = `${base.slice(0, -1)}${String.fromCharCode(last ^ (1 << bit))}`;
        const diff = (seedState(flipped) ^ ref) >>> 0;
        total += popcount(diff);
        trials += 1;
        for (let b = 0; b < 32; b++) if (diff & (1 << b)) flips[b] = (flips[b] ?? 0) + 1;
      }
    }
    expect(total / trials).toBeGreaterThan(15.5);
    expect(total / trials).toBeLessThan(16.5);
    for (const count of flips) {
      // Each output bit flips with probability 1/2 (±3% over 28,000 trials).
      expect(count / trials).toBeGreaterThan(0.47);
      expect(count / trials).toBeLessThan(0.53);
    }
  });

  it("avalanches into the first output for numeric seeds too", () => {
    let total = 0;
    const n = 5_000;
    for (let i = 0; i < n; i++) {
      total += popcount(firstUint32(i) ^ firstUint32(i ^ 1));
    }
    expect(total / n).toBeGreaterThan(15.5);
    expect(total / n).toBeLessThan(16.5);
  });

  it("hashes every character, position and length", () => {
    expect(hashSeedString("ab")).not.toBe(hashSeedString("ba"));
    expect(hashSeedString("")).not.toBe(hashSeedString("\u0000"));
    expect(hashSeedString("a")).not.toBe(hashSeedString("a\u0000"));
    const seen = new Set(Array.from({ length: 50_000 }, (_, i) => hashSeedString(`k${i}`)));
    // 50k values in 2^32: a birthday collision or two is possible, more is not.
    expect(seen.size).toBeGreaterThan(49_995);
  });

  it("keeps the legacy RNG bit-for-bit for battle v1 replays", () => {
    // Pinned from the pre-ADR-0038 createRng (FNV-1a + mulberry32).
    expect(sequenceOf(createLegacyRng("wildweb-battle-1"), 3)).toEqual(LEGACY_VECTOR);
    expect(createLegacyRng(42).nextFloat()).toBe(LEGACY_42);
    expect(sequenceOf(createRng("wildweb-battle-1"), 3)).not.toEqual(LEGACY_VECTOR);
  });
});

function sequenceOf(rng: ReturnType<typeof createRng>, n: number): number[] {
  return Array.from({ length: n }, () => rng.nextFloat());
}

const LEGACY_VECTOR = [0.7210059841163456, 0.37828229647129774, 0.9510263248812407];
const LEGACY_42 = 0.6011037519201636;
