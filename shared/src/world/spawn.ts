import { rollSpawn, type WildSpawn, withWildGenome } from "../encounter";
import type { BiomeId } from "../types";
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
}

/**
 * The live spawn for a player on a den during the pulse's hour (ADR-0034): the
 * ADR-0030 roll seeded with the pulse seed, with the biome's phase and weather
 * shifting the odds, carrying a genome grown from the pulse, den and slot
 * (ADR-0038). Both the extension and the Worker call this.
 */
export function rollWorldSpawn(input: WorldSpawnInput): WildSpawn | null {
  const modifiers = worldSpawnModifiers(input.pulse, input.biome);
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
  return blighted ? { ...wild, blighted: true } : wild;
}
