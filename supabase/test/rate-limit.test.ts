import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

const W0 = "2026-12-30T12:00:00.000Z";
const W1 = "2026-12-30T12:01:00.000Z";

async function hit(db: PGlite, key: string, windowStart: string, limit: number): Promise<boolean> {
  const res = await db.query<{ allowed: boolean }>(
    "select public.rate_limit_hit($1, $2::timestamptz, $3) as allowed",
    [key, windowStart, limit],
  );
  return res.rows[0]?.allowed as boolean;
}

async function hitsFor(db: PGlite, key: string, windowStart: string): Promise<number | null> {
  const res = await db.query<{ hits: number }>(
    "select hits from public.rate_limit_windows where key = $1 and window_start = $2::timestamptz",
    [key, windowStart],
  );
  return res.rows[0]?.hits ?? null;
}

describe("rate_limit_hit", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("allows exactly `limit` hits per key and window, then denies", async () => {
    const results: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      results.push(await hit(db, "acct:a", W0, 3));
    }
    expect(results).toEqual([true, true, true, false, false]);
  });

  it("caps the stored count at limit + 1 so denied hits do not grow it", async () => {
    for (let i = 0; i < 10; i++) {
      await hit(db, "acct:a", W0, 3);
    }
    expect(await hitsFor(db, "acct:a", W0)).toBe(4);
  });

  it("keeps separate counters per key and per window", async () => {
    expect(await hit(db, "acct:a", W0, 1)).toBe(true);
    expect(await hit(db, "acct:a", W0, 1)).toBe(false);
    expect(await hit(db, "acct:b", W0, 1)).toBe(true);
    expect(await hit(db, "acct:a", W1, 1)).toBe(true);
    const rows = await db.query<{ count: number }>(
      "select count(*)::int as count from public.rate_limit_windows",
    );
    expect(rows.rows[0]?.count).toBe(3);
  });

  it("counts every hit when many arrive at once", async () => {
    const results = await Promise.all(
      Array.from({ length: 25 }, () => hit(db, "acct:burst", W0, 20)),
    );
    expect(results.filter(Boolean)).toHaveLength(20);
    expect(results.filter((allowed) => !allowed)).toHaveLength(5);
  });

  it("rejects invalid arguments", async () => {
    await expect(hit(db, "", W0, 3)).rejects.toThrow(/invalid key/);
    await expect(hit(db, "x".repeat(201), W0, 3)).rejects.toThrow(/invalid key/);
    await expect(hit(db, "acct:a", W0, 0)).rejects.toThrow(/limit must be at least 1/);
  });

  it("cleans up windows older than the cutoff and keeps newer ones", async () => {
    await hit(db, "acct:a", "2026-12-30T10:00:00.000Z", 5);
    await hit(db, "acct:b", "2026-12-30T10:59:00.000Z", 5);
    await hit(db, "acct:a", W0, 5);
    const res = await db.query<{ deleted: number }>(
      "select public.rate_limit_cleanup($1::timestamptz) as deleted",
      ["2026-12-30T11:00:00.000Z"],
    );
    expect(res.rows[0]?.deleted).toBe(2);
    const left = await db.query<{ key: string }>("select key from public.rate_limit_windows");
    expect(left.rows).toEqual([{ key: "acct:a" }]);
    expect(await hitsFor(db, "acct:a", W0)).toBe(1);
  });

  it("uses an unlogged table for throwaway counters", async () => {
    const res = await db.query<{ relpersistence: string }>(
      "select relpersistence from pg_class where oid = 'public.rate_limit_windows'::regclass",
    );
    expect(res.rows[0]?.relpersistence).toBe("u");
  });

  it("is not reachable by anon or authenticated clients", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      try {
        await expect(hit(db, "acct:a", W0, 3)).rejects.toThrow(/permission denied/i);
        await expect(db.query("select public.rate_limit_cleanup(now())")).rejects.toThrow(
          /permission denied/i,
        );
        await expect(db.query("select public.keep_alive('x')")).rejects.toThrow(
          /permission denied/i,
        );
        await expect(db.query("select * from public.rate_limit_windows")).rejects.toThrow(
          /permission denied/i,
        );
        await expect(db.query("select * from public.heartbeat")).rejects.toThrow(
          /permission denied/i,
        );
      } finally {
        await db.exec("reset role");
      }
    }
  });

  it("lets the service role call the functions", async () => {
    await db.exec("set role service_role");
    try {
      expect(await hit(db, "acct:a", W0, 3)).toBe(true);
    } finally {
      await db.exec("reset role");
    }
  });
});

describe("keep_alive", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  it("upserts a single heartbeat row with its source", async () => {
    await db.query("select public.keep_alive($1)", ["cron:first"]);
    const second = await db.query<{ beat: string }>("select public.keep_alive($1) as beat", [
      "cron:daily",
    ]);
    expect(second.rows[0]?.beat).toBeTruthy();
    const rows = await db.query<{ id: number; source: string }>(
      "select id, source from public.heartbeat",
    );
    expect(rows.rows).toEqual([{ id: 1, source: "cron:daily" }]);
  });

  it("falls back to a default source for blank input", async () => {
    await db.query("select public.keep_alive($1)", ["   "]);
    const rows = await db.query<{ source: string }>("select source from public.heartbeat");
    expect(rows.rows[0]?.source).toBe("worker");
  });
});
