// Creature traits on the row (cohesion audit §3.3, ADR-0290).
//
// `data/traits.json` holds 36 traits (24 named + 12 type adepts) that the v2
// battle engine already reads off a combatant. Until now no creature stored
// one. This module is the pure, seeded rule set: which trait a hatch, an
// evolution, a bond tier or a wild catch gives. The Worker decides the id and
// `grant_creature_trait` (migration 0096) stores it once — a trait is never
// replaced or taken away (rule 1).
import traitsJson from "../../data/traits.json";
import type { RarityTier } from "./encounter";
import { createRng } from "./rng";

type RawTrait = {
  id: string;
  name: string;
  group: "named" | "adept";
  description: string;
};

const RAW_TRAITS = (traitsJson as unknown as { traits: RawTrait[] }).traits;

export interface TraitDef {
  id: string;
  name: string;
  group: "named" | "adept";
  description: string;
}

export const TRAITS: readonly TraitDef[] = RAW_TRAITS.map((trait) => ({
  id: trait.id,
  name: trait.name,
  group: trait.group,
  description: trait.description,
}));

export const TRAIT_IDS: readonly string[] = TRAITS.map((trait) => trait.id);

const TRAIT_MAP = new Map(TRAITS.map((trait) => [trait.id, trait]));

/** Chance a wild catch carries a trait, in basis points, by rarity band. */
export const TRAIT_CATCH_ODDS_BP: Readonly<Record<RarityTier, number>> = {
  common: 1500,
  uncommon: 3000,
  rare: 5000,
};

/** Bond at which a creature with no trait yet earns one (Devoted, ADR-0175). */
export const TRAIT_BOND_AT = 60;

export function isTraitId(value: unknown): value is string {
  return typeof value === "string" && TRAIT_MAP.has(value);
}

export function getTrait(id: string): TraitDef | null {
  return TRAIT_MAP.get(id) ?? null;
}

/** One plain line for a card: "Warden — When defending a den: …"; null for an unknown id. */
export function traitLine(id: string | null | undefined): string | null {
  if (!id) {
    return null;
  }
  const trait = TRAIT_MAP.get(id);
  return trait ? `${trait.name} — ${trait.description}` : null;
}

function pickTrait(seed: string): string {
  const rng = createRng(`trait:${seed}`);
  const index = rng.nextInt(0, TRAIT_IDS.length);
  return TRAIT_IDS[index] as string;
}

/** The trait a hatched creature (starter or egg) brings: always one, seeded. */
export function traitForHatch(speciesId: string, seed: string): string {
  return pickTrait(`hatch:${speciesId}:${seed}`);
}

/** The trait an evolved creature earns: seeded by its species and branch (ADR-0176). */
export function traitForEvolution(speciesId: string, branchKey: string): string {
  return pickTrait(`evolve:${speciesId}:${branchKey}`);
}

/** The trait a creature earns at Devoted (bond 60) if it still has none. */
export function traitForBond(speciesId: string): string {
  return pickTrait(`bond:${speciesId}`);
}

/** What a wild catch of this rarity brings: a trait id, or null for none. */
export function rollWildTrait(seed: string, rarity: RarityTier): string | null {
  const rng = createRng(`trait:wild:${seed}`);
  const roll = rng.nextInt(0, 10_000);
  if (roll >= TRAIT_CATCH_ODDS_BP[rarity]) {
    return null;
  }
  return pickTrait(`wild:${seed}`);
}

/** The plain-words acquisition rules, for the card and the Log. */
export const TRAIT_SOURCES_TEXT =
  "A trait comes with every hatched creature, with an evolution, at Devoted bond, or sometimes with a wild catch — and it stays for good.";
