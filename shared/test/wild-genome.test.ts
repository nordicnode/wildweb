import { describe, expect, it } from "vitest";
import { isCreatureGenome, validateGenome } from "../src/creature-genome";
import { getBase } from "../src/creature-parts";
import {
  BODY_TYPE_STATS,
  CREATURE_SPECIES,
  DEX_SPECIES_IDS,
  getCreatureSpecies,
  isCreatureSpeciesId,
  speciesBiome,
  speciesName,
} from "../src/creature-species";
import { baseTypes } from "../src/creature-types";
import {
  type RarityTier,
  rollCaughtStats,
  WILD_GENOME,
  wildGenome,
  wildGenomeSeed,
  withWildGenome,
} from "../src/encounter";
import { SPECIES, SPECIES_IDS } from "../src/species";
import type { BiomeId } from "../src/types";
import type { WorldPulse } from "../src/world/pulse";
import { rollWorldSpawn } from "../src/world/spawn";

const BIOMES: BiomeId[] = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"];
const PULSE_SEED = "0123456789abcdef0123456789abcdef";
const HOUR = 491_000;

function pulse(hour: number, seed = PULSE_SEED): WorldPulse {
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: Math.floor(hour / 3), seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  } as WorldPulse;
}

describe("creature species (ADR-0038)", () => {
  it("covers all 50 bases with names and biomes from data/creature-bases.json", () => {
    expect(CREATURE_SPECIES.size).toBe(50);
    expect(DEX_SPECIES_IDS).toHaveLength(50);
    expect(new Set(DEX_SPECIES_IDS).size).toBe(50);
    expect(DEX_SPECIES_IDS.slice(0, 6)).toEqual(SPECIES_IDS);
    expect(speciesName("echo-bat")).toBe("Echo Bat");
    expect(speciesBiome("echo-bat")).toBe("caverns");
    expect(speciesName("mystery")).toBe("mystery");
    expect(speciesBiome("mystery")).toBeNull();
    expect(isCreatureSpeciesId("aurora-stag")).toBe(true);
    expect(isCreatureSpeciesId("nope")).toBe(false);
    for (const id of DEX_SPECIES_IDS) {
      expect(getCreatureSpecies(id).biome).toBe(getBase(id).biome);
      expect(getCreatureSpecies(id).types.length).toBeGreaterThan(0);
    }
    expect(getCreatureSpecies("echo-bat").types).toEqual(baseTypes("echo-bat"));
    expect(getCreatureSpecies("glowmoth").types).toEqual(SPECIES.glowmoth.types);
  });

  it("keeps the six founders' own stats and gives others 18-point body-type stats", () => {
    for (const id of SPECIES_IDS) {
      const species = getCreatureSpecies(id);
      expect(species.founder).toBe(true);
      expect(species.baseStats).toEqual(SPECIES[id].baseStats);
      expect(species.biome).toBe(SPECIES[id].nativeBiome);
    }
    for (const stats of Object.values(BODY_TYPE_STATS)) {
      expect(stats.vigor + stats.bite + stats.guard + stats.wits).toBe(18);
    }
    expect(getCreatureSpecies("crag-eagle").baseStats).toEqual(BODY_TYPE_STATS.avian);
    const stats = rollCaughtStats("seed", "crag-eagle");
    for (const key of ["vigor", "bite", "guard", "wits"] as const) {
      expect(Math.abs(stats[key] - BODY_TYPE_STATS.avian[key])).toBeLessThanOrEqual(1);
    }
  });
});

