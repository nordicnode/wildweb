import { describe, expect, it } from "vitest";
import { BIOMES } from "../src/constants";
import { md5Hex } from "../src/md5";
import type { BiomeId } from "../src/types";
import {
  type BiomeForecast,
  chainedBlockSeed,
  forecastBiome,
  forecastWorld,
  WEATHER_FORECAST_BLOCKS,
  type WorldPulse,
  weatherBlock,
  worldHour,
} from "../src/world";
import { WORLD_BIOMES } from "../src/worldmap";

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
const BASE_HOUR = worldHour(Date.UTC(2027, 0, 1, 12, 30));

function hex(i: number): string {
  let out = "";
  let x = (i + 1) * 2654435761;
  for (let k = 0; k < 4; k++) {
    x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
    out += x.toString(16).padStart(8, "0");
  }
  return out;
}

function pulse(hour: number, seed = hex(hour), prev = hex(hour + 7)): WorldPulse {
  return {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: weatherBlock(hour), seed, prev },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  };
}

/** The pulse the next block would get from `world_tick()` with chained seeds (migration 0074). */
function nextBlockPulse(from: WorldPulse, blocksAhead = 1): WorldPulse {
  let seed = from.state.weather.seed;
  for (let i = 0; i < blocksAhead; i++) seed = chainedBlockSeed(seed);
  const hour = (from.state.weather.block + blocksAhead) * 3;
  const prev =
    blocksAhead === 1 ? from.state.weather.seed : chainedBlockSeed(from.state.weather.seed);
  return pulse(hour, seed, prev);
}

describe("md5 (weather block chain)", () => {
  it("matches the RFC 1321 test vectors", () => {
    expect(md5Hex("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5Hex("message digest")).toBe("f96b697d7cb7938d525a2f31aaf161d0");
    expect(md5Hex("The quick brown fox jumps over the lazy dog")).toBe(
      "9e107d9d372bb6826bd81d3542a419d6",
    );
  });

  it("hashes long text crossing several blocks", () => {
    const long = "wildweb".repeat(40);
    expect(md5Hex(long)).toMatch(/^[0-9a-f]{32}$/);
    expect(md5Hex(long)).toBe(md5Hex(long));
  });
});

describe("weather block chain", () => {
  it("gives a 32-hex seed different from the one it chains", () => {
    const seed = hex(3);
    const next = chainedBlockSeed(seed);
    expect(next).toMatch(/^[0-9a-f]{32}$/);
    expect(next).not.toBe(seed);
    expect(chainedBlockSeed(next)).not.toBe(next);
  });
});

describe("forecast from the seed", () => {
  it("shows the current block and two blocks ahead for every biome", () => {
    const p = pulse(BASE_HOUR);
    const all = forecastWorld(p);
    expect(all.map((f) => f.biome)).toEqual([...WORLD_BIOMES]);
    for (const entry of all) {
      expect(entry.current.block).toBe(weatherBlock(BASE_HOUR));
      expect(entry.current.startHour).toBe(weatherBlock(BASE_HOUR) * 3);
      expect(entry.current.endHour).toBe(entry.current.startHour + 3);
      expect(entry.next).toHaveLength(WEATHER_FORECAST_BLOCKS);
      expect(entry.next.map((b) => b.block)).toEqual([
        entry.current.block + 1,
        entry.current.block + 2,
      ]);
      for (const block of entry.next) {
        expect(BIOME_IDS).toContain(entry.biome);
        expect(block.weather.id.length).toBeGreaterThan(0);
        expect(block.startHour).toBe(block.block * 3);
        expect(block.endHour).toBe(block.startHour + 3);
      }
    }
  });

  it("predicts the weather the next two pulses actually report", () => {
    const p = pulse(BASE_HOUR);
    const next1 = nextBlockPulse(p, 1);
    const next2 = nextBlockPulse(p, 2);
    for (const biome of WORLD_BIOMES) {
      const forecast = forecastBiome(p, biome);
      const actual1 = forecastBiome(next1, biome).current.weather.id;
      const actual2 = forecastBiome(next2, biome).current.weather.id;
      expect(forecast.next[0]?.weather.id).toBe(actual1);
      expect(forecast.next[1]?.weather.id).toBe(actual2);
    }
  });

  it("is the same for the same pulse and different for other seeds", () => {
    const a = forecastBiome(pulse(BASE_HOUR, hex(1)), "highlands");
    const b = forecastBiome(pulse(BASE_HOUR, hex(1)), "highlands");
    const c = forecastBiome(pulse(BASE_HOUR, hex(2)), "highlands");
    expect(a).toEqual(b);
    const sameSky = (f: BiomeForecast) =>
      [f.current.weather.id, ...f.next.map((n) => n.weather.id)].join(",");
    expect(sameSky(c)).not.toBe(sameSky(a));
  });

  it("reads for an hourly pulse inside the block, not only its first hour", () => {
    const first = pulse(weatherBlock(BASE_HOUR) * 3, hex(5), hex(9));
    const third = { ...first, hour: weatherBlock(BASE_HOUR) * 3 + 2 };
    expect(forecastBiome(third, "swamp").next.map((b) => b.weather.id)).toEqual(
      forecastBiome(first, "swamp").next.map((b) => b.weather.id),
    );
  });
});
