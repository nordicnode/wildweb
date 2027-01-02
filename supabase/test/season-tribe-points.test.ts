import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0156 (ADR-0587, task #163): the Season Victor is decided by
// season points banked hour by hour, not by one den-strength snapshot at
// the end. world_tick adds each tribe's hourly strength share (x100, so a
// 60% hour banks 60 points), times 1.5 for a tribe under 25% share during
// the final 72 hours only. Archive and season_state rank by the points.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const T0 = Date.UTC(2027, 0, 4, 0, 0); // Season 1 starts
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const END = T0 + 28 * DAY;
const at = (ms: number) => new Date(ms).toISOString();

async function seedDen(
  db: PGlite,
  domain: string,
  tribe: string,
  owner: string,
  postedAt: number,
): Promise<void> {
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, 'jungle', $2, 0, $3::timestamptz) on conflict (domain) do update set owner_tribe = excluded.owner_tribe",
    [domain, tribe, at(postedAt)],
  );
  const creature = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, status, is_starter) values ($1, 'bognewt', $2::jsonb, 'posted', false) returning id",
    [owner, JSON.stringify({ vigor: 4, bite: 2, guard: 10, wits: 2 })],
  );
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
    [domain, creature.rows[0]?.id, owner, at(postedAt)],
  );
}

async function points(db: PGlite, season = 1): Promise<Map<string, number>> {
  const res = await db.query<{ tribe: string; points: string }>(
    "select tribe, points::text as points from public.season_tribe_points where season = $1",
    [season],
  );
  return new Map(res.rows.map((row) => [row.tribe, Number(row.points)]));
}

