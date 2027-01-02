import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// Village events (C10, ADR-0543): the hourly world tick publishes the day's
// festival regions (bustle_region_days.festival) as `state.festivals`, in
// WORLD_BIOMES order, and leaves the field out when no region is in festival.

const HOUR_MS = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 4, 12, 0, 0);
const DAY_INDEX = Math.floor(Math.floor(START / HOUR_MS) / 24);

interface Pulse {
  hour: number;
  state: {
    festivals?: string[];
    villages?: [string, number, number][];
    weather?: { block: number; seed: string; prev: string };
  };
}

async function tick(db: PGlite, nowMs: number): Promise<Pulse> {
  const res = await db.query<{ pulse: Pulse }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [new Date(nowMs).toISOString()],
  );
  const pulse = res.rows[0]?.pulse;
  if (!pulse) {
    throw new Error("world_tick returned no pulse");
  }
  return pulse;
}

describe("world_tick village festivals (0135, ADR-0543)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("publishes the day's festival regions in WORLD_BIOMES order", async () => {
    await db.query(
      `insert into public.bustle_region_days
         (day, biome, views, base_score, trend, bustle_byte, festival, quiet, created_at)
       values
         ($1, 'reef', 0, 0, 0, 128, true, false, now()),
         ($1, 'swamp', 0, 0, 0, 128, true, false, now()),
         ($1, 'bazaar', 0, 0, 0, 128, false, false, now())`,
      [DAY_INDEX],
    );
    const pulse = await tick(db, START);
    expect(pulse.state.festivals).toEqual(["swamp", "reef"]);
  });

  it("leaves festivals out when no region is in festival", async () => {
    const pulse = await tick(db, START);
    expect(pulse.state.festivals).toBeUndefined();
  });

  it("keeps the rest of the pulse intact and never writes a per-player row", async () => {
    await db.query(
      `insert into public.bustle_region_days
         (day, biome, views, base_score, trend, bustle_byte, festival, quiet, created_at)
       values ($1, 'jungle', 0, 0, 0, 128, true, false, now())`,
      [DAY_INDEX],
    );
    const pulse = await tick(db, START);
    expect(pulse.state.festivals).toEqual(["jungle"]);
    const rows = await db.query<{ hour: string }>(
      "select hour from public.world_pulses order by hour",
    );
    expect(rows.rows).toHaveLength(1);
    expect(new Date(rows.rows[0]?.hour ?? 0).toISOString()).toBe(
      new Date(Math.floor(START / HOUR_MS) * HOUR_MS).toISOString(),
    );
  });

  it("caps the published festival regions at three, in WORLD_BIOMES order", async () => {
    for (const biome of ["highlands", "jungle", "reef", "caverns", "bazaar", "swamp"]) {
      await db.query(
        `insert into public.bustle_region_days
           (day, biome, views, base_score, trend, bustle_byte, festival, quiet, created_at)
         values ($1, $2, 0, 0, 0, 128, true, false, now())`,
        [DAY_INDEX, biome],
      );
    }
    const pulse = await tick(db, START);
    expect(pulse.state.festivals).toEqual(["swamp", "bazaar", "caverns"]);
  });

  it("still runs village_tick: prosperity crosses a stage on tick (0128 kept)", async () => {
    // Regression guard for the world_tick stack (0074 -> 0128 -> 0135): if a
    // rebuild drops the village_tick() call, prosperity never moves and this
    // village stays stage 0. 240 + 20 pending donations - ceil(240/48) decay
    // = 255, over the 250 stage-1 threshold.
    await db.query(
      `insert into public.villages
         (key, prosperity, fort, stage, pending_d, updated_hour, changed_hour)
       values ('festival-test-village', 240, 0, 0, 20, 0, 0)`,
    );
    const pulse = await tick(db, START);
    const rows = await db.query<{ prosperity: number; stage: number; pending_d: number }>(
      "select prosperity, stage, pending_d from public.villages where key = 'festival-test-village'",
    );
    expect(rows.rows[0]).toEqual({ prosperity: 255, stage: 1, pending_d: 0 });
    expect(pulse.state.villages?.some(([, stage]) => stage === 1)).toBe(true);
  });

  it("keeps 0074's chained weather-block seed (ADR-0220, ADR-0730)", async () => {
    // Tick in one 3-hour block, then the next block: the new block's seed must
    // be md5('wildweb:wxblock:v1:' || previous seed), not a fresh random seed.
    const first = await tick(db, START);
    const nextBlock = START + 3 * HOUR_MS;
    const second = await tick(db, nextBlock);
    expect(second.state.weather?.block).toBe((first.state.weather?.block ?? 0) + 1);
    const { createHash } = await import("node:crypto");
    const chained = createHash("md5")
      .update(`wildweb:wxblock:v1:${first.state.weather?.seed}`)
      .digest("hex");
    expect(second.state.weather?.seed).toBe(chained);
    expect(second.state.weather?.prev).toBe(first.state.weather?.seed);
  });
});
