import type { PGlite } from "@electric-sql/pglite";
import {
  CLAN,
  clanGoalMaterial,
  clanGoalTarget,
  clanWarbandGoal,
  clanWeeklyGoal,
  questDay,
  questWeek,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

// Migration 0062 (ADR-0180): warband weekly goals that pay, a yield goal kind
// counted by den_yield_tick, and materials on the weekly clan goal tiers.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Monday 2027-01-04 00:00 UTC (quest week 2975).
const BASE = Date.UTC(2027, 0, 4, 0);
// Monday 2027-02-15 00:00 UTC: quest week 2981 (2981 % 7 = 6, the "yield" week).
const YIELD_BASE = Date.UTC(2027, 1, 15, 0);
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function member(db: PGlite, id: string, name: string, now = BASE): Promise<void> {
  await createProfile(db, id, name);
  await db.query(
    `update public.profiles
        set tribe_id = 'mossborn', tribe_picked_at = $2, created_at = $3
      where id = $1`,
    [id, iso(now - DAY_MS), iso(now - 10 * DAY_MS)],
  );
}

async function rpc<T>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

async function note(
  db: PGlite,
  user: string,
  kind: string,
  amount: number,
  now: number,
): Promise<Record<string, unknown>> {
  return rpc<Record<string, unknown>>(
    db,
    "select public.note_clan_activity($1::uuid, $2, $3::int, $4::timestamptz) as r",
    [user, kind, amount, iso(now)],
  );
}

describe("0062 warband goals that pay (ADR-0180)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("mirrors the shared goal rotation, material and warband helpers", async () => {
    for (const week of [0, 1, 5, 6, 7, 2974, 2975, 2981, -1]) {
      const def = clanWeeklyGoal(week);
      const res = await db.query<{ k: string; b: number; m: string }>(
        "select public.clan_week_goal_kind($1::int) as k, public.clan_week_goal_base($1::int) as b, public.clan_goal_material($1::int) as m",
        [week],
      );
      expect(res.rows[0]?.k, `kind ${week}`).toBe(def.kind);
      expect(Number(res.rows[0]?.b), `base ${week}`).toBe(def.baseTarget);
      expect(res.rows[0]?.m, `material ${week}`).toBe(clanGoalMaterial(week));
      for (const warband of [1, 2, 3, 7, 12]) {
        const wb = await db.query<{ k: string; b: number }>(
          "select public.clan_warband_goal_kind($1::int, $2::int) as k, public.clan_warband_goal_base($1::int, $2::int) as b",
          [week, warband],
        );
        const def2 = clanWarbandGoal(week, warband);
        expect(wb.rows[0]?.k, `warband ${warband} kind ${week}`).toBe(def2.kind);
        expect(Number(wb.rows[0]?.b), `warband ${warband} base ${week}`).toBe(def2.baseTarget);
      }
    }
    for (const tier of [1, 2, 3]) {
      const res = await db.query<{ m: number }>(
        "select public.clan_goal_material_count($1::int) as m",
        [tier],
      );
      expect(Number(res.rows[0]?.m)).toBe(CLAN.goalTiers[tier - 1]?.material);
    }
  });

  it("counts toward a warband goal, pays Shells and material once a week, and keeps warbands apart", async () => {
    await member(db, USER_A, "A");
    await member(db, USER_B, "B");
    const created = await rpc<{ clan: { id: string } }>(
      db,
      "select public.create_clan($1::uuid, 'Amber Wardens', $2::timestamptz) as r",
      [USER_A, iso(BASE)],
    );
    const clanId = created.clan.id;
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_B, clanId, iso(BASE)],
    );
    await db.query("update public.clan_members set joined_at = $2 where clan_id = $1", [
      clanId,
      iso(BASE - 2 * DAY_MS),
    ]);
    const week = questWeek(questDay(BASE));
    const warbandDef = clanWarbandGoal(week, 1);

    // Contributions to the warband kind advance the warband row (2 active -> 2x).
    const noteRes = await note(db, USER_A, warbandDef.kind, 1, BASE + 1000);
    expect(noteRes.outcome).toBe("counted");
    const row = await db.query<{ progress: number; target: number }>(
      "select progress, target from public.clan_warband_weeks where clan_id = $1 and warband = 1 and week = $2",
      [clanId, week],
    );
    expect(row.rows[0]?.progress).toBe(1);
    expect(row.rows[0]?.target).toBe(clanGoalTarget(warbandDef.baseTarget, 2));

    // Incomplete until the target is reached.
    const early = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_warband_claim($1::uuid, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + 2000)],
    );
    expect(early.outcome).toBe("incomplete");

    await db.query(
      "update public.clan_warband_weeks set progress = target where clan_id = $1 and warband = 1 and week = $2",
      [clanId, week],
    );
    const claimed = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_warband_claim($1::uuid, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + 3000)],
    );
    expect(claimed).toMatchObject({
      outcome: "claimed",
      warband: 1,
      shells: CLAN.warbandReward.shells,
      material: clanGoalMaterial(week),
      material_count: CLAN.warbandReward.material,
    });
    const balance = await db.query<{ shells: number; materials: Record<string, number> }>(
      "select shells, materials from public.profiles where id = $1",
      [USER_A],
    );
    expect(balance.rows[0]?.shells).toBe(CLAN.warbandReward.shells);
    expect(balance.rows[0]?.materials[clanGoalMaterial(week)]).toBe(CLAN.warbandReward.material);

    const again = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_warband_claim($1::uuid, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(BASE + 4000)],
    );
    expect(again.outcome).toBe("already_claimed");
    // A clanmate claims their own reward once.
    const mate = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_warband_claim($1::uuid, $2::int, $3::timestamptz) as r",
      [USER_B, week, iso(BASE + 5000)],
    );
    expect(mate.outcome).toBe("claimed");

    // /me (clan_for_player) shows the warband goal and the claimed flag.
    const forPlayer = await rpc<{
      clan: {
        warband_goal: {
          week: number;
          warband: number;
          progress: number;
          target: number;
          claimed: boolean;
        };
      };
    }>(db, "select public.clan_for_player($1::uuid, $2::timestamptz) as r", [
      USER_A,
      iso(BASE + 6000),
    ]);
    expect(forPlayer.clan.warband_goal).toMatchObject({
      week,
      warband: 1,
      claimed: true,
    });
    expect(forPlayer.clan.warband_goal.progress).toBeGreaterThanOrEqual(
      forPlayer.clan.warband_goal.target,
    );

    // A member moved to warband 2 does not touch warband 1's progress.
    await rpc<Record<string, unknown>>(
      db,
      "select public.clan_manage_member($1::uuid, $2::uuid, null, 2, $3::timestamptz) as r",
      [USER_A, USER_B, iso(BASE + 7000)],
    );
    const warband2Def = clanWarbandGoal(week, 2);
    if (warband2Def.kind !== warbandDef.kind) {
      await note(db, USER_B, warband2Def.kind, 1, BASE + 8000);
      const wb1 = await db.query<{ progress: number }>(
        "select progress from public.clan_warband_weeks where clan_id = $1 and warband = 1 and week = $2",
        [clanId, week],
      );
      expect(wb1.rows[0]?.progress).toBe(row.rows[0]?.target as number);
      const wb2 = await db.query<{ progress: number }>(
        "select progress from public.clan_warband_weeks where clan_id = $1 and warband = 2 and week = $2",
        [clanId, week],
      );
      expect(wb2.rows[0]?.progress).toBe(1);
    }
  });

  it("grants the week's material with clan goal tiers and counts den yields toward a yield goal", async () => {
    await member(db, USER_A, "A", YIELD_BASE);
    await member(db, USER_B, "B", YIELD_BASE);
    const created = await rpc<{ clan: { id: string } }>(
      db,
      "select public.create_clan($1::uuid, 'Amber Wardens', $2::timestamptz) as r",
      [USER_A, iso(YIELD_BASE - HOUR_MS)],
    );
    const clanId = created.clan.id;
    await rpc<Record<string, unknown>>(
      db,
      "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_B, clanId, iso(YIELD_BASE - HOUR_MS)],
    );
    await db.query("update public.clan_members set joined_at = $2 where clan_id = $1", [
      clanId,
      iso(YIELD_BASE - 2 * DAY_MS),
    ]);
    const week = questWeek(questDay(YIELD_BASE));
    expect(clanWeeklyGoal(week).kind).toBe("yield");
    // Move USER_B to warband 2, whose seeded goal this week is also "yield".
    await rpc<Record<string, unknown>>(
      db,
      "select public.clan_manage_member($1::uuid, $2::uuid, null, 2, $3::timestamptz) as r",
      [USER_A, USER_B, iso(YIELD_BASE - HOUR_MS)],
    );
    expect(clanWarbandGoal(week, 2).kind).toBe("yield");

    const addGuard = async (owner: string, domain: string) => {
      await db.query(
        "insert into public.dens (domain, biome, owner_tribe, strength, updated_at) values ($1, 'highlands', 'mossborn', 0, $2::timestamptz)",
        [domain, iso(YIELD_BASE - HOUR_MS)],
      );
      const stats = JSON.stringify({ vigor: 4, bite: 2, guard: 3, wits: 2 });
      const res = await db.query<{ id: string }>(
        "insert into public.creatures (owner_id, species_id, stats) values ($1, 'bognewt', $2::jsonb) returning id",
        [owner, stats],
      );
      await db.query(
        "insert into public.den_guards (den_domain, creature_id, player_id, posted_at) values ($1, $2, $3, $4::timestamptz)",
        [domain, res.rows[0]?.id, owner, iso(YIELD_BASE - HOUR_MS)],
      );
    };
    await addGuard(USER_A, "a.com");
    await addGuard(USER_B, "b.com");

    const yieldRes = await rpc<Record<string, unknown>>(
      db,
      "select public.den_yield_tick($1::timestamptz, $2::timestamptz) as r",
      [iso(YIELD_BASE), iso(YIELD_BASE)],
    );
    expect(yieldRes.paid).toBe(2);

    const clanRow = await db.query<{ progress: number }>(
      "select progress from public.clan_weeks where clan_id = $1 and week = $2",
      [clanId, week],
    );
    expect(clanRow.rows[0]?.progress).toBe(2);
    const wb2 = await db.query<{ progress: number }>(
      "select progress from public.clan_warband_weeks where clan_id = $1 and warband = 2 and week = $2",
      [clanId, week],
    );
    expect(wb2.rows[0]?.progress).toBe(1);

    // The clan goal tiers pay the week's material too.
    await db.query(
      "update public.clan_weeks set progress = target where clan_id = $1 and week = $2",
      [clanId, week],
    );
    const claimed = await rpc<Record<string, unknown>>(
      db,
      "select public.clan_goal_claim($1::uuid, 3, $2::int, $3::timestamptz) as r",
      [USER_A, week, iso(YIELD_BASE + HOUR_MS)],
    );
    expect(claimed).toMatchObject({
      outcome: "claimed",
      tier: 3,
      material: clanGoalMaterial(week),
      material_count: 6,
    });
    const balance = await db.query<{ materials: Record<string, number> }>(
      "select materials from public.profiles where id = $1",
      [USER_A],
    );
    // One material from the yield plus six from the tier-3 claim.
    expect(balance.rows[0]?.materials[clanGoalMaterial(week)]).toBe(7);
  });
});
