import type { BiomeId } from "./types";
import { hashString } from "./worldmap";

// Fantasy place names from biome syllables (ADR-0044 atlas place names, moved to
// shared by ADR-0522 so the map and the village identity read the same name
// generator). A name is a pure function of the key and the biome: stable per key,
// never derived from a domain.

export const PLACE_SYLLABLES: Record<BiomeId, readonly [readonly string[], readonly string[]]> = {
  jungle: [
    [
      "Vine",
      "Fern",
      "Liana",
      "Thorn",
      "Drum",
      "Orchid",
      "Jade",
      "Monkey",
      "Root",
      "Leaf",
      "Tangle",
      "Howl",
      "Mango",
      "Ember",
      "Glow",
    ],
    [
      "hollow",
      "glade",
      "reach",
      "nest",
      "fall",
      "wick",
      "drop",
      "crown",
      "den",
      "ford",
      "brake",
      "rest",
    ],
  ],
  swamp: [
    [
      "Bog",
      "Mire",
      "Reed",
      "Murk",
      "Fen",
      "Newt",
      "Peat",
      "Silt",
      "Toad",
      "Rush",
      "Willow",
      "Heron",
    ],
    ["mere", "wallow", "moor", "hollow", "pool", "end", "stead", "marsh", "wick", "sink", "fen"],
  ],
  bazaar: [
    [
      "Spice",
      "Copper",
      "Saffron",
      "Lantern",
      "Silk",
      "Dune",
      "Brass",
      "Amber",
      "Coin",
      "Date",
      "Jackal",
    ],
    ["row", "market", "gate", "well", "stall", "cross", "yard", "court", "post", "warren"],
  ],
  caverns: [
    ["Glim", "Quartz", "Echo", "Shard", "Ember", "Gloom", "Ore", "Moth", "Flint", "Rune", "Geode"],
    ["delve", "hollow", "vault", "pit", "drift", "deep", "seam", "grotto", "forge"],
  ],
  reef: [
    ["Coral", "Shell", "Puffer", "Tide", "Kelp", "Pearl", "Gull", "Salt", "Brine", "Conch"],
    ["key", "cay", "shoal", "cove", "bar", "spit", "isle", "reach", "point"],
  ],
  highlands: [
    ["Ibex", "Cairn", "Heather", "Crag", "Slate", "Wind", "Frost", "Stone", "Thistle", "Eagle"],
    ["ridge", "fell", "tor", "crest", "moor", "pass", "knoll", "scar", "law"],
  ],
};

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fantasy name from biome syllables, stable per key. Never derived from a domain. */
export function placeName(key: string, biome: BiomeId): string {
  const r = mulberry(hashString(key));
  const [a, b] = PLACE_SYLLABLES[biome];
  let n = `${a[Math.floor(r() * a.length)] ?? ""}${b[Math.floor(r() * b.length)] ?? ""}`;
  const q = r();
  if (q < 0.1) n = `Old ${n}`;
  else if (q < 0.18) n = `Little ${n}`;
  else if (q < 0.24) n = `${n} Camp`;
  else if (q < 0.3) n = `Upper ${n}`;
  return n;
}

/**
 * A village's own name (ADR-0522). Same syllables as a map place, with a
 * distinct salt so a village name can never be mistaken for a map place name.
 */
export function villageName(denKey: string, biome: BiomeId): string {
  return placeName(`${VILLAGE_NAME_SALT}${denKey}`, biome);
}

export const VILLAGE_NAME_SALT = "wildweb:village-name:v1:";
