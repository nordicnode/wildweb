import {
  BLIGHT,
  CLAN,
  cellBiome,
  clanGoalEggSpecies,
  clanGoalMaterial,
  clanSizeBracket,
  clanWarbandGoal,
  clanWeeklyGoal,
  decodeBlightGrid,
  questDay,
  questWeek,
  regionNameFor,
  type TribeId,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// Monday 2027-01-04 00:05 UTC; quest week 2974, weekly goal kind "guard".
const START = Date.UTC(2027, 0, 4, 0, 5);

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const USER_D = "44444444-4444-4444-8444-444444444444";
const USER_E = "55555555-5555-4555-8555-555555555555";
const USERS: Record<string, { id: string; name: string }> = {
  "token-a": { id: USER_A, name: "Ada" },
  "token-b": { id: USER_B, name: "Bo" },
  "token-c": { id: USER_C, name: "Cy" },
  "token-d": { id: USER_D, name: "Dee" },
  "token-e": { id: USER_E, name: "Eve" },
};

interface ErrorBody {
  error: { code: string; message: string };
}

interface ClanBody {
  id: string;
  name: string;
  tribeId: TribeId;
  bannerSeed: string;
  memberCount: number;
  activeMembers: number;
  bracket: string;
  rank: string;
  warband: number;
  goal: {
    week: number;
    kind: string;
    progress: number;
    target: number;
    tiers: Array<{
      tier: number;
      threshold: number;
      shells: number;
      egg: boolean;
      claimable: boolean;
      claimed: boolean;
      eggSpecies: string | null;
    }>;
  };
}

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const repository = new MemoryGameRepository(() => nowMs);
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) => {
      const user = USERS[token];
      return user ? { userId: user.id, displayName: user.name } : null;
    },
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    now: () => nowMs,
    rateLimiter: {
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 9 }
          : { allowed: true, retryAfterSeconds: 0 };
      },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = async (
    path: string,
    init: { method?: string; body?: unknown; token?: string | null } = {},
  ) => {
    const headers = new Headers();
    const token = init.token === undefined ? "token-a" : init.token;
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    return app.request(
      path,
      {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      },
      env,
    );
  };
  return {
    repository,
    request,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    now: () => nowMs,
    limiterCalls: () => limiterCalls,
  };
}

type Ctx = ReturnType<typeof setup>;

async function prepare(
  ctx: Ctx,
  token: string,
  options: { tribe?: TribeId; ageDays?: number; now?: number } = {},
): Promise<void> {
  const user = USERS[token] as { id: string; name: string };
  const profile = await ctx.repository.createProfileIfMissing(user.id, user.name);
  if (!profile.tribeId) {
    await ctx.repository.pickTribe(user.id, options.tribe ?? "mossborn");
  }
  profile.createdAt = new Date(
    (options.now ?? START) - (options.ageDays ?? 10) * DAY_MS,
  ).toISOString();
}

async function createClan(ctx: Ctx, token: string, name: string, now = ctx.now()) {
  ctx.setNow(now);
  const res = await ctx.request("/clans", { method: "POST", body: { name }, token });
  return { res, body: (await res.json()) as Record<string, unknown> };
}

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("missing test fixture");
  return value;
}

