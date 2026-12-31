import { describe, expect, it } from "vitest";
import {
  BUSTLE,
  bustleArticleBiome,
  bustleBaseScores,
  bustleByteValue,
  bustleRadarTrend,
  bustleRawValue,
  bustleSiteFactor,
  bustleSiteTier,
  bustleSiteValue,
  bustleSiteWeight,
  bustleSmoothed,
  bustleTrend,
  bustleValueByte,
  combineBustleTrends,
  computeBustleRegions,
  defaultBustleRegions,
  encodeBustleRegions,
  formatBustleSites,
  lookupBustleTier,
  parseBustleRegions,
  parseBustleSites,
  sumWikimediaViews,
} from "../src/world/bustle";
import { WORLD_BIOMES } from "../src/worldmap";

describe("bustle regions encoding (ADR-0120)", () => {
  it("encodes one byte per region plus festival/quiet flags and round-trips", () => {
    const rows = WORLD_BIOMES.map((biome, index) => ({
      biome,
      bustleByte: 10 + index * 40,
      festival: index === 1,
      quiet: index === 4,
    }));
    const encoded = encodeBustleRegions(12345, rows);
    expect(encoded.day).toBe(12345);
    expect(encoded.bytes).toHaveLength(12);
    expect(encoded.flags).toBe((1 << 1) | (1 << (4 + WORLD_BIOMES.length)));
    const parsed = parseBustleRegions(encoded);
    expect(parsed?.day).toBe(12345);
    for (const [index, biome] of WORLD_BIOMES.entries()) {
      expect(parsed?.bustle[biome]).toBeCloseTo((10 + index * 40) / 255, 12);
    }
    expect(parsed?.festival).toEqual([WORLD_BIOMES[1]]);
    expect(parsed?.quiet).toEqual([WORLD_BIOMES[4]]);
  });

  it("defaults to 0.5 per region and rejects malformed payloads", () => {
    const def = defaultBustleRegions();
    expect(def).toEqual({ day: 0, bytes: "808080808080", flags: 0 });
    const parsed = parseBustleRegions(def);
    expect(parsed?.day).toBe(0);
    for (const biome of WORLD_BIOMES) {
      expect(parsed?.bustle[biome]).toBeCloseTo(128 / 255, 12);
    }
    expect(parseBustleRegions(null)).toBeNull();
    expect(parseBustleRegions({ day: -1, bytes: "808080808080", flags: 0 })).toBeNull();
    expect(parseBustleRegions({ day: 1, bytes: "808080", flags: 0 })).toBeNull();
    expect(parseBustleRegions({ day: 1, bytes: "ZZZZZZZZZZZZ", flags: 0 })).toBeNull();
    expect(parseBustleRegions({ day: 1, bytes: "808080808080", flags: 4096 })).toBeNull();
  });

  it("round-trips bytes through values", () => {
    expect(bustleValueByte(0)).toBe(0);
    expect(bustleValueByte(1)).toBe(255);
    expect(bustleValueByte(0.5)).toBe(128);
    expect(bustleByteValue(255)).toBe(1);
    expect(bustleByteValue(0)).toBe(0);
    expect(bustleByteValue(-3)).toBe(0);
  });
});

