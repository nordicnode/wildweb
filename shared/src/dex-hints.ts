import { BIOMES } from "./constants";
import { type CreatureSpeciesId, isCreatureSpeciesId } from "./creature-species";
import { RARITY_TIERS, type RarityTier, SPAWN_TABLES } from "./encounter";
import type { BiomeId } from "./types";
import { type AbundanceLevel, abundanceLevel, abundanceOf } from "./world/abundance";
import { type PhaseId, phaseAtHour } from "./world/clock";
import type { WorldPulse } from "./world/pulse";
import { PHASES, spawnModifiersFor, weatherAt } from "./world/weather";

// Dex hints (cohesion audit #8, ADR-0166): where a species lives, what the
// weather and phase are doing to it right now (from the World Pulse), and the
// biome-completion titles a player earns for catching everything that lives in
// one biome. Pure functions over the spawn tables and the pulse, so the Worker
// and the extension show the same words.

const BIOME_ORDER = Object.keys(BIOMES) as BiomeId[];

const RARITY_WORD: Readonly<Record<RarityTier, string>> = {
  common: "Common",
  uncommon: "Uncommon",
  rare: "Rare",
};

export interface SpeciesSpawnBiome {
  biome: BiomeId;
  rarity: RarityTier;
}

/** The biomes a species spawns in, common first then by biome order. */
export function speciesSpawnBiomes(speciesId: CreatureSpeciesId): SpeciesSpawnBiome[] {
  if (!isCreatureSpeciesId(speciesId)) {
    return [];
  }
  const out: SpeciesSpawnBiome[] = [];
  for (const biome of BIOME_ORDER) {
    for (const rarity of RARITY_TIERS) {
      if ((SPAWN_TABLES[biome][rarity] as readonly string[]).includes(speciesId)) {
        out.push({ biome, rarity });
      }
    }
  }
  return out.sort(
    (a, b) =>
      RARITY_TIERS.indexOf(a.rarity) - RARITY_TIERS.indexOf(b.rarity) ||
      BIOME_ORDER.indexOf(a.biome) - BIOME_ORDER.indexOf(b.biome),
  );
}

export interface SpeciesWhereNow {
  biome: BiomeId;
  rarity: RarityTier;
  phase: PhaseId;
  phaseName: string;
  weather: string;
  /** Phase + weather multiplier on this species in this biome now (1 = neutral). */
  boost: number;
  abundance: AbundanceLevel;
}

/** What each biome a species lives in is like right now: phase, weather, boost, abundance. */
export function speciesWhereNow(
  speciesId: CreatureSpeciesId,
  pulse: Pick<WorldPulse, "hour" | "state">,
): SpeciesWhereNow[] {
  return speciesSpawnBiomes(speciesId).map(({ biome, rarity }) => {
    const phase = phaseAtHour(biome, pulse.hour);
    const weather = weatherAt(pulse as WorldPulse, biome);
    const mods = spawnModifiersFor(phase, weather);
    const boost = (mods.species?.[speciesId] ?? 1) * (mods.tiers?.[rarity] ?? 1);
    return {
      biome,
      rarity,
      phase,
      phaseName: PHASES[phase].name,
      weather: weather.name,
      boost,
      abundance: abundanceLevel(abundanceOf(pulse, biome, speciesId)),
    };
  });
}

function joinNames(parts: readonly string[]): string {
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0] as string;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function formatBoost(boost: number): string {
  const rounded = Math.round(boost * 100) / 100;
  return `×${rounded}`;
}

/**
 * Plain-words "where to find" line for a dex entry: the spawn table, then
 * today's phase, weather, boost and abundance from the pulse when there is one.
 */
export function whereToFindText(
  speciesId: CreatureSpeciesId,
  pulse?: Pick<WorldPulse, "hour" | "state"> | null,
): string {
  const spawns = speciesSpawnBiomes(speciesId);
  if (spawns.length === 0) {
    return "";
  }
  const groups = RARITY_TIERS.map((rarity) => {
    const biomes = spawns.filter((s) => s.rarity === rarity).map((s) => BIOMES[s.biome].name);
    return biomes.length === 0 ? null : `${RARITY_WORD[rarity]} in ${joinNames(biomes)}`;
  }).filter((line): line is string => line !== null);
  const base = groups.join(" · ");
  if (!pulse) {
    return base;
  }
  const now = speciesWhereNow(speciesId, pulse).map((entry) => {
    const name = BIOMES[entry.biome].name;
    const bits = [`${entry.weather}, ${entry.phaseName.toLowerCase()}`];
    if (entry.abundance !== "normal") {
      bits.push(entry.abundance === "scarce" ? "Scarce" : "Abundant");
    }
    if (entry.boost !== 1) {
      bits.push(formatBoost(entry.boost));
    }
    return `${name}: ${bits.join(" ")}`;
  });
  return now.length === 0 ? base : `${base}. Now — ${now.join("; ")}.`;
}

