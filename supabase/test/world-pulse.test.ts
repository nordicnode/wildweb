import type { PGlite } from "@electric-sql/pglite";
import { chainedBlockSeed } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

const USER_A = "11111111-1111-4111-8111-111111111111";
const HOUR_MS = 60 * 60 * 1000;
// 2027-01-01T12:00Z is hour index 499_092 and the first hour of a weather block.
const BASE = Date.UTC(2027, 0, 1, 12);
const BASE_HOUR = BASE / HOUR_MS;

interface Pulse {
  hour: number;
  seed: string;
  state: {
    v: number;
    weather: { block: number; seed: string; prev: string };
    day: { index: number; seed: string };
    activity: { attempts: number; catches: number };
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function tick(db: PGlite, nowMs: number): Promise<Pulse | null> {
  const res = await db.query<{ pulse: Pulse | null }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(nowMs)],
  );
  return res.rows[0]?.pulse ?? null;
}

async function pulseAt(db: PGlite, nowMs: number): Promise<Pulse | null> {
  const res = await db.query<{ pulse: Pulse | null }>(
    "select public.world_pulse_at($1::timestamptz) as pulse",
    [iso(nowMs)],
  );
  return res.rows[0]?.pulse ?? null;
}

async function count(db: PGlite): Promise<number> {
  const res = await db.query<{ n: number }>("select count(*)::int as n from public.world_pulses");
  return res.rows[0]?.n as number;
}

