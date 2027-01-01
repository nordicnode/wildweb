import {
  bustleRadarTrend,
  bustleSiteTier,
  parseBustleRegions,
  parseBustleSites,
  type WorldPulse,
} from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import {
  BUSTLE_SITES_CACHE_CONTROL,
  BUSTLE_USER_AGENT,
  bustleDayOf,
  fetchRadarTrending,
  fetchTrancoTop,
  fetchWikimediaTop,
  RADAR_TRENDING_URL,
  radarRegionTrends,
  runBustleBatch,
  runBustleDaily,
  TRANCO_DOWNLOAD_BASE,
  TRANCO_LATEST_URL,
  WIKIMEDIA_TOP_BASE,
} from "../src/bustle";
import { createCaptureLogger } from "../src/logging";
import { CRON_SCHEDULES, runScheduledTask } from "../src/scheduled";
import type { SupabaseRpc } from "../src/supabase-rpc";
import { MemoryGameRepository, TEST_EXTENSION_ORIGIN } from "./helpers";

const NOW = Date.UTC(2027, 0, 10, 0, 5);
const HOUR_MS = 3_600_000;

function csv(count: number): string {
  const lines = ["1,google.com", "2,wikipedia.org", "3,reddit.com"];
  for (let i = lines.length + 1; i <= count; i += 1) {
    lines.push(`${i},site${i}.example`);
  }
  return lines.join("\n");
}

interface FetchCall {
  url: string;
  headers: Record<string, string>;
}

