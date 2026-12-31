import type { Biome, BiomeId, Tribe, TribeId } from "./types";

export const BIOMES: Record<BiomeId, Biome> = {
  swamp: {
    id: "swamp",
    name: "Swamp",
    category: "news",
    categoryLabel: "News",
    nativeSpecies: "bognewt",
  },
  bazaar: {
    id: "bazaar",
    name: "Bazaar",
    category: "shopping",
    categoryLabel: "Shopping",
    nativeSpecies: "gilded-magpie",
  },
  caverns: {
    id: "caverns",
    name: "Caverns",
    category: "dev-tech",
    categoryLabel: "Dev/Tech",
    nativeSpecies: "glowmoth",
  },
  reef: {
    id: "reef",
    name: "Reef",
    category: "social",
    categoryLabel: "Social",
    nativeSpecies: "reef-puffer",
  },
  jungle: {
    id: "jungle",
    name: "Jungle",
    category: "video-entertainment",
    categoryLabel: "Video/Entertainment",
    nativeSpecies: "canopy-howler",
  },
  highlands: {
    id: "highlands",
    name: "Highlands",
    category: "reference-education",
    categoryLabel: "Reference/Education",
    nativeSpecies: "highland-ibex",
  },
};

export const BIOME_IDS: readonly BiomeId[] = Object.keys(BIOMES) as BiomeId[];

export function isBiomeId(value: unknown): value is BiomeId {
  return typeof value === "string" && Object.hasOwn(BIOMES, value);
}

export const TRIBES: Record<TribeId, Tribe> = {
  mossborn: { id: "mossborn", name: "Mossborn", colour: "#3fa35c" },
  emberclaw: { id: "emberclaw", name: "Emberclaw", colour: "#e0552b" },
  tidewalkers: { id: "tidewalkers", name: "Tidewalkers", colour: "#2f8fd8" },
};

// Canonical order used for deterministic tie-breaking (smallest tribe nudge).
export const TRIBE_IDS: readonly TribeId[] = ["mossborn", "emberclaw", "tidewalkers"];

// Small bonus for joining the smallest tribe at pick time (ADR-0017).
// Grants a +1 head start to the starter creature's Care level; no energy,
// stat or battle rule is changed.
export const SMALLEST_TRIBE_BONUS = {
  starterCare: 1,
} as const;

export const ACTION_COSTS = {
  scout: 1,
  guard: 2,
  challenge: 3,
} as const;

export const ENERGY = {
  regenMs: 20 * 60 * 1000,
  cap: 12,
} as const;

export const KO_RECOVERY_MS = 8 * 60 * 60 * 1000;

export const DEN_DECAY_MS = 72 * 60 * 60 * 1000;

export const MAX_POSTED_CREATURES = 3;

export const SQUAD = {
  min: 5,
  max: 30,
} as const;

export const SEASON_MS = 4 * 7 * 24 * 60 * 60 * 1000;

export const CARE = {
  dailyCap: 1,
  maxStatGainPerDay: 1,
} as const;
