import type { BiomeId, SpeciesId, StatBlock } from "./types";

export type Species = {
  id: SpeciesId;
  name: string;
  nativeBiome: BiomeId;
  baseStats: StatBlock;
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
  },
  "gilded-magpie": {
    id: "gilded-magpie",
    name: "Gilded Magpie",
    nativeBiome: "bazaar",
    baseStats: { vigor: 4, bite: 5, guard: 3, wits: 6 },
  },
  glowmoth: {
    id: "glowmoth",
    name: "Glowmoth",
    nativeBiome: "caverns",
    baseStats: { vigor: 4, bite: 4, guard: 5, wits: 5 },
  },
  "reef-puffer": {
    id: "reef-puffer",
    name: "Reef Puffer",
    nativeBiome: "reef",
    baseStats: { vigor: 5, bite: 3, guard: 6, wits: 4 },
  },
  "canopy-howler": {
    id: "canopy-howler",
    name: "Canopy Howler",
    nativeBiome: "jungle",
    baseStats: { vigor: 6, bite: 6, guard: 3, wits: 3 },
  },
  "highland-ibex": {
    id: "highland-ibex",
    name: "Highland Ibex",
    nativeBiome: "highlands",
    baseStats: { vigor: 6, bite: 4, guard: 6, wits: 2 },
  },
};
