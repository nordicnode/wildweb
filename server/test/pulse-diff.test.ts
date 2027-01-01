import { worldHour } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const T0 = Date.UTC(2027, 0, 6, 12);
const ME = "user-me";

function setup(options: { rateLimited?: boolean } = {}) {
  const repository = new MemoryGameRepository(() => T0);
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-me" ? { userId: ME, displayName: "Ada" } : null,
    repository,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    gameSeed: "test-game-seed",
    now: () => T0,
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

describe("GET /pulse/diff (Backlog B-11, ADR-0188)", () => {
  it("requires auth, enforces the rate limit and refuses a missing or stale since", async () => {
    const ctx = setup();
    expect((await ctx.get("/pulse/diff?since=1", null)).res.status).toBe(401);
    const limited = setup({ rateLimited: true });
    expect((await limited.get("/pulse/diff?since=1")).res.status).toBe(429);
    expect((await ctx.get("/pulse/diff")).res.status).toBe(400);
    expect((await ctx.get("/pulse/diff?since=abc")).res.status).toBe(400);
    expect((await ctx.get(`/pulse/diff?since=${worldHour(T0)}`)).res.status).toBe(400);
    expect((await ctx.get(`/pulse/diff?since=${worldHour(T0) - 100}`)).res.status).toBe(400);
    expect((await ctx.get("/pulse/diff?since=1")).res.status).toBe(400);
  });

  it("answers what changed between a kept pulse and the current one", async () => {
    const ctx = setup();
    const hour = worldHour(T0);
    const since = hour - 1;
    const old = await ctx.repository.worldTick(since * 3600_000);
    expect(old?.hour).toBe(since);
    const res = await ctx.get(`/pulse/diff?since=${since}`);
    expect(res.res.status).toBe(200);
    expect(res.res.headers.get("Cache-Control")).toBe("private, max-age=60");
    expect(res.body.since).toBe(since);
    expect(res.body.hour).toBe(hour);
    expect(Array.isArray(res.body.changes)).toBe(true);
    for (const change of res.body.changes as Array<{ kind: string; text: string }>) {
      expect(["weather", "abundance", "herd", "blight", "event"]).toContain(change.kind);
      expect(change.text).not.toMatch(/https?:\/\/|wilds:|\.com/);
    }
  });
});
