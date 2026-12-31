import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "./helpers";

const BASE = Date.UTC(2027, 0, 10, 0, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

describe("bustle pipeline SQL (0029, ADR-0120)", () => {
  let db: PGlite;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.close();
  });

  async function store(raw: string, day = 20000, views: Record<string, number> = {}) {
    const res = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_store_fetch($1, $2, $3, $4::jsonb, '{}'::jsonb, $5::timestamptz) as r",
      [day, "LIST1", raw, JSON.stringify(views), iso(BASE)],
    );
    return res.rows[0]?.r as Record<string, unknown>;
  }

  async function next(limit = 420) {
    const res = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_next_batch($1) as r",
      [limit],
    );
    return res.rows[0]?.r as Record<string, unknown>;
  }

  async function apply(day: number, offset: number, rows: Array<Record<string, unknown>>) {
    const res = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_apply_batch($1, $2, $3::jsonb, $4::timestamptz) as r",
      [day, offset, JSON.stringify(rows), iso(BASE + 1000)],
    );
    return res.rows[0]?.r as Record<string, unknown>;
  }

  it("parses Tranco CSV lines, ignores bad rows and caps at 10k", async () => {
    const raw =
      "1,google.com\r\n2,EXAMPLE.co.uk\r\nbad,line\r\n3,not valid\r\n4,cloudflare.com\r\n";
    const lines = await db.query<{ idx: number; rank: number; domain: string }>(
      "select idx, rank, domain from public.bustle_lines($1)",
      [raw],
    );
    expect(lines.rows).toEqual([
      { idx: 1, rank: 1, domain: "google.com" },
      { idx: 2, rank: 2, domain: "example.co.uk" },
      { idx: 3, rank: 4, domain: "cloudflare.com" },
    ]);
    expect(await store("garbage\nnot,csv")).toMatchObject({
      outcome: "invalid",
      reason: "no_lines",
    });
    const tenK = Array.from({ length: 10005 }, (_, i) => `${i + 1},d${i + 1}.example`).join("\n");
    const count = await db.query<{ n: number }>(
      "select count(*)::int as n from public.bustle_lines($1)",
      [tenK],
    );
    expect(count.rows[0]?.n).toBe(10000);
  });

  it("stores a day, hands out batches by offset and advances processed", async () => {
    const raw = "1,google.com\n2,cloudflare.com\n3,wikipedia.org\n4,amazon.com\n5,reddit.com\n";
    expect(await store(raw, 20001, { jungle: 1000 })).toEqual({
      outcome: "stored",
      day: 20001,
      total: 5,
    });
    const batch1 = await next(2);
    expect(batch1).toMatchObject({ outcome: "batch", day: 20001, offset: 0, total: 5 });
    expect(batch1.rows).toEqual([
      { rank: 1, domain: "google.com" },
      { rank: 2, domain: "cloudflare.com" },
    ]);
    const applied1 = await apply(20001, 0, [
      { rank: 1, domain: "google.com", biome: "caverns", tier: 7 },
      { rank: 2, domain: "cloudflare.com", biome: "caverns", tier: 6 },
    ]);
    expect(applied1).toMatchObject({ outcome: "applied", processed: 2, total: 5, done: false });
    const batch2 = await next(2);
    expect(batch2).toMatchObject({ offset: 2 });
    expect(batch2.rows).toEqual([
      { rank: 3, domain: "wikipedia.org" },
      { rank: 4, domain: "amazon.com" },
    ]);
    const applied2 = await apply(20001, 2, [
      { rank: 3, domain: "wikipedia.org", biome: "highlands", tier: 5 },
      { rank: 4, domain: "amazon.com", biome: "bazaar", tier: 5 },
    ]);
    expect(applied2).toMatchObject({ processed: 4, done: false });
    const batch3 = await next(2);
    expect(batch3.rows).toEqual([{ rank: 5, domain: "reddit.com" }]);
    const applied3 = await apply(20001, 4, [
      { rank: 5, domain: "reddit.com", biome: null, tier: 3 },
    ]);
    expect(applied3).toMatchObject({ outcome: "applied", processed: 5, total: 5, done: true });
    expect(await next(2)).toEqual({
      outcome: "finalize",
      day: 20001,
      offset: 5,
      total: 5,
      rows: [],
    });
    expect(await apply(20001, 5, [])).toMatchObject({ outcome: "applied", done: true });
    const domains = await db.query<{ domain: string; biome: string | null; tier: number }>(
      "select domain, biome, tier from public.bustle_domains where day = 20001 order by rank",
    );
    expect(domains.rows).toEqual([
      { domain: "google.com", biome: "caverns", tier: 7 },
      { domain: "cloudflare.com", biome: "caverns", tier: 6 },
      { domain: "wikipedia.org", biome: "highlands", tier: 5 },
      { domain: "amazon.com", biome: "bazaar", tier: 5 },
      { domain: "reddit.com", biome: null, tier: 3 },
    ]);
    const bases = await db.query<{ r: Record<string, number> }>(
      "select public.bustle_region_bases($1) as r",
      [20001],
    );
    expect(bases.rows[0]?.r.caverns).toBeCloseTo(1 + 1 / 2, 12);
    expect(bases.rows[0]?.r.highlands).toBeCloseTo(1 / 3, 12);
    expect(bases.rows[0]?.r.bazaar).toBeCloseTo(1 / 4, 12);
    expect(bases.rows[0]?.r.reddit).toBeUndefined();
  });

  it("publishes region rows, a compact fixed-URL sites table, history and pruning", async () => {
    const raw = "1,google.com\n2,cloudflare.com\n3,wikipedia.org\n";
    await store(raw, 20010, { caverns: 500, highlands: 200 });
    await apply(20010, 0, [
      { rank: 1, domain: "google.com", biome: "caverns", tier: 7 },
      { rank: 2, domain: "cloudflare.com", biome: "caverns", tier: 6 },
      { rank: 3, domain: "wikipedia.org", biome: "highlands", tier: 5 },
    ]);
    const history = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_history($1) as r",
      [20010],
    );
    expect(history.rows[0]?.r).toMatchObject({
      outcome: "ok",
      views: { caverns: 500, highlands: 200 },
      radar: {},
      history: [],
    });
    const regions = [
      { biome: "swamp", base_score: 0, trend: 0, bustle_byte: 0, festival: false, quiet: false },
      { biome: "bazaar", base_score: 0, trend: 0, bustle_byte: 0, festival: false, quiet: false },
      {
        biome: "caverns",
        base_score: 1,
        trend: 0.5,
        bustle_byte: 200,
        festival: false,
        quiet: false,
      },
      { biome: "reef", base_score: 0, trend: 0, bustle_byte: 0, festival: false, quiet: false },
      { biome: "jungle", base_score: 0, trend: 0, bustle_byte: 0, festival: false, quiet: false },
      {
        biome: "highlands",
        base_score: 0.4,
        trend: -0.2,
        bustle_byte: 90,
        festival: false,
        quiet: false,
      },
    ];
    const published = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_publish_day($1, $2::jsonb, $3::timestamptz) as r",
      [20010, JSON.stringify(regions), iso(BASE + 2000)],
    );
    const pub = published.rows[0]?.r as Record<string, unknown>;
    expect(pub).toMatchObject({ outcome: "published", day: 20010, sites: 3 });
    expect(pub.bytes).toBe("cloudflare.com 6\ngoogle.com 7\nwikipedia.org 5\n".length);
    const latest = await db.query<{
      r: { outcome: string; day: number; etag: string; body: string };
    }>("select public.bustle_sites() as r");
    expect(latest.rows[0]?.r.outcome).toBe("ok");
    expect(latest.rows[0]?.r.day).toBe(20010);
    expect(latest.rows[0]?.r.etag).toBe(pub.etag);
    expect(latest.rows[0]?.r.body).toBe("cloudflare.com 6\ngoogle.com 7\nwikipedia.org 5\n");
    const regionRows = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_regions() as r",
    );
    expect(regionRows.rows[0]?.r).toMatchObject({ outcome: "ok", day: 20010 });
    const rows = regionRows.rows[0]?.r.rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(6);
    expect(rows.find((row) => row.biome === "caverns")).toEqual({
      biome: "caverns",
      bustle_byte: 200,
      festival: false,
      quiet: false,
    });
    const storedDays = await db.query<{ views: string; base_score: number; trend: number }>(
      "select views::text, base_score, trend from public.bustle_region_days where day = 20010 and biome = 'caverns'",
    );
    expect(storedDays.rows[0]).toEqual({ views: "500", base_score: 1, trend: 0.5 });
    const run = await db.query<{ status: string; processed: number }>(
      "select status, processed from public.bustle_runs where day = 20010",
    );
    expect(run.rows[0]).toEqual({ status: "done", processed: 3 });

    // Next day's history includes the published day.
    await store("1,google.com\n", 20011, {});
    const nextHistory = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_history($1) as r",
      [20011],
    );
    const hist = nextHistory.rows[0]?.r.history as Array<Record<string, unknown>>;
    expect(hist).toHaveLength(6);
    expect(hist.find((row) => row.biome === "caverns")).toMatchObject({ day: 20010, views: 500 });

    // Old runs/domains prune on publish (the previous day is kept); region history beyond 35 days prunes.
    await store("1,google.com\n", 20009, {});
    await db.query(
      "insert into public.bustle_region_days (day, biome, views, base_score, trend, bustle_byte, festival, quiet, created_at) values (1, 'swamp', 0, 0, 0, 10, false, false, $1)",
      [iso(BASE)],
    );
    await db.query("select public.bustle_publish_day($1, $2::jsonb, $3::timestamptz)", [
      20011,
      JSON.stringify(regions),
      iso(BASE + 3000),
    ]);
    const oldRun = await db.query<{ n: number }>(
      "select count(*)::int as n from public.bustle_runs where day = 20009",
    );
    expect(oldRun.rows[0]?.n).toBe(0);
    const prevRun = await db.query<{ n: number }>(
      "select count(*)::int as n from public.bustle_runs where day = 20010",
    );
    expect(prevRun.rows[0]?.n).toBe(1);
    const oldDay = await db.query<{ n: number }>(
      "select count(*)::int as n from public.bustle_region_days where day = 1",
    );
    expect(oldDay.rows[0]?.n).toBe(0);
  });

  it("returns none before the first publication and rejects empty bodies", async () => {
    const regions = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_regions() as r",
    );
    expect(regions.rows[0]?.r).toEqual({ outcome: "none" });
    const sites = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_sites() as r",
    );
    expect(sites.rows[0]?.r).toEqual({ outcome: "none" });
    expect(await next()).toEqual({ outcome: "none" });
    expect(await apply(999, 0, [])).toEqual({ outcome: "not_found" });
    const missing = await db.query<{ r: Record<string, unknown> }>(
      "select public.bustle_publish_day(999, '[]'::jsonb, $1::timestamptz) as r",
      [iso(BASE)],
    );
    expect(missing.rows[0]?.r).toEqual({ outcome: "not_found" });
  });
});
