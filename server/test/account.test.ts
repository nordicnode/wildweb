import { describe, expect, it } from "vitest";
import { EXPORT_TABLES } from "../src/account";
import { createApp } from "../src/app";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const NOW = Date.UTC(2027, 0, 1, 12);
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_CREATURE = "99999999-9999-4999-8999-999999999999";
const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };
const env = {
  EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN,
  SUPABASE_URL: "https://project.example.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
};

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}

interface StubOptions {
  /** rate_limit_hit answers, by p_key suffix (export/delete). */
  limits?: Record<string, boolean>;
  authDeleteStatus?: number;
  prepareStatus?: number;
  exportStatus?: number;
}

function build(fetchImpl: typeof fetch, issuedAt: number | null = NOW / 1000 - 60) {
  return createApp({
    tokenVerifier: async (token) =>
      token === "good" ? { userId: USER, displayName: "Tester", issuedAt } : null,
    logger: quietLogger,
    repository: new MemoryGameRepository(() => NOW),
    rateLimiter: { consume: async () => ({ allowed: true, retryAfterSeconds: 0 }) },
    now: () => NOW,
    accountFetch: fetchImpl,
  });
}

/** The account_export payload: one own row per table. The battles row is the
 * summary shape the RPC allow-list returns; nested site keys are planted in
 * activity data to prove the Worker's recursive strip. */
function exportTables(): Record<string, unknown[]> {
  const tables: Record<string, unknown[]> = {};
  for (const { table } of EXPORT_TABLES) {
    tables[table] = [{ player_id: USER }];
  }
  tables.battles = [
    {
      id: "battle-1",
      attacker_tribe: "mossborn",
      defender_tribe: "emberclaw",
      winner: "attacker",
      flipped: true,
      created_at: "2027-01-01T00:00:00Z",
    },
  ];
  tables.activity_events = [
    { id: 1, player_id: USER, kind: "den_held", data: { biome: "reef", domain: "github.com" } },
  ];
  return tables;
}

function stubFetch(calls: Call[], options: StubOptions = {}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url, method, body });
    if (url.includes("/rest/v1/rpc/rate_limit_hit")) {
      const key = String(body?.p_key ?? "");
      const kind = key.endsWith(":export") ? "export" : "delete";
      return Response.json(options.limits?.[kind] ?? true);
    }
    if (url.includes("/rest/v1/rpc/account_export")) {
      return options.exportStatus
        ? new Response(JSON.stringify({ message: "boom" }), { status: options.exportStatus })
        : Response.json(exportTables());
    }
    if (url.includes("/rest/v1/rpc/account_prepare_delete")) {
      return options.prepareStatus
        ? new Response(JSON.stringify({ message: "boom" }), { status: options.prepareStatus })
        : Response.json({ clan: { outcome: "left", disbanded: true } });
    }
    if (url.includes("/auth/v1/admin/users/")) {
      if (method === "DELETE") {
        const status = options.authDeleteStatus ?? 200;
        return new Response(JSON.stringify(status === 200 ? {} : { message: "boom" }), {
          status,
        });
      }
      return Response.json({
        id: USER,
        email: "player@example.com",
        created_at: "2026-12-01T00:00:00Z",
        last_sign_in_at: "2027-01-01T00:00:00Z",
        user_metadata: { full_name: "Real Legal Name" },
        identities: [{ provider: "google", identity_data: { name: "Real Legal Name" } }],
      });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  }) as typeof fetch;
}

const auth = { authorization: "Bearer good" };
const deleteInit = {
  method: "DELETE",
  headers: { ...auth, "content-type": "application/json" },
  body: JSON.stringify({ confirm: "DELETE" }),
};

