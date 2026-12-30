import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb, createUser, STATS } from "./helpers";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const USER_D = "44444444-4444-4444-8444-444444444444";

type ProfileJson = {
  id: string;
  display_name: string;
  tribe_id: string | null;
  hatched_at: string | null;
  smallest_tribe_bonus: boolean;
};

async function rpc<T>(db: PGlite, sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ result: T }>(sql, params);
  return res.rows[0]?.result as T;
}

describe("player setup RPC functions", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("signs up a profile idempotently and falls back to a safe display name", async () => {
    await createUser(db, USER_A);
    const first = await rpc<{ profile: ProfileJson }>(
      db,
      "select public.signup_profile($1, $2) as result",
      [USER_A, "  "],
    );
    expect(first.profile.id).toBe(USER_A);
    expect(first.profile.display_name).toBe("Trainer");
    expect(first.profile.tribe_id).toBeNull();
    expect(first.profile.hatched_at).toBeNull();

    const second = await rpc<{ profile: ProfileJson }>(
      db,
      "select public.signup_profile($1, $2) as result",
      [USER_A, "Someone Else"],
    );
    expect(second.profile.display_name).toBe("Trainer");

    const count = await db.query<{ count: number }>(
      "select count(*)::int as count from public.profiles where id = $1",
      [USER_A],
    );
    expect(count.rows[0]?.count).toBe(1);
  });

  it("picks a tribe once, flags the smallest-tribe bonus, and rejects a switch", async () => {
    await createProfile(db, USER_A);

    const picked = await rpc<{ outcome: string; profile: ProfileJson; smallestTribe: string }>(
      db,
      "select public.pick_tribe($1, $2) as result",
      [USER_A, "mossborn"],
    );
    expect(picked.outcome).toBe("picked");
    expect(picked.profile.tribe_id).toBe("mossborn");
    expect(picked.smallestTribe).toBe("mossborn");
    expect(picked.profile.smallest_tribe_bonus).toBe(true);

    const again = await rpc<{ outcome: string }>(db, "select public.pick_tribe($1, $2) as result", [
      USER_A,
      "tidewalkers",
    ]);
    expect(again.outcome).toBe("already_picked");

    const row = await db.query<{ tribe_id: string }>(
      "select tribe_id from public.profiles where id = $1",
      [USER_A],
    );
    expect(row.rows[0]?.tribe_id).toBe("mossborn");
  });

  it("awards the bonus only when the picked tribe is the smallest at pick time", async () => {
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    await createProfile(db, USER_C);
    await createProfile(db, USER_D);

    await rpc(db, "select public.pick_tribe($1, $2) as result", [USER_A, "mossborn"]);
    await rpc(db, "select public.pick_tribe($1, $2) as result", [USER_B, "mossborn"]);

    // mossborn has 2 members, emberclaw and tidewalkers are tied at 0; the
    // canonical order makes emberclaw the smallest.
    const pick = await rpc<{ profile: ProfileJson; smallestTribe: string }>(
      db,
      "select public.pick_tribe($1, $2) as result",
      [USER_C, "emberclaw"],
    );
    expect(pick.smallestTribe).toBe("emberclaw");
    expect(pick.profile.smallest_tribe_bonus).toBe(true);

    const notSmallest = await rpc<{ profile: ProfileJson }>(
      db,
      "select public.pick_tribe($1, $2) as result",
      [USER_D, "mossborn"],
    );
    expect(notSmallest.profile.smallest_tribe_bonus).toBe(false);
  });

  it("counts members per tribe including zeroes", async () => {
    await createProfile(db, USER_A);
    await createProfile(db, USER_B);
    await rpc(db, "select public.pick_tribe($1, $2) as result", [USER_A, "tidewalkers"]);

    const res = await db.query<{ tribe_id: string; member_count: number }>(
      "select tribe_id, member_count from public.tribe_member_counts() order by tribe_id",
    );
    expect(res.rows).toEqual([
      { tribe_id: "emberclaw", member_count: 0 },
      { tribe_id: "mossborn", member_count: 0 },
      { tribe_id: "tidewalkers", member_count: 1 },
    ]);
  });

  it("hatches one starter creature and rejects a second", async () => {
    await createProfile(db, USER_A);

    const first = await rpc<{ outcome: string; creature: { id: string; owner_id: string } }>(
      db,
      "select public.hatch_starter($1, $2, $3::jsonb, $4) as result",
      [USER_A, "bognewt", STATS, 1],
    );
    expect(first.outcome).toBe("hatched");
    expect(first.creature.owner_id).toBe(USER_A);

    const profile = await db.query<{ hatched_at: string | null }>(
      "select hatched_at from public.profiles where id = $1",
      [USER_A],
    );
    expect(profile.rows[0]?.hatched_at).not.toBeNull();

    const second = await rpc<{ outcome: string }>(
      db,
      "select public.hatch_starter($1, $2, $3::jsonb, $4) as result",
      [USER_A, "bognewt", STATS, 0],
    );
    expect(second.outcome).toBe("already_hatched");

    const creatures = await db.query<{ count: number }>(
      "select count(*)::int as count from public.creatures where owner_id = $1",
      [USER_A],
    );
    expect(creatures.rows[0]?.count).toBe(1);
  });

  it("returns profile_missing before signup for tribe pick and hatch", async () => {
    const tribe = await rpc<{ outcome: string }>(db, "select public.pick_tribe($1, $2) as result", [
      USER_A,
      "mossborn",
    ]);
    expect(tribe.outcome).toBe("profile_missing");

    const hatch = await rpc<{ outcome: string }>(
      db,
      "select public.hatch_starter($1, $2, $3::jsonb, $4) as result",
      [USER_A, "bognewt", STATS, 0],
    );
    expect(hatch.outcome).toBe("profile_missing");
  });

  it("denies anon execute on the player RPC functions", async () => {
    await db.exec("set role anon");
    try {
      await expect(
        db.query("select public.signup_profile($1, $2)", [USER_A, "Intruder"]),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        db.query("select public.pick_tribe($1, $2)", [USER_A, "mossborn"]),
      ).rejects.toThrow(/permission denied/i);
      await expect(db.query("select * from public.tribe_member_counts()")).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await db.exec("reset role");
    }
  });
});
