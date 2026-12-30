import basesJson from "../../data/creature-bases.json";
import type { BodyType } from "./creature-skeleton";
import { baseTypes } from "./creature-types";
import { SPECIES, SPECIES_IDS } from "./species";
import type { CreatureTypes } from "./type-chart";
import type { BiomeId, SpeciesId, StatBlock } from "./types";

// Species identity for every creature (ADR-0038). A creature's species is the
// base creature its body comes from: one of the 50 bases in
// data/creature-bases.json (ADR-0033). The six founder species (ADR-0011) are
// bases too, with the same ids, so a founder creature with no genome and a
// genome creature on a founder body count as the same dex entry.

/** Any base id from data/creature-bases.json. Founder `SpeciesId`s are a subset. */
export type CreatureSpeciesId = string;

type RawBase = {
  id: string;
  name: string;
  biome: BiomeId;
  type: BodyType;
  rare?: boolean;
};

const RAW_BASES = (basesJson as unknown as { bases: RawBase[] }).bases;

export type CreatureSpecies = {
  id: CreatureSpeciesId;
  name: string;
  biome: BiomeId;
  bodyType: BodyType;
  rare: boolean;
  /** One of the six launch species with a hand-made sprite and its own stats. */
  founder: boolean;
  baseStats: StatBlock;
  /** Its types (ADR-0035): a founder's own, otherwise its base's. */
  types: CreatureTypes;
};

/**
 * Placeholder base stats for non-founder species, by body type, each summing to
 * 18 like the founders (ADR-0011) so no catch is strictly better. Creature
 * depth D2 replaces these with per-species stats.
 */
export const BODY_TYPE_STATS: Readonly<Record<BodyType, StatBlock>> = {
  quadruped: { vigor: 5, bite: 5, guard: 4, wits: 4 },
  avian: { vigor: 4, bite: 4, guard: 3, wits: 7 },
  aquatic: { vigor: 5, bite: 3, guard: 6, wits: 4 },
  insectoid: { vigor: 4, bite: 4, guard: 6, wits: 4 },
  serpent: { vigor: 5, bite: 6, guard: 3, wits: 4 },
  biped: { vigor: 6, bite: 4, guard: 6, wits: 2 },
};

function isFounderId(id: string): id is SpeciesId {
  return Object.hasOwn(SPECIES, id);
}

export const CREATURE_SPECIES: ReadonlyMap<CreatureSpeciesId, CreatureSpecies> = new Map(
  RAW_BASES.map((base) => {
    const founder = isFounderId(base.id);
    const species: CreatureSpecies = {
      id: base.id,
      name: base.name,
      biome: base.biome,
      bodyType: base.type,
      rare: base.rare === true,
      founder,
      baseStats: founder ? SPECIES[base.id as SpeciesId].baseStats : BODY_TYPE_STATS[base.type],
      types: founder ? SPECIES[base.id as SpeciesId].types : (baseTypes(base.id) as CreatureTypes),
    };
    return [base.id, species];
  }),
);

/**
 * Canonical dex order: the six founders first (in their ADR-0011 order, so the
 * old dex reads the same), then every other base in data order.
 */
export const DEX_SPECIES_IDS: readonly CreatureSpeciesId[] = [
  ...SPECIES_IDS,
  ...RAW_BASES.map((base) => base.id).filter((id) => !isFounderId(id)),
];

export function isCreatureSpeciesId(id: unknown): id is CreatureSpeciesId {
  return typeof id === "string" && CREATURE_SPECIES.has(id);
}

export function isFounderSpecies(id: CreatureSpeciesId): id is SpeciesId {
  return isFounderId(id);
}

export function getCreatureSpecies(id: CreatureSpeciesId): CreatureSpecies {
  const species = CREATURE_SPECIES.get(id);
  if (!species) {
    throw new RangeError(`Unknown creature species: ${id}`);
  }
  return species;
}

/** Display name; unknown ids (from a newer server) fall back to the raw id. */
export function speciesName(id: CreatureSpeciesId): string {
  return CREATURE_SPECIES.get(id)?.name ?? id;
}

/** Home biome of a species, or null for an unknown id. */
export function speciesBiome(id: CreatureSpeciesId): BiomeId | null {
  return CREATURE_SPECIES.get(id)?.biome ?? null;
}
