import type { PGlite } from "@electric-sql/pglite";
import { clanGoalTarget, clanWarbandGoal, questDay, questWeek } from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0086 (ADR-0180 follow-up): one claim per player per week, not per
// clan, for the clan goal tiers and the warband reward, and a warband goal
// target that stays fixed once reached.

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

describe("0086 clan claim uniqueness and frozen warband targets", () => {
  let db: PGlite;
  let clanX: string;
  let clanY: string;
  const week = questWeek(questDay(BASE));

  beforeEach(async () => {
    db = await createTestDb();
    await member(db, USER_A, "A");
    await member(db, USER_B, "B");
    await member(db, USER_C, "C");
    const x = await rpc<{ clan: { id: string } }>(
      db,
      "select public.create_clan($1::uuid, 'Amber Wardens', $2::timestamptz) as r",
      [USER_A, iso(BASE - HOUR_MS)],
    );
    clanX = x.clan.id;
    const y = await rpc<{ clan: { id: string } }>(
      db,
      "select public.create_clan($1::uuid, 'Tide Wardens', $2::timestamptz) as r",
      [USER_C, iso(BASE - HOUR_MS)],
    );
    clanY = y.clan.id;
    // Both founders joined well over 24 h ago, so claims are allowed.
    await db.query("update public.clan_members set joined_at = $1::timestamptz", [
      iso(BASE - 2 * DAY_MS),
    ]);
  });

  afterEach(async () => {
    await db.close();
  });

  it("pays each player one clan goal tier per week even after switching clans", async () => {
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
      [USER_A, week, iso(BASE + 1000)],
    );
    expect(first.outcome).toBe("claimed");

    // The same player joins the other clan and tries to claim tier 1 again.
    await db.query(
      "update public.clan_members set clan_id = $1, warband = 1, rank = 'member', joined_at = $2::timestamptz where player_id = $3",
      [clanY, iso(BASE - 2 * DAY_MS), USER_A],
    );
    const second = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_goal_claim($1::uuid, 1, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + 2000)],
    );
    expect(second.outcome).toBe("already_claimed");

    // /me still shows the tier as claimed in the new clan.
    const forPlayer = await rpc<{ clan: { goal: { tiers_claimed: number[] } } }>(
      db,
      "select public.clan_for_player($1::uuid, $2::timestamptz) as r",
      [USER_A, iso(BASE + 3000)],
    );
    expect(forPlayer.clan.goal.tiers_claimed).toContain(1);
  });

  it("pays each player one warband reward per week even after switching clans", async () => {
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
      [USER_A, week, iso(BASE + 1000)],
    );
    expect(first.outcome).toBe("claimed");

    await db.query(
      "update public.clan_members set clan_id = $1, warband = 1, rank = 'member', joined_at = $2::timestamptz where player_id = $3",
      [clanY, iso(BASE - 2 * DAY_MS), USER_A],
    );
    const second = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_warband_claim($1::uuid, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + 2000)],
    );
    expect(second.outcome).toBe("already_claimed");
  });

  it("keeps the warband goal target fixed once it has been reached", async () => {
    const kind = clanWarbandGoal(week, 1).kind;
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_B, clanX, iso(BASE - HOUR_MS)],
    );
    await db.query("update public.clan_members set joined_at = $2 where clan_id = $1", [
      clanX,
      iso(BASE - 2 * DAY_MS),
    ]);
    await rpc<Record<string, unknown>>(
      db,
      "select public.note_clan_activity($1::uuid, $2, 1, $3::timestamptz) as r",
      [USER_A, kind, iso(BASE + 1000)],
    );
    const before = await db.query<{ progress: number; target: number }>(
      "select progress, target from public.clan_warband_weeks where clan_id = $1 and warband = 1 and week = $2",
      [clanX, week],
    );
    const target = before.rows[0]?.target as number;
    expect(target).toBe(clanGoalTarget(clanWarbandGoal(week, 1).baseTarget, 2));

    // Reach the target, then one warband member goes quiet.
    await db.query(
      "update public.clan_warband_weeks set progress = target where clan_id = $1 and warband = 1 and week = $2",
      [clanX, week],
    );
    await db.query(
      "update public.clan_members set last_active_at = $2::timestamptz where player_id = $1",
      [USER_B, iso(BASE - 9 * DAY_MS)],
    );
    await rpc<Record<string, unknown>>(
      db,
      "select public.note_clan_activity($1::uuid, $2, 1, $3::timestamptz) as r",
      [USER_A, kind, iso(BASE + 2000)],
    );
    const after = await db.query<{ target: number }>(
      "select target from public.clan_warband_weeks where clan_id = $1 and warband = 1 and week = $2",
      [clanX, week],
    );
    expect(after.rows[0]?.target).toBe(target);
  });
});
