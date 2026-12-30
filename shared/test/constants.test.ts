import { describe, expect, it } from "vitest";
import {
  ACTION_COSTS,
  BIOMES,
  CARE,
  DEN_DECAY_MS,
  ENERGY,
  KO_RECOVERY_MS,
  MAX_POSTED_CREATURES,
  SEASON_MS,
  SPECIES,
  SQUAD,
  TRIBES,
} from "../src/index";

describe("constants match the plan", () => {
  it("maps six biomes to their categories", () => {
    const mapping = Object.values(BIOMES)
      .map((biome) => `${biome.categoryLabel}=${biome.name}`)
      .sort();
    expect(mapping).toEqual([
      "Dev/Tech=Caverns",
      "News=Swamp",
      "Reference/Education=Highlands",
      "Shopping=Bazaar",
      "Social=Reef",
      "Video/Entertainment=Jungle",
    ]);
  });

  it("defines three tribes with distinct ids, names and colours", () => {
    const tribes = Object.values(TRIBES);
    expect(tribes).toHaveLength(3);
    expect(new Set(tribes.map((t) => t.id)).size).toBe(3);
    expect(new Set(tribes.map((t) => t.name)).size).toBe(3);
    expect(new Set(tribes.map((t) => t.colour)).size).toBe(3);
    for (const tribe of tribes) {
      expect(tribe.colour).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("uses the agreed action costs", () => {
    expect(ACTION_COSTS).toEqual({ scout: 1, guard: 2, challenge: 3 });
  });

  it("uses the agreed timings and limits", () => {
    expect(ENERGY.regenMs).toBe(20 * 60 * 1000);
    expect(ENERGY.cap).toBe(12);
    expect(KO_RECOVERY_MS).toBe(8 * 60 * 60 * 1000);
    expect(DEN_DECAY_MS).toBe(72 * 60 * 60 * 1000);
    expect(MAX_POSTED_CREATURES).toBe(3);
    expect(SQUAD).toEqual({ min: 5, max: 30 });
    expect(SEASON_MS).toBe(28 * 24 * 60 * 60 * 1000);
    expect(CARE.dailyCap).toBeGreaterThan(0);
    expect(CARE.maxStatGainPerDay).toBeGreaterThan(0);
  });

  it("defines six species, one native to each biome", () => {
    const species = Object.values(SPECIES);
    expect(species).toHaveLength(6);
    const nativeBiomes = species.map((s) => s.nativeBiome).sort();
    expect(nativeBiomes).toEqual(Object.keys(BIOMES).sort());
    for (const biome of Object.values(BIOMES)) {
      const native = species.find((s) => s.nativeBiome === biome.id);
      expect(native).toBeDefined();
      expect(biome.nativeSpecies).toBe(native?.id);
    }
  });

  it("gives every species positive base stats in all four stats", () => {
    for (const species of Object.values(SPECIES)) {
      expect(Object.keys(species.baseStats).sort()).toEqual(["bite", "guard", "vigor", "wits"]);
      for (const value of Object.values(species.baseStats)) {
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThan(0);
      }
    }
  });
});
