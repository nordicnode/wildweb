import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BIOMES } from "../src/constants";
import { wildSiteKey } from "../src/den-key";
import { registrableDomainOf } from "../src/public-suffix";
import {
  CHARTER_FORMAT,
  charterIndex,
  parseCharter,
  serializeCharter,
  villageOf,
  WILD_VILLAGE,
} from "../src/village/charter";
import {
  rankBucketFor,
  rankForBucket,
  sealTier,
  tierForRank,
  VILLAGE_CATEGORIES,
  VILLAGE_RANK_BUCKETS,
  VILLAGE_TIER_RANK_MAX,
  type VillageCategory,
} from "../src/village/tier";
import { LANDMARKS } from "../src/worldmap";

const charterText = readFileSync(new URL("../../data/charter.json", import.meta.url), "utf8");
const charter = parseCharter(charterText);
const index = charterIndex(charter);
const curated = JSON.parse(
  readFileSync(new URL("../../data/domains.json", import.meta.url), "utf8"),
) as Record<string, string>;
const categoriesJson = JSON.parse(
  readFileSync(new URL("../../data/site-categories.json", import.meta.url), "utf8"),
) as { infrastructureDomains: string[] };

describe("village tier table", () => {
  it("maps a rank to its band: city ≤ 100, town ≤ 1,000, village ≤ 10,000, else hamlet", () => {
    expect(tierForRank(1)).toBe(3);
    expect(tierForRank(100)).toBe(3);
    expect(tierForRank(101)).toBe(2);
    expect(tierForRank(1_000)).toBe(2);
    expect(tierForRank(1_001)).toBe(1);
    expect(tierForRank(10_000)).toBe(1);
    expect(tierForRank(10_001)).toBe(0);
    expect(tierForRank(null)).toBe(0);
    expect(tierForRank(undefined)).toBe(0);
    expect(tierForRank(0)).toBe(0);
  });

  it("promotes at once and demotes only 25% past the edge (hysteresis)", () => {
    expect(sealTier({ rank: 90, curated: false, capital: false })).toBe(3);
    expect(sealTier({ rank: 80, curated: false, capital: false, previous: 1 })).toBe(3);
    expect(sealTier({ rank: 1_200, curated: false, capital: false, previous: 2 })).toBe(2);
    expect(sealTier({ rank: 1_250, curated: false, capital: false, previous: 2 })).toBe(2);
    expect(sealTier({ rank: 1_251, curated: false, capital: false, previous: 2 })).toBe(1);
    expect(sealTier({ rank: 125, curated: false, capital: false, previous: 3 })).toBe(3);
    expect(sealTier({ rank: 126, curated: false, capital: false, previous: 3 })).toBe(2);
    expect(sealTier({ rank: 12_000, curated: false, capital: false, previous: 1 })).toBe(1);
    expect(sealTier({ rank: 12_500, curated: false, capital: false, previous: 1 })).toBe(1);
  });

  it("keeps curated sites at village or above and landmarks at capital", () => {
    expect(sealTier({ rank: null, curated: true, capital: false })).toBe(1);
    expect(sealTier({ rank: 50_000, curated: true, capital: false })).toBe(1);
    expect(sealTier({ rank: 50_000, curated: true, capital: true })).toBe(4);
    expect(sealTier({ rank: 3, curated: true, capital: true, previous: 3 })).toBe(4);
  });

  it("buckets ranks into the fixed table without losing the band", () => {
    expect(rankBucketFor(1)).toBe(0);
    expect(rankBucketFor(10)).toBe(1);
    expect(rankBucketFor(11)).toBe(2);
    expect(rankBucketFor(100)).toBe(3);
    expect(rankBucketFor(101)).toBe(4);
    expect(rankBucketFor(1_000)).toBe(5);
    expect(rankBucketFor(10_000)).toBe(7);
    expect(rankBucketFor(null)).toBe(VILLAGE_RANK_BUCKETS.length - 1);
    expect(rankForBucket(rankBucketFor(1_234))).toBe(3_000);
    expect(tierForRank(rankForBucket(rankBucketFor(1_234)))).toBe(1);
  });
});

