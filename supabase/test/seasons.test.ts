import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0053 (ADR-0161): seasons v1. Weekly clock, Renown with a daily cap,
// land-rush reset at season start, archive and rewards at season end.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const T0 = Date.UTC(2027, 0, 4, 0, 0); // Season 1 starts
const at = (ms: number) => new Date(ms).toISOString();

async function seedDen(
  db: PGlite,
  domain: string,
  biome: string,
  tribe: string,
  owner: string,
  postedAt = T0,
): Promise<string> {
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
  return id;
}

async function stateAt(db: PGlite, now: number) {
  const res = await db.query<{ state: Record<string, unknown> }>(
    "select public.season_state($1::timestamptz) as state",
    [at(now)],
  );
  return res.rows[0]?.state as {
    number: number;
    startsAt: string;
    endsAt: string;
    phase: string;
    renownDailyCap: number;
    tribes: Array<{ tribe: string; score: number; shareBp: number }>;
    top: Array<{ name: string; renown: number; tribe: string | null }>;
    archive: Array<{ number: number; winnerTribe: string | null }>;
  };
}

describe("0053 seasons", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, A, "Ada");
    await createProfile(db, B, "Bo");
    await createProfile(db, C, "Cy");
    await db.query("update public.profiles set tribe_id = 'mossborn' where id = $1", [A]);
    await db.query("update public.profiles set tribe_id = 'emberclaw' where id = $1", [B]);
    await db.query("update public.profiles set tribe_id = 'tidewalkers' where id = $1", [C]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("numbers seasons from the anchor and knows the land rush and final 72 hours", async () => {
    const start = await stateAt(db, T0 + 60_000);
    expect(start.number).toBe(1);
    expect(start.phase).toBe("land-rush");
    expect(start.renownDailyCap).toBe(60);
    const mid = await stateAt(db, T0 + 10 * 86_400_000);
    expect(mid.phase).toBe("open");
    const final = await stateAt(db, T0 + 28 * 86_400_000 - 3_600_000);
    expect(final.phase).toBe("final-72h");
    const next = await stateAt(db, T0 + 28 * 86_400_000 + 1000);
    expect(next.number).toBe(2);
    expect(Date.parse(next.startsAt)).toBe(T0 + 28 * 86_400_000);
    // Before the anchor the season has not started yet.
    const before = await stateAt(db, T0 - 2 * 86_400_000);
    expect(before.number).toBe(1);
    expect(before.phase).toBe("upcoming");
  });

  it("does not open the season or reset anything before the anchor", async () => {
    await seedDen(db, "a.example", "jungle", "mossborn", A);
    await db.query("update public.profiles set renown = 25 where id = $1", [A]);
    const tick = await db.query<{ r: { started: boolean; archived: number[] } }>(
      "select public.season_apply_tick($1::timestamptz) as r",
      [at(T0 - 3 * 86_400_000)],
    );
    expect(tick.rows[0]?.r.started).toBe(false);
    expect(tick.rows[0]?.r.archived).toEqual([]);
    const den = await db.query<{ owner_tribe: string | null }>(
      "select owner_tribe from public.dens where domain = 'a.example'",
    );
    expect(den.rows[0]?.owner_tribe).toBe("mossborn");
    const guard = await db.query<{ n: number }>(
      "select count(*)::int as n from public.den_guards",
    );
    expect(guard.rows[0]?.n).toBe(1);
    const profile = await db.query<{ renown: number }>(
      "select renown from public.profiles where id = $1",
      [A],
    );
    expect(profile.rows[0]?.renown).toBe(25);
    const seasons = await db.query<{ n: number }>(
      "select count(*)::int as n from public.seasons",
    );
    expect(seasons.rows[0]?.n).toBe(0);
  });

  it("adds Renown with a 60-a-day cap and resets the day at UTC midnight", async () => {
    const day1 = T0 + 10 * 3_600_000;
    const first = await db.query<{ n: number }>(
      "select public.season_add_renown($1, 40, $2::timestamptz) as n",
      [A, at(day1)],
    );
    const second = await db.query<{ n: number }>(
      "select public.season_add_renown($1, 30, $2::timestamptz) as n",
      [A, at(day1 + 1000)],
    );
    const third = await db.query<{ n: number }>(
      "select public.season_add_renown($1, 30, $2::timestamptz) as n",
      [A, at(day1 + 2000)],
    );
    const nextDay = await db.query<{ n: number }>(
      "select public.season_add_renown($1, 30, $2::timestamptz) as n",
      [A, at(T0 + 25 * 3_600_000)],
    );
    expect(first.rows[0]?.n).toBe(40);
    expect(second.rows[0]?.n).toBe(20);
    expect(third.rows[0]?.n).toBe(0);
    expect(nextDay.rows[0]?.n).toBe(30);
    const profile = await db.query<{ renown: number }>(
      "select renown from public.profiles where id = $1",
      [A],
    );
    expect(profile.rows[0]?.renown).toBe(90);
    // Unknown players grant nothing.
    const ghost = await db.query<{ n: number }>(
      "select public.season_add_renown('99999999-9999-4999-8999-999999999999', 10, $1::timestamptz) as n",
      [at(day1)],
    );
    expect(ghost.rows[0]?.n).toBe(0);
  });

  it("opens season 1 with a land-rush reset of dens, guards and Renown", async () => {
    const creatureId = await seedDen(db, "a.example", "jungle", "mossborn", A);
    await db.query("update public.profiles set renown = 25 where id = $1", [A]);
    const tick = await db.query<{ r: { season: number; started: boolean; archived: number[] } }>(
      "select public.season_apply_tick($1::timestamptz) as r",
      [at(T0)],
    );
    expect(tick.rows[0]?.r).toEqual({ season: 1, started: true, archived: [] });
    const den = await db.query<{ owner_tribe: string | null; strength: number }>(
      "select owner_tribe, strength from public.dens where domain = 'a.example'",
    );
    expect(den.rows[0]?.owner_tribe).toBeNull();
    expect(Number(den.rows[0]?.strength)).toBe(0);
    const guards = await db.query<{ n: number }>(
      "select count(*)::int as n from public.den_guards",
    );
    expect(guards.rows[0]?.n).toBe(0);
    const creature = await db.query<{ status: string }>(
      "select status from public.creatures where id = $1",
      [creatureId],
    );
    expect(creature.rows[0]?.status).toBe("home");
    const profile = await db.query<{ renown: number }>(
      "select renown from public.profiles where id = $1",
      [A],
    );
    expect(profile.rows[0]?.renown).toBe(0);
    // Idempotent on the same season.
    const again = await db.query<{ r: { started: boolean } }>(
      "select public.season_apply_tick($1::timestamptz) as r",
      [at(T0 + 3_600_000)],
    );
    expect(again.rows[0]?.r.started).toBe(false);
  });

  it("archives a finished season with a winner, titles and prestige stars", async () => {
    await db.query("select public.season_apply_tick($1::timestamptz)", [at(T0)]);
    // Standings during season 1: Mossborn holds two dens, Emberclaw one.
    const season2Start = T0 + 28 * 86_400_000;
    await seedDen(db, "a.example", "jungle", "mossborn", A, season2Start - 3_600_000);
    await seedDen(db, "b.example", "swamp", "mossborn", A, season2Start - 3_600_000);
    await seedDen(db, "c.example", "jungle", "emberclaw", B, season2Start - 3_600_000);
    await db.query("update public.profiles set renown = 100 where id = $1", [A]);
    await db.query("update public.profiles set renown = 80 where id = $1", [B]);
    await db.query("update public.profiles set renown = 10 where id = $1", [C]);

    const season2 = season2Start;
    const tick = await db.query<{ r: { season: number; started: boolean; archived: number[] } }>(
      "select public.season_apply_tick($1::timestamptz) as r",
      [at(season2)],
    );
    expect(tick.rows[0]?.r.season).toBe(2);
    expect(tick.rows[0]?.r.archived).toEqual([1]);

    const archive = await db.query<{
      winner_tribe: string | null;
      archived_at: string | null;
      scores: { tribes: Array<{ tribe: string; score: number }> };
    }>("select winner_tribe, archived_at, scores from public.seasons where number = 1");
    expect(archive.rows[0]?.archived_at).not.toBeNull();
    expect(archive.rows[0]?.winner_tribe).toBe("mossborn");
    expect(archive.rows[0]?.scores.tribes[0]?.tribe).toBe("mossborn");

    const titlesA = await db.query<{ titles: string[] }>(
      "select public.player_titles_list($1) as titles",
      [A],
    );
    expect(titlesA.rows[0]?.titles).toContain("Season 1 Explorer");
    expect(titlesA.rows[0]?.titles).toContain("Season 1 Victor");
    expect(titlesA.rows[0]?.titles).toContain("Season 1 Champion");
    const titlesB = await db.query<{ titles: string[] }>(
      "select public.player_titles_list($1) as titles",
      [B],
    );
    expect(titlesB.rows[0]?.titles).not.toContain("Season 1 Victor");
    expect(titlesB.rows[0]?.titles).toContain("Season 1 Champion");

    // Prestige: victor (+1) and champion (+1) for A; champion only (+1) for B.
    const prestige = await db.query<{ id: string; prestige: number }>(
      "select id, prestige from public.profiles order by id",
    );
    const byId = new Map(prestige.rows.map((row) => [row.id, row.prestige]));
    expect(byId.get(A)).toBe(2);
    expect(byId.get(B)).toBe(1);
    expect(byId.get(C)).toBe(1);

    // Season 2 started with a reset: dens unowned again, Renown back to zero.
    const dens = await db.query<{ n: number }>(
      "select count(*)::int as n from public.dens where owner_tribe is not null",
    );
    expect(dens.rows[0]?.n).toBe(0);
    const renown = await db.query<{ n: number }>(
      "select coalesce(sum(renown), 0)::int as n from public.profiles",
    );
    expect(renown.rows[0]?.n).toBe(0);
    // season_state exposes the archive and the fresh season.
    const state = await stateAt(db, season2 + 3_600_000);
    expect(state.number).toBe(2);
    expect(state.phase).toBe("land-rush");
    expect(state.archive[0]).toMatchObject({ number: 1, winnerTribe: "mossborn" });
  });

  it("keeps seasons tables closed to anon and authenticated", async () => {
    await db.exec("set role anon");
    try {
      await expect(db.query("select * from public.seasons")).rejects.toThrow(/permission denied/i);
      await expect(db.query("select * from public.player_titles")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        db.query("select public.season_state($1::timestamptz)", [at(T0)]),
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await db.exec("reset role");
    }
  });
});
