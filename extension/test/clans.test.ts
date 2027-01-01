import { clanGoalView, clanWarbandGoalView } from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  type BlightStatusResponse,
  type ClanListEntry,
  type ClanRosterMember,
  type ClanSummaryForMe,
  type ClanSummaryResponse,
  type CleanseResult,
  createApiClient,
} from "../src/api";
import type { AuthManager } from "../src/auth";
import { cleanseMessage, heartRows } from "../src/blight";
import {
  blightClanCreditLines,
  bracketLabel,
  clanCooldownText,
  clanGoalClaimNotice,
  clanGoalLine,
  clanLeaveNotice,
  clanListLines,
  clanNameOptions,
  clanRoleLine,
  clanSummaryLine,
  clanTierRows,
  contributorLines,
  namedRegionLine,
  regionLines,
  rosterLines,
  warbandClaimNotice,
  warbandGoalLine,
  warbandRewardLine,
} from "../src/clans";
import { friendlyError } from "../src/error-copy";
import { jsonResponse } from "./fakes";

const NOW = Date.UTC(2027, 0, 4, 12);

function goal(progress = 15, claimed: number[] = []) {
  return clanGoalView({
    week: 2975,
    progress,
    activeMembers: 2,
    claimedTiers: claimed,
  });
}

const clan: ClanSummaryForMe = {
  id: "clan-1",
  tribeId: "mossborn",
  name: "Amber Wardens",
  bannerSeed: "0123456789abcdef0123456789abcdef",
  createdAt: "2027-01-01T00:00:00.000Z",
  memberCount: 3,
  activeMembers: 2,
  bracket: "small",
  rank: "leader",
  warband: 1,
  joinedAt: "2027-01-02T00:00:00.000Z",
  weekPoints: 4,
  totalPoints: 10,
  goal: goal(),
  warbandGoal: clanWarbandGoalView({
    week: 2975,
    warband: 1,
    progress: 5,
    activeMembers: 2,
  }),
};

