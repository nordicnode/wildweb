import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createCaptureLogger } from "../src/logging";
import {
  createMemoryRateLimiter,
  createSupabaseRateLimiter,
  DEFAULT_FALLBACK_LIMIT,
  DEFAULT_RATE_LIMIT,
  type RateLimiter,
} from "../src/rate-limit";
import { createSupabaseRpc, type SupabaseRpc } from "../src/supabase-rpc";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };
const WINDOW_START = 60_000 * 10;

function setup(now: () => number, rateLimiter: RateLimiter = createMemoryRateLimiter({ now })) {
  const tokens = new Map([
    ["token-a", "user-a"],
    ["token-b", "user-b"],
  ]);
  const app = createApp({
    tokenVerifier: async (token) => {
      const userId = tokens.get(token);
      return userId ? { userId, displayName: null } : null;
    },
    logger: quietLogger,
    repository: new MemoryGameRepository(now),
    rateLimiter,
    now,
  });
  return { app, env: { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN } };
}

function call(app: ReturnType<typeof setup>["app"], env: object, token: string) {
  return app.request("/me", { headers: { Authorization: `Bearer ${token}` } }, env);
}

/** A fake `rate_limit_hit` that behaves like the SQL function. */
function fakeDbRpc() {
  const counts = new Map<string, number>();
  const calls: Array<{
    name: string;
    body: Record<string, unknown>;
    timeoutMs: number | undefined;
  }> = [];
  let failing: Error | null = null;
  const rpc: SupabaseRpc = async <T>(
    name: string,
    body: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ) => {
    calls.push({ name, body, timeoutMs: options?.timeoutMs });
    if (failing) {
      throw failing;
    }
    const key = `${body.p_key}|${body.p_window_start}`;
    const hits = Math.min((counts.get(key) ?? 0) + 1, Number(body.p_limit) + 1);
    counts.set(key, hits);
    return (hits <= Number(body.p_limit)) as T;
  };
  return {
    rpc,
    calls,
    fail(error: Error | null) {
      failing = error;
    },
  };
}

describe("per-account fixed-window rate limit (app)", () => {
  it("uses a default of 60 requests per minute", () => {
    expect(DEFAULT_RATE_LIMIT).toBe(60);
  });

  it("allows the limit and then returns 429 with Retry-After", async () => {
    const fixedNow = WINDOW_START + 5_000;
    const { app, env } = setup(() => fixedNow);

    for (let i = 0; i < DEFAULT_RATE_LIMIT; i++) {
      expect((await call(app, env, "token-a")).status).toBe(200);
    }

    const blocked = await call(app, env, "token-a");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("55");
    expect(await blocked.json()).toEqual({
      error: { code: "rate_limited", message: "Too many requests" },
    });
  });

  it("keeps separate buckets per account", async () => {
    const fixedNow = WINDOW_START + 5_000;
    const { app, env } = setup(() => fixedNow);

    for (let i = 0; i < DEFAULT_RATE_LIMIT; i++) {
      expect((await call(app, env, "token-a")).status).toBe(200);
    }
    expect((await call(app, env, "token-a")).status).toBe(429);
    expect((await call(app, env, "token-b")).status).toBe(200);
  });

  it("resets when the fixed window rolls over", async () => {
    let current = WINDOW_START + 5_000;
    const { app, env } = setup(() => current);

    for (let i = 0; i < DEFAULT_RATE_LIMIT; i++) {
      await call(app, env, "token-a");
    }
    expect((await call(app, env, "token-a")).status).toBe(429);

    current = WINDOW_START + 60_000;
    expect((await call(app, env, "token-a")).status).toBe(200);
  });

  it("fails closed with 500 when Supabase is not configured", async () => {
    const app = createApp({
      tokenVerifier: async () => ({ userId: "user-a", displayName: null }),
      logger: quietLogger,
      repository: new MemoryGameRepository(),
    });
    const res = await app.request(
      "/me",
      { headers: { Authorization: "Bearer token" } },
      { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN },
    );
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("internal_error");
  });
});

describe("app wiring with Supabase configured", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("counts each action with one rate_limit_hit RPC and never touches KV", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify(requests.length <= 2), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const fixedNow = WINDOW_START + 30_000;
    const app = createApp({
      tokenVerifier: async () => ({ userId: "user-a", displayName: null }),
      logger: quietLogger,
      repository: new MemoryGameRepository(() => fixedNow),
      now: () => fixedNow,
      rateLimit: 2,
    });
    const env = {
      EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN,
      SUPABASE_URL: "https://example.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    };
    const headers = { Authorization: "Bearer token" };
    expect((await app.request("/me", { headers }, env)).status).toBe(200);
    expect((await app.request("/me", { headers }, env)).status).toBe(200);
    const blocked = await app.request("/me", { headers }, env);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("30");

    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.url).toBe("https://example.supabase.co/rest/v1/rpc/rate_limit_hit");
      expect(request.body).toEqual({
        p_key: "acct:user-a",
        p_window_start: new Date(WINDOW_START).toISOString(),
        p_limit: 2,
      });
    }
  });

  it("keeps the fallback budget across requests in one isolate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    );
    const fixedNow = WINDOW_START + 1_000;
    const app = createApp({
      tokenVerifier: async () => ({ userId: "user-a", displayName: null }),
      logger: quietLogger,
      repository: new MemoryGameRepository(() => fixedNow),
      now: () => fixedNow,
    });
    const env = {
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    };
    const headers = { Authorization: "Bearer token" };
    const statuses: number[] = [];
    for (let i = 0; i < DEFAULT_FALLBACK_LIMIT + 2; i++) {
      statuses.push((await app.request("/me", { headers }, env)).status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(DEFAULT_FALLBACK_LIMIT);
    expect(statuses.slice(DEFAULT_FALLBACK_LIMIT)).toEqual([429, 429]);
  });
});

