import { type CreatureSpeciesId, getCreatureSpecies } from "./creature-species";
import { createRng } from "./rng";
import { SPECIES_IDS } from "./species";
import type { SpeciesId, StatBlock, StatKey } from "./types";

export const STAT_KEYS: readonly StatKey[] = ["vigor", "bite", "guard", "wits"];

// Deterministic starter roll (ADR-0017). The seed is built server-side from a
// server secret and the authenticated user id; the client never supplies it.
export const STARTER_ROLL = {
  statDeltaMin: -1,
  statDeltaMax: 1,
  minStat: 1,
} as const;

export function starterSeed(gameSeed: string, userId: string): string {
  return `starter:${gameSeed}:${userId}`;
}

export function rollStarterSpecies(seed: string): SpeciesId {
  const rng = createRng(`${seed}:species`);
  const index = rng.nextInt(0, SPECIES_IDS.length);
  return SPECIES_IDS[index] as SpeciesId;
}

/** Base stats of the species ±1 each (founders: ADR-0017; other bases: ADR-0038). */
export function rollStarterStats(seed: string, speciesId: CreatureSpeciesId): StatBlock {
  const rng = createRng(`${seed}:stats`);
  const base = getCreatureSpecies(speciesId).baseStats;
  const stats = {} as StatBlock;
  for (const key of STAT_KEYS) {
    const delta = rng.nextInt(STARTER_ROLL.statDeltaMin, STARTER_ROLL.statDeltaMax + 1);
    stats[key] = Math.max(STARTER_ROLL.minStat, base[key] + delta);
  }
  return stats;
}

export function rollStarter(seed: string): { speciesId: SpeciesId; stats: StatBlock } {
  const speciesId = rollStarterSpecies(seed);
  return { speciesId, stats: rollStarterStats(seed, speciesId) };
}
