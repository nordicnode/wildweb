// Living villages: settlement tiers and the Charter's rank table (ADR-0521,
// docs/design/living-villages/villages.md §2).
//
// Only chartered sites can be above hamlet (tier 0). A tier comes from the
// season's median Tranco rank, sealed once at each season boundary: it rises as
// soon as a rank clears the band edge and falls only when the rank drops 25%
// past the edge (hysteresis). Wild den keys never call into this table: they are
// always hamlets, whatever their real traffic.

export type VillageTier = 0 | 1 | 2 | 3 | 4;

export const VILLAGE_TIER_NAMES = ["hamlet", "village", "town", "city", "capital"] as const;

export type VillageTierName = (typeof VILLAGE_TIER_NAMES)[number];

export const VILLAGE_HAMLET: VillageTier = 0;
export const VILLAGE_CAPITAL: VillageTier = 4;

/**
 * Highest median rank of each tier. Tier 4 (capital) is the 24 curated
 * landmarks, never a rank band, so its entry is 0.
 */
export const VILLAGE_TIER_RANK_MAX = {
  1: 10_000,
  2: 1_000,
  3: 100,
  4: 0,
} as const;

/** A site keeps its tier until its median rank falls a quarter past the edge. */
export const VILLAGE_DEMOTION_MARGIN_BP = 12_500;

/**
 * Rank buckets stored in the Charter instead of the raw median: the smallest
 * bucket that holds the rank. The last bucket is the fallback rank of a curated
 * site outside the top 10k (villages.md §5).
 */
export const VILLAGE_RANK_BUCKETS = [1, 10, 50, 100, 300, 1_000, 3_000, 10_000, 20_000] as const;

export type VillageCategory =
  | "news"
  | "weather"
  | "shopping"
  | "auctions"
  | "travel"
  | "realestate"
  | "vehicles"
  | "jobs"
  | "tech"
  | "dev"
  | "ai"
  | "security"
  | "files"
  | "social"
  | "chat"
  | "forum"
  | "blog"
  | "photo"
  | "video"
  | "music"
  | "gaming"
  | "sports"
  | "reference"
  | "education"
  | "science"
  | "none";

export const VILLAGE_CATEGORIES = [
  "news",
  "weather",
  "shopping",
  "auctions",
  "travel",
  "realestate",
  "vehicles",
  "jobs",
  "tech",
  "dev",
  "ai",
  "security",
  "files",
  "social",
  "chat",
  "forum",
  "blog",
  "photo",
  "video",
  "music",
  "gaming",
  "sports",
  "reference",
  "education",
  "science",
  "none",
] as const satisfies readonly VillageCategory[];

export const VILLAGE_CATEGORY_NONE: VillageCategory = "none";

/** Tier for a median rank alone: city ≤ 100, town ≤ 1,000, village ≤ 10,000. */
export function tierForRank(rank: number | null | undefined): VillageTier {
  if (typeof rank !== "number" || !Number.isFinite(rank) || rank < 1) {
    return VILLAGE_HAMLET;
  }
  if (rank <= 100) {
    return 3;
  }
  if (rank <= 1_000) {
    return 2;
  }
  if (rank <= 10_000) {
    return 1;
  }
  return VILLAGE_HAMLET;
}

/** The smallest rank bucket that holds a rank; null/unknown ranks get the fallback bucket. */
export function rankBucketFor(rank: number | null | undefined): number {
  if (typeof rank !== "number" || !Number.isFinite(rank) || rank < 1) {
    return VILLAGE_RANK_BUCKETS.length - 1;
  }
  for (let i = 0; i < VILLAGE_RANK_BUCKETS.length; i++) {
    if (rank <= (VILLAGE_RANK_BUCKETS[i] as number)) {
      return i;
    }
  }
  return VILLAGE_RANK_BUCKETS.length - 1;
}

/** The rank a bucket stands for when the raw median is not kept. */
export function rankForBucket(bucket: number): number {
  const i = Math.min(Math.max(Math.trunc(bucket), 0), VILLAGE_RANK_BUCKETS.length - 1);
  return VILLAGE_RANK_BUCKETS[i] as number;
}

export interface SealTierInput {
  /** Season median rank, or null when the site is outside the top 10k. */
  rank: number | null;
  /** A curated site (data/domains.json): always at least a village. */
  curated: boolean;
  /** One of the 24 landmarks: always a capital. */
  capital: boolean;
  /** Last season's tier, for hysteresis. Omit for a new site. */
  previous?: VillageTier | undefined;
}

/**
 * The tier the Charter seals for one chartered site at a season boundary.
 * Promotions apply at once; a demotion waits until the rank passes 1.25 × the
 * edge of the tier the site holds. Curated sites never drop below village and
 * capitals stay capitals. Wild den keys never reach this function.
 */
export function sealTier(input: SealTierInput): VillageTier {
  if (input.capital) {
    return VILLAGE_CAPITAL;
  }
  let tier = tierForRank(input.rank);
  if (input.curated && tier < 1) {
    tier = 1;
  }
  const previous = input.previous ?? 0;
  if (previous > tier && previous >= 1) {
    const edge = VILLAGE_TIER_RANK_MAX[previous as 1 | 2 | 3];
    const rank = input.rank;
    if (
      rank === null ||
      !Number.isFinite(rank) ||
      rank * 10_000 <= edge * VILLAGE_DEMOTION_MARGIN_BP
    ) {
      tier = previous;
    }
  }
  return tier;
}

/** True for a category that the Charter may carry. */
export function isVillageCategory(value: unknown): value is VillageCategory {
  return typeof value === "string" && (VILLAGE_CATEGORIES as readonly string[]).includes(value);
}

/** True for a tier number 0..4. */
export function isVillageTier(value: unknown): value is VillageTier {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 4;
}
