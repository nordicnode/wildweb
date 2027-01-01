import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb, STATS } from "./helpers";

// Migration 0060 (ADR-0127): the guaranteed first wild creature.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const T0 = "2027-01-01T12:10:00Z";
const SLOT = "2027-01-01T12:00:00Z";
const EARLIER = "2026-12-30T09:00:00Z";
const BUCKET = "wilds:caverns:c0de";
const OTHER = "wilds:jungle:0bbc";

interface CatchResult {
  outcome: string;
  first_wild?: boolean;
  creature?: { id: string; species_id: string; is_starter: boolean } | null;
  energy?: number;
}

async function attempt(
  db: PGlite,
  options: {
    user?: string;
    denKey?: string;
    caught?: boolean;
    firstWild?: boolean;
    now?: string;
  } = {},
): Promise<CatchResult> {
  const res = await db.query<{ result: CatchResult }>(
    `select public.attempt_catch($1, $2, $3::timestamptz, 'glowmoth', 'common', $4, $5::jsonb,
       1, $6::timestamptz, 30, 200, null, null, false, $7) as result`,
    [
      options.user ?? USER_A,
      options.denKey ?? BUCKET,
      SLOT,
      options.caught ?? false,
      STATS,
      options.now ?? T0,
      options.firstWild ?? true,
    ],
  );
  return res.rows[0]?.result as CatchResult;
}

async function profileOf(db: PGlite, user = USER_A) {
  const res = await db.query<{ first_catch_at: Date | null; energy: number }>(
    "select first_catch_at, energy from public.profiles where id = $1",
    [user],
  );
  return res.rows[0] as { first_catch_at: Date | null; energy: number };
}

async function count(db: PGlite, sql: string, params: unknown[] = []): Promise<number> {
  const res = await db.query<{ n: number }>(sql, params);
  return res.rows[0]?.n as number;
}

async function hatch(db: PGlite, user = USER_A): Promise<void> {
  await db.query("update public.profiles set hatched_at = $2 where id = $1", [user, EARLIER]);
}

async function newPlayer(db: PGlite, user = USER_A, hatched = true): Promise<void> {
  await createProfile(db, user);
  await db.query("update public.profiles set energy_updated_at = $2 where id = $1", [user, T0]);
  if (hatched) await hatch(db, user);
}

