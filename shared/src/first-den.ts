import { BIOMES } from "./constants";
import { materialName } from "./materials";
import type { BiomeId } from "./types";

// First-den bonus (Backlog B-04, ADR-0315): the first den a player guards pays
// a one-time gift so holding early matters. Small, fixed numbers; the server
// is the only writer (first_den_bonus in migration 0104).

export const FIRST_DEN_BONUS = { shells: 40, material: 3 } as const;

export interface FirstDenBonus {
  shells: number;
  material: string | null;
  materialCount: number;
}

/** Plain-words line for the player when the first den pays out (the UI shows this verbatim). */
export function firstDenBonusLine(bonus: FirstDenBonus, biome: BiomeId): string {
  const parts: string[] = [];
  if (bonus.shells > 0) {
    parts.push(`${bonus.shells} Shells`);
  }
  if (bonus.material && bonus.materialCount > 0) {
    parts.push(`${bonus.materialCount} ${materialName(bonus.material)}`);
  }
  const what = parts.length > 0 ? parts.join(" and ") : "a little";
  return `First den claimed in the ${BIOMES[biome].name}! You earned ${what} for holding it.`;
}