const RARITY_SCORE: Readonly<Record<RarityTier, number>> = {
  common: 3,
  uncommon: 2,
  rare: 1,
};

/**
 * Short plain-words hint for a seen-not-caught species (task #37, ADR-0607):
 * the best biome to look in right now, its phase, and whether today's weather
 * helps — "Swamp at night, more in Drizzle today". Ranked by spawn-table
 * rarity, then the pulse's phase/weather boost and abundance; the ranking is
 * only for picking the biome, no odds or multipliers reach the player.
 * Without a pulse it names the home biome; unknown species get "".
 */
export function seenNotCaughtHint(
  speciesId: CreatureSpeciesId,
  pulse?: Pick<WorldPulse, "hour" | "state"> | null,
): string {
  const spawns = speciesSpawnBiomes(speciesId);
  const first = spawns[0];
  if (!first) {
    return "";
  }
  if (!pulse) {
    return `${BIOMES[first.biome].name} — look there first`;
  }
  const ranked = speciesWhereNow(speciesId, pulse)
    .map((entry) => ({
      entry,
      score:
        RARITY_SCORE[entry.rarity] *
        entry.boost *
        (entry.abundance === "scarce" ? 0.6 : entry.abundance === "abundant" ? 1.4 : 1),
    }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0]?.entry;
  if (!best) {
    return `${BIOMES[first.biome].name} — look there first`;
  }
  const name = BIOMES[best.biome].name;
  const phase = best.phaseName.toLowerCase();
  const weather =
    best.boost > 1.05
      ? `more in ${best.weather} today`
      : best.boost < 0.95
        ? `fewer in ${best.weather} today`
        : `${best.weather} today`;
  const plenty =
    best.abundance === "scarce"
      ? "; scarce there today"
      : best.abundance === "abundant"
        ? "; plenty there today"
        : "";
  return `${name} at ${phase}, ${weather}${plenty}`;
}

// --- Biome-completion titles -------------------------------------------------

export interface BiomeTitleDef {
  biome: BiomeId;
  title: string;
  description: string;
}

export const BIOME_TITLES: Readonly<Record<BiomeId, BiomeTitleDef>> = {
  swamp: {
    biome: "swamp",
    title: "Mire Warden",
    description: "Caught every creature of the Swamp.",
  },
  bazaar: {
    biome: "bazaar",
    title: "Bazaar Curator",
    description: "Caught every creature of the Bazaar.",
  },
  caverns: {
    biome: "caverns",
    title: "Cavern Delver",
    description: "Caught every creature of the Caverns.",
  },
  reef: {
    biome: "reef",
    title: "Reef Keeper",
    description: "Caught every creature of the Reef.",
  },
  jungle: {
    biome: "jungle",
    title: "Jungle Pathfinder",
    description: "Caught every creature of the Jungle.",
  },
  highlands: {
    biome: "highlands",
    title: "Highland Ranger",
    description: "Caught every creature of the Highlands.",
  },
};

/** Every species that spawns in a biome (common, then uncommon, then rare). */
export function biomeSpecies(biome: BiomeId): CreatureSpeciesId[] {
  const out: CreatureSpeciesId[] = [];
  for (const rarity of RARITY_TIERS) {
    for (const speciesId of SPAWN_TABLES[biome][rarity]) {
      if (!out.includes(speciesId)) {
        out.push(speciesId);
      }
    }
  }
  return out;
}

export interface BiomeTitleProgress extends BiomeTitleDef {
  species: CreatureSpeciesId[];
  caught: CreatureSpeciesId[];
  total: number;
  /** True once the player has caught every species of the biome. */
  earned: boolean;
}

/** Biome-completion titles from the species a player has caught (dex order: biome order). */
export function biomeTitleProgress(caughtIds: Iterable<string>): BiomeTitleProgress[] {
  const caught = new Set(caughtIds);
  return BIOME_ORDER.map((biome) => {
    const species = biomeSpecies(biome);
    const done = species.filter((id) => caught.has(id));
    const def = BIOME_TITLES[biome];
    return {
      ...def,
      species,
      caught: done,
      total: species.length,
      earned: species.length > 0 && done.length === species.length,
    };
  });
}

/** The titles the player has earned, in biome order. */
export function earnedBiomeTitles(caughtIds: Iterable<string>): string[] {
  return biomeTitleProgress(caughtIds)
    .filter((entry) => entry.earned)
    .map((entry) => entry.title);
}