describe("clan text helpers", () => {
  it("offers deterministic curated names", () => {
    const choices = clanNameOptions("seed", 8);
    expect(choices).toHaveLength(8);
    expect(new Set(choices).size).toBe(8);
    expect(clanNameOptions("seed", 8)).toEqual(choices);
    for (const name of choices) {
      expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    }
  });

  it("formats role, bracket and weekly goal lines", () => {
    expect(bracketLabel("small")).toBe("Small (1-30)");
    expect(bracketLabel("unknown")).toBe("unknown");
    expect(clanRoleLine(clan)).toBe("Leader · Warband 1 · 3 members (2 active)");
    const g = goal(15, [1]);
    expect(clanGoalLine(g)).toBe("Weekly goal: Cleanse Blighted land · 15 / 60");
    const rows = clanTierRows(g);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      tier: 1,
      claimed: true,
      claimable: false,
      text: `Tier 1: 15 / 15 · 30 Shells + 2 Slate`,
    });
    expect(rows[1]).toMatchObject({
      tier: 2,
      claimed: false,
      claimable: false,
      text: `Tier 2: 15 / 36 · 60 Shells + 4 Slate`,
    });
    expect(rows[2]).toMatchObject({
      tier: 3,
      claimed: false,
      claimable: false,
      text: `Tier 3: 15 / 60 · 100 Shells + 6 Slate + Highland Ibex egg`,
    });
  });

  it("formats summary, contributors, regions, rosters and lists", () => {
    const summary: ClanSummaryResponse = {
      clan: {
        id: clan.id,
        tribeId: clan.tribeId,
        name: clan.name,
        bannerSeed: clan.bannerSeed,
        createdAt: clan.createdAt,
        memberCount: 3,
        activeMembers: 2,
        bracket: "small",
        rankInBracket: 1,
        rateBp: 35_000,
      },
      goal: goal(),
      topContributors: [
        {
          playerId: "p1",
          displayName: "Ada",
          rank: "leader",
          warband: 1,
          weekPoints: 4,
          isMe: true,
        },
        {
          playerId: "p2",
          displayName: "Bo",
          rank: "member",
          warband: 1,
          weekPoints: 2,
          isMe: false,
        },
      ],
      namedRegions: [
        {
          name: "Amber Reach",
          cell: 42,
          biome: "swamp",
          heartId: 5,
          week: 2974,
          createdAt: "2027-01-03T00:00:00.000Z",
        },
      ],
      me: { rank: "leader", warband: 1, joinedAt: clan.joinedAt, weekPoints: 4 },
    };
    expect(clanSummaryLine(summary)).toBe(
      "Amber Wardens · 3 members (2 active) · #1 in Small (1-30) · 3.5 per active",
    );
    expect(contributorLines(summary.topContributors)).toEqual([
      "1. Ada (you) · Leader · Warband 1 · 4 pts",
      "2. Bo · Member · Warband 1 · 2 pts",
    ]);
    expect(contributorLines([])).toEqual(["No contributions yet this week."]);
    expect(regionLines(summary.namedRegions, summary.clan.name)).toEqual([
      "Amber Reach · named by Amber Wardens · week 2974",
    ]);
    expect(regionLines([], "Amber Wardens")).toEqual(["No regions named yet."]);

    const roster: ClanRosterMember[] = [
      {
        playerId: "p1",
        displayName: "Ada",
        rank: "leader",
        warband: 1,
        joinedAt: "2027-01-02T00:00:00.000Z",
        weekPoints: 4,
        active: true,
      },
      {
        playerId: "p2",
        displayName: "Bo",
        rank: "member",
        warband: 2,
        joinedAt: "2027-01-02T00:00:00.000Z",
        weekPoints: 0,
        active: false,
      },
    ];
    expect(rosterLines(roster)).toEqual([
      "Ada · Leader · Warband 1 · 4 pts · active",
      "Bo · Member · Warband 2 · 0 pts · away",
    ]);
    expect(rosterLines([])).toEqual(["No members match that search."]);

    const entry: ClanListEntry = {
      id: "clan-1",
      tribeId: "mossborn",
      name: "Amber Wardens",
      bannerSeed: clan.bannerSeed,
      createdAt: clan.createdAt,
      memberCount: 3,
      activeMembers: 2,
      bracket: "small",
      rank: 1,
      rateBp: 35_000,
      goal: goal(),
    };
    expect(clanListLines([entry])).toEqual([
      "Amber Wardens · 3 members (2 active) · Small (1-30) #1 · goal 15/60",
    ]);
    expect(clanListLines([])).toEqual(["No clans in your tribe match that search yet."]);
  });

  it("formats cooldown, claim, leave, credit and named-region notices", () => {
    expect(clanCooldownText(new Date(NOW + 3 * 3_600_000).toISOString(), NOW)).toBe(
      "You can join another clan in 3h 0m.",
    );
    expect(clanCooldownText(new Date(NOW - 1000).toISOString(), NOW)).toBeNull();
    expect(clanCooldownText(null, NOW)).toBeNull();
    expect(
      clanGoalClaimNotice({
        outcome: "claimed",
        tier: 3,
        reward: { shells: 100, material: "peat", materialCount: 6, eggSpecies: "bognewt" },
        shells: 130,
        eggSpecies: "bognewt",
      }),
    ).toBe("Clan reward: +100 Shells + 6 Bog Peat and a Bognewt egg. Shells: 130.");
    expect(
      clanGoalClaimNotice({
        outcome: "already_claimed",
        tier: 1,
        reward: { shells: 30, material: "peat", materialCount: 2, eggSpecies: null },
        shells: 30,
        eggSpecies: null,
      }),
    ).toBe("Already claimed: +30 Shells + 2 Bog Peat. Shells: 30.");
    const wb = clanWarbandGoalView({
      week: 2975,
      warband: 1,
      progress: 0,
      activeMembers: 2,
    });
    expect(warbandGoalLine(wb)).toContain("Warband 1 goal:");
    expect(warbandRewardLine(wb)).toContain("25 Shells");
    expect(warbandRewardLine(wb)).toContain("Slate");
    expect(
      warbandClaimNotice({
        outcome: "claimed",
        warband: 1,
        reward: { shells: 25, material: "brass", materialCount: 3 },
        shells: 55,
      }),
    ).toBe("Warband reward: +25 Shells + 3 Brass Cog. Shells: 55.");
    expect(clanLeaveNotice(true)).toContain("disbanded");
    expect(clanLeaveNotice(false)).toContain("24 hours");
    expect(namedRegionLine({ name: "Amber Reach", clanName: "Amber Wardens" })).toBe(
      "Named Amber Reach by Amber Wardens.",
    );
    expect(namedRegionLine(null)).toBeNull();
    expect(
      blightClanCreditLines([
        {
          clanId: "clan-1",
          clanName: "Amber Wardens",
          damage: 100,
          contributors: 2,
          activeMembers: 2,
          memberCount: 3,
          bracket: "small",
          bracketRank: 1,
          rank: 1,
          rateBp: 500_000,
        },
      ]),
    ).toEqual(["#1 Amber Wardens · 100 damage · 2 strikers · Small (1-30) #1"]);
  });

  it("adds friendly copy for clan refusals, including the leave cooldown wait", () => {
    expect(friendlyError(new ApiError(403, "account_too_new", "")).text).toContain("3 days old");
    expect(friendlyError(new ApiError(409, "name_taken", "")).text).toContain("already taken");
    expect(friendlyError(new ApiError(409, "clan_goal_incomplete", "")).text).toContain(
      "isn't reached",
    );
    expect(friendlyError(new ApiError(409, "wrong_tribe", "")).text).toContain("one tribe");
    expect(friendlyError(new ApiError(409, "leave_cooldown", "", 3600)).text).toContain(
      "in 60 min",
    );
    expect(friendlyError(new ApiError(403, "forbidden", "")).text).toContain("leader");
  });

  it("shows clan credit and the named region on Blight feedback and heart rows", () => {
    const heart = {
      id: 1,
      cell: 5,
      biome: "caverns" as const,
      hp: 0,
      maxHp: 300,
      defeatedAt: new Date(NOW).toISOString(),
    };
    const result: CleanseResult = {
      outcome: "struck",
      cell: 5,
      points: null,
      needed: 3,
      clearsAt: NOW + 1000,
      heart,
      damage: 10,
      rewarded: 2,
      clanCredit: [
        {
          clanId: "clan-1",
          clanName: "Amber Wardens",
          damage: 100,
          contributors: 2,
          activeMembers: 2,
          memberCount: 3,
          bracket: "small",
          bracketRank: 1,
          rank: 1,
          rateBp: 500_000,
        },
      ],
      namedRegion: {
        name: "Amber Reach",
        cell: 5,
        biome: "caverns",
        clanId: "clan-1",
        clanName: "Amber Wardens",
        heartId: 1,
        week: 2974,
      },
      reward: { eggSpeciesId: "glowmoth", energyRefill: true },
      energy: 12,
      energyUpdatedAt: new Date(NOW).toISOString(),
    };
    const message = cleanseMessage(result);
    expect(message).toContain("Named Amber Reach by Amber Wardens.");
    expect(message).toContain("Top clan: Amber Wardens.");
    const credit = result.clanCredit;
    const named = result.namedRegion;
    if (!credit || !named) throw new Error("missing clan credit fixture");
    const status: BlightStatusResponse = {
      week: 2974,
      hearts: [
        {
          ...heart,
          contributors: 2,
          myDamage: 10,
          rewarded: true,
          clans: credit,
          landmark: named,
        },
      ],
      me: { cleanses: 1, cellPoints: 0, heartDamage: 10, today: 1 },
      coverage: { cells: 100, land: 784, pct: 12.8 },
      rules: { cost: 2, cellClearPoints: 3, heartDamage: 10, dailyCap: 40 },
    };
    const rows = heartRows(status);
    expect(rows[0]).toMatchObject({
      landmark: "Amber Reach",
      topClan: "#1 Amber Wardens · 100 damage · 2 strikers · Small (1-30) #1",
    });
  });
});

