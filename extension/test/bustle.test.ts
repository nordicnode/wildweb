import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import {
  BUSTLE,
  bustleSiteValue,
  encodeBustleRegions,
  parseBustleRegions,
  parseBustleSites,
  phaseAt,
  WORLD_BIOMES,
  worldHour,
} from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../src/api";
import type { AuthManager } from "../src/auth";
import {
  BUSTLE_SITES_KEY,
  BUSTLE_SITES_TTL_MS,
  bustleBiomeValues,
  bustleForSite,
  bustleText,
  loadBustleSites,
  readStoredBustleSites,
} from "../src/bustle";
import { loadWorldPulse, readStoredPulse } from "../src/world";
import { MemoryKeyValueStore } from "./fakes";

const HOUR = 500_000;
const NOW = HOUR * 3_600_000;
const DAY = 20_000;

const REGIONS = encodeBustleRegions(
  DAY,
  WORLD_BIOMES.map((biome, index) => ({
    biome,
    bustleByte: 50 + index * 30,
    festival: index === 0,
    quiet: index === 5,
  })),
);

const PULSE = {
  hour: HOUR,
  seed: "a".repeat(32),
  state: {
    v: 1,
    weather: { block: Math.floor(HOUR / 3), seed: "a".repeat(32), prev: "a".repeat(32) },
    day: { index: Math.floor(HOUR / 24), seed: "a".repeat(32) },
    activity: { attempts: 0, catches: 0 },
  },
};

const SITES_TEXT = "google.com 7\nwikipedia.org 6\n";

describe("bustle client helpers (ADR-0120)", () => {
  it("decodes region bytes and defaults to 0.5 for older servers or bad payloads", () => {
    const values = bustleBiomeValues(REGIONS);
    for (const [index, biome] of WORLD_BIOMES.entries()) {
      expect(values[biome]).toBeCloseTo((50 + index * 30) / 255, 12);
    }
    for (const invalid of [undefined, null, "junk", { day: -1, bytes: "x", flags: 0 }]) {
      const fallback = bustleBiomeValues(invalid);
      for (const biome of WORLD_BIOMES) {
        expect(fallback[biome]).toBe(0.5);
      }
    }
  });

  it("applies ranked tier, unranked x 0.6 and the biome clock night x 0.7 on device", () => {
    const sites = parseBustleSites(SITES_TEXT);
    const parsed = parseBustleRegions(REGIONS);
    if (!parsed) throw new Error("regions fixture invalid");
    const dayBiome = WORLD_BIOMES.find((biome) => phaseAt(biome, NOW).phase === "day");
    const nightBiome = WORLD_BIOMES.find((biome) => phaseAt(biome, NOW).phase === "night");
    if (!dayBiome || !nightBiome) throw new Error("expected day and night biomes");
    const day = bustleForSite({
      domain: "https://www.google.com/search?q=private",
      biome: dayBiome,
      regions: REGIONS,
      sites,
      nowMs: NOW,
    });
    expect(day.tier).toBe(7);
    expect(day.value).toBeCloseTo(
      bustleSiteValue(parsed.bustle[dayBiome] ?? 0, 7, phaseAt(dayBiome, NOW).phase),
      12,
    );
    expect(day.festival).toBe(parsed.festival.includes(dayBiome));
    expect(day.quiet).toBe(parsed.quiet.includes(dayBiome));
    const unranked = bustleForSite({
      domain: "unknown.example",
      biome: dayBiome,
      regions: REGIONS,
      sites,
      nowMs: NOW,
    });
    expect(unranked.tier).toBeNull();
    expect(unranked.value).toBeCloseTo(
      bustleSiteValue(parsed.bustle[dayBiome] ?? 0, null, phaseAt(dayBiome, NOW).phase),
      12,
    );
    const night = bustleForSite({
      domain: "google.com",
      biome: nightBiome,
      regions: REGIONS,
      sites,
      nowMs: NOW,
    });
    expect(night.value).toBeCloseTo((parsed.bustle[nightBiome] ?? 0) * 0.7, 12);
    // Without regions the client falls back to the 0.5 default.
    const fallback = bustleForSite({
      domain: "google.com",
      biome: dayBiome,
      regions: null,
      sites,
      nowMs: NOW,
    });
    expect(fallback.value).toBeCloseTo(0.5, 12);
  });

  it("formats the short text line with festival and quiet tags", () => {
    expect(bustleText({ value: 0.62, tier: 7, festival: false, quiet: false })).toBe("Bustle: 62%");
    expect(bustleText({ value: 0.2, tier: null, festival: true, quiet: false })).toBe(
      "Bustle: 20% · festival",
    );
    expect(bustleText({ value: 0.1, tier: null, festival: false, quiet: true })).toBe(
      "Bustle: 10% · quiet",
    );
  });
});