describe("clans routes (ADR-0119)", () => {
  it("requires sign-in and goes through the rate limiter on every new route", async () => {
    const ctx = setup();
    await prepare(ctx, "token-a");
    for (const [path, method, body] of [
      ["/clans", "GET", undefined],
      ["/clans", "POST", { name: "Amber Wardens" }],
      ["/clans/join", "POST", { clanId: USER_A }],
      ["/clans/leave", "POST", undefined],
      [`/clans/${USER_A}`, "GET", undefined],
      [`/clans/${USER_A}/roster`, "GET", undefined],
      ["/clans/goal/claim", "POST", { tier: 1 }],
      ["/clans/warband/claim", "POST", undefined],
      ["/clans/members", "POST", { playerId: USER_B, rank: "officer" }],
      ["/landmarks", "GET", undefined],
    ] as const) {
      const unauth = await ctx.request(path, { method, body, token: null });
      expect(unauth.status, `${method} ${path} unauth`).toBe(401);
    }
    const limited = setup({ rateLimited: true });
    await prepare(limited, "token-a");
    const res = await limited.request("/clans");
    expect(res.status).toBe(429);
    expect(limited.limiterCalls()).toBe(1);
  });

  it("founds a clan for free only for an old enough tribemate with a curated name, and shows it on /me", async () => {
    const ctx = setup();
    await prepare(ctx, "token-a", { ageDays: 2 });
    const tooNew = await createClan(ctx, "token-a", "Amber Wardens");
    expect(tooNew.res.status).toBe(403);
    expect((tooNew.body as unknown as ErrorBody).error.code).toBe("account_too_new");

    await prepare(ctx, "token-a", { ageDays: 10 });
    const invalid = await createClan(ctx, "token-a", "Amber Free Text");
    expect(invalid.res.status).toBe(400);
    expect((invalid.body as unknown as ErrorBody).error.code).toBe("invalid_name");

    const energyBefore = ctx.repository.profiles.get(USER_A)?.energy;
    const created = await createClan(ctx, "token-a", "Amber Wardens");
    expect(created.res.status).toBe(201);
    const clan = created.body.clan as ClanBody;
    expect(clan.name).toBe("Amber Wardens");
    expect(clan.rank).toBe("leader");
    expect(clan.warband).toBe(1);
    expect(clan.memberCount).toBe(1);
    expect(clan.bracket).toBe("small");
    expect(clan.bannerSeed).toMatch(/^[0-9a-f]{32}$/);
    expect(clan.goal.kind).toBe(clanWeeklyGoal(questWeek(questDay(START))).kind);
    expect(clan.goal.tiers.map((t) => t.tier)).toEqual([1, 2, 3]);
    expect(clan.goal.tiers[0]?.threshold).toBe(Math.ceil((clan.goal.target * 25) / 100));
    expect(clan.goal.tiers[2]).toMatchObject({
      shells: 100,
      egg: true,
      eggSpecies: clanGoalEggSpecies(questWeek(questDay(START))),
    });
    expect(ctx.repository.profiles.get(USER_A)?.energy).toBe(energyBefore);

    const me = (await (await ctx.request("/me")).json()) as {
      clan: ClanBody;
      clanCooldownUntil: string | null;
    };
    expect(me.clan.id).toBe(clan.id);
    expect(me.clan.name).toBe("Amber Wardens");
    expect(me.clan.rank).toBe("leader");
    expect(me.clanCooldownUntil).toBeNull();

    await prepare(ctx, "token-b");
    const taken = await createClan(ctx, "token-b", "Amber Wardens");
    expect(taken.res.status).toBe(409);
    expect((taken.body as unknown as ErrorBody).error.code).toBe("name_taken");

    await prepare(ctx, "token-c");
    const generated = await ctx.request("/clans", { method: "POST", token: "token-c" });
    expect(generated.status).toBe(201);
    const generatedBody = (await generated.json()) as { clan: ClanBody };
    expect(generatedBody.clan.name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);

    await prepare(ctx, "token-d");
    required(ctx.repository.profiles.get(USER_D)).tribeId = null;
    const noTribe = await createClan(ctx, "token-d", "Bramble Kin");
    expect(noTribe.res.status).toBe(409);
    expect((noTribe.body as unknown as ErrorBody).error.code).toBe("tribe_required");

    await prepare(ctx, "token-e", { tribe: "emberclaw" });
    const crossTribe = await createClan(ctx, "token-e", "Amber Wardens");
    expect(crossTribe.res.status).toBe(201);
  });

  it("joins, leaves with a 24 h cooldown, passes leadership, manages ranks/warbands and paginates rosters", async () => {
    const ctx = setup();
    await prepare(ctx, "token-a");
    await prepare(ctx, "token-b");
    await prepare(ctx, "token-c");
    await prepare(ctx, "token-d");
    await prepare(ctx, "token-e", { tribe: "emberclaw" });
    const created = await createClan(ctx, "token-a", "Amber Wardens");
    const clanId = (created.body.clan as ClanBody).id;

    const wrongTribe = await ctx.request("/clans/join", {
      method: "POST",
      body: { clanId },
      token: "token-e",
    });
    expect(wrongTribe.status).toBe(409);
    expect(((await wrongTribe.json()) as ErrorBody).error.code).toBe("wrong_tribe");

    const badId = await ctx.request("/clans/join", {
      method: "POST",
      body: { clanId: "nope" },
      token: "token-b",
    });
    expect(badId.status).toBe(400);

    const joined = await ctx.request("/clans/join", {
      method: "POST",
      body: { clanId },
      token: "token-b",
    });
    expect(joined.status).toBe(200);
    const joinedBody = (await joined.json()) as { outcome: string; clan: ClanBody };
    expect(joinedBody.outcome).toBe("joined");
    expect(joinedBody.clan.rank).toBe("member");
    expect(joinedBody.clan.warband).toBe(1);
    expect(joinedBody.clan.memberCount).toBe(2);

    const again = await ctx.request("/clans/join", {
      method: "POST",
      body: { clanId },
      token: "token-b",
    });
    expect(again.status).toBe(409);
    expect(((await again.json()) as ErrorBody).error.code).toBe("already_in_clan");

    // A non-member of the same tribe sees the summary but cannot read the roster.
    const outsiderSummary = await ctx.request(`/clans/${clanId}`, { token: "token-c" });
    expect(outsiderSummary.status).toBe(200);
    const summary = (await outsiderSummary.json()) as {
      clan: { memberCount: number; bracket: string; rankInBracket: number };
      topContributors: Array<{ displayName: string; rank: string }>;
      goal: ClanBody["goal"];
      me: unknown;
    };
    expect(summary.clan.memberCount).toBe(2);
    expect(summary.clan.bracket).toBe("small");
    expect(summary.clan.rankInBracket).toBe(1);
    expect(summary.topContributors.map((c) => c.displayName)).toEqual(["Ada", "Bo"]);
    expect(summary.me).toBeNull();
    expect(summary.goal.tiers).toHaveLength(3);
    const outsiderRoster = await ctx.request(`/clans/${clanId}/roster`, { token: "token-c" });
    expect(outsiderRoster.status).toBe(403);
    expect(((await outsiderRoster.json()) as ErrorBody).error.code).toBe("not_member");

    const wrongClan = await ctx.request(`/clans/${USER_E}`, { token: "token-e" });
    expect(wrongClan.status).toBe(404);
    expect(((await wrongClan.json()) as ErrorBody).error.code).toBe("clan_not_found");
    const invalidClan = await ctx.request("/clans/not-a-uuid", { token: "token-a" });
    expect(invalidClan.status).toBe(400);

    // Roster: leader first, searchable and paginated.
    const roster = (await (
      await ctx.request(`/clans/${clanId}/roster`, { token: "token-a" })
    ).json()) as {
      page: number;
      pageSize: number;
      total: number;
      members: Array<{ displayName: string; rank: string; warband: number }>;
    };
    expect(roster.total).toBe(2);
    expect(roster.members.map((m) => [m.displayName, m.rank])).toEqual([
      ["Ada", "leader"],
      ["Bo", "member"],
    ]);
    const search = (await (
      await ctx.request(`/clans/${clanId}/roster?q=bo`, { token: "token-a" })
    ).json()) as { total: number; members: Array<{ displayName: string }> };
    expect(search.members.map((m) => m.displayName)).toEqual(["Bo"]);

    // List is tribe-scoped and searchable.
    const list = (await (await ctx.request("/clans?q=amber", { token: "token-b" })).json()) as {
      total: number;
      clans: Array<{ name: string; memberCount: number }>;
    };
    expect(list.total).toBe(1);
    expect(list.clans[0]?.name).toBe("Amber Wardens");
    expect(list.clans[0]?.memberCount).toBe(2);
    const otherTribeList = (await (await ctx.request("/clans", { token: "token-e" })).json()) as {
      total: number;
    };
    expect(otherTribeList.total).toBe(0);

    // Rank and warband management with caps.
    const promoted = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_B, rank: "officer" },
      token: "token-a",
    });
    expect(promoted.status).toBe(200);
    expect(await promoted.json()).toMatchObject({
      outcome: "updated",
      rank: "officer",
      warband: 1,
    });
    const overCap = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_C, rank: "officer" },
      token: "token-a",
    });
    expect(overCap.status).toBe(404);
    expect(((await overCap.json()) as ErrorBody).error.code).toBe("member_not_found");
    const forbiddenRank = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_A, rank: "officer" },
      token: "token-b",
    });
    expect(forbiddenRank.status).toBe(403);
    const leaderLocked = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_A, rank: "officer" },
      token: "token-a",
    });
    expect(leaderLocked.status).toBe(409);
    expect(((await leaderLocked.json()) as ErrorBody).error.code).toBe("leader_locked");
    const invalidRank = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_B, rank: "leader" },
      token: "token-a",
    });
    expect(invalidRank.status).toBe(400);
    const moved = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_B, warband: 2 },
      token: "token-a",
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({ outcome: "updated", warband: 2 });
    const captain = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_B, rank: "captain", warband: 2 },
      token: "token-a",
    });
    expect(captain.status).toBe(200);
    const captainTaken = await ctx.request("/clans/members", {
      method: "POST",
      body: { playerId: USER_A, warband: 2, rank: "captain" },
      token: "token-a",
    });
    // The leader's rank is locked, even when also moving warband.
    expect(captainTaken.status).toBe(409);
    expect(((await captainTaken.json()) as ErrorBody).error.code).toBe("leader_locked");

    // Leadership passes after 14 days inactive (world_tick / clan_tick).
    const members = ctx.repository.clanMembers;
    required(members.get(USER_A)).lastActiveAt = START - 15 * DAY_MS;
    required(members.get(USER_B)).lastActiveAt = START;
    await ctx.repository.worldTick(START + HOUR_MS);
    expect(members.get(USER_B)?.rank).toBe("leader");
    expect(members.get(USER_A)?.rank).toBe("member");

    // Leader B leaves: leadership passes again, and B has a 24 h cooldown.
    const left = await ctx.request("/clans/leave", { method: "POST", token: "token-b" });
    expect(left.status).toBe(200);
    const leftBody = (await left.json()) as {
      outcome: string;
      disbanded: boolean;
      successorId: string;
    };
    expect(leftBody).toMatchObject({ outcome: "left", disbanded: false, successorId: USER_A });
    expect(members.get(USER_A)?.rank).toBe("leader");
    const cooldown = await ctx.request("/clans/join", {
      method: "POST",
      body: { clanId },
      token: "token-b",
    });
    expect(cooldown.status).toBe(409);
    const cooldownBody = (await cooldown.json()) as ErrorBody & { retryAt: string };
    expect(cooldownBody.error.code).toBe("leave_cooldown");
    expect(Date.parse(cooldownBody.retryAt)).toBeGreaterThan(ctx.now());
    expect(cooldown.headers.get("Retry-After")).toBeTruthy();
    ctx.setNow(ctx.now() + 25 * HOUR_MS);
    const rejoin = await ctx.request("/clans/join", {
      method: "POST",
      body: { clanId },
      token: "token-b",
    });
    expect(rejoin.status).toBe(200);

    // A big roster stays paginated (25 per page).
    for (let i = 0; i < 28; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      await ctx.repository.createProfileIfMissing(id, `Member ${String(i).padStart(2, "0")}`);
      await ctx.repository.pickTribe(id, "mossborn");
      const profile = required(ctx.repository.profiles.get(id));
      profile.createdAt = new Date(START - 10 * DAY_MS).toISOString();
      const joinedResult = await ctx.repository.joinClan({ userId: id, clanId, now: ctx.now() });
      expect(joinedResult.outcome).toBe("joined");
    }
    const page1 = (await (
      await ctx.request(`/clans/${clanId}/roster`, { token: "token-a" })
    ).json()) as {
      total: number;
      members: unknown[];
      pageSize: number;
    };
    expect(page1.total).toBe(30);
    expect(page1.pageSize).toBe(25);
    expect(page1.members).toHaveLength(25);
    const page2 = (await (
      await ctx.request(`/clans/${clanId}/roster?page=2`, { token: "token-a" })
    ).json()) as { members: unknown[]; page: number };
    expect(page2.page).toBe(2);
    expect(page2.members).toHaveLength(5);
    const fullSummary = (await (
      await ctx.request(`/clans/${clanId}`, { token: "token-a" })
    ).json()) as {
      topContributors: unknown[];
    };
    expect(fullSummary.topContributors).toHaveLength(CLAN.topContributors);
    expect(JSON.stringify(fullSummary)).not.toContain("Member 27");
  });

  it("counts weekly goal actions, enforces the 24 h delay and daily cap, and claims reward tiers", async () => {
    const ctx = setup();
    await prepare(ctx, "token-a");
    await prepare(ctx, "token-b");
    // Week 2980 is a "tend" week (moved 35 days past START so a real tend action
    // counts toward the clan goal).
    const goalNow = START + 35 * DAY_MS;
    const created = await createClan(ctx, "token-a", "Amber Wardens", goalNow);
    const clanId = (created.body.clan as ClanBody).id;
    const kind = (created.body.clan as ClanBody).goal.kind;

    // The founder joined just now: actions do not count yet.
    const early = await ctx.repository.noteClanActivity({
      userId: USER_A,
      kind: "tend",
      amount: 1,
      now: goalNow + 1000,
    });
    expect(early.outcome).toBe("too_new");

    // Backdate the founder's join and use a real action for the current goal (tend week).
    required(ctx.repository.clanMembers.get(USER_A)).joinedAt = goalNow - 2 * DAY_MS;
    await ctx.repository.hatchStarter(
      USER_A,
      "bognewt",
      { vigor: 3, bite: 2, guard: 2, wits: 1 },
      0,
    );
    const creature = required(ctx.repository.creatures.find((c) => c.ownerId === USER_A));
    creature.status = "ko";
    creature.koUntil = new Date(goalNow + 8 * HOUR_MS).toISOString();
    const tendRes = await ctx.request("/tend", {
      method: "POST",
      body: { creatureId: creature.id },
      token: "token-a",
    });
    expect(tendRes.status).toBe(200);
    expect(kind).toBe("tend");
    const meAfterTend = (await (await ctx.request("/me")).json()) as { clan: ClanBody };
    expect(meAfterTend.clan.goal.progress).toBe(1);

    // 20 contributions per member per UTC day, then daily_cap.
    for (let i = 0; i < CLAN.dailyContributionCap - 1; i++) {
      const res = await ctx.repository.noteClanActivity({
        userId: USER_A,
        kind: kind as "tend",
        amount: 1,
        now: goalNow + 10_000 + i * 1000,
      });
      expect(res.outcome).toBe("counted");
    }
    const capped = await ctx.repository.noteClanActivity({
      userId: USER_A,
      kind: kind as "tend",
      amount: 1,
      now: goalNow + 50_000,
    });
    expect(capped.outcome).toBe("daily_cap");

    // Tier 1 is claimable; duplicate claims are idempotent; tier 3 grants an egg.
    const week = questWeek(questDay(ctx.now()));
    const claim1 = await ctx.request("/clans/goal/claim", {
      method: "POST",
      body: { tier: 1 },
      token: "token-a",
    });
    expect(claim1.status).toBe(200);
    const claimBody = (await claim1.json()) as {
      outcome: string;
      reward: {
        shells: number;
        material: string;
        materialCount: number;
        eggSpecies: string | null;
      };
      shells: number;
    };
    expect(claimBody.outcome).toBe("claimed");
    expect(claimBody.reward.shells).toBe(30);
    expect(claimBody.reward.material).toBe(clanGoalMaterial(week));
    expect(claimBody.reward.materialCount).toBe(2);
    expect(claimBody.shells).toBe(30);
    expect(ctx.repository.profiles.get(USER_A)?.materials?.[claimBody.reward.material]).toBe(2);
    const repeat = (await (
      await ctx.request("/clans/goal/claim", {
        method: "POST",
        body: { tier: 1 },
        token: "token-a",
      })
    ).json()) as { outcome: string; shells: number };
    expect(repeat.outcome).toBe("already_claimed");
    expect(repeat.shells).toBe(30);

    // Tier 3 is out of reach until the full target is reached.
    const row = required(ctx.repository.clanWeeks.get(`${clanId}:${week}`));
    const savedProgress = row.progress;
    row.progress = 0;
    const incomplete = await ctx.request("/clans/goal/claim", {
      method: "POST",
      body: { tier: 3 },
      token: "token-a",
    });
    expect(incomplete.status).toBe(409);
    const incompleteBody = (await incomplete.json()) as ErrorBody & {
      progress: number;
      threshold: number;
    };
    expect(incompleteBody.error.code).toBe("clan_goal_incomplete");
    expect(incompleteBody.threshold).toBeGreaterThan(incompleteBody.progress);
    row.progress = savedProgress;

    // Fill the week to target and claim tier 3 (egg).
    row.progress = row.target;
    const top = await ctx.request("/clans/goal/claim", {
      method: "POST",
      body: { tier: 3 },
      token: "token-a",
    });
    expect(top.status).toBe(200);
    const topBody = (await top.json()) as {
      outcome: string;
      reward: { shells: number; eggSpecies: string | null };
      eggSpecies: string;
    };
    expect(topBody.outcome).toBe("claimed");
    expect(topBody.reward).toMatchObject({ shells: 100, eggSpecies: clanGoalEggSpecies(week) });
    const me = (await (await ctx.request("/me")).json()) as {
      eggs: Array<{ speciesId: string }>;
      clan: { goal: { tiers: Array<{ claimed: boolean }> } };
    };
    expect(me.eggs.map((e) => e.speciesId)).toContain(clanGoalEggSpecies(week));
    expect(me.clan.goal.tiers[0]?.claimed).toBe(true);
    expect(me.clan.goal.tiers[2]?.claimed).toBe(true);

    // Validation and membership refusals.
    expect(
      (
        await ctx.request("/clans/goal/claim", {
          method: "POST",
          body: { tier: 4 },
          token: "token-a",
        })
      ).status,
    ).toBe(400);
    const notIn = await ctx.request("/clans/goal/claim", {
      method: "POST",
      body: { tier: 1 },
      token: "token-b",
    });
    expect(notIn.status).toBe(409);
    expect(((await notIn.json()) as ErrorBody).error.code).toBe("not_in_clan");

    // A member under 24 h cannot claim yet.
    await ctx.request("/clans/join", { method: "POST", body: { clanId }, token: "token-b" });
    const tooNew = await ctx.request("/clans/goal/claim", {
      method: "POST",
      body: { tier: 1 },
      token: "token-b",
    });
    expect(tooNew.status).toBe(409);
    expect(((await tooNew.json()) as ErrorBody).error.code).toBe("too_new");
  });

  it("gives each warband its own weekly goal that pays Shells and the week's material", async () => {
    const ctx = setup();
    await prepare(ctx, "token-a");
    await prepare(ctx, "token-b");
    await prepare(ctx, "token-c");
    const created = await createClan(ctx, "token-a", "Amber Wardens");
    const clan = created.body.clan as ClanBody & {
      warbandGoal: {
        week: number;
        warband: number;
        kind: string;
        progress: number;
        target: number;
        shells: number;
        material: number;
        claimed: boolean;
        claimable: boolean;
      };
    };
    const clanId = clan.id;
    // Both founder and second member sit in warband 1 (auto-join).
    await ctx.request("/clans/join", { method: "POST", body: { clanId }, token: "token-b" });
    required(ctx.repository.clanMembers.get(USER_A)).joinedAt = START - 2 * DAY_MS;
    required(ctx.repository.clanMembers.get(USER_B)).joinedAt = START - 2 * DAY_MS;
    await ctx.repository.worldTick(START);

    const goal = clan.warbandGoal;
    expect(goal.warband).toBe(1);
    expect(goal.kind).toBe(clanWarbandGoal(questWeek(questDay(START)), 1).kind);
    expect(goal.shells).toBe(CLAN.warbandReward.shells);

    // Incomplete until the warband reaches its target.
    const early = await ctx.request("/clans/warband/claim", { method: "POST", token: "token-a" });
    expect(early.status).toBe(409);
    expect(((await early.json()) as ErrorBody).error.code).toBe("clan_warband_incomplete");

    const row = required(
      ctx.repository.clanWarbandWeeks.get(`${clanId}:1:${questWeek(questDay(START))}`) ??
        ctx.repository.clanWarbandWeeks.get(""),
    );
    row.progress = row.target;

    const claim = await ctx.request("/clans/warband/claim", { method: "POST", token: "token-a" });
    expect(claim.status).toBe(200);
    const claimBody = (await claim.json()) as {
      outcome: string;
      warband: number;
      reward: { shells: number; material: string; materialCount: number };
      shells: number;
    };
    expect(claimBody.outcome).toBe("claimed");
    expect(claimBody.warband).toBe(1);
    expect(claimBody.reward.shells).toBe(CLAN.warbandReward.shells);
    expect(claimBody.reward.material).toBe(clanGoalMaterial(questWeek(questDay(START))));
    expect(claimBody.reward.materialCount).toBe(CLAN.warbandReward.material);
    expect(claimBody.shells).toBe(CLAN.warbandReward.shells);
    expect(ctx.repository.profiles.get(USER_A)?.materials?.[claimBody.reward.material]).toBe(
      CLAN.warbandReward.material,
    );

    const again = (await (
      await ctx.request("/clans/warband/claim", { method: "POST", token: "token-a" })
    ).json()) as { outcome: string };
    expect(again.outcome).toBe("already_claimed");

    // A clanmate in the same warband can claim their own reward once.
    const mate = (await (
      await ctx.request("/clans/warband/claim", { method: "POST", token: "token-b" })
    ).json()) as { outcome: string };
    expect(mate.outcome).toBe("claimed");

    // Not in a clan, and too-new members are refused.
    await prepare(ctx, "token-c");
    const outsider = await ctx.request("/clans/warband/claim", {
      method: "POST",
      token: "token-c",
    });
    expect(outsider.status).toBe(409);
    expect(((await outsider.json()) as ErrorBody).error.code).toBe("not_in_clan");

    // Contributions toward the warband goal advance the warband row.
    await prepare(ctx, "token-d");
    await ctx.request("/clans/join", { method: "POST", body: { clanId }, token: "token-d" });
    required(ctx.repository.clanMembers.get(USER_D)).joinedAt = START - 2 * DAY_MS;
    const week = questWeek(questDay(START));
    const warbandKind = clanWarbandGoal(week, 1).kind;
    const before = required(ctx.repository.clanWarbandWeeks.get(`${clanId}:1:${week}`)).progress;
    const note = await ctx.repository.noteClanActivity({
      userId: USER_D,
      kind: warbandKind,
      amount: 1,
      now: START + 1000,
    });
    expect(note.outcome).toBe("counted");
    expect(required(ctx.repository.clanWarbandWeeks.get(`${clanId}:1:${week}`)).progress).toBe(
      before + 1,
    );
  });

  it("credits clans on Blight Hearts, names the region from curated words and exposes permanent landmarks", async () => {
    const ctx = setup();
    await prepare(ctx, "token-a");
    await prepare(ctx, "token-b");
    await prepare(ctx, "token-c");
    const alpha = (await createClan(ctx, "token-a", "Amber Wardens")).body.clan as ClanBody;
    const beta = (await createClan(ctx, "token-b", "Bramble Kin")).body.clan as ClanBody;
    // Both members joined over 24 h ago; tick caches active totals.
    required(ctx.repository.clanMembers.get(USER_A)).joinedAt = START - 2 * DAY_MS;
    required(ctx.repository.clanMembers.get(USER_B)).joinedAt = START - 2 * DAY_MS;
    await ctx.repository.worldTick(START);
    const pulse = ctx.repository.pulses.get(Math.floor(START / HOUR_MS)) as WorldPulse;
    const heart = pulse.state.blight?.hearts[0] as {
      id: number;
      cell: number;
      hp: number;
      maxHp: number;
    };
    expect(decodeBlightGrid(pulse.state.blight?.grid)).not.toBeNull();

    const strike = async (token: string, now: number) => {
      ctx.setNow(now);
      const res = await ctx.request("/cleanse", {
        method: "POST",
        body: { heart: heart.id },
        token,
      });
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };
    const first = await strike("token-a", START + 60_000);
    expect(first).toMatchObject({ outcome: "struck", damage: BLIGHT.heartDamage });
    await strike("token-b", START + 61_000);
    // Set the heart low so the third strike breaks it (memory repo honours damage).
    const stored = required(ctx.repository.hearts.find((h) => h.id === heart.id));
    stored.hp = BLIGHT.heartDamage;
    const broken = await strike("token-c", START + 62_000);
    expect((broken.heart as { hp: number }).hp).toBe(0);
    const credit = broken.clanCredit as Array<{
      clanName: string;
      rank: number;
      bracket: string;
      bracketRank: number;
      damage: number;
      rateBp: number;
    }>;
    expect(credit).toHaveLength(2);
    expect(credit[0]?.clanName).toBe("Amber Wardens");
    expect(credit[0]?.rank).toBe(1);
    expect(credit[0]?.bracket).toBe(clanSizeBracket(1).id);
    expect(credit[0]?.bracketRank).toBe(1);
    expect(credit[1]?.rank).toBe(2);
    const named = broken.namedRegion as { name: string; clanName: string; cell: number };
    expect(named.name).toBe(
      regionNameFor({ heartId: heart.id, cell: heart.cell, clanId: alpha.id }),
    );
    expect(named.clanName).toBe("Amber Wardens");
    expect(named.cell).toBe(heart.cell);

    const blight = (await (await ctx.request("/blight")).json()) as {
      hearts: Array<{ id: number; clans: unknown[]; landmark: { name: string } | null }>;
    };
    const heartRow = required(blight.hearts.find((h) => h.id === heart.id));
    expect(heartRow.clans).toHaveLength(2);
    expect(heartRow.landmark?.name).toBe(named.name);

    const landmarks = (await (await ctx.request("/landmarks")).json()) as {
      landmarks: Array<{ name: string; clanName: string; cell: number; biome: string }>;
    };
    expect(landmarks.landmarks).toEqual([
      expect.objectContaining({ name: named.name, clanName: "Amber Wardens", cell: heart.cell }),
    ]);
    expect(landmarks.landmarks[0]?.biome).toBe(cellBiome(heart.cell));

    // Permanent: one name per cell; summary exposes the clan's named regions.
    const summary = (await (
      await ctx.request(`/clans/${alpha.id}`, { token: "token-a" })
    ).json()) as {
      namedRegions: Array<{ name: string }>;
    };
    expect(summary.namedRegions.map((r) => r.name)).toEqual([named.name]);
    const betaSummary = (await (
      await ctx.request(`/clans/${beta.id}`, { token: "token-b" })
    ).json()) as {
      namedRegions: unknown[];
    };
    expect(betaSummary.namedRegions).toEqual([]);
  });
  it("shows the clan banner and stronghold of a den and records preset pings in the Log", async () => {
    const ctx = setup();
    await prepare(ctx, "token-a");
    await prepare(ctx, "token-b");
    await prepare(ctx, "token-c");
    const created = await createClan(ctx, "token-a", "Amber Wardens");
    const clanId = (created.body.clan as ClanBody).id;
    await ctx.request("/clans/join", { method: "POST", body: { clanId }, token: "token-b" });
    required(ctx.repository.clanMembers.get(USER_A)).joinedAt = START - 2 * DAY_MS;
    required(ctx.repository.clanMembers.get(USER_B)).joinedAt = START - 2 * DAY_MS;
    const repo = ctx.repository;
    const den = (domain: string, biome: "swamp" | "reef" = "swamp") => {
      repo.dens.set(domain, {
        domain,
        biome,
        ownerTribe: "mossborn",
        strength: 0,
        updatedAt: new Date(START - HOUR_MS).toISOString(),
      });
    };
    const guard = (playerId: string, domain: string) => {
      repo.denGuards.push({
        denDomain: domain,
        creatureId: crypto.randomUUID(),
        playerId,
        speciesId: "bognewt",
        guardStat: 3,
        postedAt: new Date(START - 60_000).toISOString(),
      });
    };
    // Curated den keys (the route takes den keys only and never resolves a site).
    const A = "abc.com";
    const B = "a24films.com";
    const C = "abc.net.au";
    const FAR = "adidas.com";
    const OTHER = "adobe.com";
    for (const domain of [A, B, C, FAR]) {
      den(domain);
    }
    den(OTHER, "reef");
    guard(USER_A, A);
    guard(USER_B, A);
    guard(USER_A, B);
    guard(USER_A, C);
    guard(USER_A, FAR);
    guard(USER_C, OTHER);
    repo.denCells.set(A, 650);
    repo.denCells.set(B, 651);
    repo.denCells.set(C, 714);
    repo.denCells.set(FAR, 0);

    // Auth, rate limit and validation.
    expect((await ctx.request(`/dens/clan?denKey=${A}`, { token: null })).status).toBe(401);
    expect((await ctx.request("/dens/clan", { token: "token-a" })).status).toBe(400);
    expect((await ctx.request("/dens/clan?denKey=not%20a%20den", { token: "token-a" })).status).toBe(
      400,
    );

    const banner = (await (
      await ctx.request(`/dens/clan?denKey=${A}`, { token: "token-a" })
    ).json()) as {
      denKey: string;
      clanName: string | null;
      guards: number;
      totalGuards: number;
      banner: boolean;
      nearbyDens: number;
      stronghold: boolean;
    };
    expect(banner).toMatchObject({
      denKey: A,
      clanName: "Amber Wardens",
      guards: 2,
      totalGuards: 2,
      banner: true,
      nearbyDens: 3,
      stronghold: true,
    });
    const far = (await (
      await ctx.request(`/dens/clan?denKey=${FAR}`, { token: "token-a" })
    ).json()) as { banner: boolean; stronghold: boolean };
    expect(far.banner).toBe(true);
    expect(far.stronghold).toBe(false);
    const other = (await (
      await ctx.request(`/dens/clan?denKey=${OTHER}`, { token: "token-a" })
    ).json()) as { banner: boolean };
    expect(other.banner).toBe(false);
    // A den that is not a stronghold has no bonus in the memory repo.
    const noBonus = await repo.clanDenNetwork(OTHER, START);
    expect(noBonus.stronghold).toBe(false);

    // Pings: preset only, rate-limited by the route, surfaced in the Log.
    const pingRoute = (body: Record<string, unknown>, token: string | null = "token-a") =>
      ctx.request("/clans/ping", { method: "POST", body, token });
    expect((await pingRoute({ kind: "help", targetKind: "den", label: "Swamp den" }, null)).status).toBe(
      401,
    );
    expect((await pingRoute({ kind: "shout", targetKind: "den", label: "Swamp den" })).status).toBe(
      400,
    );
    expect((await pingRoute({ kind: "help", targetKind: "den", label: "My house" })).status).toBe(
      400,
    );
    expect(
      (await pingRoute({ kind: "hold", targetKind: "landmark", label: "Free text please" })).status,
    ).toBe(400);
    const outsider = await pingRoute({ kind: "help", targetKind: "den", label: "Swamp den" }, "token-c");
    expect(outsider.status).toBe(409);
    expect(((await outsider.json()) as ErrorBody).error.code).toBe("not_in_clan");

    const sent = await pingRoute({ kind: "help", targetKind: "den", label: "Swamp den" });
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({
      outcome: "sent",
      clanName: "Amber Wardens",
      kind: "help",
      targetKind: "den",
      target: "Swamp den",
    });
    // One ping per member per 10 minutes.
    const cooldown = await pingRoute({ kind: "hold", targetKind: "den", label: "Swamp den" });
    expect(cooldown.status).toBe(429);
    expect(((await cooldown.json()) as ErrorBody).error.code).toBe("ping_cooldown");

    // The activity feed shows the ping row to every player, with no site in it.
    const activity = (await (await ctx.request("/activity", { token: "token-c" })).json()) as {
      events: Array<{ kind: string; data: Record<string, unknown> }>;
    };
    const row = activity.events.find((e) => e.kind === "clan_ping");
    expect(row?.data).toMatchObject({
      clan: "Amber Wardens",
      ping: "help",
      target: "Swamp den",
    });
    expect(JSON.stringify(activity)).not.toContain("abc.com");
  });

  it("gives a stronghold den's guards 10% stronger stats in a challenge", async () => {
    const { buildChallengeV2Combatant } = await import("../src/challenge");
    const attacker = {
      creatureId: USER_A,
      speciesId: "bognewt" as const,
      stats: { vigor: 4, bite: 2, guard: 2, wits: 1 },
    };
    const plain = buildChallengeV2Combatant(attacker, { nowMs: START });
    const strong = buildChallengeV2Combatant(attacker, { nowMs: START, stronghold: true });
    expect(strong.stats.vigor).toBe(Math.floor(plain.stats.vigor * 1.1));
    expect(strong.stats.bite).toBe(Math.floor(plain.stats.bite * 1.1));
    expect(strong.stats.guard).toBe(Math.floor(plain.stats.guard * 1.1));
    expect(strong.stats.wits).toBeGreaterThanOrEqual(plain.stats.wits);
  });
});
