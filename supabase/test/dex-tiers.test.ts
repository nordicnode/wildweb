import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, STATS } from "./helpers";

// Dex tiers (0055, ADR-0165): per player and species, recorded from real
// events (catch, hatch, breed) and returned by player_dex_list.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T12:10:00Z";
const SLOT = "2027-01-01T12:00:00Z";

interface TierRow {
  species_id: string;
  times_seen: number;
  times_caught: number;
  owned: number;
  variant: boolean;
  night: boolean;
  weathers: string[];
  bred: boolean;
}

async function note(
  db: PGlite,
  options: {
    user?: string;
    species?: string;
    variant?: boolean;
    night?: boolean;
    weather?: string | null;
    bred?: boolean;
  } = {},
): Promise<string> {
  const res = await db.query<{ result: { outcome: string } }>(
    `select public.note_dex_tier($1, $2, $3, $4, $5, $6, $7::timestamptz) as result`,
    [
      options.user ?? USER_A,
      options.species ?? "bognewt",
      options.variant ?? false,
      options.night ?? false,
      options.weather === undefined ? null : options.weather,
      options.bred ?? false,
      T0,
    ],
  );
  return res.rows[0]?.result.outcome as string;
}

async function dexList(db: PGlite, user = USER_A): Promise<TierRow[]> {
  const res = await db.query<TierRow>("select * from public.player_dex_list($1)", [user]);
  return res.rows;
}

describe("dex tiers (0055)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
  });

  afterEach(async () => {
    await db.close();
  });

  it("records each tier and never unsets one", async () => {
    expect(await note(db, { variant: true, weather: "drizzle" })).toBe("ok");
    expect(await note(db, { night: true, weather: "clear" })).toBe("ok");
    expect(await note(db, { bred: true })).toBe("ok");

    const rows = await db.query<{
      variant: boolean;
      night: boolean;
      weathers: string[];
      bred: boolean;
    }>("select variant, night, weathers, bred from public.player_dex_tiers where player_id = $1", [
      USER_A,
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toEqual({
      variant: true,
      night: true,
      weathers: ["clear", "drizzle"],
      bred: true,
    });

    // A later empty event keeps the flags.
    expect(await note(db, {})).toBe("ok");
    const again = await db.query<{
      variant: boolean;
      night: boolean;
      weathers: string[];
      bred: boolean;
    }>("select variant, night, weathers, bred from public.player_dex_tiers where player_id = $1", [
      USER_A,
    ]);
    expect(again.rows[0]).toEqual({
      variant: true,
      night: true,
      weathers: ["clear", "drizzle"],
      bred: true,
    });
  });

  it("keeps players and species apart", async () => {
    await note(db, { user: USER_A, species: "bognewt", variant: true });
    await note(db, { user: USER_B, species: "bognewt", night: true });
    await note(db, { user: USER_A, species: "glowmoth", bred: true });

    const a = await db.query<{
      species_id: string;
      variant: boolean;
      night: boolean;
      bred: boolean;
    }>(
      "select species_id, variant, night, bred from public.player_dex_tiers where player_id = $1 order by species_id",
      [USER_A],
    );
    expect(a.rows).toEqual([
      { species_id: "bognewt", variant: true, night: false, bred: false },
      { species_id: "glowmoth", variant: false, night: false, bred: true },
    ]);
    const b = await db.query<{ variant: boolean; night: boolean }>(
      "select variant, night from public.player_dex_tiers where player_id = $1",
      [USER_B],
    );
    expect(b.rows).toEqual([{ variant: false, night: true }]);
  });

  it("rejects unknown profiles, empty species ids and malformed weather ids", async () => {
    expect(await note(db, { user: "99999999-9999-4999-8999-999999999999" })).toBe(
      "profile_missing",
    );
    expect(await note(db, { species: "" })).toBe("invalid");
    expect(await note(db, { species: "Bog Newt!" })).toBe("invalid");
    expect(await note(db, { weather: "drizzle rain" })).toBe("invalid");
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from public.player_dex_tiers",
    );
    expect(rows.rows[0]?.n).toBe(0);
  });

  it("returns the tier columns from player_dex_list beside the caught species", async () => {
    // A real catch through attempt_catch, then the Worker's tier note.
    await db.query(
      `select public.attempt_catch($1, 'wilds:swamp:1234', $2::timestamptz, 'bognewt', 'common', true, $3::jsonb, 1, $4::timestamptz, 30, 200)`,
      [USER_A, SLOT, STATS, T0],
    );
    await note(db, { variant: true, night: true, weather: "drizzle" });

    const rows = await dexList(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      species_id: "bognewt",
      times_seen: 1,
      times_caught: 1,
      owned: 1,
      variant: true,
      night: true,
      weathers: ["drizzle"],
      bred: false,
    });

    // A species owned with no tier row reads as all false / empty.
    await db.query(
      "insert into public.creatures (owner_id, species_id, stats, care, is_starter) values ($1, 'glowmoth', $2::jsonb, 0, false)",
      [USER_A, STATS],
    );
    const withOwned = await dexList(db);
    expect(withOwned.find((row) => row.species_id === "glowmoth")).toMatchObject({
      owned: 1,
      times_seen: 0,
      variant: false,
      night: false,
      weathers: [],
      bred: false,
    });
    // Another player sees none of it.
    expect(await dexList(db, USER_B)).toEqual([]);
  });

  it("keeps the table and the functions service-role only", async () => {
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where relname = 'player_dex_tiers'",
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(true);

    const grants = await db.query<{ fn: string; role: string; allowed: boolean }>(
      `select p.proname as fn, r.role, has_function_privilege(r.role, p.oid, 'execute') as allowed
         from pg_proc p, (values ('anon'), ('authenticated'), ('service_role')) as r(role)
        where p.proname in ('note_dex_tier', 'player_dex_list')`,
    );
    expect(grants.rows).toHaveLength(6);
    for (const row of grants.rows) {
      expect(row.allowed, `${row.fn} for ${row.role}`).toBe(row.role === "service_role");
    }

    const tableGrants = await db.query<{ role: string; allowed: boolean }>(
      `select r.role, has_table_privilege(r.role, 'public.player_dex_tiers', 'select') as allowed
         from (values ('anon'), ('authenticated'), ('service_role')) as r(role)`,
    );
    for (const row of tableGrants.rows) {
      expect(row.allowed, `select for ${row.role}`).toBe(row.role === "service_role");
    }
  });
});
