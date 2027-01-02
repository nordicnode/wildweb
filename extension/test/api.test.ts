import { describe, expect, it, vi } from "vitest";
import {
  ApiError,
  createApiClient,
  type MeResponse,
  type QuestClaimResult,
  type QuestsResponse,
  type QuestView,
} from "../src/api";
import type { AuthManager } from "../src/auth";
import { jsonResponse } from "./fakes";

const ME: MeResponse = {
  userId: "user-1",
  profile: {
    id: "user-1",
    displayName: "Ada",
    tribeId: null,
    tribePickedAt: null,
    energy: 12,
    energyUpdatedAt: "2026-12-30T00:00:00.000Z",
    hatchedAt: null,
    createdAt: "2026-12-30T00:00:00.000Z",
    smallestTribeBonus: false,
  },
  creatures: [],
};

function setup(options: {
  token?: string | null;
  refreshed?: { accessToken: string; expiresAt: number; refreshToken: string } | null;
  fetchImpl: typeof fetch;
}) {
  const ensureAccessToken = vi.fn(async () => options.token ?? null);
  const refresh = vi.fn(async () => options.refreshed ?? null);
  const auth = {
    ensureAccessToken,
    refresh,
  } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
  const client = createApiClient({
    apiUrl: "https://api.wildweb.example/",
    auth,
    fetchImpl: options.fetchImpl,
  });
  return { client, ensureAccessToken, refresh };
}

