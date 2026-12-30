import { describe, expect, it } from "vitest";
import { BIOMES } from "../src/constants";
import {
  buildDex,
  CATCH_CHANCE,
  catchSeed,
  claimableSlot,
  ENCOUNTER,
  encounterSlot,
  RARITY_TIERS,
  type RarityTier,
  rollCatch,
  rollCaughtStats,
  rollSpawn,
  SPAWN_TABLES,
  siteTierForDenKey,
  slotStartMs,
  spawnSeed,
  TIER_WEIGHTS,
} from "../src/encounter";
import { SPECIES, SPECIES_IDS } from "../src/species";
import type { BiomeId, SpeciesId } from "../src/types";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const PLAYER = "11111111-1111-4111-8111-111111111111";
const WILD_KEY = `wilds:caverns:${"a".repeat(64)}`;
const SLOT = encounterSlot(Date.UTC(2027, 0, 1, 12, 30));

function wildKey(biome: BiomeId, i: number): string {
  return `wilds:${biome}:${i.toString(16).padStart(64, "0")}`;
}

describe("encounter slots", () => {
  it("re-rolls on the UTC hour", () => {
    const start = Date.UTC(2027, 0, 1, 12);
    expect(encounterSlot(start)).toBe(encounterSlot(start + ENCOUNTER.slotMs - 1));
    expect(encounterSlot(start + ENCOUNTER.slotMs)).toBe(encounterSlot(start) + 1);
    expect(slotStartMs(encounterSlot(start + 1234))).toBe(start);
  });

  it("lets a catch claim the previous slot only in the first two minutes of the hour", () => {
    const start = Date.UTC(2027, 0, 1, 13);
    const current = encounterSlot(start);
    expect(claimableSlot(start + 1000)).toBe(current);
    expect(claimableSlot(start + 1000, current)).toBe(current);
    expect(claimableSlot(start + 1000, current - 1)).toBe(current - 1);
    expect(claimableSlot(start + ENCOUNTER.graceMs - 1, current - 1)).toBe(current - 1);
    expect(claimableSlot(start + ENCOUNTER.graceMs, current - 1)).toBeNull();
    expect(claimableSlot(start + 1000, current - 2)).toBeNull();
    expect(claimableSlot(start + 1000, current + 1)).toBeNull();
  });

  it("classifies den keys into curated and wilds tiers", () => {
    expect(siteTierForDenKey("github.com")).toBe("curated");
    expect(siteTierForDenKey(WILD_KEY)).toBe("wilds");
    expect(siteTierForDenKey("wilds:caverns:nothex")).toBe("curated");
  });
});

describe("spawn tables", () => {
  it("puts each biome's native species in its common pool", () => {
    for (const biome of BIOME_IDS) {
      expect(SPAWN_TABLES[biome].common).toEqual([BIOMES[biome].nativeSpecies]);
    }
  });

  it("makes every species common once, uncommon twice and rare once", () => {
    const counts = new Map<SpeciesId, Record<RarityTier, number>>();
    for (const biome of BIOME_IDS) {
      for (const tier of RARITY_TIERS) {
        for (const species of SPAWN_TABLES[biome][tier]) {
          expect(SPECIES[species]).toBeDefined();
          const entry = counts.get(species) ?? { common: 0, uncommon: 0, rare: 0 };
          entry[tier] += 1;
          counts.set(species, entry);
        }
      }
    }
    for (const species of SPECIES_IDS) {
      expect(counts.get(species), species).toEqual({ common: 1, uncommon: 2, rare: 1 });
    }
  });

  it("makes rarer spawns harder to catch and the deep wilds rarer", () => {
    expect(CATCH_CHANCE.common).toBeGreaterThan(CATCH_CHANCE.uncommon);
    expect(CATCH_CHANCE.uncommon).toBeGreaterThan(CATCH_CHANCE.rare);
    expect(TIER_WEIGHTS.wilds.rare).toBeGreaterThan(TIER_WEIGHTS.curated.rare);
    expect(TIER_WEIGHTS.wilds.common).toBeLessThan(TIER_WEIGHTS.curated.common);
  });
});

