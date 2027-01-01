import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Living villages C12 (ADR-0546): POST /village/favour reads one village's
// weekly tribe favour, and /scout answers the village's favour after its +1
// credit. Behind auth and the rate limit like every intent route.

const DAY = Date.UTC(2027, 0, 4, 12);
const WEEK = 7 * 86_400_000;
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = DAY;
  const repository = new MemoryGameRepository(() => nowMs);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: "user-1", displayName: "Ada" } : null,
    repository,
    logger: quietLogger,
    now: () => nowMs,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 17 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

  function postJson(path: string, body: unknown, token: string | null = "token-user") {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, env);
  }

  return {
    repository,
    postJson,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    async seedPlayer(userId: string, tribe: "mossborn" | "emberclaw" = "mossborn") {
      await repository.createProfileIfMissing(userId, "Fixture");
      await repository.pickTribe(userId, tribe);
    },
  };
}

describe("POST /village/favour", () => {
  it("requires auth and the rate limit, and answers an empty favour for a fresh village", async () => {
    const ctx = setup();
    const unauth = await ctx.postJson("/village/favour", { site: "youtube.com" }, null);
    expect(unauth.status).toBe(401);
    expect((await unauth.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "unauthorized" },
    });

    const limited = setup({ rateLimited: true });
    await limited.seedPlayer("user-1");
    const throttled = await limited.postJson("/village/favour", { site: "youtube.com" });
    expect(throttled.status).toBe(429);
  });

  it("answers Scout's +1 credit and never echoes the site back", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");

    const before = await ctx.postJson("/village/favour", { site: "youtube.com" });
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({
      favour: { week: expect.any(Number), leader: null, leaderPoints: 0, total: 0 },
    });

    const scout = await ctx.postJson("/scout", { site: "youtube.com" });
    expect(scout.status).toBe(200);
    const scouted = (await scout.json()) as {
      favour: { leader: string | null; leaderPoints: number; total: number };
    };
    expect(scouted.favour).toMatchObject({ leader: null, leaderPoints: 0, total: 1 });

    const after = await ctx.postJson("/village/favour", { site: "youtube.com" });
    const body = (await after.json()) as {
      favour: { leader: string | null; leaderPoints: number; total: number };
    };
    expect(body.favour).toMatchObject({ leader: null, leaderPoints: 0, total: 1 });
    expect(JSON.stringify(body)).not.toContain("youtube");
  });

  it("resets lazily when the stored week is over", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    await ctx.postJson("/scout", { site: "youtube.com" });
    ctx.setNow(DAY + WEEK);
    const next = await ctx.postJson("/village/favour", { site: "youtube.com" });
    const body = (await next.json()) as {
      favour: { leader: string | null; leaderPoints: number; total: number; week: number };
    };
    expect(body.favour).toMatchObject({ leader: null, leaderPoints: 0, total: 0 });
  });

  it("rejects a site that is not a valid den target", async () => {
    const ctx = setup();
    await ctx.seedPlayer("user-1");
    const bad = await ctx.postJson("/village/favour", { site: "not a domain" });
    expect(bad.status).toBe(400);
  });
});
