import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0102 (ADR-0305, backlog B-02): the one-time 30 Shells starter kit.

const USER_A = "11111111-1111-4111-8111-111111111111";
const GHOST = "99999999-9999-4999-8999-999999999999";
const NOW = "2027-01-05T12:00:00.000Z";

type Json = Record<string, unknown>;

async function call(db: PGlite, user: string, now = NOW): Promise<Json> {
  const res = await db.query<{ r: Json }>(
    "select public.grant_starter_kit($1::uuid, $2::timestamptz) as r",
    [user, now],
  );
  return res.rows[0]?.r as Json;
}

describe("starter kit grant (migration 0102)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("grants 30 Shells once and refuses a second grant", async () => {
    await createProfile(db, USER_A);
    const first = await call(db, USER_A);
    expect(first.outcome).toBe("granted");
    expect(first.shells).toBe(30);
    expect(first.shellsAdded).toBe(30);
    expect(new Date(String(first.grantedAt)).toISOString()).toBe(NOW);

    const second = await call(db, USER_A, "2027-01-06T12:00:00.000Z");
    expect(second.outcome).toBe("already_granted");
    expect(second.shells).toBe(30);
    expect(new Date(String(second.grantedAt)).toISOString()).toBe(NOW);

    const row = await db.query<{ shells: number; starter_kit_at: string }>(
      "select shells, starter_kit_at from public.profiles where id = $1",
      [USER_A],
    );
    expect(row.rows[0]?.shells).toBe(30);
    expect(new Date(row.rows[0]?.starter_kit_at ?? "").toISOString()).toBe(NOW);
  });

  it("does not grant retroactively to a profile the migration marked at creation", async () => {
    await createProfile(db, USER_A);
    // What migration 0102 does for every profile that existed before it ran.
    await db.query("update public.profiles set starter_kit_at = created_at where id = $1", [USER_A]);
    const result = await call(db, USER_A);
    expect(result.outcome).toBe("already_granted");
    expect(result.shells).toBe(0);
    const row = await db.query<{ shells: number }>("select shells from public.profiles where id = $1", [
      USER_A,
    ]);
    expect(row.rows[0]?.shells).toBe(0);
  });

  it("adds the kit on top of Shells the profile already has", async () => {
    await createProfile(db, USER_A);
    await db.query("update public.profiles set shells = 15 where id = $1", [USER_A]);
    const granted = await call(db, USER_A);
    expect(granted.outcome).toBe("granted");
    expect(granted.shells).toBe(45);
  });

  it("refuses an unknown profile and leaves it missing", async () => {
    const missing = await call(db, GHOST);
    expect(missing.outcome).toBe("profile_missing");
    const row = await db.query<{ n: number }>(
      "select count(*)::int as n from public.profiles where id = $1",
      [GHOST],
    );
    expect(row.rows[0]?.n).toBe(0);
  });

  it("is service_role only", async () => {
    const rows = await db.query<{ svc: boolean; anon: boolean; auth: boolean }>(
      `select has_function_privilege('service_role', 'public.grant_starter_kit(uuid, timestamptz)', 'execute') as svc,
              has_function_privilege('anon', 'public.grant_starter_kit(uuid, timestamptz)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.grant_starter_kit(uuid, timestamptz)', 'execute') as auth`,
    );
    expect(rows.rows[0]).toEqual({ svc: true, anon: false, auth: false });
  });
});
