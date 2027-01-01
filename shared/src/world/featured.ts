import featuredJson from "../../../data/featured-sites.json";
import { BIOMES } from "../constants";
import type { SpawnModifiers } from "../encounter";
import { createRng } from "../rng";
import type { BiomeId } from "../types";
import { WORLD_BIOMES } from "../worldmap";
import type { WorldPulse } from "./pulse";

// Site of the day (ADR-0225, living-world §2.4). One curated site per biome per
// day, chosen by a pure function of the UTC day's seed (`pulse.state.day.seed`),
// from a curated landmark list (`data/featured-sites.json`, every entry a listed
// domain in `data/domains.json`). A wild den is never featured: only a curated
// domain can match. The featured site spawns more and rarer creatures today, and
// the Worker applies the same boost when it recomputes the spawn on a catch, so
// the device and the server agree without storing anything.

export const FEATURED_SITE = {
  /** Spawn chance at the day's featured site x1.5 (30% -> 45%, under the 60% cap). */
  spawnChanceBoost: 1.5,
  /** Rare-band weight x1.5 at the featured site (curated 5/100 -> about 7/100). */
  rareBoost: 1.5,
} as const;

export type FeaturedDomainList = Readonly<Record<BiomeId, readonly string[]>>;

export const FEATURED_DOMAINS: FeaturedDomainList = featuredJson as FeaturedDomainList;

export interface FeaturedSite {
  biome: BiomeId;
  domain: string;
}

const DAY_SEED_RE = /^[0-9a-f]{32}$/;

/** The six featured sites for a UTC day seed (empty for a malformed seed). */
export function featuredSitesForDay(daySeed: string): FeaturedSite[] {
  if (!DAY_SEED_RE.test(daySeed)) {
    return [];
  }
  const sites: FeaturedSite[] = [];
  for (const biome of WORLD_BIOMES) {
    const list = FEATURED_DOMAINS[biome];
    if (!list || list.length === 0) {
      continue;
    }
    const index = createRng(`featured:v1:${daySeed}:${biome}`).nextInt(0, list.length);
    sites.push({ biome, domain: list[index] as string });
  }
  return sites;
}

/** The day's featured sites from a pulse; empty while this hour's pulse is unknown. */
export function featuredSites(pulse: Pick<WorldPulse, "state"> | null | undefined): FeaturedSite[] {
  const seed = pulse?.state.day.seed;
  return seed ? featuredSitesForDay(seed) : [];
}

/** The biome's featured domain today, or null without a pulse. */
export function featuredSiteFor(
  pulse: Pick<WorldPulse, "state"> | null | undefined,
  biome: BiomeId,
): string | null {
  return featuredSites(pulse).find((site) => site.biome === biome)?.domain ?? null;
}

/**
 * Whether a spawn key is the biome's featured site today. Only a curated den key
 * (a plain registrable domain) can match; a wild site key never does.
 */
export function isFeaturedSiteKey(
  pulse: Pick<WorldPulse, "state"> | null | undefined,
  biome: BiomeId,
  denKey: string,
): boolean {
  const featured = featuredSiteFor(pulse, biome);
  return featured !== null && featured === denKey;
}

/** The featured bonus in plain words: "50% more likely" from the chance constant. */
export function featuredBonusPercent(): number {
  return Math.round((FEATURED_SITE.spawnChanceBoost - 1) * 100);
}

/** Human-readable bonus line shared by the side panel and the Hub. */
export function featuredBonusText(): string {
  return `${featuredBonusPercent()}% more creatures spawn here today`;
}

export function biomeNameOf(biome: BiomeId): string {
  return BIOMES[biome].name;
}

/** The world's spawn modifiers with the featured-site bonus applied. */
export function featuredSpawnModifiers(base: SpawnModifiers): SpawnModifiers {
  return {
    ...base,
    chance: (base.chance ?? 1) * FEATURED_SITE.spawnChanceBoost,
    tiers: { ...(base.tiers ?? {}), rare: (base.tiers?.rare ?? 1) * FEATURED_SITE.rareBoost },
  };
}
