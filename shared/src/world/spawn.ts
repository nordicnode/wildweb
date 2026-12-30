import { rollSpawn, type Spawn } from "../encounter";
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
 * shifting the odds. Both the extension and the Worker call this.
 */
export function rollWorldSpawn(input: WorldSpawnInput): Spawn | null {
  return rollSpawn({
    playerId: input.playerId,
    denKey: input.denKey,
    biome: input.biome,
    slot: input.pulse.hour,
    pulseSeed: input.pulse.seed,
    modifiers: worldSpawnModifiers(input.pulse, input.biome),
  });
}
