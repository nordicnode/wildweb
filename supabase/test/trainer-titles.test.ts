import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Titles and milestones ledger (0084, ADR-0260): one row per earned title,
// recorded the first time it is earned and never moved afterwards.

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const T0 = "2027-01-01T12:10:00Z";
const T1 = "2027-01-02T09:00:00Z";

async function note(db: PGlite, userId: string, ids: string[], at = T0): Promise<string[]> {
  const res = await db.query<{ added: string[] }>(
    "select public.note_trainer_titles($1, $2::text[], $3::timestamptz) as added",
    [userId, ids, at],
  );
  return res.rows[0]?.added ?? [];
}

async function listTitles(
  db: PGlite,
  userId: string,
): Promise<Array<{ title_id: string; earned_at: string }>> {
  const res = await db.query<{ title_id: string; earned_at: string }>(
    "select title_id, earned_at from public.trainer_titles_list($1)",
    [userId],
  );
  return res.rows;
}

describe("trainer_titles (ADR-0260)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
    await createProfile(db, USER_A, "Ada");
    await createProfile(db, USER_B, "Bo");
  });

  afterEach(async () => {
    await db.close();
  });

  it("records the titles a trainer earns, once, and keeps the first time", async () => {
    expect(await note(db, USER_A, ["first-steps", "tribe-member"])).toEqual([
      "first-steps",
      "tribe-member",
    ]);
    // A second call with the same and a new title only adds the new one.
    expect(await note(db, USER_A, ["first-steps", "rising-star"], T1)).toEqual(["rising-star"]);
    const rows = await listTitles(db, USER_A);
    expect(rows.map((r) => r.title_id)).toEqual(["first-steps", "tribe-member", "rising-star"]);
    expect(new Date(rows[0]?.earned_at as string).toISOString()).toBe("2027-01-01T12:10:00.000Z");
    expect(new Date(rows[2]?.earned_at as string).toISOString()).toBe("2027-01-02T09:00:00.000Z");
  });

  it("keeps players apart", async () => {
    await note(db, USER_A, ["first-steps"]);
    expect((await listTitles(db, USER_B)).length).toBe(0);
    expect((await listTitles(db, USER_A)).map((r) => r.title_id)).toEqual(["first-steps"]);
  });

  it("ignores an unknown profile, bad ids and an empty list", async () => {
    expect(await note(db, "33333333-3333-4333-8333-333333333333", ["first-steps"])).toEqual([]);
    expect(await note(db, USER_A, ["Bad Id!", "first-steps"])).toEqual(["first-steps"]);
    expect(await note(db, USER_A, [])).toEqual([]);
    expect((await listTitles(db, USER_A)).map((r) => r.title_id)).toEqual(["first-steps"]);
  });

  it("is service_role only, like the other player tables", async () => {
    const grants = await db.query<{ grantee: string }>(
      `select distinct grantee from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'trainer_titles'`,
    );
    const grantees = grants.rows.map((r) => r.grantee);
    expect(grantees).toContain("service_role");
    expect(grantees).not.toContain("anon");
    expect(grantees).not.toContain("authenticated");
    const rls = await db.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where relname = 'trainer_titles'",
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(true);
  });
});