function fakeSources(
  options: {
    csvCount?: number;
    wikimedia?: unknown[];
    failTranco?: boolean;
    failWikimedia?: boolean;
    radar?: unknown[];
  } = {},
) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [
        key.toLowerCase(),
        value,
      ]),
    );
    calls.push({ url, headers });
    if (url === TRANCO_LATEST_URL) {
      if (options.failTranco) return new Response("down", { status: 500 });
      return Response.json({ list_id: "LIST1", available: true });
    }
    if (url === `${TRANCO_DOWNLOAD_BASE}LIST1/10000`) {
      return new Response(csv(options.csvCount ?? 5), { status: 200 });
    }
    if (url.startsWith(WIKIMEDIA_TOP_BASE)) {
      if (options.failWikimedia) return new Response("down", { status: 500 });
      return Response.json({
        items: [
          {
            articles: options.wikimedia ?? [
              { article: "King_(2026_film)", views: 1000 },
              { article: "Main_Page", views: 99999 },
              { article: "Deaths_in_2026", views: 400 },
            ],
          },
        ],
      });
    }
    if (url === RADAR_TRENDING_URL) {
      return Response.json({
        success: true,
        result: { top_0: options.radar ?? [{ domain: "google.com", rank: 1, pctRankChange: 100 }] },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("bustle sources (ADR-0120)", () => {
  it("fetches Tranco's latest list id then top-10k CSV with a User-Agent", async () => {
    const { fetchImpl, calls } = fakeSources();
    const tranco = await fetchTrancoTop(fetchImpl);
    expect(tranco.listId).toBe("LIST1");
    expect(tranco.raw.split("\n")).toHaveLength(5);
    expect(calls.map((call) => call.url)).toEqual([
      TRANCO_LATEST_URL,
      `${TRANCO_DOWNLOAD_BASE}LIST1/10000`,
    ]);
    expect(calls[0]?.headers["user-agent"]).toBe(BUSTLE_USER_AGENT);
    expect(calls[1]?.headers["user-agent"]).toBe(BUSTLE_USER_AGENT);
    const failing = fakeSources({ failTranco: true });
    await expect(fetchTrancoTop(failing.fetchImpl)).rejects.toThrow(/HTTP 500/);
  });

  it("fetches yesterday's Wikimedia top articles with a User-Agent and no token", async () => {
    const { fetchImpl, calls } = fakeSources();
    const articles = await fetchWikimediaTop(NOW, fetchImpl);
    expect(articles).toEqual([
      { article: "King_(2026_film)", views: 1000 },
      { article: "Main_Page", views: 99999 },
      { article: "Deaths_in_2026", views: 400 },
    ]);
    expect(calls[0]?.url).toBe(`${WIKIMEDIA_TOP_BASE}2027/01/09`);
    expect(calls[0]?.headers["user-agent"]).toBe(BUSTLE_USER_AGENT);
    expect(calls[0]?.headers.authorization).toBeUndefined();
    const failing = fakeSources({ failWikimedia: true });
    await expect(fetchWikimediaTop(NOW, failing.fetchImpl)).rejects.toThrow(/HTTP 500/);
  });

  it("supports optional Radar trending with a bearer token and converts pct rank changes", async () => {
    const { fetchImpl, calls } = fakeSources();
    const rows = await fetchRadarTrending("secret-token", fetchImpl);
    expect(rows).toEqual([{ domain: "google.com", rank: 1, pctRankChange: 100 }]);
    expect(calls[0]?.url).toBe(RADAR_TRENDING_URL);
    expect(calls[0]?.headers.authorization).toBe("Bearer secret-token");
    const trends = radarRegionTrends([
      { domain: "google.com", rank: 1, pctRankChange: 100 },
      { domain: "reddit.com", rank: 4, pctRankChange: -50 },
      { domain: "bank.example", rank: 10, pctRankChange: 100 },
    ]);
    expect(trends.caverns?.z).toBeCloseTo(bustleRadarTrend(100), 12);
    expect(trends.reef?.z).toBeCloseTo(bustleRadarTrend(-50), 12);
    expect(trends.swamp).toBeUndefined();
  });
});

describe("bustle pipeline (ADR-0120)", () => {
  it("daily tick fetches lists, stores views, processes 420 domains, and the hourly tick finishes and publishes", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const logger = createCaptureLogger(records);
    const repository = new MemoryGameRepository(() => NOW);
    const { fetchImpl } = fakeSources({ csvCount: 500 });
    const day = bustleDayOf(NOW);
    const daily = await runBustleDaily(repository, NOW, logger, fetchImpl);
    expect(daily).toMatchObject({ day, total: 500 });
    expect(daily?.batch).toMatchObject({
      processed: 420,
      total: 500,
      done: false,
      published: null,
    });
    const run = repository.bustleRuns.get(day);
    expect(run?.views).toEqual({ jungle: 1000, swamp: 400 });
    expect(run?.radar).toEqual({});
    expect(repository.bustlePublication).toBeNull();
    // The daily tick must not call Radar when no token is configured.
    expect(records.find((record) => record.event === "bustle_source_failed")).toBeUndefined();
    expect(JSON.stringify(records)).not.toContain("google.com");
    expect(JSON.stringify(records)).not.toContain("King");

    const hourly = await runBustleBatch(repository, NOW + HOUR_MS, logger);
    expect(hourly).toMatchObject({ day, processed: 500, total: 500, done: true });
    expect(hourly?.published).toMatchObject({ outcome: "published", day, sites: 500 });
    expect(repository.bustlePublication?.body.split("\n").filter(Boolean)).toHaveLength(500);
    expect(repository.bustlePublication?.body).toContain("google.com 7\n");
    expect(JSON.stringify(records)).not.toContain("google.com");
    expect(records.some((record) => record.event === "bustle_publish")).toBe(true);
    // A further hourly tick is idle.
    expect(await runBustleBatch(repository, NOW + 2 * HOUR_MS, logger)).toBeNull();
  });

  it("recovers a completed day waiting to publish and prunes old history", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const logger = createCaptureLogger(records);
    const repository = new MemoryGameRepository(() => NOW);
    const day = bustleDayOf(NOW);
    await repository.bustleStoreFetch({
      day,
      listId: "LIST1",
      raw: "1,google.com\n2,wikipedia.org\n",
      views: {},
      radar: {},
      now: NOW,
    });
    const batch = await repository.bustleNextBatch(420);
    if (batch.outcome !== "batch") throw new Error("expected batch");
    const classified = batch.rows.map((row) => ({
      rank: row.rank,
      domain: row.domain,
      biome: row.domain === "google.com" ? ("caverns" as const) : ("highlands" as const),
      tier: bustleSiteTier(row.rank),
    }));
    const applied = await repository.bustleApplyBatch({
      day,
      offset: batch.offset,
      rows: classified,
      now: NOW,
    });
    expect(applied).toMatchObject({ done: true });
    const published = await runBustleBatch(repository, NOW + HOUR_MS, logger);
    expect(published?.published).toMatchObject({ outcome: "published", sites: 2 });
  });

  it("logs source failures without storing an invalid day and still runs with Wikimedia/Radar failures", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const logger = createCaptureLogger(records);
    const repository = new MemoryGameRepository(() => NOW);
    const failing = fakeSources({ failTranco: true });
    expect(await runBustleDaily(repository, NOW, logger, failing.fetchImpl)).toBeNull();
    expect(repository.bustleRuns.size).toBe(0);
    expect(records.find((record) => record.event === "bustle_source_failed")).toMatchObject({
      fields: { source: "tranco" },
    });

    const partial = fakeSources({ failWikimedia: true, csvCount: 3 });
    const daily = await runBustleDaily(repository, NOW, logger, partial.fetchImpl);
    expect(daily).toMatchObject({ total: 3 });
    expect(repository.bustleRuns.get(bustleDayOf(NOW))?.views).toEqual({});
    expect(
      records.find(
        (record) => record.event === "bustle_source_failed" && record.fields.source === "wikimedia",
      ),
    ).toBeDefined();
  });

  it("uses Radar trends when a token is supplied and keeps it optional", async () => {
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const logger = createCaptureLogger(records);
    const repository = new MemoryGameRepository(() => NOW);
    const { fetchImpl, calls } = fakeSources({ csvCount: 3 });
    await runBustleDaily(repository, NOW, logger, fetchImpl, "radar-token");
    expect(calls.some((call) => call.url === RADAR_TRENDING_URL)).toBe(true);
    const radar = repository.bustleRuns.get(bustleDayOf(NOW))?.radar;
    expect(radar?.caverns?.z).toBeCloseTo(bustleRadarTrend(100), 12);
  });

  it("runs through the existing daily and hourly crons without adding a cron slot", async () => {
    expect(Object.keys(CRON_SCHEDULES)).toHaveLength(4);
    const repository = new MemoryGameRepository(() => NOW);
    const { fetchImpl } = fakeSources({ csvCount: 500 });
    const records: Parameters<typeof createCaptureLogger>[0] = [];
    const logger = createCaptureLogger(records);
    const rpc: SupabaseRpc = async <T>(name: string) => {
      if (name === "keep_alive") return "2027-01-10T00:00:00.000Z" as T;
      return 0 as T;
    };
    const base = {
      decayDens: async () => ({ expiredGuards: 0, densUpdated: 0, densCleared: 0, densPruned: 0 }),
      worldTick: async () => null,
      ageBlightedGuards: async () => 0,
    };
    await runScheduledTask(
      "season",
      { repository: base, rpc, bustle: repository, fetchImpl },
      NOW,
      logger,
    );
    expect(records.map((record) => record.event)).toEqual([
      "supabase_keep_alive",
      "biome_control_tally",
      "season_tick",
      "bustle_fetch",
      "bustle_batch",
    ]);
    expect(repository.bustlePublication).toBeNull();

    await runScheduledTask(
      "decay",
      { repository: base, rpc, bustle: repository },
      NOW + HOUR_MS,
      logger,
    );
    const bustleEvents = records
      .filter((record) => record.event === "bustle_batch" || record.event === "bustle_publish")
      .map((record) => record.event);
    expect(bustleEvents).toEqual(["bustle_batch", "bustle_batch", "bustle_publish"]);
    expect(repository.bustlePublication).not.toBeNull();
  });
});

