import {
  isTraitId,
  rollWildTrait,
  traitForBond,
  traitForEvolution,
  traitForHatch,
} from "@wildweb/shared";
import type { CreatureRecord, GameRepository } from "./repository";

// Trait grants on the Worker (cohesion audit §3.3, ADR-0290). The pure rules in
// shared/src/traits.ts pick the id; grant_creature_trait (migration 0096) stores
// it once and never replaces it. Every grant is best effort: a failure is
// logged and never fails the action that earned it.

export interface GrantTraitInput {
  userId: string;
  creatureId: string;
  /** The trait id the Worker decided on, or null for none. */
  trait: string | null;
}

export type GrantTraitResult =
  | { outcome: "granted" | "unchanged"; creature: CreatureRecord }
  | { outcome: "creature_not_found" | "invalid_trait" };

export interface TraitRepository {
  /** Store a creature's one trait (migration 0096); never replaces an existing one. */
  grantCreatureTrait(input: GrantTraitInput): Promise<GrantTraitResult>;
}

/** Grants a trait best effort and answers the creature with it (or the original). */
export async function grantTraitSafely(
  repository: Pick<GameRepository, "grantCreatureTrait">,
  input: GrantTraitInput,
  onError?: () => void,
): Promise<CreatureRecord | null> {
  if (!isTraitId(input.trait)) {
    return null;
  }
  try {
    const result = await repository.grantCreatureTrait(input);
    return result.outcome === "granted" || result.outcome === "unchanged" ? result.creature : null;
  } catch {
    onError?.();
    return null;
  }
}

/** The trait a newly hatched creature (starter or egg) brings. */
export function hatchTraitFor(speciesId: string, seed: string): string {
  return traitForHatch(speciesId, seed);
}

/** The trait an evolved creature earns (ADR-0176). */
export function evolutionTraitFor(speciesId: string, branchKey: string): string {
  return traitForEvolution(speciesId, branchKey);
}

/**
 * After a bond award (ADR-0175): a creature that reached Devoted (60) with no
 * trait yet earns one. Answers the creature when a trait was granted.
 */
export async function grantBondTraitSafely(
  repository: Pick<GameRepository, "awardBond" | "getCreature" | "grantCreatureTrait">,
  userId: string,
  change: { creatureId: string; bond: number },
  onError?: () => void,
): Promise<CreatureRecord | null> {
  if (change.bond < 60) {
    return null;
  }
  try {
    const creature = await repository.getCreature(userId, change.creatureId);
    if (!creature || creature.trait) {
      return null;
    }
    return await grantTraitSafely(
      repository,
      { userId, creatureId: creature.id, trait: traitForBond(creature.speciesId) },
      onError,
    );
  } catch {
    onError?.();
    return null;
  }
}

/** The wild-catch roll: a trait id for this catch seed and rarity, or null. */
export function catchTraitFor(seed: string, rarity: "common" | "uncommon" | "rare"): string | null {
  return rollWildTrait(seed, rarity);
}
