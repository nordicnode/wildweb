import {
  type BiomeId,
  NO_BIOME,
  type PhaseId,
  WORLD_BIOMES,
  type WorldMap,
} from "@wildweb/shared";
import { type FogState, revealedCount } from "../fog";

// Pure view helpers for the Hub map (ADR-0028, ADR-0044): exploration share
// and the day/night tint. Den markers and territory moved to the atlas data
// source (src/hub/atlas/datasource.ts); fog and terrain are painted by the
// atlas workers.

/** Share of the world's fog cells the player has revealed, 0-100, one decimal. */
export function exploredPercent(fog: FogState): number {
  return Math.round((revealedCount(fog) / (fog.cols * fog.rows)) * 1000) / 10;
}

/** Light over each continent by its phase (ADR-0034): RGB and alpha 0-255. Day is clear. */
export const PHASE_TINT: Readonly<Record<PhaseId, readonly [number, number, number, number]>> = {
  dawn: [255, 170, 110, 46],
  day: [0, 0, 0, 0],
  dusk: [150, 60, 120, 70],
  night: [6, 10, 40, 135],
};

/**
 * RGBA, one pixel per tile: each continent's land and coast tinted by its
 * biome's phase (night darker, dawn warm, dusk violet). Open sea stays clear.
 */
export function skyPixels(
  world: WorldMap,
  phases: Readonly<Record<BiomeId, PhaseId>>,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(world.width * world.height * 4);
  const tints = WORLD_BIOMES.map((biome) => PHASE_TINT[phases[biome]]);
  for (let i = 0; i < world.width * world.height; i++) {
    const code = world.biome[i] ?? NO_BIOME;
    const tint = code === NO_BIOME ? undefined : tints[code];
    if (!tint || tint[3] === 0) {
      continue;
    }
    data[i * 4] = tint[0];
    data[i * 4 + 1] = tint[1];
    data[i * 4 + 2] = tint[2];
    data[i * 4 + 3] = tint[3];
  }
  return data;
}
