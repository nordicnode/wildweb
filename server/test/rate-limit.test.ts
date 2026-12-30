import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { DEFAULT_RATE_LIMIT } from "../src/rate-limit";
import { MemoryGameRepository, MemoryKv, TEST_EXTENSION_ORIGIN } from "./helpers";

function setup(now: () => number) {
  const tokens = new Map([
    ["token-a", "user-a"],
    ["token-b", "user-b"],
  ]);
  const kv = new MemoryKv();
  const app = createApp({
    tokenVerifier: async (token) => {
      const userId = tokens.get(token);
      return userId ? { userId, displayName: null } : null;
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    repository: new MemoryGameRepository(now),
    now,
  });
  const env = {
    EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN,
    RATE_LIMIT_KV: kv as unknown as KVNamespace,
  };
  return { app, env };
}

function call(
  app: ReturnType<typeof setup>["app"],
  env: ReturnType<typeof setup>["env"],
  token: string,
) {
  return app.request("/me", { headers: { Authorization: `Bearer ${token}` } }, env);
}

describe("per-account fixed-window rate limit", () => {
  it("uses a default of 60 requests per minute", () => {
    expect(DEFAULT_RATE_LIMIT).toBe(60);
  });

  it("allows the limit and then returns 429 with Retry-After", async () => {
    const windowStart = 60_000 * 10;
    const fixedNow = windowStart + 5_000;
    const { app, env } = setup(() => fixedNow);

    for (let i = 0; i < DEFAULT_RATE_LIMIT; i++) {
      const res = await call(app, env, "token-a");
      expect(res.status).toBe(200);
    }

    const blocked = await call(app, env, "token-a");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("55");
    expect(await blocked.json()).toEqual({
      error: { code: "rate_limited", message: "Too many requests" },
    });
  });

  it("keeps separate buckets per account", async () => {
    const fixedNow = 60_000 * 10 + 5_000;
    const { app, env } = setup(() => fixedNow);

    for (let i = 0; i < DEFAULT_RATE_LIMIT; i++) {
      expect((await call(app, env, "token-a")).status).toBe(200);
    }
    expect((await call(app, env, "token-a")).status).toBe(429);
    expect((await call(app, env, "token-b")).status).toBe(200);
  });

  it("resets when the fixed window rolls over", async () => {
    const windowStart = 60_000 * 10;
    let current = windowStart + 5_000;
    const { app, env } = setup(() => current);

    for (let i = 0; i < DEFAULT_RATE_LIMIT; i++) {
      await call(app, env, "token-a");
    }
    expect((await call(app, env, "token-a")).status).toBe(429);

    current = windowStart + 60_000;
    expect((await call(app, env, "token-a")).status).toBe(200);
  });

  it("fails closed when the KV binding is missing", async () => {
    const app = createApp({
      tokenVerifier: async () => ({ userId: "user-a", displayName: null }),
      logger: { info: () => {}, warn: () => {}, error: () => {} },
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
