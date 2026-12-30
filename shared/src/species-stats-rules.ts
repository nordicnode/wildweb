import basesJson from "../../data/creature-bases.json";
import type { BodyType } from "./creature-skeleton";
import { hashSeedString } from "./rng";
import type { TypeId } from "./type-chart";
import type { BiomeId } from "./types";

// Rules for the seven-stat base spreads of every species (creature depth D2, ADR-0040).
// `data/species-stats.json` holds one entry per base creature in
// data/creature-bases.json (the six founders are bases with the same ids).
// Founders use the hand-set spreads of the design (creature-depth 4.2); every
// other base is derived by `deriveBaseStats` from its body type, biome, types
// and rarity, and a test keeps the JSON equal to that derivation so the rules
// and the data never drift. Totals stay inside fixed bands (no catch is
// strictly better, design 11.3 brake 1).

export const STAT7_KEYS = ["vigor", "stamina", "bite", "guard", "spark", "ward", "wits"] as const;
export type Stat7Key = (typeof STAT7_KEYS)[number];
export type Stats7 = Record<Stat7Key, number>;

export const STAT7_NAMES: Readonly<Record<Stat7Key, string>> = {
  vigor: "Vigor",
  stamina: "Stamina",
  bite: "Bite",
  guard: "Guard",
  spark: "Spark",
  ward: "Ward",
  wits: "Wits",
};

/** Base stat rules. Changing any number re-derives the JSON (a balance change). */
export const BASE_STAT_RULES = {
  /** Per body type, each summing to 435 (the middle of the stage-1 band). */
  body: {
    quadruped: { vigor: 75, stamina: 60, bite: 70, guard: 65, spark: 50, ward: 55, wits: 60 },
    avian: { vigor: 60, stamina: 60, bite: 60, guard: 45, spark: 60, ward: 55, wits: 95 },
    aquatic: { vigor: 75, stamina: 60, bite: 50, guard: 75, spark: 60, ward: 75, wits: 40 },
    insectoid: { vigor: 55, stamina: 65, bite: 60, guard: 75, spark: 70, ward: 60, wits: 50 },
    serpent: { vigor: 70, stamina: 55, bite: 80, guard: 50, spark: 65, ward: 50, wits: 65 },
    biped: { vigor: 85, stamina: 55, bite: 70, guard: 85, spark: 45, ward: 70, wits: 25 },
  } satisfies Record<BodyType, Stats7>,
  /** Each type raises one stat and lowers another (zero-sum). */
  type: {
    mire: ["vigor", "wits"],
    storm: ["spark", "guard"],
    gilt: ["ward", "stamina"],
    ember: ["spark", "ward"],
    crystal: ["guard", "wits"],
    circuit: ["wits", "stamina"],
    tide: ["ward", "bite"],
    mind: ["spark", "bite"],
    verdant: ["stamina", "spark"],
    feral: ["bite", "ward"],
    gale: ["wits", "vigor"],
    frost: ["guard", "spark"],
  } satisfies Record<Exclude<TypeId, "plain" | "blight">, [Stat7Key, Stat7Key]>,
  /** Primary type shifts ±10, a secondary type ±5. */
  primaryShift: 10,
  secondaryShift: 5,
  /** Each biome nudges ±5 (zero-sum). */
  biome: {
    swamp: ["stamina", "bite"],
    bazaar: ["wits", "vigor"],
    caverns: ["ward", "stamina"],
    reef: ["vigor", "wits"],
    jungle: ["bite", "guard"],
    highlands: ["guard", "wits"],
  } satisfies Record<BiomeId, [Stat7Key, Stat7Key]>,
  biomeShift: 5,
  /** A per-species ±5 nudge picked from a hash of its id, so look-alikes differ. */
  speciesShift: 5,
  /** Rare bases get this much on every stat (7 x 2 = +14 total). */
  rareBonus: 2,
  /** Every base stat stays inside these bounds. */
  min: 20,
  max: 120,
  /** Total bands (inclusive): common stage-1 bases and the two rare bases. */
  band: { common: [420, 445], rare: [440, 460] },
} as const;

type RawBase = {
  id: string;
  name: string;
  biome: BiomeId;
  type: BodyType;
  types: TypeId[];
  rare?: boolean;
};

const RAW_BASES = (basesJson as unknown as { bases: RawBase[] }).bases;

export interface BaseStatInput {
  id: string;
  biome: BiomeId;
  bodyType: BodyType;
  types: readonly TypeId[];
  rare: boolean;
}

function shift(stats: Stats7, pair: readonly [Stat7Key, Stat7Key], amount: number): void {
  stats[pair[0]] += amount;
  stats[pair[1]] -= amount;
}

/** The rule-derived seven-stat spread for a base (see BASE_STAT_RULES). */
export function deriveBaseStats(base: BaseStatInput): Stats7 {
  const R = BASE_STAT_RULES;
  const stats: Stats7 = { ...R.body[base.bodyType] };
  base.types.forEach((type, i) => {
    const pair = (R.type as Record<string, readonly [Stat7Key, Stat7Key]>)[type];
    if (pair) {
      shift(stats, pair, i === 0 ? R.primaryShift : R.secondaryShift);
    }
  });
  shift(stats, R.biome[base.biome], R.biomeShift);
  const h = hashSeedString(`species-stats:v1:${base.id}`);
  const up = STAT7_KEYS[h % 7] as Stat7Key;
  const down = STAT7_KEYS[((h % 7) + 1 + ((h >>> 8) % 6)) % 7] as Stat7Key;
  shift(stats, [up, down], R.speciesShift);
  if (base.rare) {
    for (const key of STAT7_KEYS) {
      stats[key] += R.rareBonus;
    }
  }
  for (const key of STAT7_KEYS) {
    stats[key] = Math.min(R.max, Math.max(R.min, stats[key]));
  }
  return stats;
}

export function statTotal(stats: Stats7): number {
  return STAT7_KEYS.reduce((sum, key) => sum + stats[key], 0);
}

/** Inputs to `deriveBaseStats` for every base, in data order (for the build script and tests). */
export function baseStatInputs(): BaseStatInput[] {
  return RAW_BASES.map((b) => ({
    id: b.id,
    biome: b.biome,
    bodyType: b.type,
    types: b.types,
    rare: b.rare === true,
  }));
}
