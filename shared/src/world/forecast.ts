import { md5Hex } from "../md5";
import type { BiomeId } from "../types";
import { WORLD_BIOMES } from "../worldmap";
import type { WorldPulse } from "./pulse";
import {
  rollWeather,
  WEATHER_BLOCK_HOURS,
  type WeatherDef,
  weatherAt,
  weatherBlock,
} from "./weather";

// Weather forecast (ADR-0220, audit #12): the next two weather blocks per biome,
// computed from the current pulse. Future blocks are not random: `world_tick()`
// chains each block's seed from the block before it (`md5('wildweb:wxblock:v1:' ||
// previous seed)`, migration 0074), so the client can read the next blocks from
// today's pulse and they match what the world will actually do. Event weather
// (an Eclipse) can still override a block when the time comes, so the forecast
// is the seeded sky, not a promise about events.

/** Weather blocks a forecast looks ahead (the ribbon shows these after "now"). */
export const WEATHER_FORECAST_BLOCKS = 2;

/** Seed of the weather block after `seed`. Mirrors `world_tick()` exactly. */
export function chainedBlockSeed(seed: string): string {
  return md5Hex(`wildweb:wxblock:v1:${seed}`);
}

export interface ForecastBlock {
  block: number;
  /** First hour index of the block. */
  startHour: number;
  /** Hour index one past the block's last hour. */
  endHour: number;
  weather: WeatherDef;
}

export interface BiomeForecast {
  biome: BiomeId;
  /** The block the pulse is in now, with any active event override applied. */
  current: ForecastBlock;
  /** The blocks after `current`, in order. */
  next: ForecastBlock[];
}

function blockEntry(block: number, weather: WeatherDef): ForecastBlock {
  const startHour = block * WEATHER_BLOCK_HOURS;
  return { block, startHour, endHour: startHour + WEATHER_BLOCK_HOURS, weather };
}

/**
 * One biome's current weather and the next `blocks` seeded blocks, from the
 * pulse alone. Pure: same pulse, same forecast on every device and the Worker.
 */
export function forecastBiome(
  pulse: WorldPulse,
  biome: BiomeId,
  blocks: number = WEATHER_FORECAST_BLOCKS,
): BiomeForecast {
  const seedState = pulse.state.weather;
  const currentBlock = weatherBlock(pulse.hour);
  const current = blockEntry(currentBlock, weatherAt(pulse, biome));
  const next: ForecastBlock[] = [];
  let prevSeed = seedState.seed;
  for (let i = 0; i < blocks; i++) {
    const seed = chainedBlockSeed(prevSeed);
    next.push(blockEntry(currentBlock + i + 1, rollWeather(biome, seed, prevSeed)));
    prevSeed = seed;
  }
  return { biome, current, next };
}

/** Every biome's forecast, in WORLD_BIOMES order (the ribbon's rows). */
export function forecastWorld(
  pulse: WorldPulse,
  blocks: number = WEATHER_FORECAST_BLOCKS,
): BiomeForecast[] {
  return WORLD_BIOMES.map((biome) => forecastBiome(pulse, biome, blocks));
}
