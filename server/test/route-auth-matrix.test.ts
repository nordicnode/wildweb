import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { RateLimiter } from "../src/rate-limit";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const NOW = Date.UTC(2027, 0, 1, 12);
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };

// Every route the Worker serves that is meant to be readable without an account
// (B-34 route auth matrix: everything else must answer 401 without auth and 429
// when the account is rate limited). Adding a public route means adding it here.
const PUBLIC_ROUTES: readonly string[] = [
  "GET /health",
  "GET /turnstile",
  "GET /dens/snapshot",
  "GET /map/v1/world",
  "GET /map/v1/owners",
  "GET /map/v1/close/:tx/:ty/:ver",
  "GET /map/v1/village/:cell/:ward/:ver",
  "GET /sites",
  "GET /season",
  "GET /tribes/control",
  "GET /world",
];

const allowedLimiter: RateLimiter = {
  consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
};
const deniedLimiter: RateLimiter = {
  consume: async () => ({ allowed: false, retryAfterSeconds: 60 }),
};

function build(rateLimiter: RateLimiter) {
  return createApp({
    tokenVerifier: async (token) =>
      token === "token-a" ? { userId: "user-a", displayName: null } : null,
    logger: quietLogger,
    repository: new MemoryGameRepository(() => NOW),
    rateLimiter,
    now: () => NOW,
  });
}

const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };

function concrete(path: string): string {
  return path.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, "x");
}

function routeList(): {
  routes: Array<{ method: string; path: string; key: string }>;
  wildcards: string[];
} {
  const app = build(allowedLimiter);
  const seen = new Set<string>();
  const routes: Array<{ method: string; path: string; key: string }> = [];
  const wildcards: string[] = [];
  for (const route of app.routes) {
    const method = route.method.toUpperCase();
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      continue;
    }
    if (route.path === "*" || route.path.endsWith("/*")) {
      wildcards.push(`${method} ${route.path}`);
      continue;
    }
    const key = `${method} ${route.path}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    routes.push({ method, path: route.path, key });
  }
  return {
    routes: routes.sort((a, b) => a.key.localeCompare(b.key)),
    wildcards: wildcards.sort(),
  };
}

describe("route auth matrix (B-34)", () => {
  const { routes, wildcards } = routeList();

  it("finds the protected routes and leaves no wildcard route unchecked", () => {
    expect(routes.length).toBeGreaterThan(30);
    const protectedCount = routes.filter((r) => !PUBLIC_ROUTES.includes(r.key)).length;
    expect(protectedCount).toBeGreaterThan(25);
    // A wildcard handler could hide a protected route from the matrix, so there
    // must be none: every real route needs a concrete path.
    expect(wildcards).toEqual([]);
  });

  it("every protected route refuses an unauthenticated call with 401", async () => {
    const app = build(allowedLimiter);
    const failures: string[] = [];
    for (const route of routes) {
      if (PUBLIC_ROUTES.includes(route.key)) {
        continue;
      }
      const res = await app.request(concrete(route.path), { method: route.method }, env);
      if (res.status !== 401) {
        failures.push(`${route.key} -> ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("every public route is reachable without an account and ignores one", async () => {
    const app = build(allowedLimiter);
    const failures: string[] = [];
    for (const route of routes) {
      if (!PUBLIC_ROUTES.includes(route.key)) {
        continue;
      }
      const url = concrete(route.path);
      const anon = await app.request(url, { method: route.method }, env);
      if (anon.status === 401 || anon.status === 403) {
        failures.push(`${route.key} -> ${anon.status}`);
        continue;
      }
      // A public route must not vary per account: the same request with a token
      // answers with the same status and body.
      const authed = await app.request(
        url,
        { method: route.method, headers: { Authorization: "Bearer token-a" } },
        env,
      );
      if (authed.status !== anon.status || (await authed.text()) !== (await anon.text())) {
        failures.push(`${route.key} -> differs with an account (${anon.status}/${authed.status})`);
      }
    }
    expect(failures).toEqual([]);
    for (const key of PUBLIC_ROUTES) {
      expect(routes.map((r) => r.key)).toContain(key);
    }
  });

  it("every protected route answers 429 when the account is rate limited", async () => {
    const app = build(deniedLimiter);
    const failures: string[] = [];
    for (const route of routes) {
      if (PUBLIC_ROUTES.includes(route.key)) {
        continue;
      }
      const res = await app.request(
        concrete(route.path),
        { method: route.method, headers: { Authorization: "Bearer token-a" } },
        env,
      );
      if (res.status !== 429) {
        failures.push(`${route.key} -> ${res.status}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