describe("fixed-URL sites table privacy and caching", () => {
  it("fetches only the fixed /sites URL with no domain, hash or query and looks up locally", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(SITES_TEXT, { status: 200 });
    });
    const auth = {
      ensureAccessToken: vi.fn(async () => null),
      refresh: vi.fn(async () => null),
    } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
    const client = createApiClient({
      apiUrl: "https://api.wildweb.example/",
      auth,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const text = await client.getBustleSites();
    expect(text).toBe(SITES_TEXT);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.wildweb.example/sites");
    expect(calls[0]?.url).not.toContain("?");
    expect(calls[0]?.url).not.toContain("#");
    expect(calls[0]?.init?.method).toBe("GET");
    expect(calls[0]?.init?.body).toBeUndefined();
    expect(JSON.stringify(calls[0]?.init?.headers)).not.toContain("google");
    expect(JSON.stringify(calls)).not.toContain("private-site");

    const fixed = vi.fn(async () => text);
    const bundled = vi.fn(async () => SITES_TEXT);
    const store = new MemoryKeyValueStore();
    const loaded = await loadBustleSites({
      store,
      fetchFixed: fixed,
      fetchBundled: bundled,
      now: () => NOW,
    });
    expect(loaded.source).toBe("fixed");
    expect(fixed).toHaveBeenCalledTimes(1);
    expect(fixed.mock.calls[0]).toEqual([]);
    expect(bundled).not.toHaveBeenCalled();
    const site = bustleForSite({
      domain: "https://www.private-site.example/account?token=secret#frag",
      biome: "caverns",
      regions: REGIONS,
      sites: loaded.sites,
      nowMs: NOW,
    });
    expect(site.tier).toBeNull();
    // The lookup happens on the device: no extra fetch, no domain sent.
    expect(fixed).toHaveBeenCalledTimes(1);
    expect(bundled).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain("private-site");
  });

  it("caches the fixed table for a day and falls back to the bundled copy when offline", async () => {
    const store = new MemoryKeyValueStore();
    const fixed = vi.fn(async () => SITES_TEXT);
    const bundled = vi.fn(async () => SITES_TEXT);
    await loadBustleSites({ store, fetchFixed: fixed, fetchBundled: bundled, now: () => NOW });
    const cached = await loadBustleSites({
      store,
      fetchFixed: fixed,
      fetchBundled: bundled,
      now: () => NOW + BUSTLE_SITES_TTL_MS - 1,
    });
    expect(cached.source).toBe("cache");
    expect(fixed).toHaveBeenCalledTimes(1);
    await loadBustleSites({
      store,
      fetchFixed: fixed,
      fetchBundled: bundled,
      now: () => NOW + BUSTLE_SITES_TTL_MS,
    });
    expect(fixed).toHaveBeenCalledTimes(2);
    expect((await readStoredBustleSites(store))?.source).toBe("fixed");

    const offlineStore = new MemoryKeyValueStore();
    const offlineFixed = vi.fn(async () => {
      throw new Error("offline");
    });
    const offlineBundled = vi.fn(async () => SITES_TEXT);
    const fallback = await loadBustleSites({
      store: offlineStore,
      fetchFixed: offlineFixed,
      fetchBundled: offlineBundled,
      now: () => NOW,
    });
    expect(fallback.source).toBe("bundled");
    expect(fallback.sites.get("google.com")).toBe(7);
    expect(offlineFixed).toHaveBeenCalledTimes(1);
    expect(offlineBundled).toHaveBeenCalledTimes(1);
    expect((await readStoredBustleSites(offlineStore))?.source).toBe("bundled");

    const junkStore = new MemoryKeyValueStore();
    const junkFixed = vi.fn(async () => "not a table");
    const junkBundled = vi.fn(async () => SITES_TEXT);
    const junk = await loadBustleSites({
      store: junkStore,
      fetchFixed: junkFixed,
      fetchBundled: junkBundled,
      now: () => NOW,
    });
    expect(junk.source).toBe("bundled");
    expect(junkFixed).toHaveBeenCalledTimes(1);
    expect(junkBundled).toHaveBeenCalledTimes(1);
  });

  it("keeps GET /world regions in the stored pulse for the Hub bustle hook", async () => {
    const store = new MemoryKeyValueStore();
    const fetchWorld = vi.fn(async () => ({ pulse: PULSE, regions: REGIONS }));
    const pulse = await loadWorldPulse({ store, fetchWorld, now: () => NOW });
    expect(pulse?.hour).toBe(worldHour(NOW));
    expect((await readStoredPulse(store))?.regions).toEqual(REGIONS);
    // A malformed regions field is ignored, never stored.
    const badStore = new MemoryKeyValueStore();
    await loadWorldPulse({
      store: badStore,
      fetchWorld: async () => ({ pulse: PULSE, regions: { day: 1, bytes: "nope", flags: 0 } }),
      now: () => NOW,
    });
    expect((await readStoredPulse(badStore))?.regions).toBeUndefined();
    await store.set(BUSTLE_SITES_KEY, { text: 123, fetchedAt: "bad", source: "fixed" });
    expect(await readStoredBustleSites(store)).toBeNull();
  });

  it("ships a bundled snapshot of the top-10k sites table under the gzip budget", () => {
    const text = readFileSync(new URL("../public/bustle-sites.txt", import.meta.url), "utf8");
    const sites = parseBustleSites(text);
    expect(sites.size).toBe(BUSTLE.topDomains);
    expect(sites.get("google.com")).toBe(7);
    expect(sites.get("wikipedia.org")).toBe(4);
    for (const tier of sites.values()) {
      expect(tier).toBeGreaterThanOrEqual(0);
      expect(tier).toBeLessThanOrEqual(7);
    }
    const raw = readFileSync(new URL("../public/bustle-sites.txt", import.meta.url));
    expect(raw.byteLength).toBeLessThan(160_000);
    expect(gzipSync(raw, { level: 9 }).byteLength).toBeLessThan(60_000);
  });
});
