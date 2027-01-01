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
  state: { festivals?: string[] };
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
});