describe("bustle site weights, tiers and values", () => {
  it("uses w = 1 - log10(rank)/6 and stretches top-10k ranks across tiers 0-7", () => {
    expect(bustleSiteWeight(1)).toBe(1);
    expect(bustleSiteWeight(1000)).toBeCloseTo(0.5, 12);
    expect(bustleSiteWeight(10000)).toBeCloseTo(1 / 3, 12);
    expect(bustleSiteTier(1)).toBe(7);
    expect(bustleSiteTier(10000)).toBe(0);
    expect(bustleSiteTier(1000)).toBe(2);
    expect(bustleSiteTier(100)).toBe(4);
    expect(bustleSiteTier(10)).toBe(5);
    // Monotonic: a better rank never gets a lower tier.
    let previous = 0;
    for (const rank of [10000, 5000, 1000, 500, 100, 10, 1]) {
      const tier = bustleSiteTier(rank);
      expect(tier).toBeGreaterThanOrEqual(previous);
      previous = tier;
    }
  });

  it("applies unranked 0.6, tier 0-7 0.6-1.0 and night x 0.7", () => {
    expect(bustleSiteFactor(null)).toBe(0.6);
    expect(bustleSiteFactor(undefined)).toBe(0.6);
    expect(bustleSiteFactor(0)).toBe(0.6);
    expect(bustleSiteFactor(7)).toBe(1);
    expect(bustleSiteFactor(3)).toBeCloseTo(0.6 + (0.4 * 3) / 7, 12);
    expect(bustleSiteValue(0.8, null, "day")).toBeCloseTo(0.48, 12);
    expect(bustleSiteValue(0.8, 7, "day")).toBeCloseTo(0.8, 12);
    expect(bustleSiteValue(0.8, 7, "night")).toBeCloseTo(0.56, 12);
    expect(bustleSiteValue(0.8, 0, "dusk")).toBeCloseTo(0.48, 12);
    expect(bustleSiteValue(2, 7, "day")).toBe(1);
  });
});