describe("createSupabaseRateLimiter", () => {
  it("allows while the database says so and denies with time left in the window", async () => {
    const db = fakeDbRpc();
    let nowMs = WINDOW_START + 12_300;
    const limiter = createSupabaseRateLimiter(db.rpc, { limit: 2, now: () => nowMs });
    expect(await limiter.consume("u1")).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(await limiter.consume("u1")).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(await limiter.consume("u1")).toEqual({ allowed: false, retryAfterSeconds: 48 });
    expect(await limiter.consume("u2")).toEqual({ allowed: true, retryAfterSeconds: 0 });
    nowMs = WINDOW_START + 60_000;
    expect(await limiter.consume("u1")).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(db.calls[0]).toEqual({
      name: "rate_limit_hit",
      body: {
        p_key: "acct:u1",
        p_window_start: new Date(WINDOW_START).toISOString(),
        p_limit: 2,
      },
      timeoutMs: 1_500,
    });
  });

  it("falls back to a small in-isolate budget when the database errors", async () => {
    const db = fakeDbRpc();
    db.fail(new Error("Supabase RPC rate_limit_hit failed with status 503"));
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    let nowMs = WINDOW_START + 1_000;
    const limiter = createSupabaseRateLimiter(db.rpc, {
      limit: 60,
      fallbackLimit: 3,
      now: () => nowMs,
      logger: createCaptureLogger(records),
    });
    const decisions = [];
    for (let i = 0; i < 5; i++) {
      decisions.push(await limiter.consume("u1"));
    }
    expect(decisions.map((d) => d.allowed)).toEqual([true, true, true, false, false]);
    expect(decisions[3]?.retryAfterSeconds).toBe(59);
    // Another account has its own fallback budget.
    expect((await limiter.consume("u2")).allowed).toBe(true);
    expect(records[0]).toMatchObject({
      level: "warn",
      event: "rate_limit_fallback",
      fields: { reason: "Error", allowed: true },
    });

    // The budget resets with the window, and recovery goes back to the DB.
    nowMs = WINDOW_START + 60_000;
    expect((await limiter.consume("u1")).allowed).toBe(true);
    db.fail(null);
    for (let i = 0; i < 10; i++) {
      expect((await limiter.consume("u1")).allowed).toBe(true);
    }
  });

  it("never lets the fallback exceed the normal limit", async () => {
    const db = fakeDbRpc();
    db.fail(new Error("down"));
    const limiter = createSupabaseRateLimiter(db.rpc, {
      limit: 2,
      fallbackLimit: 50,
      now: () => WINDOW_START,
    });
    const allowed = [];
    for (let i = 0; i < 4; i++) {
      allowed.push((await limiter.consume("u1")).allowed);
    }
    expect(allowed).toEqual([true, true, false, false]);
  });

  it("treats an unexpected response body like an error", async () => {
    const rpc: SupabaseRpc = async <T>() => ({ weird: true }) as T;
    const limiter = createSupabaseRateLimiter(rpc, { fallbackLimit: 1, now: () => WINDOW_START });
    expect((await limiter.consume("u1")).allowed).toBe(true);
    expect((await limiter.consume("u1")).allowed).toBe(false);
  });

  it("times out a slow database call and uses the fallback", async () => {
    const slowFetch = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    const rpc = createSupabaseRpc(
      { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k" },
      slowFetch,
    );
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const limiter = createSupabaseRateLimiter(rpc, {
      timeoutMs: 20,
      fallbackLimit: 1,
      now: () => WINDOW_START,
      logger: createCaptureLogger(records),
    });
    expect((await limiter.consume("u1")).allowed).toBe(true);
    expect((await limiter.consume("u1")).allowed).toBe(false);
    expect(records[0]?.event).toBe("rate_limit_fallback");
    expect(records[0]?.fields.reason).toBe("TimeoutError");
  });
});

describe("createMemoryRateLimiter", () => {
  it("counts per account and clears on window rollover", async () => {
    let nowMs = WINDOW_START;
    const limiter = createMemoryRateLimiter({ limit: 1, now: () => nowMs });
    expect((await limiter.consume("a")).allowed).toBe(true);
    expect(await limiter.consume("a")).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect((await limiter.consume("b")).allowed).toBe(true);
    nowMs += 60_000;
    expect((await limiter.consume("a")).allowed).toBe(true);
  });
});
