import type { PGlite } from "@electric-sql/pglite";
import { clanGoalTarget, clanWarbandGoal, questDay, questWeek } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0085 (ADR-0184): one claim per player per week, not per clan, for
// the clan goal tiers and the warband reward, the claim ledger outliving a
// disbanded clan, and a warband target that only ever lowers. The hops here go
// through the real leave_clan and join_clan RPCs inside a single week.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BASE = Date.UTC(2027, 0, 4, 0);
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function member(db: PGlite, id: string, name: string): Promise<void> {
  await createProfile(db, id, name);
  await db.query(
    `update public.profiles
        set tribe_id = 'mossborn', tribe_picked_at = $2, created_at = $3
      where id = $1`,
    [id, iso(BASE - DAY_MS), iso(BASE - 10 * DAY_MS)],
  );
}

async function rpc<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

async function createClan(db: PGlite, user: string, name: string): Promise<string> {
  const created = await rpc<{ clan: { id: string } }>(
    db,
    "select public.create_clan($1::uuid, $2, $3::timestamptz) as r",
    [user, name, iso(BASE - 3 * DAY_MS)],
  );
  return created.clan.id;
}

describe("0085 clan claim uniqueness (ADR-0184)", () => {
  let db: PGlite;
  let clanX: string;
  let clanY: string;
  const week = questWeek(questDay(BASE));

  beforeEach(async () => {
    db = await createTestDb();
    await member(db, USER_A, "A");
    await member(db, USER_B, "B");
    await member(db, USER_C, "C");
    clanX = await createClan(db, USER_A, "Amber Wardens");
    clanY = await createClan(db, USER_C, "Tide Wardens");
  });

  afterEach(async () => {
    await db.close();
  });

  it("does not pay a clan goal tier again after a hop through a disbanded clan", async () => {
    for (const clanId of [clanX, clanY]) {
      await db.query(
        `insert into public.clan_weeks (clan_id, week, progress, target, created_at)
         values ($1, $2, 100, 10, $3::timestamptz)
         on conflict (clan_id, week) do update set progress = 100`,
        [clanId, week, iso(BASE)],
      );
    }
    const first = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_goal_claim($1::uuid, 1, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + HOUR_MS)],
    );
    expect(first.outcome).toBe("claimed");

    // A leaves as the sole member: the clan disbands and the claim ledger stays.
    const left = await rpc<{ outcome: string; disbanded: boolean }>(
      db,
      "select public.leave_clan($1::uuid, $2::timestamptz) as r",
      [USER_A, iso(BASE + 2 * HOUR_MS)],
    );
    expect(left).toMatchObject({ outcome: "left", disbanded: true });
    const kept = await db.query<{ n: number }>(
      "select count(*)::int as n from public.clan_reward_claims where player_id = $1",
      [USER_A],
    );
    expect(Number(kept.rows[0]?.n)).toBe(1);

    // A joins the other clan after the 24 h cooldown and the 24 h membership window.
    const joined = await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_A, clanY, iso(BASE + 27 * HOUR_MS)],
    );
    expect(joined.outcome).toBe("joined");
    const second = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_goal_claim($1::uuid, 1, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + 52 * HOUR_MS)],
    );
    expect(second.outcome).toBe("already_claimed");

    // /me and the clan summary both show the tier as claimed in the new clan.
    const forPlayer = await rpc<{ clan: { goal: { tiers_claimed: number[] } } }>(
      db,
      "select public.clan_for_player($1::uuid, $2::timestamptz) as r",
      [USER_A, iso(BASE + 52 * HOUR_MS)],
    );
    expect(forPlayer.clan.goal.tiers_claimed).toContain(1);
    const summary = await rpc<{ goal: { tiers_claimed: number[] } }>(
      db,
      "select public.clan_summary($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_A, clanY, iso(BASE + 52 * HOUR_MS)],
    );
    expect(summary.goal.tiers_claimed).toContain(1);
  });

  it("does not pay a warband reward again after a hop through a disbanded clan", async () => {
    for (const clanId of [clanX, clanY]) {
      await db.query(
        `insert into public.clan_warband_weeks (clan_id, warband, week, progress, target, created_at)
         values ($1, 1, $2, 50, 10, $3::timestamptz)
         on conflict (clan_id, warband, week) do update set progress = 50`,
        [clanId, week, iso(BASE)],
      );
    }
    const first = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_warband_claim($1::uuid, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + HOUR_MS)],
    );
    expect(first.outcome).toBe("claimed");

    const left = await rpc<{ disbanded: boolean }>(
      db,
      "select public.leave_clan($1::uuid, $2::timestamptz) as r",
      [USER_A, iso(BASE + 2 * HOUR_MS)],
    );
    expect(left.disbanded).toBe(true);
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_A, clanY, iso(BASE + 27 * HOUR_MS)],
    );
    const second = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_warband_claim($1::uuid, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + 52 * HOUR_MS)],
    );
    expect(second.outcome).toBe("already_claimed");
  });

  it("never raises the warband target when a member joins after the goal is reached", async () => {
    const kind = clanWarbandGoal(week, 1).kind;
    await rpc<Record<string, unknown>>(
      db,
      "select public.note_clan_activity($1::uuid, $2, 1, $3::timestamptz) as r",
      [USER_A, kind, iso(BASE + HOUR_MS)],
    );
    const before = await db.query<{ target: number }>(
      "select target from public.clan_warband_weeks where clan_id = $1 and warband = 1 and week = $2",
      [clanX, week],
    );
    const target = before.rows[0]?.target as number;
    expect(target).toBe(clanGoalTarget(clanWarbandGoal(week, 1).baseTarget, 1));

    // Reach the goal, then a second member joins the same warband and the goal
    // recomputes for two active members: the stored target must not rise.
    await db.query(
      "update public.clan_warband_weeks set progress = target where clan_id = $1 and warband = 1 and week = $2",
      [clanX, week],
    );
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_B, clanX, iso(BASE + 2 * HOUR_MS)],
    );
    await rpc<Record<string, unknown>>(
      db,
      "select public.note_clan_activity($1::uuid, $2, 1, $3::timestamptz) as r",
      [USER_A, kind, iso(BASE + 3 * HOUR_MS)],
    );
    const after = await db.query<{ target: number }>(
      "select target from public.clan_warband_weeks where clan_id = $1 and warband = 1 and week = $2",
      [clanX, week],
    );
    expect(after.rows[0]?.target).toBe(target);
  });
});