describe("bustle region score formula", () => {
  it("computes B_r from log10 S_r with the day's 5th/95th percentiles", () => {
    const bases = bustleBaseScores({
      swamp: 0.2,
      bazaar: 0.01,
      caverns: 0.05,
      reef: 0,
      jungle: 0.1,
      highlands: 0.02,
    });
    expect(bases.reef).toBe(0);
    expect(bases.swamp).toBe(1);
    expect(bases.jungle).toBeGreaterThan(bases.bazaar);
    expect(bases.caverns).toBeGreaterThan(bases.bazaar);
    expect(bases.highlands).toBeLessThan(bases.caverns);
    for (const biome of WORLD_BIOMES) {
      expect(bases[biome]).toBeGreaterThanOrEqual(0);
      expect(bases[biome]).toBeLessThanOrEqual(1);
    }
    const equal = bustleBaseScores({
      swamp: 0.1,
      bazaar: 0.1,
      caverns: 0.1,
      reef: 0.1,
      jungle: 0.1,
      highlands: 0.1,
    });
    for (const biome of WORLD_BIOMES) {
      expect(equal[biome]).toBe(1);
    }
    const empty = bustleBaseScores({});
    for (const biome of WORLD_BIOMES) {
      expect(empty[biome]).toBe(0);
    }
  });

  it("computes capped robust z-scores with median/MAD and a flat-history fallback", () => {
    const history = [100, 110, 90, 105, 95, 100, 100];
    expect(bustleTrend(100, history)).toBeCloseTo(0, 1);
    expect(bustleTrend(100000, history)).toBe(3);
    expect(bustleTrend(0, history)).toBe(-3);
    expect(bustleTrend(1000, [100, 100])).toBe(0);
    expect(bustleTrend(100, [100, 100, 100, 100])).toBe(0);
    expect(bustleTrend(1000, [100, 100, 100, 100])).toBe(3);
    expect(bustleTrend(100, [100, 100, 100, 100, 100])).toBe(0);
    const moderate = bustleTrend(130, [100, 100, 100, 100, 100]);
    expect(moderate).toBeGreaterThan(0);
    expect(moderate).toBeLessThan(3);
  });

  it("converts Radar rank changes and combines sources by traffic weight", () => {
    expect(bustleRadarTrend(0)).toBe(0);
    expect(bustleRadarTrend(100)).toBeCloseTo(Math.log(2) / 0.25, 12);
    expect(bustleRadarTrend(10000)).toBe(3);
    expect(bustleRadarTrend(-50)).toBeCloseTo(Math.log(0.5) / 0.25, 12);
    expect(bustleRadarTrend(-100)).toBe(-3);
    expect(bustleRadarTrend(-200)).toBe(-3);
    expect(combineBustleTrends(null, null)).toBe(0);
    expect(combineBustleTrends({ z: 2, weight: 10 }, null)).toBe(2);
    expect(combineBustleTrends(null, { z: -1.5, weight: 4 })).toBe(-1.5);
    expect(combineBustleTrends({ z: 2, weight: 3 }, { z: -2, weight: 1 })).toBe(1);
    expect(combineBustleTrends({ z: 2, weight: 0 }, { z: 1, weight: 5 })).toBe(1);
  });

  it("applies the tanh modifier and alpha 0.5 smoothing", () => {
    expect(bustleRawValue(0.5, 0)).toBeCloseTo(0.5, 12);
    expect(bustleRawValue(0.5, 2)).toBeCloseTo(0.5 * (1 + 0.3 * Math.tanh(1)), 12);
    expect(bustleRawValue(1, 3)).toBeLessThanOrEqual(1);
    expect(bustleRawValue(0, 3)).toBe(0);
    expect(bustleSmoothed(null, 0.6)).toBe(0.6);
    expect(bustleSmoothed(0.2, 0.8)).toBeCloseTo(0.5, 12);
    expect(bustleSmoothed(0.9, 1)).toBeLessThanOrEqual(1);
  });

  it("computes a day's regions with smoothing, festival cap and quiet flags", () => {
    const history = Array.from({ length: 10 }, (_, index) => ({
      day: 100 + index,
      biome: "swamp" as const,
      views: 1000,
      bustleByte: 100,
    }));
    const sums = {
      swamp: 0.5,
      bazaar: 0.01,
      caverns: 0.02,
      reef: 0.03,
      jungle: 0.04,
      highlands: 0.05,
    };
    const regions = computeBustleRegions({
      day: 110,
      sums,
      views: { swamp: 1000, bazaar: 0, caverns: 0, reef: 0, jungle: 0, highlands: 0 },
      history,
    });
    expect(regions.map((r) => r.biome)).toEqual([...WORLD_BIOMES]);
    const swamp = regions.find((r) => r.biome === "swamp");
    expect(swamp?.festival).toBe(false);
    expect(swamp?.quiet).toBe(false);
    expect(swamp?.bustle).toBeCloseTo(
      swamp?.bustleByte ? (swamp.bustleByte as number) / 255 : 0,
      12,
    );
    // Smoothed halfway from the previous day's 100/255.
    expect(swamp?.bustle).toBeGreaterThan(100 / 255);

    const festivalHistory = [108, 109, 110].flatMap((day) =>
      WORLD_BIOMES.map((biome) => ({
        day,
        biome,
        views: 1000,
        bustleByte: 100,
      })),
    );
    const festival = computeBustleRegions({
      day: 111,
      sums,
      views: {
        swamp: 100000,
        bazaar: 90000,
        caverns: 80000,
        reef: 70000,
        jungle: 1000,
        highlands: 1000,
      },
      history: festivalHistory,
    });
    expect(festival.filter((r) => r.festival)).toHaveLength(BUSTLE.maxFestivals);
    const quiet = computeBustleRegions({
      day: 111,
      sums,
      views: { swamp: 1, bazaar: 1000, caverns: 1000, reef: 1000, jungle: 1000, highlands: 1000 },
      history: festivalHistory,
    });
    expect(quiet.find((r) => r.biome === "swamp")?.quiet).toBe(true);
    expect(quiet.find((r) => r.biome === "bazaar")?.quiet).toBe(false);
  });

  it("averages Wikimedia and Radar trend sources equally when both exist", () => {
    const history = Array.from({ length: 7 }, (_, index) => ({
      day: 300 + index,
      biome: "reef" as const,
      views: 1000,
      bustleByte: 120,
    }));
    const regions = computeBustleRegions({
      day: 307,
      sums: { reef: 0.5 },
      views: { reef: 1000 },
      history,
      radar: { reef: { z: 2.4, weight: 100 } },
    });
    const reef = regions.find((r) => r.biome === "reef");
    expect(reef?.trend).toBeCloseTo(1.2, 12);
    expect(reef?.festival).toBe(false);
  });

  it("uses optional Radar sources and weighted trend combination per region", () => {
    const history = Array.from({ length: 7 }, (_, index) => ({
      day: 200 + index,
      biome: "caverns" as const,
      views: 1000,
      bustleByte: 120,
    }));
    const regions = computeBustleRegions({
      day: 207,
      sums: { caverns: 0.5 },
      views: {},
      history,
      radar: { caverns: { z: 2.5, weight: 100 } },
    });
    const caverns = regions.find((r) => r.biome === "caverns");
    expect(caverns?.trend).toBeGreaterThan(0);
    expect(caverns?.festival).toBe(true);
  });
});