describe("rollSpawn", () => {
  it("is deterministic for the same player, den and slot", () => {
    for (let i = 0; i < 50; i++) {
      const input = {
        playerId: PLAYER,
        denKey: wildKey("reef", i),
        biome: "reef" as const,
        slot: SLOT,
      };
      expect(rollSpawn(input)).toEqual(rollSpawn({ ...input }));
    }
    expect(spawnSeed(PLAYER, "github.com", 7)).toBe(`spawn:v1:${PLAYER}:github.com:7`);
  });

  it("pins the seed format and RNG with known vectors so client and server never drift", () => {
    const roll = (slot: number) =>
      rollSpawn({ playerId: PLAYER, denKey: "github.com", biome: "caverns", slot });
    // ADR-0038 vectors (seed mixer). The pre-fix RNG gave ten "no spawn" in a
    // row here, a symptom of sequential seeds starting in related states.
    const expected = [1, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0];
    expected.forEach((spawns, i) => {
      const slot = 490_000 + i;
      expect(roll(slot), String(slot)).toEqual(
        spawns ? { speciesId: "glowmoth", rarity: "common", slot } : null,
      );
    });
    expect(roll(490_011)).toEqual({
      speciesId: "gilded-magpie",
      rarity: "uncommon",
      slot: 490_011,
    });
  });

  it("differs between players, slots and dens", () => {
    const key = (playerId: string, denKey: string, slot: number) =>
      JSON.stringify(rollSpawn({ playerId, denKey, biome: "jungle", slot }));
    const variants = new Set<string>();
    for (let i = 0; i < 200; i++) {
      variants.add(key(`player-${i}`, "youtube.com", SLOT));
    }
    // Over 200 players both "no spawn" and several species show up.
    expect(variants.size).toBeGreaterThanOrEqual(3);
    const slots = new Set(
      Array.from({ length: 200 }, (_, i) => key(PLAYER, "youtube.com", SLOT + i)),
    );
    expect(slots.size).toBeGreaterThanOrEqual(3);
  });

  it("spawns on roughly the configured share of sites, only species of the biome's table", () => {
    const n = 20_000;
    for (const biome of BIOME_IDS) {
      let spawns = 0;
      const allowed = new Set(RARITY_TIERS.flatMap((tier) => SPAWN_TABLES[biome][tier]));
      for (let i = 0; i < n; i++) {
        const spawn = rollSpawn({ playerId: PLAYER, denKey: wildKey(biome, i), biome, slot: SLOT });
        if (spawn) {
          spawns += 1;
          expect(allowed.has(spawn.speciesId as SpeciesId)).toBe(true);
          expect(SPAWN_TABLES[biome][spawn.rarity]).toContain(spawn.speciesId);
        }
      }
      expect(spawns / n, biome).toBeGreaterThan(ENCOUNTER.spawnChance - 0.02);
      expect(spawns / n, biome).toBeLessThan(ENCOUNTER.spawnChance + 0.02);
    }
  });

  it("matches the tier weights for curated and wild dens", () => {
    const n = 60_000;
    const tally = (denKey: (i: number) => string) => {
      const counts: Record<RarityTier, number> = { common: 0, uncommon: 0, rare: 0 };
      let total = 0;
      for (let i = 0; i < n; i++) {
        const spawn = rollSpawn({
          playerId: `p${i}`,
          denKey: denKey(i),
          biome: "swamp",
          slot: SLOT,
        });
        if (spawn) {
          counts[spawn.rarity] += 1;
          total += 1;
        }
      }
      return { counts, total };
    };
    const curated = tally(() => "bbc.com");
    const wild = tally((i) => wildKey("swamp", i));
    for (const [result, weights] of [
      [curated, TIER_WEIGHTS.curated],
      [wild, TIER_WEIGHTS.wilds],
    ] as const) {
      const sum = weights.common + weights.uncommon + weights.rare;
      for (const tier of RARITY_TIERS) {
        expect(result.counts[tier] / result.total, tier).toBeCloseTo(weights[tier] / sum, 1);
      }
    }
    // The deep wilds give clearly more rare spawns than curated sites.
    expect(wild.counts.rare / wild.total).toBeGreaterThan(
      curated.counts.rare / curated.total + 0.04,
    );
  });

  it("rejects a non-integer slot", () => {
    expect(() =>
      rollSpawn({ playerId: PLAYER, denKey: "bbc.com", biome: "swamp", slot: 1.5 }),
    ).toThrow(RangeError);
  });
});

describe("catch roll", () => {
  it("is deterministic per seed and succeeds at about the tier's chance", () => {
    const seed = catchSeed("secret", PLAYER, "bbc.com", SLOT);
    expect(seed).toBe(`catch:v1:secret:${PLAYER}:bbc.com:${SLOT}`);
    expect(rollCatch(seed, "rare")).toBe(rollCatch(seed, "rare"));
    const n = 20_000;
    for (const tier of RARITY_TIERS) {
      let ok = 0;
      for (let i = 0; i < n; i++) {
        if (rollCatch(catchSeed("secret", PLAYER, "bbc.com", i), tier)) {
          ok += 1;
        }
      }
      expect(ok / n, tier).toBeCloseTo(CATCH_CHANCE[tier], 1);
    }
  });

  it("depends on the server seed, so a client cannot predict it", () => {
    let differ = 0;
    for (let i = 0; i < 200; i++) {
      const a = rollCatch(catchSeed("seed-a", PLAYER, "bbc.com", i), "uncommon");
      const b = rollCatch(catchSeed("seed-b", PLAYER, "bbc.com", i), "uncommon");
      if (a !== b) {
        differ += 1;
      }
    }
    expect(differ).toBeGreaterThan(40);
  });

  it("rolls caught stats within ±1 of the species' base stats", () => {
    for (let i = 0; i < 100; i++) {
      const stats = rollCaughtStats(catchSeed("s", PLAYER, "bbc.com", i), "glowmoth");
      for (const key of ["vigor", "bite", "guard", "wits"] as const) {
        expect(Math.abs(stats[key] - SPECIES.glowmoth.baseStats[key])).toBeLessThanOrEqual(1);
        expect(stats[key]).toBeGreaterThanOrEqual(1);
      }
    }
  });
});

describe("buildDex", () => {
  it("lists every species in canonical order and treats caught as seen", () => {
    const dex = buildDex(["glowmoth", "echo-bat", "not-a-base"], ["bognewt"]);
    // The six founders first, then the other 44 bases (ADR-0038).
    expect(dex).toHaveLength(50);
    expect(dex.slice(0, 6).map((entry) => entry.speciesId)).toEqual(SPECIES_IDS);
    expect(dex.find((e) => e.speciesId === "echo-bat")).toMatchObject({ seen: true });
    expect(dex.some((e) => e.speciesId === "not-a-base")).toBe(false);
    expect(dex.find((e) => e.speciesId === "bognewt")).toEqual({
      speciesId: "bognewt",
      seen: true,
      caught: true,
    });
    expect(dex.find((e) => e.speciesId === "glowmoth")).toMatchObject({
      seen: true,
      caught: false,
    });
    expect(dex.find((e) => e.speciesId === "reef-puffer")).toMatchObject({
      seen: false,
      caught: false,
    });
  });
});