describe("clan API client", () => {
  function setup(fetchImpl: typeof fetch) {
    const auth = {
      ensureAccessToken: vi.fn(async () => "access-1"),
      refresh: vi.fn(async () => null),
    } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
    return createApiClient({ apiUrl: "https://api.wildweb.example/", auth, fetchImpl });
  }

  it("calls every clan endpoint with the right method, URL and body", async () => {
    const calls: Array<{ url: string; method: string; body: unknown; auth: string | undefined }> =
      [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        auth: headers.Authorization,
      });
      if (url.includes("/clans/join")) {
        return jsonResponse({ outcome: "joined", clan: null, cooldownUntil: null });
      }
      if (url.includes("/clans/leave")) {
        return jsonResponse({
          outcome: "left",
          disbanded: false,
          clanId: "clan-1",
          successorId: null,
          cooldownUntil: new Date(NOW).toISOString(),
        });
      }
      if (url.includes("/clans/goal/claim")) {
        return jsonResponse({
          outcome: "claimed",
          tier: 1,
          reward: { shells: 30, eggSpecies: null },
          shells: 30,
          eggSpecies: null,
        });
      }
      if (url.includes("/clans/members")) {
        return jsonResponse({ outcome: "updated", playerId: "p2", rank: "officer", warband: 1 });
      }
      if (url.includes("/landmarks")) {
        return jsonResponse({ landmarks: [] });
      }
      if (url.includes("/roster")) {
        return jsonResponse({ page: 2, pageSize: 25, total: 0, members: [] });
      }
      if (url.includes("/clans?")) {
        return jsonResponse({ page: 2, pageSize: 20, total: 0, clans: [] });
      }
      if (url.includes("/clans/clan-1")) {
        return jsonResponse({
          clan: { ...clan, rankInBracket: 1, rateBp: 35_000 },
          goal: goal(),
          topContributors: [],
          namedRegions: [],
          me: null,
        });
      }
      if (url.endsWith("/clans") && init?.method === "POST") {
        return jsonResponse({ outcome: "created", clan, cooldownUntil: null }, 201);
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    const client = setup(fetchMock);
    await client.getClans("amber", 2);
    await client.createClan("Amber Wardens");
    await client.createClan();
    await client.joinClan("clan-1");
    await client.leaveClan();
    await client.getClan("clan-1");
    await client.getClanRoster("clan-1", 2, "bo");
    await client.claimClanGoal(1);
    await client.manageClanMember("p2", { rank: "officer" });
    await client.manageClanMember("p2", { warband: 2 });
    await client.getLandmarks();

    expect(calls.every((c) => c.auth === "Bearer access-1")).toBe(true);
    expect(calls[0]).toMatchObject({
      url: "https://api.wildweb.example/clans?q=amber&page=2",
      method: "GET",
    });
    expect(calls[1]).toMatchObject({
      url: "https://api.wildweb.example/clans",
      method: "POST",
      body: { name: "Amber Wardens" },
    });
    expect(calls[2]?.body).toEqual({});
    expect(calls[3]).toMatchObject({
      url: "https://api.wildweb.example/clans/join",
      method: "POST",
      body: { clanId: "clan-1" },
    });
    expect(calls[4]).toMatchObject({
      url: "https://api.wildweb.example/clans/leave",
      method: "POST",
    });
    expect(calls[5]).toMatchObject({ url: "https://api.wildweb.example/clans/clan-1" });
    expect(calls[6]).toMatchObject({
      url: "https://api.wildweb.example/clans/clan-1/roster?page=2&q=bo",
    });
    expect(calls[7]).toMatchObject({
      url: "https://api.wildweb.example/clans/goal/claim",
      method: "POST",
      body: { tier: 1 },
    });
    expect(calls[8]).toMatchObject({ body: { playerId: "p2", rank: "officer" } });
    expect(calls[9]).toMatchObject({ body: { playerId: "p2", warband: 2 } });
    expect(calls[10]).toMatchObject({
      url: "https://api.wildweb.example/landmarks",
      method: "GET",
    });
  });

  it("surfaces leave_cooldown with its Retry-After seconds", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: "leave_cooldown", message: "wait" } }), {
          status: 409,
          headers: { "Content-Type": "application/json", "Retry-After": "3600" },
        }),
    ) as unknown as typeof fetch;
    const client = setup(fetchMock);
    const error = await client.joinClan("clan-1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "leave_cooldown", retryAfterSeconds: 3600 });
  });
});