describe("Worker API client", () => {
  it("calls GET /me with the access token", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(ME));
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.getMe()).resolves.toEqual(ME);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/me");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
  });

  it("sends the turnstile token, tribe id and hatch intent as JSON", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/auth/complete-signup")) {
        return jsonResponse({ profile: ME.profile });
      }
      if (url.endsWith("/me/tribe")) {
        return jsonResponse({
          profile: { ...ME.profile, tribeId: "mossborn" },
          nudge: {
            smallestTribe: "tidewalkers",
            counts: { mossborn: 1, emberclaw: 0, tidewalkers: 0 },
          },
        });
      }
      return jsonResponse({ creature: { id: "creature-1" } }, 201);
    });
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await client.completeSignup("turnstile-token");
    await client.pickTribe("mossborn");
    await client.hatchStarter();

    const signupCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(signupCall[0]).toBe("https://api.wildweb.example/auth/complete-signup");
    expect(signupCall[1].method).toBe("POST");
    expect((signupCall[1].headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
    expect(JSON.parse(String(signupCall[1].body))).toEqual({ turnstileToken: "turnstile-token" });

    const tribeCall = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(tribeCall[0]).toBe("https://api.wildweb.example/me/tribe");
    expect(JSON.parse(String(tribeCall[1].body))).toEqual({ tribeId: "mossborn" });

    const hatchCall = fetchMock.mock.calls[2] as unknown as [string, RequestInit];
    expect(hatchCall[0]).toBe("https://api.wildweb.example/me/hatch");
    expect(hatchCall[1].method).toBe("POST");
    expect(hatchCall[1].body).toBeUndefined();
  });

  it("fetches the public den snapshot with strength tiers (ADR-0104)", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        dens: [{ domain: "github.com", ownerTribe: "mossborn", tier: 2 }],
        total: 1,
        limit: 1000,
        capped: false,
      }),
    );
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.getDenSnapshot()).resolves.toEqual({
      dens: [{ domain: "github.com", ownerTribe: "mossborn", tier: 2 }],
      total: 1,
      limit: 1000,
      capped: false,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/dens/snapshot");
    expect(init.method).toBe("GET");
  });

  it("fetches the latest den battle by den key (ADR-0105)", async () => {
    const battle = {
      denKey: "github.com",
      winner: "defender" as const,
      flipped: false,
      attackerTribe: "emberclaw" as const,
      defenderTribe: "mossborn" as const,
      createdAt: "2027-01-01T00:00:00.000Z",
      log: {
        v: 1,
        winner: "defender" as const,
        rounds: 1,
        fighters: [
          { id: "c1", side: "attacker" as const, speciesId: "bognewt" as const, maxHp: 20 },
          { id: "c2", side: "defender" as const, speciesId: "glowmoth" as const, maxHp: 18 },
        ],
        hits: [[1, 0, 1, 5, 13] as [number, number, number, number, number]],
      },
    };
    const fetchMock = vi.fn(async () => jsonResponse(battle));
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.getDenBattle("github.com")).resolves.toEqual(battle);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/dens/battle?denKey=github.com");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");

    const wildKey = `wilds:reef:${"a".repeat(64)}`;
    await client.getDenBattle(wildKey);
    const [wildUrl] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(wildUrl).toBe(
      `https://api.wildweb.example/dens/battle?denKey=${encodeURIComponent(wildKey)}`,
    );
  });

  it("reads village favour for the den card via POST /village/favour (ADR-0546)", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ favour: { week: 2976, leader: "mossborn", leaderPoints: 34, total: 41 } }),
    );
    const { client } = setup({
      token: "token-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.getVillageFavour("github.com")).resolves.toEqual({
      week: 2976,
      leader: "mossborn",
      leaderPoints: 34,
      total: 41,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/village/favour");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ site: "github.com" });
  });

  it("lists eggs from GET /me and hatches one via POST /eggs/hatch", async () => {
    const egg = {
      id: "egg-1",
      speciesId: "bognewt",
      hatchAt: "2027-01-04T12:00:00.000Z",
      bred: false,
    };
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/eggs/hatch")) {
        return jsonResponse({ creature: { id: "creature-1", speciesId: "bognewt" } });
      }
      return jsonResponse({ ...ME, eggs: [egg] });
    });
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const me = await client.getMe();
    expect(me.eggs).toEqual([egg]);

    await expect(client.hatchEgg("egg-1")).resolves.toMatchObject({
      creature: { id: "creature-1" },
    });
    const hatchCall = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(hatchCall[0]).toBe("https://api.wildweb.example/eggs/hatch");
    expect(hatchCall[1].method).toBe("POST");
    expect(JSON.parse(String(hatchCall[1].body))).toEqual({ eggId: "egg-1" });
  });

  it("breeds two parents via POST /breed", async () => {
    const egg = {
      id: "egg-1",
      speciesId: "bognewt",
      hatchAt: "2027-01-04T12:00:00.000Z",
      bred: true,
    };
    const fetchMock = vi.fn(async () => jsonResponse({ egg, replayed: false }));
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.breed("parent-a", "parent-b", "req-12345678")).resolves.toEqual({
      egg,
      replayed: false,
    });
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://api.wildweb.example/breed");
    expect(call[1].method).toBe("POST");
    expect(JSON.parse(String(call[1].body))).toEqual({
      parentA: "parent-a",
      parentB: "parent-b",
      requestId: "req-12345678",
    });
  });

  it("refreshes once on 401 and retries with the new token", async () => {
    let token = "old-token";
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      if (auth === "Bearer old-token") {
        return jsonResponse({ error: { code: "unauthorized", message: "Invalid" } }, 401);
      }
      return jsonResponse(ME);
    });
    const ensureAccessToken = vi.fn(async () => token);
    const refresh = vi.fn(async () => {
      token = "new-token";
      return { accessToken: "new-token", expiresAt: 1, refreshToken: "refresh-2" };
    });
    const client = createApiClient({
      apiUrl: "https://api.wildweb.example",
      auth: { ensureAccessToken, refresh } as unknown as Pick<
        AuthManager,
        "ensureAccessToken" | "refresh"
      >,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.getMe()).resolves.toEqual(ME);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect((secondInit.headers as Record<string, string>).Authorization).toBe("Bearer new-token");
  });

  it("does not loop when the refresh fails after a 401", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { code: "unauthorized", message: "Invalid" } }, 401),
    );
    const { client, refresh } = setup({
      token: "old-token",
      refreshed: null,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.getMe()).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps error envelopes to ApiError", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { code: "rate_limited", message: "Too many requests" } }, 429),
    );
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const error = await client.getMe().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 429,
      code: "rate_limited",
      message: "Too many requests",
    });
  });

  it("fails without a request when there is no access token", async () => {
    const fetchMock = vi.fn();
    const { client } = setup({
      token: null,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.getMe()).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends scout and guard intents with only the site name (ADR-0043)", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return jsonResponse({ domain: "github.com", energy: 9, energyUpdatedAt: "t" });
    });
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await client.scout("github.com");
    await client.guard("github.com", "11111111-1111-4111-8111-111111111111");

    expect(calls[0]?.[0]).toBe("https://api.wildweb.example/scout");
    expect(calls[0]?.[1].method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({ site: "github.com" });
    expect(calls[1]?.[0]).toBe("https://api.wildweb.example/guard");
    expect(JSON.parse(String(calls[1]?.[1].body))).toEqual({
      site: "github.com",
      creatureId: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("sends a biome hint on wild actions only when given (ADR-0135)", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return jsonResponse({ outcome: "escaped", speciesId: "bognewt", slot: 1 });
    });
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await client.scout("quiet-heron.example", "reef");
    await client.guard("quiet-heron.example", "11111111-1111-4111-8111-111111111111", "reef");
    await client.catchEncounter("quiet-heron.example", 7, "reef");
    await client.challenge("quiet-heron.example", ["c1"], "req-00000001", undefined, "reef");
    expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({
      site: "quiet-heron.example",
      biome: "reef",
    });
    expect(JSON.parse(String(calls[1]?.[1].body))).toEqual({
      site: "quiet-heron.example",
      creatureId: "11111111-1111-4111-8111-111111111111",
      biome: "reef",
    });
    expect(JSON.parse(String(calls[2]?.[1].body))).toEqual({
      site: "quiet-heron.example",
      slot: 7,
      biome: "reef",
    });
    expect(JSON.parse(String(calls[3]?.[1].body))).toEqual({
      site: "quiet-heron.example",
      creatureIds: ["c1"],
      requestId: "req-00000001",
      biome: "reef",
    });
  });

  it("sends a challenge intent with the site, creature ids and request id only", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return jsonResponse({ battleId: "b1", winner: "attacker", replayed: false });
    });
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const result = await client.challenge("github.com", ["c1", "c2"], "req-00000001");
    expect(result.battleId).toBe("b1");
    expect(calls[0]?.[0]).toBe("https://api.wildweb.example/challenge");
    expect(calls[0]?.[1].method).toBe("POST");
    expect(new Headers(calls[0]?.[1].headers).get("Authorization")).toBe("Bearer access-1");
    expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({
      site: "github.com",
      creatureIds: ["c1", "c2"],
      requestId: "req-00000001",
    });
  });

  it("sends an optional active pair for the v2 formation (ADR-0118)", async () => {
    const calls: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return jsonResponse({ battleId: "b1", winner: "attacker", replayed: false });
    });
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await client.challenge("github.com", ["c1", "c2", "c3"], "req-00000001", ["c3", "c1"]);
    expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({
      site: "github.com",
      creatureIds: ["c1", "c2", "c3"],
      requestId: "req-00000001",
      active: ["c3", "c1"],
    });
  });

  it("fetches the den snapshot without a token, a body or any URL data", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ dens: [{ domain: "github.com", ownerTribe: "mossborn" }] }),
    );
    const { client, ensureAccessToken } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.getDenSnapshot()).resolves.toEqual({
      dens: [{ domain: "github.com", ownerTribe: "mossborn" }],
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/dens/snapshot");
    expect(init.method).toBe("GET");
    expect(init.headers).toBeUndefined();
    expect(init.body).toBeUndefined();
    expect(ensureAccessToken).not.toHaveBeenCalled();
  });

  it("raises an ApiError when the snapshot request fails", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { code: "internal_error", message: "boom" } }, 500),
    );
    const { client } = setup({ fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(client.getDenSnapshot()).rejects.toBeInstanceOf(ApiError);
  });

  it("fetches the World Pulse publicly: GET /world with no token, no body, no URL", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ now: 1, pulse: { hour: 1 }, nextPulseAt: 2 }),
    );
    const { client, ensureAccessToken } = setup({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.getWorld()).resolves.toEqual({
      now: 1,
      pulse: { hour: 1 },
      nextPulseAt: 2,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/world");
    expect(init.method).toBe("GET");
    expect(init.headers).toBeUndefined();
    expect(init.body).toBeUndefined();
    expect(ensureAccessToken).not.toHaveBeenCalled();
  });
});

