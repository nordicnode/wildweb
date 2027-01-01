import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger, type LogRecord } from "../src/logging";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

// POST /me/trail and the trail record on GET /me (onboarding v2 O4, ADR-0128).

const START = Date.UTC(2027, 0, 4, 12, 10);
const USER = "user-1";

function setup(options: { rateLimited?: boolean } = {}) {
  let nowMs = START;
  const repository = new MemoryGameRepository(() => nowMs);
  const records: LogRecord[] = [];
  let limiterCalls = 0;
  const app = createApp({
    tokenVerifier: async (token) =>
      token === "token-user" ? { userId: USER, displayName: "Ada" } : null,
    repository,
    logger: createCaptureLogger(records),
    now: () => nowMs,
    rateLimiter: {
      consume: async () => {
        limiterCalls += 1;
        return options.rateLimited
          ? { allowed: false, retryAfterSeconds: 7 }
          : { allowed: true, retryAfterSeconds: 0 };
      },
    },
  });
  const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
  const request = async (path: string, init: RequestInit = {}, token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    const res = await app.request(path, { ...init, headers }, env);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, body, text, headers: res.headers };
  };
  return {
    repository,
    records,
    limiterCalls: () => limiterCalls,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    get: (path: string, token: string | null = "token-user") => request(path, {}, token),
    post: (path: string, body: unknown, token: string | null = "token-user") =>
      request(
        path,
        { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) },
        token,
      ),
  };
}

interface TrailBody {
  trail: { done: number; steps: number; skippedAt: string | null; showEverything: boolean };
}

interface ErrorBody {
  error: { code: string; message: string };
}

describe("POST /me/trail", () => {
  it("needs sign-in, goes through the rate limiter and needs a finished signup", async () => {
    const ctx = setup();
    expect((await ctx.post("/me/trail", { done: 1 }, null)).status).toBe(401);
    expect((await ctx.post("/me/trail", { done: 1 }, "token-other")).status).toBe(401);
    const noProfile = await ctx.post("/me/trail", { done: 1 });
    expect(noProfile.status).toBe(409);
    expect((noProfile.body as ErrorBody).error.code).toBe("profile_required");

    const limited = setup({ rateLimited: true });
    await limited.repository.createProfileIfMissing(USER, "Ada");
    const res = await limited.post("/me/trail", { done: 1 });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(limited.repository.profiles.get(USER)?.trail?.done).toBe(0);
  });

  it("saves progress from two devices into one record that only grows", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    // Laptop: First Trail done (trail 1, all five steps).
    let res = await ctx.post("/me/trail", { done: 0b1, steps: 0b11111 });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((res.body as TrailBody).trail).toEqual({
      done: 1,
      steps: 31,
      skippedAt: null,
      showEverything: false,
    });
    // Phone, still on an old copy: only knows trail 3. Nothing is lost.
    res = await ctx.post("/me/trail", { done: 0b100, steps: 0b1 });
    expect((res.body as TrailBody).trail).toMatchObject({ done: 0b101, steps: 31 });

    // GET /me carries the record, so the other device picks it up.
    const me = await ctx.get("/me");
    expect(me.status).toBe(200);
    expect((me.body as { profile: TrailBody }).profile.trail).toEqual({
      done: 0b101,
      steps: 31,
      skippedAt: null,
      showEverything: false,
    });
  });

  it("remembers the first Skip and lets Show everything be turned on and off", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    let res = await ctx.post("/me/trail", { skipped: true });
    const skippedAt = new Date(START).toISOString();
    expect((res.body as TrailBody).trail.skippedAt).toBe(skippedAt);
    ctx.setNow(START + 60_000);
    res = await ctx.post("/me/trail", { skipped: true, showEverything: true });
    expect((res.body as TrailBody).trail).toMatchObject({ skippedAt, showEverything: true });
    res = await ctx.post("/me/trail", { done: 2 });
    expect((res.body as TrailBody).trail.showEverything).toBe(true);
    res = await ctx.post("/me/trail", { showEverything: false });
    expect((res.body as TrailBody).trail).toMatchObject({ skippedAt, showEverything: false });
  });

  it("refuses malformed bodies, anything about a site, and leaves the record alone", async () => {
    const ctx = setup();
    await ctx.repository.createProfileIfMissing(USER, "Ada");
    for (const body of [
      { done: 512 },
      { done: -1 },
      { steps: 32 },
      { done: 1.5 },
      { skipped: false },
      { showEverything: "yes" },
      { done: 1, site: "example.com" },
      { done: 1, url: "https://example.com/page" },
      {},
      [],
      "not json",
    ]) {
      const res = await ctx.post("/me/trail", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((res.body as ErrorBody).error.code).toBe("bad_request");
    }
    expect(ctx.repository.profiles.get(USER)?.trail).toEqual({
      done: 0,
      steps: 0,
      skippedAt: null,
      showEverything: false,
    });
    // Nothing from a refused body reaches the logs.
    expect(JSON.stringify(ctx.records)).not.toContain("example.com");
  });
});
