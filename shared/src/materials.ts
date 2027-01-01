import type { DenTier } from "./den";
import type { BiomeId } from "./types";

// Forage materials (living-world 3.4/3.5, data/materials.json). The ids match
// the art in extension/src/art.ts MATERIAL_ART (ADR-0068). Dens that pay
// (ADR-0155) credit the biome's primary material with the daily den yield.

export const MATERIAL_IDS = [
  "peat",
  "reed",
  "brass",
  "silk",
  "crystal",
  "wire",
  "coral",
  "pearl",
  "vine",
  "amber",
  "slate",
  "wool",
] as const;

export type MaterialId = (typeof MATERIAL_IDS)[number];

export function isMaterialId(value: unknown): value is MaterialId {
  return typeof value === "string" && (MATERIAL_IDS as readonly string[]).includes(value);
}

/** The material a biome's dens pay out (the first of the biome's two, data/materials.json). */
export const DEN_BIOME_MATERIAL: Record<BiomeId, MaterialId> = {
  swamp: "peat",
  bazaar: "brass",
  caverns: "crystal",
  reef: "coral",
  jungle: "vine",
  highlands: "slate",
};

/** One day's den yield by strength tier (ADR-0155): Shells and the biome's material. */
export const DEN_YIELD: Record<DenTier, { shells: number; material: number }> = {
  0: { shells: 1, material: 1 },
  1: { shells: 2, material: 1 },
  2: { shells: 3, material: 1 },
  3: { shells: 5, material: 2 },
};

/** What a guard's owner earns when a challenge against their den fails (ADR-0155). */
export const DEN_HELD_AWARD = { xp: 12, shells: 2 } as const;

/** Plain-words material name for a material id. */
export function materialName(id: string): string {
  switch (id) {
    case "peat":
      return "Bog Peat";
    case "reed":
      return "Marsh Reed";
    case "brass":
      return "Brass Cog";
    case "silk":
      return "Silk Bolt";
    case "crystal":
      return "Glow Crystal";
    case "wire":
      return "Copper Wire";
    case "coral":
      return "Coral Branch";
    case "pearl":
      return "Pearl";
    case "vine":
      return "Jungle Vine";
    case "amber":
      return "Amber";
    case "slate":
      return "Slate";
    case "wool":
      return "Wool";
    default:
      return id;
  }
}