describe("account export (task #68, ADR-0585)", () => {
  it("exports every player-keyed table via one RPC for the caller, with site keys stripped", async () => {
    const calls: Call[] = [];
    const res = await build(stubFetch(calls)).request("/me/export", { headers: auth }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("wildweb-export.json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    const body = JSON.parse(text) as {
      account: Record<string, unknown>;
      tables: Record<string, unknown[]>;
    };
    expect(body.account).toEqual({
      id: USER,
      email: "player@example.com",
      created_at: "2026-12-01T00:00:00Z",
      last_sign_in_at: "2027-01-01T00:00:00Z",
    });
    expect(Object.keys(body.tables).sort()).toEqual(EXPORT_TABLES.map((t) => t.table).sort());
    for (const name of Object.keys(body.tables)) {
      expect(body.tables[name], name).toHaveLength(1);
    }
    // Battles export as a summary: no stored input, so no defender side.
    expect(body.tables.battles?.[0]).toEqual({
      id: "battle-1",
      attacker_tribe: "mossborn",
      defender_tribe: "emberclaw",
      winner: "attacker",
      flipped: true,
      created_at: "2027-01-01T00:00:00Z",
    });
    // ADR-0043: no site domain or den key leaves, even nested in jsonb;
    // no provider name, no service key.
    expect(text).not.toContain("github.com");
    expect(text).not.toContain("wilds:");
    expect(text).not.toContain("Real Legal Name");
    expect(text).not.toContain("test-service-key");
    expect(text).not.toContain(OTHER_CREATURE);
    // One strict-limit hit, one auth read, one export RPC for this player —
    // never 36 per-table reads that PostgREST could truncate at 1,000 rows.
    expect(calls.map((c) => c.url.replace("https://project.example.co", ""))).toEqual([
      "/rest/v1/rpc/rate_limit_hit",
      `/auth/v1/admin/users/${USER}`,
      "/rest/v1/rpc/account_export",
    ]);
    expect(calls[0]?.body).toEqual({
      p_key: `acct:${USER}:export`,
      p_window_start: new Date(Math.floor(NOW / 600_000) * 600_000).toISOString(),
      p_limit: 1,
    });
    expect(calls[2]?.body).toEqual({ p_user_id: USER });
    // The allow-lists themselves name no site column and no battle input.
    for (const { table, columns } of EXPORT_TABLES) {
      for (const banned of ["domain", "den_domain", "den_key"]) {
        expect(columns, `${table}.${banned}`).not.toContain(banned);
      }
    }
    for (const table of ["battles", "blight_heart_strikes", "world_boss_strikes"]) {
      const columns = EXPORT_TABLES.find((t) => t.table === table)?.columns ?? [];
      for (const banned of ["input", "seed", "knocked_out", "result", "request_id"]) {
        expect(columns, `${table}.${banned}`).not.toContain(banned);
      }
    }
  });

  it("refuses export without auth", async () => {
    const res = await build(stubFetch([])).request("/me/export", {}, env);
    expect(res.status).toBe(401);
  });

  it("enforces its own 1-per-10-minutes limit with Retry-After", async () => {
    const calls: Call[] = [];
    const res = await build(stubFetch(calls, { limits: { export: false } })).request(
      "/me/export",
      { headers: auth },
      env,
    );
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(calls.some((c) => c.url.includes("account_export"))).toBe(false);
  });

  it("answers a plain 503 when the export RPC fails, without upstream detail", async () => {
    const res = await build(stubFetch([], { exportStatus: 500 })).request(
      "/me/export",
      { headers: auth },
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("boom");
  });
});

describe("account deletion (task #68, ADR-0585)", () => {
  it("requires the typed confirm and deletes nothing without it", async () => {
    const calls: Call[] = [];
    const app = build(stubFetch(calls));
    for (const body of [{}, { confirm: "delete" }, { confirm: "yes" }]) {
      const res = await app.request(
        "/me",
        {
          method: "DELETE",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        env,
      );
      expect(res.status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("requires a fresh token (iat within 10 minutes) as a cheap re-auth", async () => {
    for (const issuedAt of [NOW / 1000 - 601, null]) {
      const calls: Call[] = [];
      const res = await build(stubFetch(calls), issuedAt).request("/me", deleteInit, env);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: "reauth_required" } });
      expect(calls).toEqual([]);
    }
  });

  it("prepares (clan leave + counters), then deletes the auth user", async () => {
    const calls: Call[] = [];
    const res = await build(stubFetch(calls)).request("/me", deleteInit, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(
      calls.map((c) => `${c.method} ${c.url.replace("https://project.example.co", "")}`),
    ).toEqual([
      "POST /rest/v1/rpc/rate_limit_hit",
      "POST /rest/v1/rpc/account_prepare_delete",
      `DELETE /auth/v1/admin/users/${USER}`,
    ]);
    expect(calls[0]?.body).toEqual({
      p_key: `acct:${USER}:delete`,
      p_window_start: new Date(Math.floor(NOW / 3_600_000) * 3_600_000).toISOString(),
      p_limit: 3,
    });
    expect(calls[1]?.body).toEqual({
      p_user_id: USER,
      p_now: new Date(NOW).toISOString(),
    });
  });

  it("enforces its own 3-per-hour limit and deletes nothing when capped", async () => {
    const calls: Call[] = [];
    const res = await build(stubFetch(calls, { limits: { delete: false } })).request(
      "/me",
      deleteInit,
      env,
    );
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(calls.some((c) => c.url.includes("account_prepare_delete"))).toBe(false);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("treats a 404 from auth admin as already deleted (lost earlier response)", async () => {
    const res = await build(stubFetch([], { authDeleteStatus: 404 })).request(
      "/me",
      deleteInit,
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
  });

  it("deletes nothing when prepare fails, and answers a plain 503", async () => {
    const calls: Call[] = [];
    const res = await build(stubFetch(calls, { prepareStatus: 500 })).request(
      "/me",
      deleteInit,
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("boom");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("answers a plain 503 when the auth delete fails, without leaking upstream detail", async () => {
    const res = await build(stubFetch([], { authDeleteStatus: 500 })).request(
      "/me",
      deleteInit,
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("boom");
  });
});
