// What a creature's trait is and where it comes from (cohesion audit §3.3, ADR-0290).
//
// `data/traits.json` holds 36 traits (24 named + 12 type adepts) that the v2
// battle engine already reads off a combatant (`battle/v2/passives.ts`). Until
// now no creature stored one. This module is the pure, seeded rule set: which
// trait a hatch, an evolution, a bond tier or a wild catch gives, and the plain
// words a card shows. The Worker decides the id and `grant_creature_trait`
// (migration 0096) stores it once — a trait is never replaced or taken away
// (rule 1).
import { getTrait, TRAIT_IDS, TRAITS, type TraitId } from "./battle/v2";
import type { RarityTier } from "./encounter";
import { createRng } from "./rng";

/** Chance a wild catch carries a trait, in basis points, by rarity band. */
export const TRAIT_CATCH_ODDS_BP: Readonly<Record<RarityTier, number>> = {
  common: 1500,
  uncommon: 3000,
  rare: 5000,
};

/** Bond at which a creature with no trait yet earns one (Devoted, ADR-0175). */
export const TRAIT_BOND_AT = 60;

/** One plain line for a card: "Warden — When defending a den: …"; null for an unknown id. */
export function traitLine(id: string | null | undefined): string | null {
  if (!id) {
    return null;
  }
  const trait = getTrait(id);
  return trait ? `${trait.name} — ${trait.description}` : null;
}

function pickTrait(seed: string): TraitId {
  const rng = createRng(`trait:${seed}`);
  const index = rng.nextInt(0, TRAIT_IDS.length);
  return TRAIT_IDS[index] as TraitId;
}

/** The trait a hatched creature (starter or egg) brings: always one, seeded. */
export function traitForHatch(speciesId: string, seed: string): TraitId {
  return pickTrait(`hatch:${speciesId}:${seed}`);
}

/** The trait an evolved creature earns: seeded by its species and branch (ADR-0176). */
export function traitForEvolution(speciesId: string, branchKey: string): TraitId {
  return pickTrait(`evolve:${speciesId}:${branchKey}`);
}

/** The trait a creature earns at Devoted (bond 60) if it still has none. */
export function traitForBond(speciesId: string): TraitId {
  return pickTrait(`bond:${speciesId}`);
}

/** What a wild catch of this rarity brings: a trait id, or null for none. */
export function rollWildTrait(seed: string, rarity: RarityTier): TraitId | null {
  const rng = createRng(`trait:wild:${seed}`);
  const roll = rng.nextInt(0, 10_000);
  if (roll >= TRAIT_CATCH_ODDS_BP[rarity]) {
    return null;
  }
  return pickTrait(`wild:${seed}`);
}

/** How many traits a creature can hold (it is always one). */
export const TRAIT_COUNT = TRAITS.length;

/** The plain-words acquisition rules, for the card and the Log. */
export const TRAIT_SOURCES_TEXT =
  "A trait comes with every hatched creature, with an evolution, at Devoted bond, or sometimes with a wild catch — and it stays for good.";