describe("GET /sites and GET /world regions (ADR-0120)", () => {
  function setup() {
    const nowMs = NOW;
    const repository = new MemoryGameRepository(() => nowMs);
    const app = createApp({
      repository,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => nowMs,
    });
    const env = { EXTENSION_ORIGIN: TEST_EXTENSION_ORIGIN };
    return {
      repository,
      get: (path: string, headers?: HeadersInit) =>
        app.request(path, headers === undefined ? {} : { headers }, env),
      world: () => app.request("/world", {}, env),
    };
  }

  it("serves no /sites publication before the first day and defaults /world regions to 0.5", async () => {
    const ctx = setup();
    const sites = await ctx.get("/sites");
    expect(sites.status).toBe(404);
    expect(sites.headers.get("cache-control")).toBe("no-store");
    const world = await ctx.world();
    expect(world.status).toBe(200);
    const body = (await world.json()) as { pulse: WorldPulse; regions: unknown };
    const regions = parseBustleRegions(body.regions);
    expect(regions?.day).toBe(0);
    for (const value of Object.values(regions?.bustle ?? {})) {
      expect(value).toBeCloseTo(128 / 255, 12);
    }
    expect(regions?.festival).toEqual([]);
    expect(regions?.quiet).toEqual([]);
  });

  it("serves the fixed-URL sites table with a long cache, ETag and 304; /world carries the day's regions", async () => {
    const ctx = setup();
    const { fetchImpl } = fakeSources({ csvCount: 5 });
    await runBustleDaily(ctx.repository, NOW, createCaptureLogger([]), fetchImpl);
    const day = bustleDayOf(NOW);
    const sites = await ctx.get("/sites");
    expect(sites.status).toBe(200);
    expect(sites.headers.get("content-type")).toContain("text/plain");
    expect(sites.headers.get("cache-control")).toBe(BUSTLE_SITES_CACHE_CONTROL);
    expect(sites.headers.get("x-bustle-day")).toBe(String(day));
    const etag = sites.headers.get("etag");
    expect(etag).toMatch(/^"bustle-/);
    const text = await sites.text();
    const parsed = parseBustleSites(text);
    expect(parsed.get("google.com")).toBe(7);
    expect(parsed.get("wikipedia.org")).toBe(6);
    expect(parsed.size).toBe(5);
    const cached = await ctx.get("/sites", { "If-None-Match": etag ?? "" });
    expect(cached.status).toBe(304);
    expect(cached.headers.get("etag")).toBe(etag);
    expect(cached.headers.get("cache-control")).toBe(BUSTLE_SITES_CACHE_CONTROL);
    // Fixed URL: no auth, no query needed; a query string is ignored, not used for lookup.
    const withQuery = await ctx.get("/sites?domain=private.example");
    expect(withQuery.status).toBe(200);
    expect(await withQuery.text()).toBe(text);

    const world = (await (await ctx.world()).json()) as { pulse: WorldPulse; regions: unknown };
    const regions = parseBustleRegions(world.regions);
    expect(regions?.day).toBe(day);
    const values = Object.values(regions?.bustle ?? {});
    expect(values).toHaveLength(6);
    expect(values.some((value) => value !== 128 / 255)).toBe(true);
    const bodyText = JSON.stringify(world);
    expect(bodyText).not.toContain("google.com");
    expect(bodyText).not.toContain("private.example");
  });
});
