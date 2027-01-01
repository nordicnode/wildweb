import {
  RARITY_TIERS,
  type RarityTier,
  rollSpawn,
  type SpawnModifiers,
  type WildSpawn,
  withWildGenome,
} from "../encounter";
import type { BiomeId } from "../types";
import { abundanceLevel, abundanceOf, abundanceWeights } from "./abundance";
import { isDenBlighted } from "./blight";
import { phaseAtHour } from "./clock";
import type { WorldPulse } from "./pulse";
import { weatherAt, worldSpawnModifiers } from "./weather";

export interface WorldSpawnInput {
  playerId: string;
  denKey: string;
  biome: BiomeId;
  /** The pulse of the slot's hour (`pulse.hour` must equal the slot). */
  pulse: WorldPulse;
  /**
   * Rarity-band weight multipliers of an active site lure (ADR-0146), from the
   * recipe's effect; absent when no lure stands on the site.
   */
  lure?: Partial<Record<RarityTier, number>>;
}

/**
 * The live spawn for a player on a den during the pulse's hour (ADR-0034): the
 * ADR-0030 roll seeded with the pulse seed, with the biome's phase and weather
 * shifting the odds, carrying a genome grown from the pulse, den and slot
 * (ADR-0038). Both the extension and the Worker call this, so a lure applied to
 * the Worker side must be applied on the device too (ADR-0146).
 */
export function rollWorldSpawn(input: WorldSpawnInput): WildSpawn | null {
  const base = worldSpawnModifiers(input.pulse, input.biome);
  // Spawn weight x abundance (ADR-0109): a thinned species spawns less, within its band.
  const weights = abundanceWeights(input.pulse, input.biome);
  const lured = lureModifiers(base, input.lure);
  const modifiers = Object.keys(weights).length === 0 ? lured : withSpeciesWeights(lured, weights);
  const spawn = rollSpawn({
    playerId: input.playerId,
    denKey: input.denKey,
    biome: input.biome,
    slot: input.pulse.hour,
    pulseSeed: input.pulse.seed,
    modifiers,
  });
  // A spawn on a Blighted den is the Blighted variant (ADR-0037): same species,
  // rarity and genome, harder to catch. Which creature spawns is unchanged.
  if (!spawn) return null;
  const blighted = isDenBlighted(input.pulse, input.denKey);
  // The hour's phase and weather and the Blight unlock context variants
  // (ADR-0039): Nocturnal at night, Charged in storms, Blighted on a Blighted den.
  const context = {
    phase: phaseAtHour(input.biome, input.pulse.hour),
    weather: weatherAt(input.pulse, input.biome).id,
    source: blighted ? ("blighted-den" as const) : ("wild" as const),
  };
  const wild = withWildGenome(spawn, {
    pulseSeed: input.pulse.seed,
    denKey: input.denKey,
    modifiers,
    context,
  });
  const level = abundanceLevel(abundanceOf(input.pulse, input.biome, spawn.speciesId));
  const tagged = level === "normal" ? wild : { ...wild, abundance: level };
  return blighted ? { ...tagged, blighted: true } : tagged;
}

/** Multiplies the base rarity-band weights by an active lure's multipliers (ADR-0146). */
function lureModifiers(
  base: SpawnModifiers,
  lure: Partial<Record<RarityTier, number>> | undefined,
): SpawnModifiers {
  if (!lure || RARITY_TIERS.every((tier) => lure[tier] === undefined)) {
    return base;
  }
  const tiers: Partial<Record<RarityTier, number>> = { ...(base.tiers ?? {}) };
  for (const tier of RARITY_TIERS) {
    const mult = lure[tier];
    if (mult === undefined) {
      continue;
    }
    tiers[tier] = (tiers[tier] ?? 1) * mult;
  }
  return { ...base, tiers };
}

/** Multiplies each species' base weight by its abundance weight (ADR-0109). */
function withSpeciesWeights(
  base: SpawnModifiers,
  weights: Readonly<Record<string, number>>,
): SpawnModifiers {
  return {
    ...base,
    species: {
      ...base.species,
      ...Object.fromEntries(
        Object.entries(weights).map(([id, w]) => [
          id,
          ((base.species as Record<string, number> | undefined)?.[id] ?? 1) * w,
        ]),
      ),
    },
  };
}
