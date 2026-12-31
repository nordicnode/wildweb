import { describe, expect, it } from "vitest";
import { createSupabaseRepository } from "../src/supabase-repository";

const env = {
  SUPABASE_URL: "https://example.supabase.co/",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};
const NOW = Date.UTC(2027, 0, 10, 0, 5);
const DAY = 20_000;

describe("Supabase repository bustle adapter", () => {
  it("calls every bustle RPC and maps its result", async () => {
    const requests: Array<{ name: string; body: Record<string, unknown> }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const name = String(url).split("/rpc/")[1] ?? String(url);
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      requests.push({ name, body });
      let payload: unknown = {};
      switch (name) {
        case "bustle_store_fetch":
          payload = { outcome: "stored", day: DAY, total: 5 };
          break;
        case "bustle_next_batch":
          payload = {
            outcome: "batch",
            day: DAY,
            offset: 0,
            total: 5,
            rows: [
              { rank: 1, domain: "google.com" },
              { rank: 2, domain: "wikipedia.org" },
            ],
          };
          break;
        case "bustle_apply_batch":
          payload = { outcome: "applied", day: DAY, processed: 2, total: 5, done: false };
          break;
        case "bustle_region_bases":
          payload = { caverns: 1.5, highlands: 0.5, bogus: 99 };
          break;
        case "bustle_history":
          payload = {
            outcome: "ok",
            views: { jungle: 1000, swamp: 400 },
            radar: { caverns: { z: 1.25, weight: 2 } },
            history: [
              { day: DAY - 1, biome: "jungle", views: 800, bustle_byte: 150 },
              { day: DAY - 1, biome: "bogus", views: 1, bustle_byte: 1 },
            ],
          };
          break;
        case "bustle_publish_day":
          payload = {
            outcome: "published",
            day: DAY,
            etag: '"bustle-20000-abc"',
            sites: 5,
            bytes: 120,
          };
          break;
        case "bustle_regions":
          payload = {
            outcome: "ok",
            day: DAY,
            rows: [
              { biome: "swamp", bustle_byte: 200, festival: true, quiet: false },
              { biome: "bogus", bustle_byte: 1, festival: false, quiet: false },
            ],
          };
          break;
        case "bustle_sites":
          payload = {
            outcome: "ok",
            day: DAY,
            etag: '"bustle-20000-abc"',
            body: "google.com 7\n",
          };
          break;
        default:
          payload = {};
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const repo = createSupabaseRepository(env, fakeFetch);
    expect(
      await repo.bustleStoreFetch({
        day: DAY,
        listId: "LIST1",
        raw: "1,google.com\n",
        views: { jungle: 1000 },
        radar: { caverns: { z: 1, weight: 2 } },
        now: NOW,
      }),
    ).toEqual({ outcome: "stored", day: DAY, total: 5 });
    expect(await repo.bustleNextBatch(420)).toEqual({
      outcome: "batch",
      day: DAY,
      offset: 0,
      total: 5,
      rows: [
        { rank: 1, domain: "google.com" },
        { rank: 2, domain: "wikipedia.org" },
      ],
    });
    expect(
      await repo.bustleApplyBatch({
        day: DAY,
        offset: 0,
        rows: [{ rank: 1, domain: "google.com", biome: "caverns", tier: 7 }],
        now: NOW,
      }),
    ).toEqual({ outcome: "applied", day: DAY, processed: 2, total: 5, done: false });
    expect(await repo.bustleRegionBases(DAY)).toEqual({ caverns: 1.5, highlands: 0.5 });
    expect(await repo.bustleHistory(DAY)).toEqual({
      views: { jungle: 1000, swamp: 400 },
      radar: { caverns: { z: 1.25, weight: 2 } },
      history: [{ day: DAY - 1, biome: "jungle", views: 800, bustleByte: 150 }],
    });
    expect(
      await repo.bustlePublishDay({
        day: DAY,
        now: NOW,
        regions: [
          {
            biome: "caverns",
            bustleByte: 200,
            bustle: 200 / 255,
            baseScore: 1,
            trend: 0.5,
            views: 1000,
            festival: false,
            quiet: false,
          },
        ],
      }),
    ).toEqual({
      outcome: "published",
      day: DAY,
      etag: '"bustle-20000-abc"',
      sites: 5,
      bytes: 120,
    });
    expect(await repo.bustleRegions()).toEqual({
      day: DAY,
      rows: [{ biome: "swamp", bustleByte: 200, festival: true, quiet: false }],
    });
    expect(await repo.bustleSites()).toEqual({
      day: DAY,
      etag: '"bustle-20000-abc"',
      body: "google.com 7\n",
    });

    expect(requests.map((request) => request.name)).toEqual([
      "bustle_store_fetch",
      "bustle_next_batch",
      "bustle_apply_batch",
      "bustle_region_bases",
      "bustle_history",
      "bustle_publish_day",
      "bustle_regions",
      "bustle_sites",
    ]);
    expect(requests[0]?.body).toMatchObject({
      p_day: DAY,
      p_list_id: "LIST1",
      p_raw: "1,google.com\n",
      p_views: { jungle: 1000 },
      p_radar: { caverns: { z: 1, weight: 2 } },
      p_now: new Date(NOW).toISOString(),
    });
    expect(requests[1]?.body).toEqual({ p_limit: 420 });
    expect(requests[2]?.body).toMatchObject({
      p_day: DAY,
      p_offset: 0,
      p_rows: [{ rank: 1, domain: "google.com", biome: "caverns", tier: 7 }],
    });
    expect(requests[5]?.body).toMatchObject({
      p_day: DAY,
      p_regions: [
        {
          biome: "caverns",
          base_score: 1,
          trend: 0.5,
          bustle_byte: 200,
          festival: false,
          quiet: false,
        },
      ],
    });
  });

  it("maps invalid, finalize, done and none outcomes", async () => {
    let nextOutcome = "finalize";
    const fakeFetch = (async (url: string | URL | Request) => {
      const name = String(url).split("/rpc/")[1] ?? String(url);
      let payload: unknown = {};
      if (name === "bustle_store_fetch") payload = { outcome: "invalid", reason: "no_lines" };
      if (name === "bustle_next_batch") {
        payload =
          nextOutcome === "finalize"
            ? { outcome: "finalize", day: DAY, offset: 5, total: 5, rows: [] }
            : { outcome: "none" };
      }
      if (name === "bustle_apply_batch") payload = { outcome: "not_found" };
      if (name === "bustle_publish_day") payload = { outcome: "not_found" };
      if (name === "bustle_regions" || name === "bustle_sites") payload = { outcome: "none" };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
    const repo = createSupabaseRepository(env, fakeFetch);
    expect(
      await repo.bustleStoreFetch({
        day: DAY,
        listId: "LIST1",
        raw: "bad",
        views: {},
        radar: {},
        now: NOW,
      }),
    ).toEqual({ outcome: "invalid", reason: "no_lines" });
    expect(await repo.bustleNextBatch(10)).toEqual({
      outcome: "finalize",
      day: DAY,
      offset: 5,
      total: 5,
      rows: [],
    });
    nextOutcome = "none";
    expect(await repo.bustleNextBatch(10)).toEqual({ outcome: "none" });
    expect(await repo.bustleApplyBatch({ day: DAY, offset: 0, rows: [], now: NOW })).toEqual({
      outcome: "not_found",
    });
    expect(await repo.bustlePublishDay({ day: DAY, regions: [], now: NOW })).toEqual({
      outcome: "not_found",
    });
    expect(await repo.bustleRegions()).toBeNull();
    expect(await repo.bustleSites()).toBeNull();
  });
});
