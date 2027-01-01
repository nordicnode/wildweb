import { BIOMES } from "./constants";
import type { BiomeId } from "./types";

// Release to the wild (cohesion audit #8, ADR-0167): the non-destructive outlet
// for duplicates. Creatures are never deleted on their own (rule 1); a player
// can choose, with a plain confirmation, to release one duplicate creature to
// the wild. That pays Shells and raises the species' abundance in the biome the
// player is in (the same abundance table spawns read, ADR-0109), so letting a
// copy go makes the species easier to meet again. The Worker decides every
// number; the constants here are the shared rules.

export const RELEASE = {
  /** Shells paid for releasing one duplicate creature (small: an outlet, not a farm). */
  shells: 4,
  /** Extra Shells when the released creature shows a variant. */
  variantShells: 2,
  /** Abundance added (thousandths, base 1000, max 2000) in the player's biome. */
  abundanceGain: 120,
  /** Releases per player per UTC day: about 18 Shells a day at most, well under a day's quests. */
  dailyCap: 3,
  /** Hours a creature must have been owned before a release pays Shells (ADR-0167 review). */
  minOwnedHours: 24,
} as const;

/** Why a creature cannot be released (null when it can). Mirrors the Worker's checks. */
export type ReleaseBlock = "starter" | "posted" | "last_of_species" | null;

export const RELEASE_BLOCK_TEXT: Readonly<Record<Exclude<ReleaseBlock, null>, string>> = {
  starter: "Your first partner stays with you.",
  posted: "Recall it from its den before releasing it.",
  last_of_species: "Keep at least one of every species.",
};

/** Can this creature be released? Needs a duplicate of the same species, no starter, not posted. */
export function releaseBlock(
  creature: { status?: string; isStarter?: boolean },
  sameSpeciesCount: number,
): ReleaseBlock {
  if (creature.isStarter === true) {
    return "starter";
  }
  if (creature.status === "posted") {
    return "posted";
  }
  if (sameSpeciesCount < 2) {
    return "last_of_species";
  }
  return null;
}

/** Shells for releasing a creature (a variant pays a little more). */
export function releaseShells(variant: boolean): number {
  return RELEASE.shells + (variant ? RELEASE.variantShells : 0);
}

/** The plain confirm line before a release; nothing happens until the player confirms. */
export function releaseConfirmText(options: {
  name: string;
  speciesName: string;
  biome: BiomeId;
  shells: number;
}): string {
  const biome = BIOMES[options.biome].name;
  return `Release ${options.name} to the wild? You keep your other ${options.speciesName}. You get ${options.shells} Shells and ${options.speciesName} becomes more common in the ${biome}.`;
}

/** What happened after a release, in plain words. */
export function releaseDoneText(options: {
  speciesName: string;
  biome: BiomeId;
  shells: number;
  abundanceBefore?: number | null;
  abundanceAfter?: number | null;
}): string {
  const biome = BIOMES[options.biome].name;
  const rose =
    options.abundanceBefore != null &&
    options.abundanceAfter != null &&
    options.abundanceAfter > options.abundanceBefore
      ? ` ${options.speciesName} is more common in the ${biome} now.`
      : "";
  const paid =
    options.shells > 0
      ? ` +${options.shells} Shells.`
      : " It was with you less than a day, so it paid no Shells.";
  return `${options.speciesName} went back to the wild.${paid}${rose}`;
}