describe("0156 season tribe points", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, A, "Ada");
    await createProfile(db, B, "Bo");
    await createProfile(db, C, "Cy");
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [A]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [B]);
    await db.query("update public.profiles set tribe_id = 'tidewalkers' where id = $1", [C]);
    await db.query("select public.season_apply_tick($1::timestamptz)", [at(T0)]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("a tribe that leads for 27 days and loses only the last hour still wins", async () => {
    // Mossborn holds 3 of 4 equal dens (75% share) for 27 days of hourly
    // accrual; guards are re-posted daily so the 72 h fade never bites.
    for (let i = 0; i < 3; i++) await seedDen(db, `m${i}.example`, "mossborn", A, T0);
    await seedDen(db, "e0.example", "emberclaw", B, T0);
    await db.exec(`
      do $$
      declare h int;
      begin
        for h in 1..${27 * 24} loop
          if h % 24 = 1 then
            update public.den_guards
               set posted_at = timestamptz '${at(T0)}' + make_interval(hours => h);
          end if;
          perform public.season_points_tick(
            timestamptz '${at(T0)}' + make_interval(hours => h));
        end loop;
      end $$;
    `);
    const banked = await points(db);
    expect(banked.get("mossborn")).toBeGreaterThan((banked.get("emberclaw") ?? 0) * 2);

    // The last hour flips every den to Emberclaw: the end snapshot is now
    // 100% Emberclaw, which used to decide the whole season.
    await db.query("update public.dens set owner_tribe = 'emberclaw'");
    await db.query("update public.den_guards set posted_at = $1::timestamptz", [at(END - HOUR)]);
    await db.query("select public.season_points_tick($1::timestamptz)", [at(END - HOUR)]);
    await db.query("update public.profiles set renown = 10");

    const tick = await db.query<{ r: { archived: number[] } }>(
      "select public.season_apply_tick($1::timestamptz) as r",
      [at(END)],
    );
    expect(tick.rows[0]?.r.archived).toEqual([1]);
    const archive = await db.query<{
      winner_tribe: string | null;
      scores: { tribes: Array<{ tribe: string; score: number; shareBp: number }> };
    }>("select winner_tribe, scores from public.seasons where number = 1");
    expect(archive.rows[0]?.winner_tribe).toBe("mossborn");
    expect(archive.rows[0]?.scores.tribes[0]?.tribe).toBe("mossborn");
    const titles = await db.query<{ titles: string[] }>(
      "select public.player_titles_list($1) as titles",
      [A],
    );
    expect(titles.rows[0]?.titles).toContain("Season 1 Victor");
    // 648 hourly accruals in pglite.
  }, 60_000);

  it("applies the underdog x1.5 only in the final 72 hours, only under 25% share", async () => {
    // 4 Mossborn dens vs 1 Emberclaw: shares 80% / 20% (underdog).
    for (let i = 0; i < 4; i++) await seedDen(db, `m${i}.example`, "mossborn", A, END - 80 * HOUR);
    await seedDen(db, "e0.example", "emberclaw", B, END - 80 * HOUR);

    // One hour before the final 72 h: plain shares, no multiplier.
    await db.query("update public.den_guards set posted_at = $1::timestamptz", [
      at(END - 73 * HOUR),
    ]);
    await db.query("select public.season_points_tick($1::timestamptz)", [at(END - 73 * HOUR)]);
    let banked = await points(db);
    expect(banked.get("emberclaw")).toBeCloseTo(20, 5);
    expect(banked.get("mossborn")).toBeCloseTo(80, 5);

    // Inside the final 72 h the underdog hour banks 20 x 1.5; the leader's
    // hour is unchanged.
    await db.query("update public.den_guards set posted_at = $1::timestamptz", [
      at(END - 72 * HOUR),
    ]);
    await db.query("select public.season_points_tick($1::timestamptz)", [at(END - 72 * HOUR)]);
    banked = await points(db);
    expect(banked.get("emberclaw")).toBeCloseTo(20 + 30, 5);
    expect(banked.get("mossborn")).toBeCloseTo(160, 5);
  });

  it("world_tick banks the hour once and never twice for the same hour", async () => {
    await seedDen(db, "m0.example", "mossborn", A, T0 + DAY);
    await seedDen(db, "e0.example", "emberclaw", B, T0 + DAY);
    await db.query("select public.world_tick($1::timestamptz)", [at(T0 + DAY + 5 * 60_000)]);
    const once = await points(db);
    expect(once.get("mossborn")).toBeCloseTo(50, 5);
    expect(once.get("emberclaw")).toBeCloseTo(50, 5);
    // Same hour again: the pulse already exists, nothing more is banked.
    await db.query("select public.world_tick($1::timestamptz)", [at(T0 + DAY + 40 * 60_000)]);
    const twice = await points(db);
    expect(twice.get("mossborn")).toBeCloseTo(50, 5);
    // Next hour banks again.
    await db.query("select public.world_tick($1::timestamptz)", [at(T0 + DAY + HOUR)]);
    const next = await points(db);
    expect(next.get("mossborn")).toBeCloseTo(100, 5);
  });

  it("season_state ranks by banked points, not live den strength", async () => {
    // Mossborn holds every den right now, but Emberclaw banked more points.
    await seedDen(db, "m0.example", "mossborn", A, T0 + DAY);
    await db.query(
      "insert into public.season_tribe_points (season, tribe, points) values (1, 'emberclaw', 900), (1, 'mossborn', 300)",
    );
    const res = await db.query<{
      state: { tribes: Array<{ tribe: string; score: number; shareBp: number }> };
    }>("select public.season_state($1::timestamptz) as state", [at(T0 + DAY)]);
    const tribes = res.rows[0]?.state.tribes ?? [];
    expect(tribes[0]).toEqual({ tribe: "emberclaw", score: 900, shareBp: 7500 });
    expect(tribes[1]).toEqual({ tribe: "mossborn", score: 300, shareBp: 2500 });
    // Every tribe is listed, even one with nothing banked yet.
    expect(tribes.map((t) => t.tribe)).toContain("tidewalkers");
  });

  it("banks nothing before the season opens or after it ends", async () => {
    await seedDen(db, "m0.example", "mossborn", A, T0 - DAY);
    await db.query("select public.season_points_tick($1::timestamptz)", [at(T0 - HOUR)]);
    await db.query("update public.den_guards set posted_at = $1::timestamptz", [at(END)]);
    await db.query("select public.season_points_tick($1::timestamptz)", [at(END)]);
    expect((await points(db)).size).toBe(0);
    expect((await points(db, 2)).size).toBe(0);
  });

  it("keeps season_tribe_points closed to public, anon and authenticated", async () => {
    const priv = await db.query<{ pub: boolean }>(
      "select has_table_privilege('public', 'public.season_tribe_points', 'select') as pub",
    );
    expect(priv.rows[0]?.pub).toBe(false);
    await db.exec("set role anon");
    try {
      await expect(db.query("select * from public.season_tribe_points")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        db.query("select public.season_points_tick($1::timestamptz)", [at(T0 + DAY)]),
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await db.exec("reset role");
    }
  });
});
