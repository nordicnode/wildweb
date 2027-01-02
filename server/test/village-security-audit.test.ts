import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// Security/privacy audit of the living-villages routes on main (board task
// #17): POST /village/claim + /village/donate (C9, server/src/villages.ts)
// and POST /village/favour (C12, server/src/village.ts). C7 has no route
// (hourly tick + public pulse token); C8/C10/C11 have no route on main yet,
// so this audit must be re-run over them when they land.
//
// The route-auth matrix already proves 401/429 for every protected route;
// this file pins the village-specific order and privacy properties: auth
// before the rate limit, the rate limit before any site resolution or
// repository work, and no site domain/URL in error responses or logs
// (ADR-0043) on the refusal paths, not just the happy path.

const NOW = Date.UTC(2027, 0, 4, 12, 5);
const ROUTES = ["/village/claim", "/village/donate", "/village/favour"] as const;

function setup(options: { rateLimited?: boolean } = {}) {
  const repository = new MemoryGameRepository(() => NOW);
  const logs: string[] = [];
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: "user-1", displayName: "Ada" } : null,
    repository,
    logger: {
      info: (event, fields) => logs.push(JSON.stringify([event, fields])),
      warn: (event, fields) => logs.push(JSON.stringify([event, fields])),
      error: (event, fields) => logs.push(JSON.stringify([event, fields])),
    },
    now: () => NOW,
    rateLimiter: {
      consume: async () =>
        options.rateLimited
          ? { allowed: false, retryAfterSeconds: 17 }
          : { allowed: true, retryAfterSeconds: 0 },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const post = (path: string, body: unknown, token: string | null = "token-user") => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    return app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, env);
  };
  return { repository, logs, post };
}

describe("village route security audit C9/C12 (task #17)", () => {
  it("refuses every village route without auth, before the rate limit", async () => {
    // Even with the limiter denying, an unauthenticated call is a 401: the
    // limiter is keyed by account and must never run (or leak) pre-auth.
    const ctx = setup({ rateLimited: true });
    for (const route of ROUTES) {
      const res = await ctx.post(route, { site: "youtube.com" }, null);
      expect(res.status, route).toBe(401);
      expect(await res.text()).not.toContain("youtube");
    }
    const forged = await ctx.post("/village/donate", { site: "youtube.com", shells: 5 }, "nope");
    expect(forged.status).toBe(401);
  });

  it("rate-limits every village route before site resolution or repository work", async () => {
    const ctx = setup({ rateLimited: true });
    await ctx.repository.createProfileIfMissing("user-1", "Ada");
    for (const route of ROUTES) {
      // An unresolvable site would 400/422/503 if resolution ran first; a
      // throttled account must get 429 without that work (or its DNS lookup).
      const res = await ctx.post(route, { site: "not a domain", shells: 5 });
      expect(res.status, route).toBe(429);
      expect(res.headers.get("Retry-After")).toBeTruthy();
    }
    expect(ctx.repository.villageClaims).toEqual([]);
    expect(ctx.repository.villageDonations).toEqual([]);
  });

  it("never echoes or logs the site on refusal paths (ADR-0043)", async () => {
    const ctx = setup();
    const profile = await ctx.repository.createProfileIfMissing("user-1", "Ada");
    profile.shells = 100;
    const refusals = [
      // Invalid shells: refused before the site is even resolved.
      await ctx.post("/village/donate", { site: "youtube.com", shells: 0 }),
      await ctx.post("/village/donate", { site: "youtube.com", shells: 51 }),
      await ctx.post("/village/donate", { site: "youtube.com", shells: 2.5 }),
      // Wrong request id for today's village request.
      await ctx.post("/village/claim", { site: "youtube.com", requestId: "forged" }),
      // A URL is not a registrable domain and must not be reflected back.
      await ctx.post("/village/favour", { site: "https://youtube.com/watch?v=secret" }),
      await ctx.post("/village/claim", { site: "https://youtube.com/watch?v=secret" }),
    ];
    for (const res of refusals) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      const body = await res.text();
      expect(body).not.toContain("youtube");
      expect(body).not.toMatch(/https?:\/\//);
    }
    const logged = ctx.logs.join("\n");
    expect(logged).not.toContain("youtube");
    expect(logged).not.toMatch(/https?:\/\//);
    expect(profile.shells).toBe(100);
    expect(ctx.repository.villageClaims).toEqual([]);
    expect(ctx.repository.villageDonations).toEqual([]);
  });

  it("ignores client-supplied reward/cap fields: the server derives the request", async () => {
    const ctx = setup();
    const profile = await ctx.repository.createProfileIfMissing("user-1", "Ada");
    profile.shells = 100;
    // Forged economics fields alongside a bad request id still refuse; with a
    // real claim they are never read (villages.test.ts pins the payout band).
    const res = await ctx.post("/village/claim", {
      site: "youtube.com",
      requestId: "forged",
      shells: 999_999,
      rewardShells: 999_999,
      bucket16: "wilds:bazaar:0000",
      day: "2020-01-01",
      userId: "someone-else",
    });
    expect(res.status).toBe(409);
    expect(profile.shells).toBe(100);
    expect(ctx.repository.villageClaims).toEqual([]);
  });

  it("keeps the favour answer private-cacheable and site-free", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing("user-1", "Ada");
    const res = await ctx.post("/village/favour", { site: "youtube.com" });
    expect(res.status).toBe(200);
    // Per-account read intent naming a site: never a shared-cache response.
    expect(res.headers.get("Cache-Control")).toContain("private");
    const body = await res.text();
    expect(body).not.toContain("youtube");
    expect(JSON.parse(body)).toEqual({
      favour: { week: expect.any(Number), leader: null, leaderPoints: 0, total: 0 },
    });
  });
});
