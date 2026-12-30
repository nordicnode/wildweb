import { describe, expect, it } from "vitest";
import {
  createRng,
  rollStarter,
  rollStarterSpecies,
  rollStarterStats,
  SPECIES,
  SPECIES_IDS,
  starterSeed,
} from "../src/index";

describe("starter roll", () => {
  it("is deterministic for a seed and valid species", () => {
    const seed = starterSeed("test-seed", "user-1");
    const first = rollStarter(seed);
    const second = rollStarter(seed);
    expect(first).toEqual(second);
    expect(SPECIES_IDS).toContain(first.speciesId);
  });

  it("selects the species uniformly from the canonical species order", () => {
    const seed = starterSeed("game-secret", "user-42");
    const expectedIndex = createRng(`${seed}:species`).nextInt(0, SPECIES_IDS.length);
    expect(rollStarterSpecies(seed)).toBe(SPECIES_IDS[expectedIndex]);
  });

  it("rolls each stat from base -1..+1 in canonical order, clamped to >= 1", () => {
    const seed = starterSeed("game-secret", "user-42");
    const speciesId = rollStarterSpecies(seed);
    const base = SPECIES[speciesId].baseStats;
    const rng = createRng(`${seed}:stats`);
    const keys = ["vigor", "bite", "guard", "wits"] as const;
    const expected = {} as Record<(typeof keys)[number], number>;
    for (const key of keys) {
      expected[key] = Math.max(1, base[key] + rng.nextInt(-1, 2));
    }
    expect(rollStarterStats(seed, speciesId)).toEqual(expected);
  });

  it("keeps every rolled stat within one point of its base and at least 1", () => {
    for (let i = 0; i < 100; i++) {
      const seed = starterSeed("seed", `user-${i}`);
      const { speciesId, stats } = rollStarter(seed);
      const base = SPECIES[speciesId].baseStats;
      for (const key of ["vigor", "bite", "guard", "wits"] as const) {
        expect(stats[key]).toBeGreaterThanOrEqual(1);
        expect(Math.abs(stats[key] - base[key])).toBeLessThanOrEqual(1);
      }
    }
  });
});
