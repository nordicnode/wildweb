import type { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";
import { applyMigrationFile, createProfile, createTestDb } from "./helpers";

// Migration 0085 (ADR-0184) on a database that already holds the old per-clan
// claim rows: a hopper's duplicates are collapsed to the earliest claim and the
// new per-player keys apply cleanly, and the migration runs twice without error.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BASE = Date.UTC(2027, 0, 4, 0);
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const WEEK = 2975;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function rpc<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

describe("0085 migration on existing data (ADR-0184)", () => {
  let db: PGlite;

  afterEach(async () => {
    await db.close();
  });

  it("collapses duplicate claim rows, applies the per-player keys and re-runs cleanly", async () => {
    db = await createTestDb({ before: "0085" });
    for (const [id, name] of [
      [USER_A, "A"],
      [USER_B, "B"],
    ] as const) {
      await createProfile(db, id, name);
      await db.query(
        `update public.profiles
            set tribe_id = 'mossborn', tribe_picked_at = $2, created_at = $3
          where id = $1`,
        [id, iso(BASE - DAY_MS), iso(BASE - 10 * DAY_MS)],
      );
    }
    const created = await rpc<{ clan: { id: string } }>(
      db,
      "select public.create_clan($1::uuid, 'Amber Wardens', $2::timestamptz) as r",
      [USER_A, iso(BASE - 3 * DAY_MS)],
    );
    const clanX = created.clan.id;
    const created2 = await rpc<{ clan: { id: string } }>(
      db,
      "select public.create_clan($1::uuid, 'Tide Wardens', $2::timestamptz) as r",
      [USER_B, iso(BASE - 3 * DAY_MS)],
    );
    const clanY = created2.clan.id;

    // A hopper's history under the old per-clan keys: two rows for the same tier
    // and two rows for the same warband reward in one week.
    await db.query(
      `insert into public.clan_reward_claims (clan_id, player_id, week, tier, claimed_at)
       values ($1, $3::uuid, $4, 1, $5::timestamptz), ($2, $3::uuid, $4, 1, $6::timestamptz)`,
      [clanX, clanY, USER_A, WEEK, iso(BASE + HOUR_MS), iso(BASE + 3 * HOUR_MS)],
    );
    await db.query(
      `insert into public.clan_warband_claims (clan_id, warband, player_id, week, claimed_at)
       values ($1, 1, $3::uuid, $4, $5::timestamptz), ($2, 1, $3::uuid, $4, $6::timestamptz)`,
      [clanX, clanY, USER_A, WEEK, iso(BASE + HOUR_MS), iso(BASE + 3 * HOUR_MS)],
    );

    await applyMigrationFile(db, "0085_clan_claim_uniqueness.sql");

    const tiers = await db.query<{ n: number; claimed_at: string }>(
      "select count(*)::int as n, min(claimed_at) as claimed_at from public.clan_reward_claims where player_id = $1",
      [USER_A],
    );
    expect(Number(tiers.rows[0]?.n)).toBe(1);
    expect(new Date(tiers.rows[0]?.claimed_at as string).getTime()).toBe(BASE + HOUR_MS);
    const warbands = await db.query<{ n: number }>(
      "select count(*)::int as n from public.clan_warband_claims where player_id = $1",
      [USER_A],
    );
    expect(Number(warbands.rows[0]?.n)).toBe(1);

    // A re-run is a no-op rather than an error.
    await expect(applyMigrationFile(db, "0085_clan_claim_uniqueness.sql")).resolves.toBeUndefined();
  });
});