describe("Wikimedia article trend input", () => {
  it("maps curated article titles to regions and skips sensitive/prefix titles", () => {
    expect(bustleArticleBiome("King_(2026_film)")).toBe("jungle");
    expect(bustleArticleBiome("Harry_Potter_(TV_series)")).toBe("jungle");
    expect(bustleArticleBiome("Diógenes_(footballer,_born_2001)")).toBe("jungle");
    expect(bustleArticleBiome("Deaths_in_2026")).toBe("swamp");
    expect(bustleArticleBiome("2026_United_States_attack_on_Cuba")).toBe("swamp");
    expect(bustleArticleBiome("National_Payments_Corporation_of_India")).toBe("bazaar");
    expect(bustleArticleBiome("ChatGPT")).toBe("caverns");
    expect(bustleArticleBiome("Massachusetts_Institute_of_Technology")).toBe("highlands");
    expect(bustleArticleBiome("Reddit")).toBe("reef");
    expect(bustleArticleBiome("Main_Page")).toBeNull();
    expect(bustleArticleBiome("Special:Search")).toBeNull();
    expect(bustleArticleBiome("Wikipedia:Featured_pictures")).toBeNull();
    expect(bustleArticleBiome("XXX:_Return_of_Xander_Cage")).toBeNull();
    expect(bustleArticleBiome("XNXX")).toBeNull();
    expect(bustleArticleBiome("Avengers:_Doomsday")).toBeNull();
  });

  it("sums traffic-weighted views per region", () => {
    const views = sumWikimediaViews([
      { article: "King_(2026_film)", views: 100 },
      { article: "Dune_(2021_film)", views: 50 },
      { article: "Deaths_in_2026", views: 40 },
      { article: "Main_Page", views: 9999 },
      { article: "ChatGPT", views: 30 },
      { article: "bad", views: -5 },
    ]);
    expect(views).toEqual({ jungle: 150, swamp: 40, caverns: 30 });
  });
});

describe("fixed-URL sites table", () => {
  it("formats, parses and looks up tiers on the device", () => {
    const text = formatBustleSites([
      { domain: "google.com", tier: 7 },
      { domain: "example.co.uk", tier: 2 },
      { domain: "amazon.co.uk", tier: 4 },
    ]);
    expect(text).toBe("amazon.co.uk 4\nexample.co.uk 2\ngoogle.com 7\n");
    const sites = parseBustleSites(text);
    expect(sites.size).toBe(3);
    expect(lookupBustleTier(sites, "google.com")).toBe(7);
    expect(lookupBustleTier(sites, "https://www.google.com/search?q=private")).toBe(7);
    expect(lookupBustleTier(sites, "shop.example.co.uk")).toBe(2);
    expect(lookupBustleTier(sites, "unknown.example")).toBeNull();
    expect(lookupBustleTier(sites, "127.0.0.1")).toBeNull();
    expect(formatBustleSites([])).toBe("");
  });

  it("ignores malformed lines, oversized bodies and out-of-range tiers", () => {
    const parsed = parseBustleSites(
      "# comment\nfoo.com 3\ngarbage\nbar.com 8\nbaz.com 2 extra\nqux.com 0\n",
    );
    expect([...parsed.entries()]).toEqual([
      ["foo.com", 3],
      ["qux.com", 0],
    ]);
    expect(parseBustleSites("x".repeat(BUSTLE.maxSitesBytes + 1)).size).toBe(0);
  });
});
