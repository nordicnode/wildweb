import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const T0 = Date.UTC(2027, 0, 2, 12);
const ME = "user-me";
const OTHER = "user-other";

function setup(options: { rateLimited?: boolean } = {}) {
  const nowMs = T0;
  const repository = new MemoryGameRepository(() => nowMs);
  const principals = new Map([
    ["token-me", { userId: ME, displayName: "Ada" }],
    ["token-other", { userId: OTHER, displayName: "Bo" }],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => principals.get(token) ?? null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    now: () => nowMs,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 17 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  async function get(path: string, token: string | null = "token-me") {
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await app.request(path, { headers }, env);
    return { res, body: (await res.json()) as Record<string, unknown> };
  }

  return { repository, get };
}

describe("GET /activity (ADR-0156)", () => {
  it("requires auth and enforces the rate limit", async () => {
    const ctx = setup();
    const anon = await ctx.get("/activity", null);
    expect(anon.res.status).toBe(401);
    const limited = setup({ rateLimited: true });
    const res = await limited.get("/activity");
    expect(res.res.status).toBe(429);
  });

  it("returns the player's own events plus world events and nothing of another player's", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(ME, "Ada");
    await ctx.repository.createProfileIfMissing(OTHER, "Bo");
    await ctx.repository.activityEventAdd({
      playerId: ME,
      kind: "den_taken",
      tribe: "emberclaw",
      data: { biome: "swamp" },
      now: T0 - 2000,
    });
    await ctx.repository.activityEventAdd({
      playerId: OTHER,
      kind: "den_held",
      tribe: "mossborn",
      data: { biome: "jungle" },
      now: T0 - 1000,
    });
    await ctx.repository.activityEventAdd({
      playerId: null,
      kind: "heart_broken",
      tribe: null,
      data: { biome: "reef" },
      now: T0 - 500,
    });

    const { res, body } = await ctx.get("/activity");
    expect(res.status).toBe(200);
    const events = body.events as Array<{ id: number; kind: string; data: unknown }>;
    expect(events.map((e) => e.kind)).toEqual(["heart_broken", "den_taken"]);
    expect(JSON.stringify(events)).not.toContain("youtube.com");
  });

  it("validates limit and since, and honours them", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(ME, "Ada");
    for (let i = 0; i < 3; i++) {
      await ctx.repository.activityEventAdd({
        playerId: ME,
        kind: "den_yield",
        tribe: "mossborn",
        data: { biome: "swamp", shells: 1, material: "peat", materialCount: 1 },
        now: T0 - (3 - i) * 1000,
      });
    }
    const limited = await ctx.get("/activity?limit=2");
    expect(limited.res.status).toBe(200);
    expect((limited.body.events as unknown[]).length).toBe(2);
    const badLimit = await ctx.get("/activity?limit=abc");
    expect(badLimit.res.status).toBe(400);
    const badSince = await ctx.get("/activity?since=-1");
    expect(badSince.res.status).toBe(400);
    const all = await ctx.get("/activity");
    const firstId = (all.body.events as Array<{ id: number }>)[2]?.id as number;
    const since = await ctx.get(`/activity?since=${firstId}`);
    expect((since.body.events as unknown[]).length).toBe(2);
  });
});