describe("API client edge states (ADR-0036)", () => {
  it("turns a rejected fetch into a network_error ApiError", async () => {
    const { client } = setup({
      token: "access-1",
      fetchImpl: (async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    });
    const error = await client.getMe().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: "network_error" });
  });

  it("reads Retry-After from a 429", async () => {
    const { client } = setup({
      token: "access-1",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: { code: "rate_limited", message: "x" } }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "17" },
        })) as unknown as typeof fetch,
    });
    await expect(client.getMe()).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      retryAfterSeconds: 17,
    });
  });

  it("posts a tend with only the creature id", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ creature: { id: "c1" }, tendsLeft: 3 }));
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.tend("c1")).resolves.toMatchObject({ tendsLeft: 3 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/tend");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ creatureId: "c1" });
  });
});

const QUEST_VIEW: QuestView = {
  id: "d20822-0",
  period: "daily",
  periodIndex: 20822,
  slot: 0,
  templateId: "scout-dens",
  family: "scout",
  trust: "server",
  metric: "scout",
  mode: "count",
  goal: 3,
  title: "Scout 3 dens",
  hint: "Scout dens on any sites you visit.",
  reward: { shells: 15, energy: 1, xp: 30, tp: 0, egg: false, eggSpecies: null },
  param: null,
  rerolled: false,
  progress: 1,
  complete: false,
  claimed: false,
};

