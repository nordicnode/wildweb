import { describe, expect, it } from "vitest";
import { createRng } from "../src/index";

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