describe("village Charter", () => {
  it("round-trips through the compact rows and rejects malformed documents", () => {
    const text = serializeCharter(charter);
    const again = parseCharter(text);
    expect(again.season).toBe(charter.season);
    expect(again.entries.length).toBe(charter.entries.length);
    expect(again.entries[0]).toEqual(charter.entries[0]);
    expect(() => parseCharter("{")).toThrow();
    expect(() => parseCharter(JSON.stringify({ format: 2 }))).toThrow();
    expect(() =>
      parseCharter(
        JSON.stringify({
          format: CHARTER_FORMAT,
          season: 1,
          sealed: "2027-01-04",
          rows: ["wilds:abc,jungle,none,1,7"],
        }),
      ),
    ).toThrow(/bad domain/);
    expect(() =>
      parseCharter(
        JSON.stringify({
          format: CHARTER_FORMAT,
          season: 1,
          sealed: "2027-01-04",
          rows: ["example.com,nowhere,none,1,7"],
        }),
      ),
    ).toThrow(/bad biome/);
    expect(() =>
      parseCharter(
        JSON.stringify({
          format: CHARTER_FORMAT,
          season: 1,
          sealed: "2027-01-04",
          rows: ["example.com,jungle,none,1,7", "example.com,jungle,none,1,7"],
        }),
      ),
    ).toThrow(/duplicate/);
  });

  it("resolves a chartered domain to its tier and category, unknown keys to a hamlet", () => {
    expect(villageOf("google.com", index)).toEqual({ tier: 3, category: "none" });
    expect(villageOf("youtube.com", index)).toMatchObject({ tier: 4, category: "video" });
    expect(villageOf("example.com", index).tier).toBeGreaterThanOrEqual(1);
    expect(villageOf("not-in-the-charter.example", index)).toEqual({ tier: 0, category: "none" });
    expect(villageOf("", index)).toEqual(WILD_VILLAGE);
  });

  it("never resolves a wild key above tier 0 and carries no domain or rank", async () => {
    const keys = [
      `wilds:${"a".repeat(64)}`,
      `wilds:${"0".repeat(64)}`,
      `wilds:jungle:${"b".repeat(64)}`,
      await wildSiteKey("google.com", "jungle"),
      await wildSiteKey("example.com", "swamp"),
    ];
    for (const key of keys) {
      const info = villageOf(key, index);
      expect(info).toEqual({ tier: 0, category: "none" });
      expect(info).toBe(WILD_VILLAGE);
      expect(Object.keys(info).sort()).toEqual(["category", "tier"]);
      expect(index.has(key)).toBe(false);
    }
    for (const entry of charter.entries) {
      expect(entry.domain.startsWith("wilds:")).toBe(false);
      expect(`wilds:${entry.domain}`).not.toBe(entry.domain);
    }
    expect(villageOf("wilds:google.com", index)).toEqual(WILD_VILLAGE);
  });
});

describe("data/charter.json (season 1 seal)", () => {
  it("has every landmark as a capital and every curated site at village or above", () => {
    const byDomain = new Map(charter.entries.map((e) => [e.domain, e]));
    for (const landmark of LANDMARKS) {
      expect(byDomain.get(landmark.domain)?.tier, landmark.domain).toBe(4);
    }
    const capitals = charter.entries.filter((e) => e.tier === 4);
    expect(capitals.length).toBe(LANDMARKS.length);
    const infra = new Set(categoriesJson.infrastructureDomains);
    for (const [domain] of Object.entries(curated)) {
      if (infra.has(domain)) {
        continue;
      }
      const entry = byDomain.get(domain);
      expect(entry, domain).toBeDefined();
      expect(entry?.tier ?? 0, domain).toBeGreaterThanOrEqual(1);
    }
  });

  it("excludes sensitive and infrastructure sites and keeps valid biomes and categories", () => {
    const infra = new Set(categoriesJson.infrastructureDomains);
    for (const entry of charter.entries) {
      expect(Object.hasOwn(BIOMES, entry.biome), entry.domain).toBe(true);
      expect(infra.has(entry.domain), entry.domain).toBe(false);
      expect((VILLAGE_CATEGORIES as readonly VillageCategory[]).includes(entry.category)).toBe(
        true,
      );
      expect(entry.tier).toBeGreaterThanOrEqual(1);
      expect(entry.rankBucket).toBeGreaterThanOrEqual(0);
      expect(entry.rankBucket).toBeLessThan(VILLAGE_RANK_BUCKETS.length);
      expect(entry.domain, entry.domain).toBe(entry.domain.toLowerCase());
      expect(entry.domain.includes(","), entry.domain).toBe(false);
      if (registrableDomainOf(entry.domain) !== null) {
        expect(registrableDomainOf(entry.domain), entry.domain).toBe(entry.domain);
      }
    }
  });

  it("never seals a tier below the rank band and only capitals reach tier 4", () => {
    const landmarks = new Set(LANDMARKS.map((l) => l.domain));
    for (const entry of charter.entries) {
      const bandTier = tierForRank(rankForBucket(entry.rankBucket));
      expect(entry.tier, entry.domain).toBeGreaterThanOrEqual(bandTier);
      if (entry.tier === 4) {
        expect(landmarks.has(entry.domain), entry.domain).toBe(true);
      } else {
        expect(entry.tier, entry.domain).toBeLessThanOrEqual(3);
      }
      if (entry.tier === 3) {
        expect(rankForBucket(entry.rankBucket), entry.domain).toBeLessThanOrEqual(
          VILLAGE_TIER_RANK_MAX[3] * 1.25,
        );
      }
    }
  });

  it("stays within the size budget and holds the ~top 10k plus curated sites", () => {
    expect(charter.entries.length).toBeGreaterThan(6_000);
    expect(charter.entries.length).toBeLessThan(11_000);
    expect(gzipSync(Buffer.from(charterText), { level: 9 }).byteLength).toBeLessThan(80_000);
  });
});
