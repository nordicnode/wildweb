import {
  firstWildTableSpawn,
  RARITY_TIERS,
  type RarityTier,
  rollSpawn,
  SPAWN_TABLES,
  type SpawnModifiers,
  type WildSpawn,
  withWildGenome,
} from "../encounter";
import type { BiomeId, SpeciesId } from "../types";
import { abundanceLevel, abundanceOf, abundanceWeights } from "./abundance";
import { isDenBlighted } from "./blight";
import { phaseAtHour } from "./clock";
import { featuredSpawnModifiers, isFeaturedSiteKey } from "./featured";
import { herdWeights } from "./herds";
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
  /**
   * The player is still owed their guaranteed first wild creature (ADR-0127,
   * `firstWildReady`). The Worker sets it from its own records only.
   */
  firstWild?: boolean;
}

/**
 * The live spawn for a player on a den during the pulse's hour (ADR-0034): the
 * ADR-0030 roll seeded with the pulse seed, with the biome's phase and weather
 * shifting the odds, carrying a genome grown from the pulse, den and slot
 * (ADR-0038). Both the extension and the Worker call this, so a lure applied to
 * the Worker side must be applied on the device too (ADR-0146).
 */
export function rollWorldSpawn(input: WorldSpawnInput): WildSpawn | null {
  const world = worldSpawnModifiers(input.pulse, input.biome);
  // Site of the day (ADR-0225): the day's featured curated site in this biome
  // spawns more and rarer creatures. The device and the Worker both pass the
  // site key / curated domain here, so they agree without storing anything.
  const base = isFeaturedSiteKey(input.pulse, input.biome, input.denKey)
    ? featuredSpawnModifiers(world)
    : world;
  const lured = lureModifiers(base, input.lure);
  // Spawn weight x abundance (ADR-0109): a thinned species spawns less, within its band.
  const weights = abundanceWeights(input.pulse, input.biome);
  const modifiers =
    Object.keys(weights).length === 0
      ? lured
      : {
          ...lured,
          species: {
            ...lured.species,
            ...Object.fromEntries(
              Object.entries(weights).map(([id, w]) => [
                id,
                ((lured.species as Record<string, number> | undefined)?.[id] ?? 1) * w,
              ]),
            ),
          },
        };
  const herds = herdWeights(input.pulse.state.migrations, input.biome);
  const withHerds =
    Object.keys(herds).length === 0
      ? modifiers
      : {
          ...modifiers,
          species: {
            ...modifiers.species,
            ...Object.fromEntries(
              Object.entries(herds).map(([id, w]) => [
                id,
                ((modifiers.species as Record<string, number> | undefined)?.[id] ?? 1) * w,
              ]),
            ),
          },
        };
  const extraSpecies: Partial<Record<RarityTier, SpeciesId[]>> = {};
  for (const m of input.pulse.state.migrations ?? []) {
    if (m.to !== input.biome) {
      continue;
    }
    for (const rarity of RARITY_TIERS) {
      if (
        (SPAWN_TABLES[m.from as keyof typeof SPAWN_TABLES][rarity] as readonly string[]).includes(
          m.species,
        )
      ) {
        extraSpecies[rarity] = [...(extraSpecies[rarity] ?? []), m.species as SpeciesId];
        break;
      }
    }
  }
  const tableInput = {
    playerId: input.playerId,
    denKey: input.denKey,
    biome: input.biome,
    slot: input.pulse.hour,
    pulseSeed: input.pulse.seed,
    modifiers: withHerds,
    ...(Object.keys(extraSpecies).length > 0 ? { extraSpecies } : {}),
  };
  const rolled = rollSpawn(tableInput);
  // The guaranteed first wild creature (ADR-0127) never changes a creature that
  // spawned anyway (so the card a player already sees is the one they catch);
  // it only fills an empty hour, with the biome's easiest creature, never Blighted.
  const filled = rolled === null && input.firstWild === true;
  const spawn = rolled ?? (filled ? firstWildTableSpawn(tableInput) : null);
  // A spawn on a Blighted den is the Blighted variant (ADR-0037): same species,
  // rarity and genome, harder to catch. Which creature spawns is unchanged.
  if (!spawn) return null;
  const blighted = !filled && isDenBlighted(input.pulse, input.denKey);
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
    modifiers: withHerds,
    context,
  });
  const level = abundanceLevel(abundanceOf(input.pulse, input.biome, spawn.speciesId));
  const tagged = level === "normal" ? wild : { ...wild, abundance: level };
  const marked = blighted ? { ...tagged, blighted: true } : tagged;
  return input.firstWild === true ? { ...marked, firstWild: true } : marked;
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
