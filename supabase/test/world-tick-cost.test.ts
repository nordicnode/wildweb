import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

// Backlog B-13 (ADR-0360): the hourly cron's `world_tick` cost with 10,000
// dens. The day's first tick runs the daily den yield over every claimed den;
// every other hour skips it, and a repeat tick for the same hour is cached.
// PGlite is not Postgres, so the numbers are a proxy and the bounds are loose:
// what the test defends is that no tick path turns into a runaway.

const HOUR_MS = 60 * 60 * 1000;
const BASE = Date.UTC(2027, 0, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const hourIndex = (ms: number) => Math.floor(ms / HOUR_MS);
const DENS = 10_000;
const GUARDED_DENS = 1_000;
const OWNERS = 500;

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await work();
  return { value, ms: performance.now() - started };
}

interface Pulse {
  hour: number;
  state: Record<string, unknown>;
}

async function tick(db: PGlite, atMs: number): Promise<Pulse | null> {
  const res = await db.query<{ pulse: Pulse | null }>(
    "select public.world_tick($1::timestamptz) as pulse",
    [iso(atMs)],
  );
  return res.rows[0]?.pulse ?? null;
}

async function seedWorld(db: PGlite): Promise<void> {
  await db.exec(`
    insert into auth.users (id)
      select gen_random_uuid() from generate_series(1, ${OWNERS});
    insert into public.profiles (id, display_name)
      select id, 'Owner ' || left(id::text, 6) from auth.users;
    insert into public.dens (domain, biome, owner_tribe, strength, updated_at)
      select 'den' || g || '.test',
             (array['swamp','bazaar','caverns','reef','jungle','highlands'])[1 + (g % 6)],
             (array['mossborn','emberclaw','tidewalkers'])[1 + (g % 3)],
             10,
             '${iso(BASE - 10 * HOUR_MS)}'::timestamptz
        from generate_series(1, ${DENS}) g;
    insert into public.creatures (owner_id, species_id, stats)
      select p.id, 'bognewt', '{"vigor":4,"bite":2,"guard":10,"wits":2}'::jsonb
        from public.profiles p
        cross join generate_series(1, 2) n;
    with den as (
      select domain, row_number() over (order by domain) as rn
        from public.dens
       where owner_tribe is not null
       order by domain
       limit ${GUARDED_DENS}
    ), creature as (
      select id, owner_id, row_number() over (order by id) as rn from public.creatures
    )
    insert into public.den_guards (den_domain, creature_id, player_id, posted_at)
      select den.domain, creature.id, creature.owner_id, '${iso(BASE - HOUR_MS)}'::timestamptz
        from den
        join creature on creature.rn = den.rn;
  `);
}

describe("world_tick cost with 10,000 dens (backlog B-13, ADR-0360)", () => {
  let db: PGlite;
  let seedMs = 0;

  beforeAll(async () => {
    db = await createTestDb();
    const seeded = await timed(() => seedWorld(db));
    seedMs = seeded.ms;
  }, 300_000);

  afterAll(async () => {
    await db?.close();
  });

  it("seeds 10,000 claimed dens with 1,000 guards", async () => {
    const dens = await db.query<{ n: number }>("select count(*)::int as n from public.dens");
    const guards = await db.query<{ n: number }>(
      "select count(*)::int as n from public.den_guards",
    );
    expect(dens.rows[0]?.n).toBe(DENS);
    expect(guards.rows[0]?.n).toBe(GUARDED_DENS);
    expect(seedMs).toBeLessThan(120_000);
  });

  it("runs the day's first tick (daily yield over every den) inside the budget", async () => {
    const first = await timed(() => tick(db, BASE));
    const pulse = first.value;
    expect(pulse).not.toBeNull();
    expect(pulse?.hour).toBe(hourIndex(BASE));
    expect(first.ms).toBeLessThan(30_000);
    const size = JSON.stringify(pulse).length;
    expect(size).toBeLessThan(16_000);
    console.log(
      `[world_tick cost] day-boundary tick with ${DENS} dens: ${first.ms.toFixed(0)} ms, pulse ${size} bytes`,
    );
  });

  it("skips the yield on the next hour and stays cheap", async () => {
    const runs = await db.query<{ n: number }>(
      "select count(*)::int as n from public.den_yield_runs",
    );
    expect(runs.rows[0]?.n).toBe(1);
    const second = await timed(() => tick(db, BASE + HOUR_MS));
    expect(second.value?.hour).toBe(hourIndex(BASE + HOUR_MS));
    expect(second.ms).toBeLessThan(10_000);
    console.log(`[world_tick cost] next-hour tick: ${second.ms.toFixed(0)} ms`);
  });

  it("returns the cached pulse on a repeat tick for the same hour", async () => {
    const repeated = await timed(() => tick(db, BASE));
    expect(repeated.value?.hour).toBe(hourIndex(BASE));
    expect(repeated.ms).toBeLessThan(500);
    console.log(`[world_tick cost] cached repeat tick: ${repeated.ms.toFixed(0)} ms`);
  });

  it("stays inside the hourly budget over a full day of ticks (24 ticks, one yield run)", async () => {
    const started = performance.now();
    for (let hour = 2; hour < 26; hour++) {
      const pulse = await tick(db, BASE + hour * HOUR_MS);
      expect(pulse, `hour +${hour}`).not.toBeNull();
    }
    const dayMs = performance.now() - started;
    const runs = await db.query<{ n: number }>(
      "select count(*)::int as n from public.den_yield_runs",
    );
    expect(runs.rows[0]?.n).toBe(2);
    // The free Supabase tier's shared CPU and the Worker cron leave minutes,
    // not hours, for one hourly tick: the whole day must stay well inside one
    // minute of database work on this proxy.
    expect(dayMs).toBeLessThan(60_000);
    console.log(
      `[world_tick cost] ${24} further hours (one yield run): ${dayMs.toFixed(0)} ms (${(dayMs / 24).toFixed(0)} ms/tick)`,
    );
  });
});
