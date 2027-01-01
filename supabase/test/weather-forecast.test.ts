import type { PGlite } from "@electric-sql/pglite";
import {
  chainedBlockSeed,
  forecastBiome,
  type WorldPulse,
  weatherAt,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// Migration 0074 (ADR-0220): world_tick chains each weather block's seed from the
// block before it, so the next two blocks can be forecast from the current pulse.

const HOUR_MS = 60 * 60 * 1000;
// 2027-01-01T12:00Z: the first hour of a weather block and a UTC day.
const BASE = Date.UTC(2027, 0, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();

async function tick(db: PGlite, atMs: number): Promise<WorldPulse | null> {
  const res = await db.query<{ pulse: WorldPulse | null }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(atMs)],
  );
  return res.rows[0]?.pulse ?? null;
}

describe("weather block seed chain (0074)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("chains a new block's seed from the previous block and keeps it for the block", async () => {
    const first = await tick(db, BASE);
    expect(first).not.toBeNull();
    const blockSeed = first!.state.weather.seed;

    const secondHour = await tick(db, BASE + HOUR_MS);
    expect(secondHour?.state.weather.block).toBe(first!.state.weather.block);
    expect(secondHour?.state.weather.seed).toBe(blockSeed);

    const thirdHour = await tick(db, BASE + 2 * HOUR_MS);
    expect(thirdHour?.state.weather.seed).toBe(blockSeed);

    const nextBlock = await tick(db, BASE + 3 * HOUR_MS);
    expect(nextBlock?.state.weather.block).toBe(first!.state.weather.block + 1);
    expect(nextBlock?.state.weather.seed).toBe(chainedBlockSeed(blockSeed));
    expect(nextBlock?.state.weather.prev).toBe(blockSeed);
    // The hourly pulse seed is still fresh random (only the weather block chains).
    expect(nextBlock?.seed).not.toBe(nextBlock?.state.weather.seed);

    const afterNext = await tick(db, BASE + 6 * HOUR_MS);
    expect(afterNext?.state.weather.seed).toBe(chainedBlockSeed(nextBlock!.state.weather.seed));
  });

  it("forecasts the weather the world actually reports for the next two blocks", async () => {
    const first = await tick(db, BASE);
    const nextBlock = await tick(db, BASE + 3 * HOUR_MS);
    const thirdBlock = await tick(db, BASE + 6 * HOUR_MS);
    for (const biome of ["swamp", "bazaar", "highlands"] as const) {
      const forecast = forecastBiome(first!, biome);
      expect(forecast.next[0]?.weather.id).toBe(weatherAt(nextBlock!, biome).id);
      expect(forecast.next[1]?.weather.id).toBe(weatherAt(thirdBlock!, biome).id);
    }
  });
});
