import { describe, expect, it } from "vitest";
import { ACTION_COSTS, createRng, ENERGY, energyAt, spendEnergy } from "../src/index";

const MINUTE = 60 * 1000;
const REGEN = ENERGY.regenMs;

describe("energyAt", () => {
  it("regenerates 1 energy per 20 minutes at the boundary", () => {
    const start = 1_000_000;
    expect(energyAt(0, start, start + 19 * MINUTE + 59 * 1000)).toBe(0);
    expect(energyAt(0, start, start + REGEN)).toBe(1);
    expect(energyAt(0, start, start + REGEN - 1)).toBe(0);
  });

  it("caps at 12 energy", () => {
    const start = 0;
    expect(energyAt(0, start, start + 12 * REGEN)).toBe(ENERGY.cap);
    expect(energyAt(0, start, start + 1000 * REGEN)).toBe(12);
    expect(energyAt(ENERGY.cap, start, start + 5 * REGEN)).toBe(12);
  });

  it("gains nothing when time moves backwards or stands still", () => {
    const start = 5_000_000;
    expect(energyAt(3, start, start)).toBe(3);
    expect(energyAt(3, start, start - 10 * REGEN)).toBe(3);
  });
});

describe("spendEnergy", () => {
  const start = 10_000_000;

  it("subtracts the cost when affordable", () => {
    const result = spendEnergy(10, start, start, 2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.energy).toBe(8);
      expect(result.spent).toBe(2);
    }
  });

  it("charges exactly the plan costs", () => {
    expect(ACTION_COSTS).toEqual({ scout: 1, guard: 2, challenge: 3 });
    for (const cost of Object.values(ACTION_COSTS)) {
      const result = spendEnergy(12, start, start, cost);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.energy).toBe(12 - cost);
      }
    }
  });

  it("fails without spending when energy is insufficient", () => {
    const result = spendEnergy(1, start, start, 3);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("insufficient_energy");
      expect(result.energy).toBe(1);
    }
  });

  it("credits regeneration up to the cap before spending", () => {
    const result = spendEnergy(0, start, start + REGEN, 1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.energy).toBe(0);
    }
  });

  it("does not bank regeneration while sitting at the cap", () => {
    const atCap = spendEnergy(12, start, start + 10 * REGEN, 1);
    expect(atCap.ok).toBe(true);
    if (atCap.ok) {
      expect(atCap.energy).toBe(11);
      expect(atCap.updatedAt).toBe(start + 10 * REGEN);
      expect(energyAt(atCap.energy, atCap.updatedAt, start + 10 * REGEN + REGEN - 1)).toBe(11);
      expect(energyAt(atCap.energy, atCap.updatedAt, start + 10 * REGEN + REGEN)).toBe(12);
    }
  });

  it("preserves partial regen progress across a spend", () => {
    const now = start + REGEN + 19 * MINUTE;
    const result = spendEnergy(5, start, now, 2);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.energy).toBe(4);
      expect(energyAt(result.energy, result.updatedAt, result.updatedAt + REGEN - 1)).toBe(4);
      expect(energyAt(result.energy, result.updatedAt, result.updatedAt + REGEN)).toBe(5);
    }
  });

  it("rejects negative or non-finite costs", () => {
    expect(() => spendEnergy(5, start, start, -1)).toThrow(RangeError);
    expect(() => spendEnergy(5, start, start, Number.NaN)).toThrow(RangeError);
    expect(() => spendEnergy(5, start, start, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("never goes negative across a long random sequence of actions", () => {
    const rng = createRng("energy-fuzz");
    let energy: number = ENERGY.cap;
    let updatedAt = start;
    let now = start;
    for (let i = 0; i < 500; i++) {
      now += rng.nextInt(0, 30 * MINUTE);
      const cost = rng.nextInt(0, 4);
      const result = spendEnergy(energy, updatedAt, now, cost);
      energy = result.energy;
      updatedAt = result.updatedAt;
      expect(energy).toBeGreaterThanOrEqual(0);
      expect(energy).toBeLessThanOrEqual(ENERGY.cap);
      if (!result.ok) {
        expect(energy).toBeLessThan(cost);
      }
    }
  });
});