describe("first wild (0060)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("catches the first wild creature for sure and stamps first_catch_at", async () => {
    await newPlayer(db);
    expect((await profileOf(db)).first_catch_at).toBeNull();
    // p_caught false: the Worker's roll does not matter for the guaranteed catch.
    const result = await attempt(db, { caught: false });
    expect(result).toMatchObject({
      outcome: "caught",
      first_wild: true,
      energy: 11,
      creature: expect.objectContaining({ species_id: "glowmoth", is_starter: false }),
    });
    const profile = await profileOf(db);
    expect(profile.first_catch_at?.toISOString()).toBe(new Date(T0).toISOString());
    expect(
      await count(
        db,
        "select count(*)::int as n from public.encounter_attempts where player_id = $1 and caught",
        [USER_A],
      ),
    ).toBe(1);
    const dex = await db.query<{ times_caught: number }>(
      "select times_caught from public.player_dex where player_id = $1",
      [USER_A],
    );
    expect(dex.rows).toEqual([{ times_caught: 1 }]);
  });

  it("gives it exactly once: a second request is refused without spending anything", async () => {
    await newPlayer(db);
    expect((await attempt(db)).outcome).toBe("caught");
    const again = await attempt(db, { denKey: OTHER });
    expect(again).toEqual({ outcome: "first_wild_claimed" });
    expect((await profileOf(db)).energy).toBe(11);
    expect(
      await count(
        db,
        "select count(*)::int as n from public.encounter_attempts where player_id = $1",
        [USER_A],
      ),
    ).toBe(1);
    expect(
      await count(db, "select count(*)::int as n from public.creatures where owner_id = $1", [
        USER_A,
      ]),
    ).toBe(1);
  });

  it("is never owed before the hatch", async () => {
    await newPlayer(db, USER_A, false);
    expect(await attempt(db)).toEqual({ outcome: "first_wild_claimed" });
    expect((await profileOf(db)).first_catch_at).toBeNull();
  });

  it("ends with any first catch, guaranteed or not; an escape does not end it", async () => {
    await newPlayer(db);
    const escaped = await attempt(db, { firstWild: false, caught: false });
    expect(escaped).toMatchObject({ outcome: "escaped", first_wild: false });
    expect((await profileOf(db)).first_catch_at).toBeNull();

    const caught = await attempt(db, { firstWild: false, caught: true, denKey: OTHER });
    expect(caught).toMatchObject({ outcome: "caught", first_wild: false });
    expect((await profileOf(db)).first_catch_at).not.toBeNull();
    expect(await attempt(db, { denKey: "wilds:reef:1234" })).toEqual({
      outcome: "first_wild_claimed",
    });
  });

  it("keeps every normal rule and odds untouched without p_first_wild", async () => {
    await newPlayer(db);
    const escaped = await attempt(db, { firstWild: false, caught: false });
    expect(escaped.outcome).toBe("escaped");
    // One try per spawn still holds for the guaranteed catch too.
    expect(await attempt(db)).toEqual({ outcome: "already_attempted" });
    expect((await profileOf(db)).first_catch_at).toBeNull();
  });

  it("keeps the guarantee when the catch is refused for energy", async () => {
    await newPlayer(db);
    await db.query("update public.profiles set energy = 0 where id = $1", [USER_A]);
    expect((await attempt(db)).outcome).toBe("insufficient_energy");
    expect((await profileOf(db)).first_catch_at).toBeNull();
    expect(
      await count(
        db,
        "select count(*)::int as n from public.encounter_attempts where player_id = $1",
        [USER_A],
      ),
    ).toBe(0);
  });

  it("never lets first_catch_at change once set", async () => {
    await newPlayer(db);
    await attempt(db);
    await expect(
      db.query("update public.profiles set first_catch_at = null where id = $1", [USER_A]),
    ).rejects.toThrow(/first_catch_at cannot be changed/);
    await expect(
      db.query("update public.profiles set first_catch_at = now() where id = $1", [USER_A]),
    ).rejects.toThrow(/first_catch_at cannot be changed/);
  });

  it("replaces the 0021 signature with one service_role-only attempt_catch", async () => {
    const fns = await db.query<{ args: string }>(
      `select pg_get_function_identity_arguments(p.oid) as args
         from pg_proc p where p.proname = 'attempt_catch'`,
    );
    expect(fns.rows).toHaveLength(1);
    expect(fns.rows[0]?.args).toContain("p_first_wild boolean");
    const signature =
      "public.attempt_catch(uuid, text, timestamptz, text, text, boolean, jsonb, int, timestamptz, int, int, jsonb, jsonb, boolean, boolean)";
    for (const [role, allowed] of [
      ["anon", false],
      ["authenticated", false],
      ["service_role", true],
    ] as const) {
      const res = await db.query<{ allowed: boolean }>(
        "select has_function_privilege($1, $2, 'execute') as allowed",
        [role, signature],
      );
      expect(res.rows[0]?.allowed, role).toBe(allowed);
    }
    // An older Worker's 14-argument call still works and never grants the guarantee.
    await newPlayer(db);
    const res = await db.query<{ result: CatchResult }>(
      `select public.attempt_catch($1, $2, $3::timestamptz, 'glowmoth', 'common', false, $4::jsonb,
         1, $5::timestamptz, 30, 200, null, null, false) as result`,
      [USER_A, BUCKET, SLOT, STATS, T0],
    );
    expect(res.rows[0]?.result).toMatchObject({ outcome: "escaped", first_wild: false });
  });

  it("stores no site: the only new column is one timestamp on the profile", async () => {
    const cols = await db.query<{ column_name: string; data_type: string }>(
      `select column_name, data_type from information_schema.columns
        where table_schema = 'public' and table_name = 'profiles' and column_name like 'first%'`,
    );
    expect(cols.rows).toEqual([
      { column_name: "first_catch_at", data_type: "timestamp with time zone" },
    ]);
  });
});

describe("first wild backfill (0060)", () => {
  it("marks accounts that already caught a wild creature, and only those", async () => {
    const db = await createTestDb({ before: "0060" });
    try {
      for (const user of [USER_A, USER_B, USER_C]) {
        await createProfile(db, user);
        await db.query("update public.profiles set hatched_at = $2 where id = $1", [user, EARLIER]);
      }
      // A: caught before. B: only escapes. C: never met a wild creature.
      await db.query(
        `insert into public.player_dex (player_id, species_id, times_seen, first_seen_at, times_caught, first_caught_at)
         values ($1, 'glowmoth', 2, $2, 1, $3), ($1, 'bognewt', 1, $2, 0, null),
                ($4, 'reef-puffer', 3, $2, 0, null)`,
        [USER_A, EARLIER, "2026-12-30T10:00:00Z", USER_B],
      );
      await applyMigrationFile(db, "0060_first_wild.sql");
      const rows = await db.query<{ id: string; first_catch_at: Date | null }>(
        "select id, first_catch_at from public.profiles order by id",
      );
      expect(rows.rows.map((r) => [r.id, r.first_catch_at?.toISOString() ?? null])).toEqual([
        [USER_A, "2026-12-30T10:00:00.000Z"],
        [USER_B, null],
        [USER_C, null],
      ]);
    } finally {
      await db.close();
    }
  });
});
