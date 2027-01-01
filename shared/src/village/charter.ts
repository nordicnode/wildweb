// The Charter: the season-sealed list of chartered sites (ADR-0521,
// docs/design/living-villages/villages.md §1). Only sites in the Charter get a
// settlement above hamlet, a category or a population from real rank. A wild
// den key (`wilds:…`) is always a hamlet with no category, and no lookup here
// ever hands a domain back for a den: callers get the tier and category only.

import { BIOMES } from "../constants";
import { isWildDenKey } from "../den-key";
import type { BiomeId } from "../types";
import { isVillageCategory, isVillageTier, type VillageCategory, type VillageTier } from "./tier";

export const CHARTER_FORMAT = 1;
export const CHARTER_FILE = "charter.json";

export interface CharterEntry {
  domain: string;
  biome: BiomeId;
  category: VillageCategory;
  tier: VillageTier;
  /** Index into VILLAGE_RANK_BUCKETS. */
  rankBucket: number;
}

export interface Charter {
  format: number;
  season: number;
  /** ISO day (YYYY-MM-DD) the Charter was sealed. */
  sealed: string;
  entries: CharterEntry[];
}

/** What a den key resolves to: a tier and a signature style, nothing else. */
export interface VillageInfo {
  tier: VillageTier;
  category: VillageCategory;
}

/** Every wild key, every unknown key and every denylisted site. */
export const WILD_VILLAGE: Readonly<VillageInfo> = Object.freeze({
  tier: 0 as VillageTier,
  category: "none" as VillageCategory,
});

export type CharterIndex = ReadonlyMap<string, VillageInfo>;

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];

function isBiome(value: unknown): value is BiomeId {
  return typeof value === "string" && (BIOME_IDS as readonly string[]).includes(value);
}

function isRankBucket(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 8;
}

/** One compact row per charted site: `domain,biome,category,tier,rankBucket`. */
export function charterRow(entry: CharterEntry): string {
  return `${entry.domain},${entry.biome},${entry.category},${entry.tier},${entry.rankBucket}`;
}

export function serializeCharter(charter: Charter): string {
  const sorted = [...charter.entries].sort((a, b) =>
    a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0,
  );
  const doc = {
    format: CHARTER_FORMAT,
    season: charter.season,
    sealed: charter.sealed,
    about:
      "Living villages Charter (ADR-0521): the chartered sites of this season. " +
      "domain,biome,category,tier,rankBucket per row; tier 0 hamlet, 1 village, 2 town, 3 city, 4 capital. " +
      "Built from Tranco (CC BY-SA 4.0) and UT1 blacklists (Université Toulouse Capitole, CC BY-SA 4.0).",
    tiers: ["hamlet", "village", "town", "city", "capital"],
    rankBuckets: [1, 10, 50, 100, 300, 1000, 3000, 10000, 20000],
    rows: sorted.map(charterRow),
  };
  return `${JSON.stringify(doc, null, 1)}\n`;
}

/** Parses the Charter document, rejecting anything malformed or any wild key. */
export function parseCharter(text: string): Charter {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error("charter: not JSON");
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new Error("charter: expected an object");
  }
  const record = doc as Record<string, unknown>;
  if (record.format !== CHARTER_FORMAT) {
    throw new Error(`charter: unsupported format ${String(record.format)}`);
  }
  const season = record.season;
  const sealed = record.sealed;
  const rows = record.rows;
  if (typeof season !== "number" || !Number.isInteger(season) || season < 1) {
    throw new Error("charter: bad season");
  }
  if (typeof sealed !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(sealed)) {
    throw new Error("charter: bad sealed date");
  }
  if (!Array.isArray(rows)) {
    throw new Error("charter: rows must be an array");
  }
  const entries: CharterEntry[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (typeof row !== "string") {
      throw new Error("charter: row must be a string");
    }
    const parts = row.split(",");
    if (parts.length !== 5) {
      throw new Error(`charter: bad row ${row}`);
    }
    const [domain, biome, category, tierText, bucketText] = parts as [
      string,
      string,
      string,
      string,
      string,
    ];
    if (domain.length === 0 || domain.startsWith("wilds:") || isWildDenKey(domain)) {
      throw new Error(`charter: bad domain ${domain}`);
    }
    if (!isBiome(biome)) {
      throw new Error(`charter: bad biome ${biome} for ${domain}`);
    }
    if (!isVillageCategory(category)) {
      throw new Error(`charter: bad category ${category} for ${domain}`);
    }
    const tier = Number(tierText);
    const rankBucket = Number(bucketText);
    if (!isVillageTier(tier) || !isRankBucket(rankBucket)) {
      throw new Error(`charter: bad tier or bucket for ${domain}`);
    }
    if (seen.has(domain)) {
      throw new Error(`charter: duplicate domain ${domain}`);
    }
    seen.add(domain);
    entries.push({ domain, biome, category, tier, rankBucket });
  }
  return { format: CHARTER_FORMAT, season, sealed, entries };
}

/** Domain -> { tier, category } for fast lookups; the entry's rank stays behind. */
export function charterIndex(charter: Charter): CharterIndex {
  const map = new Map<string, VillageInfo>();
  for (const entry of charter.entries) {
    map.set(entry.domain, { tier: entry.tier, category: entry.category });
  }
  return map;
}

/**
 * What a den key resolves to on the device or the Worker. A wild key never
 * touches the Charter map, and no result carries a domain or rank. Keys are
 * plain registrable domains (chartered); anything else is a hamlet.
 */
export function villageOf(key: string, index: CharterIndex): VillageInfo {
  if (typeof key !== "string" || key.length === 0 || isWildDenKey(key)) {
    return WILD_VILLAGE;
  }
  const info = index.get(key);
  return info ?? WILD_VILLAGE;
}
