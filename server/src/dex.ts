import { type CreatureGenome, creatureVariants } from "@wildweb/shared";
import type { GameRepository, NoteDexTierInput } from "./repository";

// Dex tiers (ADR-0165): the Worker records one real event per species after a
// catch, a hatch or a breed. The values come from the Worker's own pulse and
// genomes, never from the client; a failure is logged and never fails the
// action the player already completed.

export function genomeHasVariant(genome: CreatureGenome | null | undefined): boolean {
  if (genome == null || !Array.isArray(genome.mutations)) {
    return false;
  }
  try {
    return creatureVariants(genome).length > 0;
  } catch {
    return false;
  }
}

export async function noteDexTierSafely(
  repository: GameRepository,
  input: NoteDexTierInput,
): Promise<void> {
  try {
    await repository.noteDexTier(input);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "dex_tier_failed",
        error: error instanceof Error ? error.name : "unknown",
      }),
    );
  }
}
