import type { CreatureTypes } from "./type-chart";
import type { BiomeId, SpeciesId, StatBlock } from "./types";

export type Species = {
  id: SpeciesId;
  name: string;
  nativeBiome: BiomeId;
  baseStats: StatBlock;
  /**
   * Creature types (ADR-0035). The primary type is one of the native biome's
   * two types. Display and engine v2 only: battle sim v1 ignores it.
   */
  types: CreatureTypes;
};

export const SPECIES_IDS: readonly SpeciesId[] = [
  "bognewt",
  "gilded-magpie",
  "glowmoth",
  "reef-puffer",
  "canopy-howler",
  "highland-ibex",
];

export const SPECIES: Record<SpeciesId, Species> = {
  bognewt: {
    id: "bognewt",
    name: "Bognewt",
    nativeBiome: "swamp",
    baseStats: { vigor: 6, bite: 4, guard: 4, wits: 4 },
    types: ["mire"],
  },
  "gilded-magpie": {
    id: "gilded-magpie",
    name: "Gilded Magpie",
    nativeBiome: "bazaar",
    baseStats: { vigor: 4, bite: 5, guard: 3, wits: 6 },
    types: ["gilt", "gale"],
  },
  glowmoth: {
    id: "glowmoth",
    name: "Glowmoth",
    nativeBiome: "caverns",
    baseStats: { vigor: 4, bite: 4, guard: 5, wits: 5 },
    types: ["crystal"],
  },
  "reef-puffer": {
    id: "reef-puffer",
    name: "Reef Puffer",
    nativeBiome: "reef",
    baseStats: { vigor: 5, bite: 3, guard: 6, wits: 4 },
    types: ["tide"],
  },
  "canopy-howler": {
    id: "canopy-howler",
    name: "Canopy Howler",
    nativeBiome: "jungle",
    baseStats: { vigor: 6, bite: 6, guard: 3, wits: 3 },
    types: ["feral", "verdant"],
  },
  "highland-ibex": {
    id: "highland-ibex",
    name: "Highland Ibex",
    nativeBiome: "highlands",
    baseStats: { vigor: 6, bite: 4, guard: 6, wits: 2 },
    types: ["frost"],
  },
};