const QUEST_STREAK = { current: 2, best: 4, doneToday: false, toBonus: 5, lastDay: 20821 };

const QUEST_LISTING: QuestsResponse = {
  day: 20822,
  week: 2975,
  now: 1,
  resetsAt: 2,
  weekResetsAt: 3,
  daily: [QUEST_VIEW],
  weekly: [],
  rerolledSlot: null,
  rerollAvailable: true,
  shells: 120,
  streak: QUEST_STREAK,
  rules: { streakDays: 7, streakBonusShells: 100, streakBonusXp: 150 },
};

describe("quest API calls (ADR-0100)", () => {
  it("fetches GET /quests with the access token", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(QUEST_LISTING));
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.getQuests()).resolves.toEqual(QUEST_LISTING);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/quests");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
    expect(init.body).toBeUndefined();
  });

  it("posts claim and reroll intents with only period and slot", async () => {
    const claim: QuestClaimResult = {
      outcome: "claimed",
      alreadyClaimed: false,
      quest: { ...QUEST_VIEW, progress: 3, complete: true, claimed: true },
      reward: { shells: 15, energy: 1, xp: 30, tp: 0, eggSpecies: null },
      bonus: null,
      progress: { creatureId: "c1", xp: 30, tpUnspent: 0, level: 3 },
      shells: 135,
      energy: 12,
      energyUpdatedAt: "2027-01-04T12:10:00.000Z",
      streak: QUEST_STREAK,
    };
    const calls: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return url.endsWith("/quests/claim")
        ? jsonResponse(claim)
        : jsonResponse({ ...QUEST_LISTING, rerolledSlot: 0 });
    });
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.claimQuest("daily", 1)).resolves.toEqual(claim);
    expect(calls[0]?.[0]).toBe("https://api.wildweb.example/quests/claim");
    expect(calls[0]?.[1].method).toBe("POST");
    expect(new Headers(calls[0]?.[1].headers).get("Authorization")).toBe("Bearer access-1");
    expect(JSON.parse(String(calls[0]?.[1].body))).toEqual({ period: "daily", slot: 1 });

    await expect(client.rerollQuest(2)).resolves.toMatchObject({ rerolledSlot: 0 });
    expect(calls[1]?.[0]).toBe("https://api.wildweb.example/quests/reroll");
    expect(calls[1]?.[1].method).toBe("POST");
    expect(JSON.parse(String(calls[1]?.[1].body))).toEqual({ slot: 2 });
  });

  it("maps quest refusals to ApiError with the server code", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          error: { code: "quest_incomplete", message: "That quest is not done yet" },
          progress: 1,
          goal: 3,
        },
        409,
      ),
    );
    const { client } = setup({
      token: "access-1",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.claimQuest("daily", 0)).rejects.toMatchObject({
      status: 409,
      code: "quest_incomplete",
    });
  });
});
