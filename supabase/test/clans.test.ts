import type { PGlite } from "@electric-sql/pglite";
import {
  CLAN,
  clanGoalEggSpecies,
  clanGoalTarget,
  clanSizeBracket,
  clanWeeklyGoal,
  isCuratedClanName,
  questDay,
  questWeek,
  regionNameFor,
} from "@wildweb/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProfile, createTestDb } from "./helpers";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Monday 2027-01-04 00:00 UTC (quest week 2974).
const BASE = Date.UTC(2027, 0, 4, 0);
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const USER_D = "44444444-4444-4444-8444-444444444444";
const USER_E = "55555555-5555-4555-8555-555555555555";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function member(
  db: PGlite,
  id: string,
  name: string,
  options: { tribe?: string; ageDays?: number; now?: number } = {},
): Promise<void> {
  const now = options.now ?? BASE;
  const age = options.ageDays ?? 10;
  await createProfile(db, id, name);
  await db.query(
    `update public.profiles
        set tribe_id = $2, tribe_picked_at = $3, created_at = $4
      where id = $1`,
    [id, options.tribe ?? "mossborn", iso(now - DAY_MS), iso(now - age * DAY_MS)],
  );
}

async function createClan(
  db: PGlite,
  user: string,
  name: string,
  now: number,
): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    "select public.create_clan($1::uuid, $2, $3::timestamptz) as r",
    [user, name, iso(now)],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

async function joinClan(
  db: PGlite,
  user: string,
  clanId: string,
  now: number,
): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    "select public.join_clan($1::uuid, $2::uuid, $3::timestamptz) as r",
    [user, clanId, iso(now)],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

async function note(
  db: PGlite,
  user: string,
  kind: string,
  amount: number,
  now: number,
): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    "select public.note_clan_activity($1::uuid, $2, $3::int, $4::timestamptz) as r",
    [user, kind, amount, iso(now)],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

async function tick(db: PGlite, now: number): Promise<Record<string, unknown>> {
  const res = await db.query<{ r: Record<string, unknown> }>(
    "select public.world_tick($1::timestamptz) as r",
    [iso(now)],
  );
  return res.rows[0]?.r as Record<string, unknown>;
}

