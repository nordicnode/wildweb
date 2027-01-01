import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0089 (ADR-0361): the season rollover also resets the weekly track.
// A tally written on the old season's last Sunday must not hand the new season
// its biomes, and the finished season's daily Renown rows are pruned. Titles
// and prestige are trophies and stay.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const DAY_MS = 86_400_000;
const T0 = Date.UTC(2027, 0, 4, 0, 0); // Season 1 starts, a Monday
const SEASON_2 = T0 + 28 * DAY_MS; // Season 2 starts, a Monday
const at = (ms: number) => new Date(ms).toISOString();

async function tick(db: PGlite, nowMs: number) {
  const res = await db.query<{ r: { season: number; started: boolean; archived: number[] } }>(
    "select public.season_apply_tick($1::timestamptz) as r",
    [at(nowMs)],
  );
  return res.rows[0]?.r;
}

async function seedDen(
  db: PGlite,
  domain: string,
  biome: string,
  tribe: string,
  owner: string,
  postedAt: number,
): Promise<void> {
  await db.query(
    "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, $2, $3, 0, $4::timestamptz) on conflict (domain) do update set owner_tribe = excluded.owner_tribe, biome = excluded.biome",
    [domain, biome, tribe, at(postedAt)],
  );
  const creature = await db.query<{ id: string }>(
    "insert into public.creatures (owner_id, species_id, stats, status, is_starter) values ($1, 'bognewt', $2::jsonb, 'posted', false) returning id",
    [owner, JSON.stringify({ vigor: 4, bite: 2, guard: 10, wits: 2 })],
  );
  const id = creature.rows[0]?.id as string;
  await db.query(
    "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
    [domain, id, owner, at(postedAt)],
  );
}

describe("0089 season rollover", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, A, "Ada");
    await createProfile(db, B, "Bo");
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [A]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [B]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("clears the new season's opening week of biome control and prunes old Renown days", async () => {
    await tick(db, T0);
    await seedDen(db, "a.example", "jungle", "mossborn", A, SEASON_2 - 2 * 3_600_000);
    await seedDen(db, "b.example", "swamp", "mossborn", A, SEASON_2 - 2 * 3_600_000);
    await seedDen(db, "c.example", "jungle", "emberclaw", B, SEASON_2 - 2 * 3_600_000);
    await db.query("update public.profiles set renown = 100 where id = $1", [A]);
    await db.query("update public.profiles set renown = 50 where id = $1", [B]);
    await db.query(
      "insert into public.season_renown_days (player_id, day, renown) values ($1, '2027-01-05', 60), ($1, '2027-01-30', 40)",
      [A],
    );

    // The last Sunday of season 1 tallies the opening week of season 2.
    const tally = await db.query<{ r: { weekStart: string; written: number } }>(
      "select public.biome_control_tally($1::timestamptz) as r",
      [at(SEASON_2 - 3_600_000)],
    );
    expect(tally.rows[0]?.r.written).toBeGreaterThan(0);
    const before = await db.query<{ n: number }>(
      "select count(*)::int as n from public.biome_control where week_start >= '2027-02-01'",
    );
    expect(before.rows[0]?.n).toBeGreaterThan(0);

    const rolled = await tick(db, SEASON_2);
    expect(rolled).toMatchObject({ season: 2, started: true, archived: [1] });

    const control = await db.query<{ n: number }>(
      "select count(*)::int as n from public.biome_control where week_start >= '2027-02-01'",
    );
    expect(control.rows[0]?.n).toBe(0);
    const keptControl = await db.query<{ n: number }>(
      "select count(*)::int as n from public.biome_control",
    );
    expect(keptControl.rows[0]?.n).toBe(0);

    const days = await db.query<{ n: number }>(
      "select count(*)::int as n from public.season_renown_days",
    );
    expect(days.rows[0]?.n).toBe(0);
    const renown = await db.query<{ renown: number }>(
      "select renown from public.profiles where id = $1",
      [A],
    );
    expect(renown.rows[0]?.renown).toBe(0);

    // Titles and prestige earned in season 1 are trophies and stay.
    const titles = await db.query<{ kind: string }>(
      "select kind from public.player_titles where player_id = $1 and season_number = 1 order by kind",
      [A],
    );
    expect(titles.rows.map((r) => r.kind)).toEqual(["champion", "veteran", "victor"]);
    const prestige = await db.query<{ prestige: number }>(
      "select prestige from public.profiles where id = $1",
      [A],
    );
    expect(prestige.rows[0]?.prestige).toBeGreaterThanOrEqual(2);
  });

  it("leaves the running week's control alone on a mid-season tick", async () => {
    await tick(db, T0);
    const mid = T0 + 10 * DAY_MS;
    const week = "2027-01-11";
    await db.query(
      "insert into public.biome_control (week_start, biome, tribe, score, share_bp, tallied_at) values ($1, 'jungle', 'mossborn', 12, 9000, $2::timestamptz)",
      [week, at(T0 + 6 * DAY_MS)],
    );
    await db.query(
      "insert into public.season_renown_days (player_id, day, renown) values ($1, '2027-01-11', 30)",
      [A],
    );
    const again = await tick(db, mid);
    expect(again?.started).toBe(false);
    const control = await db.query<{ n: number }>(
      "select count(*)::int as n from public.biome_control where week_start = $1",
      [week],
    );
    expect(control.rows[0]?.n).toBe(1);
    const days = await db.query<{ n: number }>(
      "select count(*)::int as n from public.season_renown_days where day = '2027-01-11'",
    );
    expect(days.rows[0]?.n).toBe(1);
  });
});