describe("wild genomes (ADR-0038)", () => {
  const input = {
    pulseSeed: PULSE_SEED,
    denKey: "github.com",
    slot: HOUR,
    biome: "caverns" as BiomeId,
    rarity: "common" as RarityTier,
  };

  it("is a pure function of pulse seed, den key and slot (plus biome and band)", () => {
    expect(wildGenome(input)).toEqual(wildGenome({ ...input }));
    expect(wildGenomeSeed(PULSE_SEED, "github.com", HOUR)).toBe(
      `wild:v1:${PULSE_SEED}:github.com:${HOUR}`,
    );
    const variants = new Set<string>();
    for (let i = 0; i < 50; i++) {
      variants.add(JSON.stringify(wildGenome({ ...input, slot: HOUR + i })));
      variants.add(JSON.stringify(wildGenome({ ...input, denKey: `site${i}.example.org` })));
      variants.add(JSON.stringify(wildGenome({ ...input, pulseSeed: `${i}`.padStart(32, "0") })));
    }
    expect(variants.size).toBeGreaterThan(140);
  });

  it("pins a known genome so the extension and the Worker cannot drift", () => {
    expect(wildGenome(input)).toEqual(PINNED);
  });

  it("grows valid genomes on a body from the requested biome", () => {
    for (const biome of BIOMES) {
      for (let i = 0; i < 60; i++) {
        const genome = wildGenome({ ...input, biome, slot: HOUR + i, rarity: "rare" });
        expect(validateGenome(genome, { strict: true }), JSON.stringify(genome)).toEqual([]);
        expect(isCreatureGenome(genome)).toBe(true);
        expect(getBase(genome.body).biome).toBe(biome);
      }
    }
  });

  it("makes rarer bands mutate and shine more often, and favour the rare bases", () => {
    const stats = (rarity: RarityTier) => {
      let mutated = 0;
      let shiny = 0;
      let rareBody = 0;
      const n = 6_000;
      for (let i = 0; i < n; i++) {
        const g = wildGenome({ ...input, rarity, denKey: `r${i}.example.com` });
        if (g.mutations.length > 0) mutated += 1;
        if (g.shiny) shiny += 1;
        if (g.body === "aurora-stag") rareBody += 1;
      }
      return { mutated: mutated / n, shiny: shiny / n, rareBody: rareBody / n };
    };
    const common = stats("common");
    const rare = stats("rare");
    expect(common.mutated).toBeGreaterThan(WILD_GENOME.mutationRate.common * 0.5);
    expect(common.mutated).toBeLessThan(WILD_GENOME.mutationRate.common * 1.6);
    expect(rare.mutated).toBeGreaterThan(WILD_GENOME.mutationRate.rare * 0.75);
    expect(rare.mutated).toBeLessThan(WILD_GENOME.mutationRate.rare * 1.25);
    expect(rare.shiny).toBeGreaterThan(common.shiny);
    // Caverns has 8 bases; aurora-stag weighs 0.15 vs 1 in common, 1 vs 1 in rare.
    expect(common.rareBody).toBeLessThan(0.04);
    expect(rare.rareBody).toBeGreaterThan(0.08);
  });

  it("applies species multipliers to the body pick", () => {
    let bats = 0;
    let batsBoosted = 0;
    for (let i = 0; i < 4_000; i++) {
      const denKey = `b${i}.example.com`;
      if (wildGenome({ ...input, denKey }).body === "echo-bat") bats += 1;
      if (wildGenome({ ...input, denKey, species: { "echo-bat": 4 } }).body === "echo-bat") {
        batsBoosted += 1;
      }
    }
    expect(batsBoosted).toBeGreaterThan(bats * 2);
  });

  it("does not depend on the player: two players with the same band meet the same animal", () => {
    const spawn = { speciesId: "glowmoth", rarity: "common" as RarityTier, slot: HOUR };
    const a = withWildGenome(spawn, { pulseSeed: PULSE_SEED, denKey: "github.com" });
    const b = withWildGenome({ ...spawn }, { pulseSeed: PULSE_SEED, denKey: "github.com" });
    expect(a).toEqual(b);
    expect(a.speciesId).toBe(a.genome.body);
    expect(getBase(a.speciesId).biome).toBe("caverns");
    expect(() =>
      withWildGenome({ ...spawn, speciesId: "echo-bat" }, { pulseSeed: "x", denKey: "y" }),
    ).toThrow(RangeError);
  });

  it("gives every live world spawn a genome whose body is its species", () => {
    let spawns = 0;
    for (let i = 0; i < 300; i++) {
      const s = rollWorldSpawn({
        playerId: `player-${i}`,
        denKey: "youtube.com",
        biome: "jungle",
        pulse: pulse(HOUR),
      });
      if (!s) continue;
      spawns += 1;
      expect(s.speciesId).toBe(s.genome.body);
      expect(validateGenome(s.genome)).toEqual([]);
      // The genome is the pulse/den/slot genome for the spawn's band, whoever the player is.
      expect(s.genome.mutations.length).toBeLessThanOrEqual(1);
    }
    expect(spawns).toBeGreaterThan(30);
  });
});

// Pinned output of the shared generator: the extension and the Worker both run
// this code, so a change here means every client must update with the server.
// Updated for ADR-0048 (length/span/curl genes, new swatches).
const PINNED = {
  v: 1,
  body: "crystal-mole",
  head: "crystal-mole",
  crest: null,
  wings: "crystal-mole",
  tail: "crystal-mole",
  frontLimbs: "crystal-mole",
  backLimbs: "crystal-mole",
  eyes: "big",
  palette: ["caverns-onyx", "caverns-amethyst", "accent-tangerine"],
  hue: 0,
  pattern: "runes",
  size: 0,
  shiny: false,
  mutations: [],
  morph: {
    posture: "tall",
    shape: { neck: 0, tail: 1, legs: -1, girth: 0, crest: -2, length: 0, span: 0, curl: 0 },
    extra: null,
    extraSize: 0,
  },
  carriers: ["ember"],
};
