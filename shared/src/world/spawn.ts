import { rollSpawn, type WildSpawn, withWildGenome } from "../encounter";
import type { BiomeId } from "../types";
import type { WorldPulse } from "./pulse";
import { worldSpawnModifiers } from "./weather";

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
  return spawn
    ? withWildGenome(spawn, { pulseSeed: input.pulse.seed, denKey: input.denKey, modifiers })
    : null;
}