describe("clans SQL (0028, ADR-0119)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("mirrors the shared word lists, target, bracket, week and naming helpers", async () => {
    const valid = ["Amber Wardens", "Zephyr Cohort", "Bramble Kin"];
    const invalid = [
      "amber wardens",
      "Amber Free Text",
      "Amber  Wardens",
      "Amber",
      "Amber Wardens X",
    ];
    for (const name of valid) {
      const res = await db.query<{ ok: boolean }>("select public.clan_name_ok($1) as ok", [name]);
      expect(res.rows[0]?.ok, name).toBe(true);
      expect(isCuratedClanName(name), name).toBe(true);
    }
    for (const name of invalid) {
      const res = await db.query<{ ok: boolean }>("select public.clan_name_ok($1) as ok", [name]);
      expect(res.rows[0]?.ok, name).toBe(false);
      expect(isCuratedClanName(name), name).toBe(false);
    }

    for (const active of [1, 2, 3, 4, 7, 8, 15, 16, 30, 100, 1000, 5000]) {
      const res = await db.query<{ t: number }>(
        "select public.clan_goal_target($1::int, $2::int) as t",
        [30, active],
      );
      expect(Number(res.rows[0]?.t), `active ${active}`).toBe(clanGoalTarget(30, active));
    }
    for (const members of [1, 30, 31, 100, 101, 500, 501, 5000]) {
      const res = await db.query<{ b: string }>("select public.clan_size_bracket($1::int) as b", [
        members,
      ]);
      expect(res.rows[0]?.b, `members ${members}`).toBe(clanSizeBracket(members).id);
    }
    for (const week of [0, 1, 5, 6, 2974, -1]) {
      const res = await db.query<{ k: string; b: number; e: string }>(
        "select public.clan_week_goal_kind($1::int) as k, public.clan_week_goal_base($1::int) as b, public.clan_goal_egg($1::int) as e",
        [week],
      );
      const def = clanWeeklyGoal(week);
      expect(res.rows[0]?.k, `kind ${week}`).toBe(def.kind);
      expect(Number(res.rows[0]?.b), `base ${week}`).toBe(def.baseTarget);
      expect(res.rows[0]?.e, `egg ${week}`).toBe(clanGoalEggSpecies(week));
    }
    const week = await db.query<{ w: number }>("select public.clan_week_of($1::timestamptz) as w", [
      iso(BASE + 5 * DAY_MS),
    ]);
    expect(Number(week.rows[0]?.w)).toBe(questWeek(questDay(BASE + 5 * DAY_MS)));

    const cases: Array<{ heartId: number; cell: number; clanId: string }> = [
      { heartId: 1, cell: 42, clanId: USER_A },
      { heartId: 987654, cell: 2559, clanId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
      { heartId: 7, cell: 1000, clanId: "12345678-1234-4234-8234-123456789abc" },
    ];
    for (const input of cases) {
      const res = await db.query<{ n: string }>(
        "select public.clan_region_name($1::bigint, $2::int, $3::uuid) as n",
        [input.heartId, input.cell, input.clanId],
      );
      expect(res.rows[0]?.n).toBe(regionNameFor(input));
    }
  });

  it("creates a clan free of energy only for an old enough tribemate with a curated name", async () => {
    await member(db, USER_A, "A", { ageDays: 2 });
    const tooNew = await createClan(db, USER_A, "Amber Wardens", BASE);
    expect(tooNew.outcome).toBe("account_too_new");

    await db.query("update public.profiles set created_at = $2 where id = $1", [
      USER_A,
      iso(BASE - 4 * DAY_MS),
    ]);
    const invalid = await createClan(db, USER_A, "Amber Free Text", BASE);
    expect(invalid.outcome).toBe("invalid_name");

    const created = await createClan(db, USER_A, "Amber Wardens", BASE);
    expect(created.outcome).toBe("created");
    const clan = created.clan as Record<string, unknown>;
    expect(clan.name).toBe("Amber Wardens");
    expect(clan.tribe_id).toBe("mossborn");
    expect(clan.rank).toBe("leader");
    expect(clan.warband).toBe(1);
    expect(String(clan.banner_seed)).toMatch(/^[0-9a-f]{32}$/);
    const energy = await db.query<{ energy: number }>(
      "select energy from public.profiles where id = $1",
      [USER_A],
    );
    expect(energy.rows[0]?.energy).toBe(12);

    const again = await createClan(db, USER_A, "Bramble Kin", BASE);
    expect(again.outcome).toBe("already_in_clan");

    await member(db, USER_B, "B");
    const taken = await createClan(db, USER_B, "Amber Wardens", BASE);
    expect(taken.outcome).toBe("name_taken");

    await member(db, USER_E, "E", { tribe: "emberclaw" });
    const crossTribe = await createClan(db, USER_E, "Amber Wardens", BASE);
    expect(crossTribe.outcome).toBe("created");
  });

  it("joins by tribe with auto warbands, ranks, leave cooldown and leadership succession", async () => {
    await member(db, USER_A, "A");
    await member(db, USER_B, "B");
    await member(db, USER_C, "C");
    await member(db, USER_D, "D");
    await member(db, USER_E, "E", { tribe: "emberclaw" });
    const created = await createClan(db, USER_A, "Amber Wardens", BASE);
    const clanId = (created.clan as { id: string }).id;

    const wrongTribe = await joinClan(db, USER_E, clanId, BASE);
    expect(wrongTribe.outcome).toBe("wrong_tribe");

    const joined = await joinClan(db, USER_B, clanId, BASE);
    expect(joined.outcome).toBe("joined");
    expect((joined.clan as Record<string, unknown>).rank).toBe("member");
    expect((joined.clan as Record<string, unknown>).warband).toBe(1);
    expect((joined.clan as Record<string, unknown>).member_count).toBe(2);

    // Fill warband 1 (12 members), then the 13th opens warband 2 as captain.
    const extras: string[] = [];
    for (let i = 0; i < 10; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      extras.push(id);
      await member(db, id, `Extra ${i}`);
      const res = await joinClan(db, id, clanId, BASE + i * 1000);
      expect(res.outcome, `extra ${i}`).toBe("joined");
    }
    const captain = await joinClan(db, USER_C, clanId, BASE + 20_000);
    expect(captain.outcome).toBe("joined");
    const captainClan = captain.clan as Record<string, unknown>;
    expect(captainClan.warband).toBe(2);
    expect(captainClan.rank).toBe("captain");

    // Officer cap is 1 per 50 members (at least 1).
    const promoted = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_manage_member($1::uuid, $2::uuid, 'officer', null, $3::timestamptz) as r",
      [USER_A, USER_B, iso(BASE + 30_000)],
    );
    expect(promoted.rows[0]?.r.outcome).toBe("updated");
    const overCap = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_manage_member($1::uuid, $2::uuid, 'officer', null, $3::timestamptz) as r",
      [USER_A, USER_C, iso(BASE + 31_000)],
    );
    expect(overCap.rows[0]?.r.outcome).toBe("officer_cap");

    // Officers can move members between warbands.
    const moved = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_manage_member($1::uuid, $2::uuid, null, 2, $3::timestamptz) as r",
      [USER_B, USER_C, iso(BASE + 32_000)],
    );
    expect(moved.rows[0]?.r).toMatchObject({ outcome: "updated", warband: 2 });

    // Leadership passes after 14 days inactive.
    await db.query("update public.clan_members set last_active_at = $2 where player_id = $1", [
      USER_A,
      iso(BASE - 15 * DAY_MS),
    ]);
    await db.query("update public.clan_members set last_active_at = $1 where player_id = $2", [
      iso(BASE),
      USER_B,
    ]);
    const ticked = await tick(db, BASE + HOUR_MS);
    expect(ticked.state).toBeDefined();
    const leader = await db.query<{ player_id: string; rank: string }>(
      "select player_id, rank from public.clan_members where clan_id = $1 and rank = 'leader'",
      [clanId],
    );
    expect(leader.rows).toEqual([{ player_id: USER_B, rank: "leader" }]);

    // Leaving starts a 24 h cooldown and passes leadership if the leader leaves.
    const left = await db.query<{ r: Record<string, unknown> }>(
      "select public.leave_clan($1::uuid, $2::timestamptz) as r",
      [USER_B, iso(BASE + 2 * HOUR_MS)],
    );
    expect(left.rows[0]?.r).toMatchObject({ outcome: "left", disbanded: false });
    const newLeader = await db.query<{ player_id: string }>(
      "select player_id from public.clan_members where clan_id = $1 and rank = 'leader'",
      [clanId],
    );
    expect(newLeader.rows).toHaveLength(1);
    const cooldown = await joinClan(db, USER_B, clanId, BASE + 3 * HOUR_MS);
    expect(cooldown.outcome).toBe("leave_cooldown");
    expect(cooldown.retry_at).toBeDefined();
    const afterCooldown = await joinClan(db, USER_B, clanId, BASE + 26 * HOUR_MS);
    expect(afterCooldown.outcome).toBe("joined");
  });

  it("counts weekly goal contributions after 24 h with a per-member daily cap and rewards tiers", async () => {
    await member(db, USER_A, "A");
    await member(db, USER_B, "B");
    const created = await createClan(db, USER_A, "Amber Wardens", BASE);
    const clanId = (created.clan as { id: string }).id;
    const goal = created.clan as { goal: { kind: string; target: number; progress: number } };
    const kind = goal.goal.kind;
    expect(kind).toBe(clanWeeklyGoal(questWeek(questDay(BASE))).kind);
    expect(goal.goal.target).toBe(
      clanGoalTarget(clanWeeklyGoal(questWeek(questDay(BASE))).baseTarget, 1),
    );

    // Founder joined just now: contributions wait 24 h.
    expect((await note(db, USER_A, kind, 1, BASE + 1000)).outcome).toBe("too_new");
    // Join USER_B and backdate both joins to count.
    await joinClan(db, USER_B, clanId, BASE);
    await db.query("update public.clan_members set joined_at = $2 where clan_id = $1", [
      clanId,
      iso(BASE - 2 * DAY_MS),
    ]);
    expect((await note(db, USER_A, "not-a-kind", 1, BASE + 2000)).outcome).toBe("invalid_kind");
    const otherKind = kind === "catch" ? "scout" : "catch";
    expect((await note(db, USER_A, otherKind, 1, BASE + 2000)).outcome).toBe("not_goal");

    for (let i = 0; i < CLAN.dailyContributionCap; i++) {
      const res = await note(db, USER_A, kind, 1, BASE + 10_000 + i * 1000);
      expect(res.outcome).toBe("counted");
    }
    expect((await note(db, USER_A, kind, 1, BASE + 40_000)).outcome).toBe("daily_cap");
    // Next UTC day resets the member's daily cap.
    const nextDay = BASE + DAY_MS + 1000;
    expect((await note(db, USER_A, kind, 1, nextDay)).outcome).toBe("counted");

    const goalRow = await db.query<{ progress: number; target: number }>(
      "select progress, target from public.clan_weeks where clan_id = $1 and week = $2",
      [clanId, questWeek(questDay(BASE))],
    );
    expect(goalRow.rows[0]?.progress).toBe(CLAN.dailyContributionCap + 1);

    // The goal target scales with active members in world_tick (2 active -> 2x).
    await tick(db, BASE + HOUR_MS);
    const scaled = await db.query<{ target: number; active_members: number }>(
      "select w.target, c.active_members from public.clan_weeks w join public.clans c on c.id = w.clan_id where w.clan_id = $1 and w.week = $2",
      [clanId, questWeek(questDay(BASE))],
    );
    expect(scaled.rows[0]?.active_members).toBe(2);
    expect(scaled.rows[0]?.target).toBe(
      clanGoalTarget(clanWeeklyGoal(questWeek(questDay(BASE))).baseTarget, 2),
    );

    // Tier 1 is claimable now; claiming grants Shells once, and tier 3 an egg.
    const target = scaled.rows[0]?.target as number;
    const tier1 = Math.ceil((target * 25) / 100);
    const tier3 = Math.ceil((target * 100) / 100);
    const claimed = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_goal_claim($1::uuid, 1, $2::int, $3::timestamptz) as r",
      [USER_A, questWeek(questDay(BASE)), iso(BASE + 3 * HOUR_MS)],
    );
    expect(claimed.rows[0]?.r).toMatchObject({ outcome: "claimed", tier: 1, shells: 30 });
    const repeat = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_goal_claim($1::uuid, 1, $2::int, $3::timestamptz) as r",
      [USER_A, questWeek(questDay(BASE)), iso(BASE + 3 * HOUR_MS + 1000)],
    );
    expect(repeat.rows[0]?.r.outcome).toBe("already_claimed");
    expect(goalRow.rows[0]?.progress as number).toBeGreaterThanOrEqual(tier1);
    const shells = await db.query<{ shells: number }>(
      "select shells from public.profiles where id = $1",
      [USER_A],
    );
    expect(shells.rows[0]?.shells).toBe(30);

    // Top tier needs the full target: fill the remaining progress, then claim.
    if ((goalRow.rows[0]?.progress as number) < tier3) {
      await db.query(
        "update public.clan_weeks set progress = $3 where clan_id = $1 and week = $2",
        [clanId, questWeek(questDay(BASE)), tier3],
      );
    }
    const top = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_goal_claim($1::uuid, 3, $2::int, $3::timestamptz) as r",
      [USER_A, questWeek(questDay(BASE)), iso(BASE + 4 * HOUR_MS)],
    );
    expect(top.rows[0]?.r).toMatchObject({
      outcome: "claimed",
      tier: 3,
      shells: 100,
      egg_species: clanGoalEggSpecies(questWeek(questDay(BASE))),
    });
    const eggs = await db.query<{ species_id: string; domain: string }>(
      "select species_id, domain from public.eggs where owner_id = $1",
      [USER_A],
    );
    expect(eggs.rows).toEqual([
      {
        species_id: clanGoalEggSpecies(questWeek(questDay(BASE))),
        domain: `clan:goal:${questWeek(questDay(BASE))}:${clanId}`,
      },
    ]);

    // A member who joined under 24 h ago cannot claim yet.
    await db.query("update public.clan_members set joined_at = $2 where player_id = $1", [
      USER_B,
      iso(BASE + 2 * HOUR_MS),
    ]);
    const tooNewClaim = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_goal_claim($1::uuid, 1, $2::int, $3::timestamptz) as r",
      [USER_B, questWeek(questDay(BASE)), iso(BASE + 3 * HOUR_MS)],
    );
    expect(tooNewClaim.rows[0]?.r.outcome).toBe("too_new");
  });

  it("summarises without a full roster and paginates/searches the roster", async () => {
    await member(db, USER_A, "Alpha");
    await member(db, USER_B, "Bravo");
    await member(db, USER_C, "Charlie");
    await member(db, USER_D, "Delta", { tribe: "emberclaw" });
    const created = await createClan(db, USER_A, "Amber Wardens", BASE);
    const clanId = (created.clan as { id: string }).id;
    await joinClan(db, USER_B, clanId, BASE);
    await joinClan(db, USER_C, clanId, BASE);

    const summary = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_summary($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_A, clanId, iso(BASE + 1000)],
    );
    const s = summary.rows[0]?.r as {
      outcome: string;
      clan: Record<string, unknown>;
      rank: Record<string, unknown>;
      contributors: Array<Record<string, unknown>>;
      named_regions: unknown[];
    };
    expect(s.outcome).toBe("ok");
    expect(s.clan.name).toBe("Amber Wardens");
    expect(s.clan.member_count).toBe(3);
    expect(s.contributors).toHaveLength(3);
    expect(JSON.stringify(s)).not.toContain("user@example.com");

    const outsider = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_summary($1::uuid, $2::uuid, $3::timestamptz) as r",
      [USER_D, clanId, iso(BASE + 1000)],
    );
    expect(outsider.rows[0]?.r.outcome).toBe("clan_not_found");

    const list = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_list($1::uuid, $2, 1, $3::timestamptz) as r",
      [USER_A, "amber", iso(BASE + 1000)],
    );
    expect(list.rows[0]?.r).toMatchObject({
      outcome: "ok",
      total: 1,
      clans: [{ name: "Amber Wardens" }],
    });
    const empty = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_list($1::uuid, $2, 1, $3::timestamptz) as r",
      [USER_A, "zzz", iso(BASE + 1000)],
    );
    expect(empty.rows[0]?.r).toMatchObject({ outcome: "ok", total: 0, clans: [] });

    const page1 = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_roster($1::uuid, $2::uuid, 1, '', $3::timestamptz) as r",
      [USER_A, clanId, iso(BASE + 1000)],
    );
    expect(page1.rows[0]?.r).toMatchObject({ outcome: "ok", page: 1, page_size: 25, total: 3 });
    const members = page1.rows[0]?.r.members as Array<Record<string, unknown>>;
    expect(members.map((m) => m.display_name)).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(members[0]?.rank).toBe("leader");
    const search = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_roster($1::uuid, $2::uuid, 1, 'brav', $3::timestamptz) as r",
      [USER_A, clanId, iso(BASE + 1000)],
    );
    expect(search.rows[0]?.r).toMatchObject({
      outcome: "ok",
      total: 1,
      members: [{ display_name: "Bravo" }],
    });
    const outsiderRoster = await db.query<{ r: Record<string, unknown> }>(
      "select public.clan_roster($1::uuid, $2::uuid, 1, '', $3::timestamptz) as r",
      [USER_D, clanId, iso(BASE + 1000)],
    );
    expect(outsiderRoster.rows[0]?.r.outcome).toBe("clan_not_found");
  });

  it("credits clans on Blight Hearts per active member and names the cleansed region permanently", async () => {
    await member(db, USER_A, "A");
    await member(db, USER_B, "B");
    await member(db, USER_C, "C");
    await member(db, USER_D, "D");
    const alpha = (await createClan(db, USER_A, "Amber Wardens", BASE)).clan as { id: string };
    const beta = (await createClan(db, USER_B, "Bramble Kin", BASE)).clan as { id: string };
    // Both clans have one member (active=1); make members old enough to count.
    await db.query("update public.clan_members set joined_at = $2 where player_id in ($1, $3)", [
      USER_A,
      iso(BASE - 2 * DAY_MS),
      USER_B,
    ]);
    await tick(db, BASE);

    const pulse = await db.query<{
      p: {
        state: {
          blight: {
            hearts: Array<{ id: number; cell: number; hp: number; maxHp: number; biome: string }>;
          };
        };
      };
    }>("select public.world_tick($1::timestamptz) as p", [iso(BASE)]);
    const heart = pulse.rows[0]?.p.state.blight.hearts[0] as {
      id: number;
      cell: number;
      hp: number;
      maxHp: number;
    };
    const biome = (
      await db.query<{ biome: string }>("select biome from public.blight_hearts where id = $1", [
        heart.id,
      ])
    ).rows[0]?.biome as string;
    const rewards = JSON.stringify({
      swamp: "bognewt",
      bazaar: "gilded-magpie",
      caverns: "glowmoth",
      reef: "reef-puffer",
      jungle: "canopy-howler",
      highlands: "highland-ibex",
    });
    const strike = async (user: string, now: number, damage: number) => {
      const res = await db.query<{ r: Record<string, unknown> }>(
        `select public.blight_cleanse($1::uuid, $2::int, $3::bigint, $4::int, $5::timestamptz,
           $6::int, $7::int, $8::int, $9::int, $10::jsonb) as r`,
        [user, null, heart.id, 2, iso(now), 3000, 40, 3, damage, rewards],
      );
      return res.rows[0]?.r as Record<string, unknown>;
    };

    // USER_A (Amber Wardens) deals 100; USER_B (Bramble Kin) deals 100; USER_C (no clan) deals 100.
    await strike(USER_A, BASE + 60_000, 100);
    await strike(USER_B, BASE + 61_000, 100);
    const broken = await strike(USER_C, BASE + 62_000, 100);
    expect(broken).toMatchObject({ outcome: "struck", damage: 100 });
    const credit = broken.clan_credit as Array<Record<string, unknown>>;
    expect(credit).toHaveLength(2);
    expect(credit[0]?.rank).toBe(1);
    expect(credit[0]?.clan_name).toBe("Amber Wardens");
    expect(credit[0]?.bracket).toBe("small");
    expect(credit[0]?.rate_bp).toBe(1_000_000);
    expect(credit[1]?.rank).toBe(2);
    expect(credit[1]?.clan_name).toBe("Bramble Kin");

    const named = broken.named_region as Record<string, unknown>;
    expect(named.name).toBe(
      regionNameFor({ heartId: heart.id, cell: heart.cell, clanId: alpha.id }),
    );
    expect(named.clan_name).toBe("Amber Wardens");
    expect(named.cell).toBe(heart.cell);
    const landmarks = await db.query<{
      name: string;
      clan_name: string;
      heart_id: number;
      cell: number;
    }>("select name, clan_name, heart_id, cell from public.landmark_names");
    expect(landmarks.rows).toEqual([
      {
        name: named.name,
        clan_name: "Amber Wardens",
        heart_id: heart.id,
        cell: heart.cell,
      },
    ]);

    // blight_status exposes the credit and landmark for the broken heart.
    const status = await db.query<{ s: Record<string, unknown> }>(
      "select public.blight_status($1::uuid, $2::timestamptz) as s",
      [USER_A, iso(BASE + 63_000)],
    );
    const hearts = status.rows[0]?.s.hearts as Array<Record<string, unknown>>;
    const row = hearts.find((h) => h.id === heart.id) as Record<string, unknown>;
    expect(row.landmark).toMatchObject({ name: named.name, clan_name: "Amber Wardens" });
    expect(row.clans).toHaveLength(2);

    // Permanent: the first name for the cell stays even if another label is attempted.
    await db.query(
      "insert into public.landmark_names (cell, biome, name, clan_id, clan_name, heart_id, week, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (cell) do nothing",
      [
        heart.cell,
        biome,
        "Other Name",
        beta.id,
        "Bramble Kin",
        heart.id + 1,
        2974,
        iso(BASE + 70_000),
      ],
    );
    const still = await db.query<{ name: string }>(
      "select name from public.landmark_names where cell = $1",
      [heart.cell],
    );
    expect(still.rows[0]?.name).toBe(named.name);
  });
});
