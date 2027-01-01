import { describe, expect, it } from "vitest";
import {
  DOMAIN_BIOMES,
  FEATURED_DOMAINS,
  FEATURED_SITE,
  featuredBonusPercent,
  featuredBonusText,
  featuredSiteFor,
  featuredSites,
  featuredSitesForDay,
  featuredSpawnModifiers,
  isFeaturedSiteKey,
  rollWorldSpawn,
  WORLD_BIOMES,
  type WorldPulse,
} from "../src";

const DAY = "0123456789abcdef0123456789abcdef";

function pulse(daySeed: string, hour = 500_000): WorldPulse {
  return {
    hour,
    seed: daySeed,
    state: {
      v: 1,
      weather: { block: 1, seed: daySeed, prev: daySeed },
      day: { index: Math.floor(hour / 24), seed: daySeed },
      activity: { attempts: 0, catches: 0 },
    },
  };
}

function daySeed(n: number): string {
  return n.toString(16).padStart(32, "0");
}

describe("site of the day (ADR-0225)", () => {
  it("only features curated landmarks from data/domains.json, six lists one per biome", () => {
    for (const biome of WORLD_BIOMES) {
      const list = FEATURED_DOMAINS[biome];
      expect(list.length).toBeGreaterThanOrEqual(6);
      for (const domain of list) {
        expect(DOMAIN_BIOMES[domain], domain).toBe(biome);
      }
    }
  });

  it("picks one featured curated site per biome from the day seed, deterministically", () => {
    const first = featuredSitesForDay(DAY);
    expect(first).toEqual(featuredSitesForDay(DAY));
    expect(first.map((site) => site.biome)).toEqual([...WORLD_BIOMES]);
    for (const site of first) {
      expect(FEATURED_DOMAINS[site.biome]).toContain(site.domain);
    }
  });

  it("changes with the day and reaches every landmark over time", () => {
    const seen: Record<string, Set<string>> = {};
    for (let n = 1; n <= 200; n++) {
      for (const site of featuredSitesForDay(daySeed(n))) {
        const set = seen[site.biome] ?? new Set<string>();
        set.add(site.domain);
        seen[site.biome] = set;
      }
    }
    for (const biome of WORLD_BIOMES) {
      expect(seen[biome]?.size, biome).toBe(FEATURED_DOMAINS[biome].length);
    }
    expect(featuredSitesForDay(daySeed(1))).not.toEqual(featuredSitesForDay(daySeed(2)));
  });

  it("returns nothing for a malformed seed or a missing pulse", () => {
    expect(featuredSitesForDay("not-a-seed")).toEqual([]);
    expect(featuredSitesForDay("")).toEqual([]);
    expect(featuredSites(null)).toEqual([]);
    expect(featuredSiteFor(null, "swamp")).toBeNull();
  });

  it("matches only the featured curated domain of that biome, never a wild site key", () => {
    const p = pulse(DAY);
    for (const biome of WORLD_BIOMES) {
      const featured = featuredSiteFor(p, biome);
      expect(featured).not.toBeNull();
      expect(isFeaturedSiteKey(p, biome, featured as string)).toBe(true);
      expect(isFeaturedSiteKey(p, biome, `wilds:${biome}:${"a".repeat(64)}`)).toBe(false);
      const other = FEATURED_DOMAINS[biome].find((domain) => domain !== featured);
      expect(isFeaturedSiteKey(p, biome, other as string)).toBe(false);
    }
  });

  it("states the bonus in plain words from the constant", () => {
    expect(featuredBonusPercent()).toBe(50);
    expect(featuredBonusText()).toBe("50% more creatures spawn here today");
    expect(FEATURED_SITE.spawnChanceBoost).toBeGreaterThan(1);
    const base = { chance: 1.25, tiers: { rare: 1.5 } };
    const boosted = featuredSpawnModifiers(base);
    expect(boosted.chance).toBeCloseTo(1.25 * FEATURED_SITE.spawnChanceBoost);
    expect(boosted.tiers?.rare).toBeCloseTo(1.5 * FEATURED_SITE.rareBoost);
  });

  it("boosts spawns and rare finds at the featured site, and nowhere else", () => {
    const p = pulse(DAY);
    const biome = "caverns" as const;
    const featured = featuredSiteFor(p, biome) as string;
    const plain = FEATURED_DOMAINS[biome].find((domain) => domain !== featured) as string;
    let onSpawns = 0;
    let offSpawns = 0;
    let onRare = 0;
    let offRare = 0;
    for (let i = 0; i < 4000; i++) {
      const playerId = `player-${i}`;
      const on = rollWorldSpawn({ playerId, denKey: featured, biome, pulse: p });
      const off = rollWorldSpawn({ playerId, denKey: plain, biome, pulse: p });
      if (on) {
        onSpawns++;
        if (on.rarity === "rare") onRare++;
      }
      if (off) {
        offSpawns++;
        if (off.rarity === "rare") offRare++;
      }
    }
    expect(onSpawns).toBeGreaterThan(offSpawns);
    expect(onRare).toBeGreaterThan(offRare);
    // The same inputs always give the same spawn on both sides.
    const input = { playerId: "p1", denKey: featured, biome, pulse: p };
    expect(rollWorldSpawn(input)).toEqual(rollWorldSpawn(structuredClone(input)));
  });
});