describe("world pulse (0009)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("writes one pulse per hour with a fresh 128-bit seed and the hour index", async () => {
    const pulse = await tick(db, BASE + 5 * 60 * 1000);
    expect(pulse?.hour).toBe(BASE_HOUR);
    expect(pulse?.seed).toMatch(/^[0-9a-f]{32}$/);
    expect(pulse?.state.v).toBe(1);
    expect(pulse?.state.weather).toEqual({
      block: Math.floor(BASE_HOUR / 3),
      seed: pulse?.seed,
      prev: pulse?.seed,
    });
    expect(pulse?.state.day).toEqual({ index: Math.floor(BASE_HOUR / 24), seed: pulse?.seed });
    expect(pulse?.state.activity).toEqual({ attempts: 0, catches: 0 });
    expect(await count(db)).toBe(1);
  });

  it("is idempotent within the hour: retries return the same row and write nothing", async () => {
    const first = await tick(db, BASE + 1000);
    const again = await tick(db, BASE + 59 * 60 * 1000);
    const third = await tick(db, BASE + 1000);
    expect(again).toEqual(first);
    expect(third).toEqual(first);
    expect(await count(db)).toBe(1);
    const next = await tick(db, BASE + HOUR_MS);
    expect(next?.hour).toBe(BASE_HOUR + 1);
    expect(next?.seed).not.toBe(first?.seed);
    expect(await count(db)).toBe(2);
  });

  it("carries the weather seed through a 3-hour block and chains the next block (ADR-0220)", async () => {
    const h0 = await tick(db, BASE);
    const h1 = await tick(db, BASE + HOUR_MS);
    const h2 = await tick(db, BASE + 2 * HOUR_MS);
    const h3 = await tick(db, BASE + 3 * HOUR_MS);
    expect(h1?.state.weather).toEqual(h0?.state.weather);
    expect(h2?.state.weather).toEqual(h0?.state.weather);
    expect(h3?.state.weather).toEqual({
      block: Math.floor(BASE_HOUR / 3) + 1,
      seed: chainedBlockSeed(h0?.state.weather.seed as string),
      prev: h0?.state.weather.seed,
    });
    // The hourly pulse seed stays fresh random; only the weather block chains.
    expect(h3?.seed).not.toBe(h3?.state.weather.seed);
  });

  it("chains the next block seed after an outage that skipped the block's first hour", async () => {
    const h0 = await tick(db, BASE);
    const late = await tick(db, BASE + 4 * HOUR_MS); // hour 1 of the next block
    expect(late?.state.weather.block).toBe(Math.floor(BASE_HOUR / 3) + 1);
    expect(late?.state.weather.seed).toBe(chainedBlockSeed(h0?.state.weather.seed as string));
    expect(late?.state.weather.prev).toBe(h0?.state.weather.seed);
  });

  it("carries the day seed through the UTC day and draws a new one at midnight", async () => {
    const noon = await tick(db, BASE);
    const evening = await tick(db, BASE + 11 * HOUR_MS);
    const midnight = await tick(db, BASE + 12 * HOUR_MS);
    expect(evening?.state.day).toEqual(noon?.state.day);
    expect(midnight?.state.day).toEqual({
      index: Math.floor(BASE_HOUR / 24) + 1,
      seed: midnight?.seed,
    });
  });

  it("never backfills an hour older than the newest pulse", async () => {
    await tick(db, BASE + 2 * HOUR_MS);
    expect(await tick(db, BASE)).toBeNull();
    expect(await count(db)).toBe(1);
  });

  it("keeps only the last 48 pulses", async () => {
    for (let h = 0; h < 60; h++) {
      await tick(db, BASE + h * HOUR_MS);
    }
    expect(await count(db)).toBe(48);
    const oldest = await db.query<{ hour: string }>(
      "select min(hour)::text as hour from public.world_pulses",
    );
    expect(Date.parse(oldest.rows[0]?.hour ?? "")).toBe(BASE + 12 * HOUR_MS);
    expect(await pulseAt(db, BASE + 11 * HOUR_MS)).toBeNull();
    expect((await pulseAt(db, BASE + 12 * HOUR_MS + 1234))?.hour).toBe(BASE_HOUR + 12);
  });

  it("reads a stored pulse by any time within its hour without creating one", async () => {
    const pulse = await tick(db, BASE);
    expect(await pulseAt(db, BASE + 30 * 60 * 1000)).toEqual(pulse);
    expect(await pulseAt(db, BASE + HOUR_MS)).toBeNull();
    expect(await count(db)).toBe(1);
  });

  it("counts the previous hour's catch attempts into the state", async () => {
    await createProfile(db, USER_A);
    const insert = (denKey: string, at: number, caught: boolean) =>
      db.query(
        `insert into public.encounter_attempts
           (player_id, den_key, slot_start, species_id, rarity, caught, attempted_at)
         values ($1, $2, $3::timestamptz, 'glowmoth', 'common', $4, $3::timestamptz)`,
        [USER_A, denKey, iso(at), caught],
      );
    await insert("wilds:caverns:0001", BASE - 30 * 60 * 1000, true);
    await insert("wilds:caverns:0002", BASE - 10 * 60 * 1000, false);
    await insert("wilds:caverns:0003", BASE - 2 * HOUR_MS, true); // too old
    await insert("wilds:caverns:0004", BASE + 60 * 1000, true); // this hour
    const pulse = await tick(db, BASE + 5 * 60 * 1000);
    expect(pulse?.state.activity).toEqual({ attempts: 2, catches: 1 });
  });

  it("closes the table and functions to clients (RLS on, service role only)", async () => {
    await tick(db, BASE);
    await db.exec("set role authenticated");
    try {
      await expect(db.query("select * from public.world_pulses")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(db.query("select public.world_tick(now())")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(db.query("select public.world_pulse_at(now())")).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await db.exec("reset role");
    }
    await db.exec("set role anon");
    try {
      await expect(db.query("select * from public.world_pulses")).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await db.exec("reset role");
    }
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where oid = 'public.world_pulses'::regclass",
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(true);
  });

  it("rejects malformed rows", async () => {
    await expect(
      db.query(
        "insert into public.world_pulses (hour, seed, state) values ($1::timestamptz, 'nothex', '{}')",
        [iso(BASE)],
      ),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      db.query(
        `insert into public.world_pulses (hour, seed, state) values ($1::timestamptz, '${"a".repeat(32)}', '{}')`,
        [iso(BASE + 1000)],
      ),
    ).rejects.toThrow(/check constraint/i);
  });
});
