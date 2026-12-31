import { normalizeHostname } from "../domains";
import { registrableDomainOf } from "../public-suffix";
import type { BiomeId } from "../types";
import { WORLD_BIOMES } from "../worldmap";
import type { PhaseId } from "./clock";

// Region bustle (L1, ADR-0120): real public web traffic makes the world feel
// lived in. The Worker fetches public lists daily, processes domains hourly in
// small batches, and publishes six bustle bytes (one per region) on GET /world
// plus a fixed, long-cached sites tier table. Everything here is pure and
// shared by the Worker, Postgres parity tests and the extension; no player
// domain, hash or query ever leaves the device (ADR-0043).

export const BUSTLE = {
  /** Tranco top 10k per day. */
  topDomains: 10000,
  /** Domains classified per hourly cron run: 24 x 420 = 10,080. */
  batchSize: 420,
  /** Sites table tiers 0-7 (3 bits; traffic weight quantised for the compact table). */
  tiers: 8,
  /** Days of region history kept for trend and smoothing. */
  historyDays: 28,
  /** Minimum days of Wikimedia history before a trend is trusted. */
  minHistoryDays: 3,
  /** Trend cap +/-3. */
  trendCap: 3,
  /** Day-to-day smoothing alpha = 0.5. */
  smoothAlpha: 0.5,
  /** Festival when T_r >= 2 (max 3 regions/day); quiet when T_r <= -1.5. */
  festivalTrend: 2,
  quietTrend: -1.5,
  maxFestivals: 3,
  /** Unranked sites take their region's bustle x 0.6. */
  unrankedFactor: 0.6,
  /** Night multiplier for the biome clock (ADR-0034). */
  nightFactor: 0.7,
  /** Site weight denominator in w = 1 - log10(rank)/6. */
  weightLogDenom: 6,
  /** Fixed public URL path for the sites table (no query, no hash, no domain). */
  sitesPath: "/sites",
  /** Largest sites table body accepted on the device. */
  maxSitesBytes: 512 * 1024,
  /** Most lines accepted in a sites table. */
  maxSitesLines: 20000,
  /** Days of completed region rows kept in Postgres. */
  keepDays: 35,
} as const;

export type BustleSiteTier = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** One byte of bustle per region plus the day's festival/quiet flags. */
export interface EncodedBustleRegions {
  /** UTC day index of the published regions. */
  day: number;
  /** 12 lowercase hex chars: 6 bytes, one per WORLD_BIOMES region, 0-255. */
  bytes: string;
  /** Bitmask: bits 0-5 festival, bits 6-11 quiet (WORLD_BIOMES order). */
  flags: number;
}

export interface BustleRegionsView {
  day: number;
  /** 0-1 per region. */
  bustle: Record<BiomeId, number>;
  festival: BiomeId[];
  quiet: BiomeId[];
}

export interface BustleRegionDay {
  biome: BiomeId;
  /** 0-255; bustle = byte / 255. */
  bustleByte: number;
  festival: boolean;
  quiet: boolean;
}

export interface BustleComputedRegion extends BustleRegionDay {
  /** 0-1 smoothed bustle (byte / 255 rounded). */
  bustle: number;
  /** 0-1 region base score B_r. */
  baseScore: number;
  /** Clamped trend T_r. */
  trend: number;
  /** Wikimedia article views summed for this region today. */
  views: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1);
}

export function bustleByteValue(byte: number): number {
  const n = Math.floor(Number.isFinite(byte) ? byte : 0);
  return clamp(n, 0, 255) / 255;
}

export function bustleValueByte(value: number): number {
  return Math.round(clamp01(value) * 255);
}

/** Site traffic weight w = 1 - log10(rank)/6 (rank 1 -> 1, rank 10k -> ~0.333). */
export function bustleSiteWeight(rank: number): number {
  if (!Number.isFinite(rank) || rank <= 0) {
    return 1;
  }
  return clamp01(1 - Math.log10(rank) / BUSTLE.weightLogDenom);
}

/**
 * Traffic tier 0-7 for a top-10k rank. Top-10k weights span 1..1/3; that range
 * is stretched linearly across 0..7 so rank 1 is tier 7 and rank 10k is tier 0.
 */
export function bustleSiteTier(rank: number): BustleSiteTier {
  const minWeight = 1 - Math.log10(BUSTLE.topDomains) / BUSTLE.weightLogDenom;
  const weight = bustleSiteWeight(rank);
  const span = 1 - minWeight;
  const scaled = span <= 0 ? 0 : ((weight - minWeight) / span) * (BUSTLE.tiers - 1);
  return clamp(Math.round(scaled), 0, BUSTLE.tiers - 1) as BustleSiteTier;
}

/** Multiplier for a site tier: unranked 0.6, tier 0 0.6, tier 7 1.0. */
export function bustleSiteFactor(tier: number | null | undefined): number {
  if (tier === null || tier === undefined || !Number.isFinite(tier)) {
    return BUSTLE.unrankedFactor;
  }
  const t = clamp(Math.round(tier), 0, BUSTLE.tiers - 1);
  return BUSTLE.unrankedFactor + (1 - BUSTLE.unrankedFactor) * (t / (BUSTLE.tiers - 1));
}

/** Final site bustle: region bustle x site factor x biome clock night x 0.7. */
export function bustleSiteValue(
  regionBustle: number,
  tier: number | null | undefined,
  phase: PhaseId | null | undefined,
): number {
  const night = phase === "night" ? BUSTLE.nightFactor : 1;
  return clamp01(clamp01(regionBustle) * bustleSiteFactor(tier) * night);
}

/** Encodes one byte per region plus festival/quiet bit flags. */
export function encodeBustleRegions(
  day: number,
  rows: readonly Pick<BustleRegionDay, "biome" | "bustleByte" | "festival" | "quiet">[],
): EncodedBustleRegions {
  const byBiome = new Map(rows.map((row) => [row.biome, row]));
  let bytes = "";
  let flags = 0;
  WORLD_BIOMES.forEach((biome, index) => {
    const row = byBiome.get(biome);
    const byte = Math.round(clamp(row?.bustleByte ?? 128, 0, 255));
    bytes += byte.toString(16).padStart(2, "0");
    if (row?.festival) {
      flags |= 1 << index;
    }
    if (row?.quiet) {
      flags |= 1 << (index + WORLD_BIOMES.length);
    }
  });
  return {
    day: Math.max(0, Math.floor(Number.isFinite(day) ? day : 0)),
    bytes,
    flags,
  };
}

export function defaultBustleRegions(day = 0): EncodedBustleRegions {
  return encodeBustleRegions(day, []);
}

export function parseBustleRegions(value: unknown): BustleRegionsView | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const day = record.day;
  const bytes = record.bytes;
  const flags = record.flags;
  if (
    typeof day !== "number" ||
    !Number.isSafeInteger(day) ||
    day < 0 ||
    typeof bytes !== "string" ||
    !/^[0-9a-f]{12}$/.test(bytes) ||
    typeof flags !== "number" ||
    !Number.isSafeInteger(flags) ||
    flags < 0 ||
    flags >= 1 << (WORLD_BIOMES.length * 2)
  ) {
    return null;
  }
  const bustle = {} as Record<BiomeId, number>;
  const festival: BiomeId[] = [];
  const quiet: BiomeId[] = [];
  WORLD_BIOMES.forEach((biome, index) => {
    const byte = Number.parseInt(bytes.slice(index * 2, index * 2 + 2), 16);
    bustle[biome] = bustleByteValue(byte);
    if (flags & (1 << index)) {
      festival.push(biome);
    }
    if (flags & (1 << (index + WORLD_BIOMES.length))) {
      quiet.push(biome);
    }
  });
  return { day, bustle, festival, quiet };
}

/** Linear-interpolated percentile of a sorted numeric list. */
function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const at = (sorted.length - 1) * clamp(p, 0, 1);
  const low = Math.floor(at);
  const high = Math.ceil(at);
  const a = sorted[low] ?? 0;
  const b = sorted[high] ?? a;
  return a + (b - a) * (at - low);
}

/**
 * Region base B_r = clamp((log10 S_r - P5) / (P95 - P5)) where S_r = sum(1/rank)
 * over the day's classified top-10k domains and P5/P95 are that day's 5th and
 * 95th percentiles of log10 S_r across the six regions.
 */
export function bustleBaseScores(sums: Partial<Record<BiomeId, number>>): Record<BiomeId, number> {
  const logs: Partial<Record<BiomeId, number>> = {};
  const values: number[] = [];
  for (const biome of WORLD_BIOMES) {
    const sum = sums[biome];
    if (typeof sum === "number" && Number.isFinite(sum) && sum > 0) {
      const log = Math.log10(sum);
      logs[biome] = log;
      values.push(log);
    }
  }
  values.sort((a, b) => a - b);
  const p5 = percentile(values, 0.05);
  const p95 = percentile(values, 0.95);
  const out = {} as Record<BiomeId, number>;
  for (const biome of WORLD_BIOMES) {
    const log = logs[biome];
    if (log === undefined) {
      out[biome] = 0;
    } else if (p95 - p5 < 1e-12) {
      out[biome] = 1;
    } else {
      out[biome] = clamp01((log - p5) / (p95 - p5));
    }
  }
  return out;
}

/**
 * Robust z-score of today's log views against the history median / MAD:
 * 0.6745 x (x - median) / MAD, capped at +/-3. With fewer than minHistoryDays
 * values or no history the trend is 0; a zero MAD falls back to a 0.25 log-unit
 * scale so a jump from a flat baseline still registers.
 */
export function bustleTrend(todayViews: number, historyViews: readonly number[]): number {
  const history = historyViews
    .filter((value) => Number.isFinite(value) && value >= 0)
    .slice(-BUSTLE.historyDays);
  if (history.length < BUSTLE.minHistoryDays) {
    return 0;
  }
  const x = Math.log1p(Math.max(0, Number.isFinite(todayViews) ? todayViews : 0));
  const logs = history.map((value) => Math.log1p(value)).sort((a, b) => a - b);
  const median = percentile(logs, 0.5);
  const deviations = logs.map((value) => Math.abs(value - median)).sort((a, b) => a - b);
  const mad = percentile(deviations, 0.5);
  const raw = mad > 1e-12 ? (0.6745 * (x - median)) / mad : (x - median) / 0.25;
  return clamp(raw, -BUSTLE.trendCap, BUSTLE.trendCap);
}

/**
 * Cloudflare Radar pct_rank_change converted to the same capped z-scale:
 * ln(1 + pct/100) / 0.25, capped at +/-3 (so +100% is about +2.8).
 */
export function bustleRadarTrend(pctRankChange: number): number {
  if (!Number.isFinite(pctRankChange) || pctRankChange <= -100) {
    return pctRankChange <= -100 ? -BUSTLE.trendCap : 0;
  }
  return clamp(Math.log1p(pctRankChange / 100) / 0.25, -BUSTLE.trendCap, BUSTLE.trendCap);
}

export interface BustleTrendSource {
  z: number;
  /** Traffic weight for combining sources. */
  weight: number;
}

/** Traffic-weighted combination of Wikimedia and Radar trend z-scores. */
export function combineBustleTrends(
  wiki: BustleTrendSource | null,
  radar: BustleTrendSource | null,
): number {
  const sources: BustleTrendSource[] = [];
  if (wiki && Number.isFinite(wiki.z) && wiki.weight > 0) {
    sources.push(wiki);
  }
  if (radar && Number.isFinite(radar.z) && radar.weight > 0) {
    sources.push(radar);
  }
  if (sources.length === 0) {
    return 0;
  }
  let weighted = 0;
  let total = 0;
  for (const source of sources) {
    weighted += clamp(source.z, -BUSTLE.trendCap, BUSTLE.trendCap) * source.weight;
    total += source.weight;
  }
  return clamp(total > 0 ? weighted / total : 0, -BUSTLE.trendCap, BUSTLE.trendCap);
}

/** Unsmooth bustle: clamp(B_r x (1 + 0.3 x tanh(T_r / 2))). */
export function bustleRawValue(base: number, trend: number): number {
  const t = clamp(Number.isFinite(trend) ? trend : 0, -BUSTLE.trendCap, BUSTLE.trendCap);
  return clamp01(clamp01(base) * (1 + 0.3 * Math.tanh(t / 2)));
}

/** Day-to-day smoothing: prev + 0.5 x (next - prev); no history uses next. */
export function bustleSmoothed(prev: number | null, next: number): number {
  if (prev === null || !Number.isFinite(prev)) {
    return clamp01(next);
  }
  return clamp01(prev + BUSTLE.smoothAlpha * (next - prev));
}

export interface BustleHistoryEntry {
  day: number;
  biome: BiomeId;
  views: number;
  bustleByte: number;
}

export interface BustleDayInput {
  day: number;
  /** Region base sums S_r = sum(1/rank) for classified top-10k domains. */
  sums: Partial<Record<BiomeId, number>>;
  /** Wikimedia top-article views summed per region today. */
  views: Partial<Record<BiomeId, number>>;
  /** Previous days' region rows (up to 28 needed). */
  history: readonly BustleHistoryEntry[];
  /** Optional Radar trend z and weight per region. */
  radar?: Partial<Record<BiomeId, BustleTrendSource>>;
}

/** Computes a day's six region rows: base, trend, smooth, byte and flags. */
export function computeBustleRegions(input: BustleDayInput): BustleComputedRegion[] {
  const bases = bustleBaseScores(input.sums);
  const trends = {} as Record<BiomeId, number>;
  const raw = {} as Record<BiomeId, number>;
  const smoothed = {} as Record<BiomeId, number>;
  const views = {} as Record<BiomeId, number>;
  for (const biome of WORLD_BIOMES) {
    const history = input.history
      .filter((entry) => entry.biome === biome && entry.day < input.day)
      .sort((a, b) => a.day - b.day)
      .slice(-BUSTLE.historyDays);
    const todayViews = Math.max(0, Math.floor(input.views[biome] ?? 0));
    views[biome] = todayViews;
    const wikiZ = bustleTrend(
      todayViews,
      history.map((entry) => entry.views),
    );
    // Each source already summarizes its own region traffic; average them
    // equally when both Wikimedia views and optional Radar trends exist.
    const radarSource = input.radar?.[biome];
    const trend = combineBustleTrends(
      todayViews > 0 ? { z: wikiZ, weight: 1 } : null,
      radarSource && Number.isFinite(radarSource.z) ? { z: radarSource.z, weight: 1 } : null,
    );
    trends[biome] = trend;
    raw[biome] = bustleRawValue(bases[biome], trend);
    const prevEntry = history.at(-1);
    const prev = prevEntry ? bustleByteValue(prevEntry.bustleByte) : null;
    smoothed[biome] = bustleSmoothed(prev, raw[biome]);
  }
  const festivalCandidates = WORLD_BIOMES.filter(
    (biome) => trends[biome] >= BUSTLE.festivalTrend,
  ).sort((a, b) => trends[b] - trends[a] || WORLD_BIOMES.indexOf(a) - WORLD_BIOMES.indexOf(b));
  const festival = new Set(festivalCandidates.slice(0, BUSTLE.maxFestivals));
  return WORLD_BIOMES.map((biome) => {
    const bustleByte = bustleValueByte(smoothed[biome]);
    return {
      biome,
      bustleByte,
      bustle: bustleByteValue(bustleByte),
      baseScore: bases[biome],
      trend: trends[biome],
      views: views[biome],
      festival: festival.has(biome),
      quiet: trends[biome] <= BUSTLE.quietTrend,
    };
  });
}

// ---------------------------------------------------------------------------
// Wikimedia top-article trend input

const ARTICLE_SKIP_PREFIXES = [
  "main page",
  "main_page",
  "special:",
  "wikipedia:",
  "portal:",
  "help:",
  "file:",
  "category:",
  "template:",
  "talk:",
  "user:",
  "draft:",
];

const ARTICLE_SENSITIVE = [
  "xxx",
  "xnxx",
  "xvideos",
  "porn",
  "sex",
  "nsfw",
  "escort",
  "casino",
  "betting",
  "gambling",
];

const ARTICLE_KEYWORDS: ReadonlyArray<readonly [BiomeId, readonly string[]]> = [
  [
    "highlands",
    [
      "science",
      "scientist",
      "research",
      "study",
      "university",
      "institute",
      "institution",
      "college",
      "school",
      "education",
      "academy",
      "library",
      "museum",
      "history",
      "historic",
      "space",
      "nasa",
      "astronomy",
      "astronaut",
      "physics",
      "chemistry",
      "biology",
      "mathematics",
      "philosophy",
      "literature",
      "poet",
      "novel",
      "author",
      "writer",
      "encyclopedia",
    ],
  ],
  [
    "caverns",
    [
      "software",
      "computer",
      "technology",
      "technical",
      "internet",
      "website",
      "website",
      "app",
      "apps",
      "artificial",
      "intelligence",
      "chatgpt",
      "openai",
      "microsoft",
      "google",
      "apple",
      "linux",
      "programming",
      "developer",
      "code",
      "data",
      "cyber",
      "security",
      "hacker",
      "cryptocurrency",
      "bitcoin",
      "robot",
      "robotics",
    ],
  ],
  [
    "swamp",
    [
      "news",
      "election",
      "elections",
      "president",
      "presidential",
      "minister",
      "prime",
      "politics",
      "political",
      "war",
      "attack",
      "battle",
      "conflict",
      "military",
      "army",
      "invasion",
      "crisis",
      "protest",
      "government",
      "senate",
      "congress",
      "parliament",
      "vote",
      "voting",
      "death",
      "deaths",
      "died",
      "killing",
      "murder",
      "trial",
      "court",
      "police",
      "disaster",
      "earthquake",
      "storm",
      "hurricane",
      "flood",
      "wildfire",
      "weather",
      "obituary",
      "coup",
      "revolution",
      "treaty",
      "peace",
    ],
  ],
  [
    "bazaar",
    [
      "company",
      "corporation",
      "business",
      "market",
      "stock",
      "stocks",
      "price",
      "prices",
      "economy",
      "economic",
      "trade",
      "shop",
      "store",
      "retail",
      "brand",
      "product",
      "products",
      "sale",
      "sales",
      "merger",
      "acquisition",
      "startup",
      "entrepreneur",
      "billionaire",
      "tariff",
      "inflation",
      "dollar",
      "euro",
      "currency",
    ],
  ],
  [
    "jungle",
    [
      "film",
      "films",
      "movie",
      "movies",
      "series",
      "television",
      "tv",
      "episode",
      "episodes",
      "season",
      "actor",
      "actress",
      "director",
      "album",
      "song",
      "single",
      "singer",
      "rapper",
      "band",
      "music",
      "concert",
      "musician",
      "game",
      "games",
      "gaming",
      "video",
      "videos",
      "stream",
      "streaming",
      "netflix",
      "disney",
      "marvel",
      "dc",
      "cinema",
      "hollywood",
      "bollywood",
      "award",
      "awards",
      "oscar",
      "grammy",
      "sport",
      "sports",
      "football",
      "footballer",
      "soccer",
      "cricket",
      "basketball",
      "baseball",
      "nba",
      "nfl",
      "premier",
      "championship",
      "tournament",
      "cup",
      "olympic",
      "olympics",
      "wrestler",
      "wwe",
      "darts",
      "boxer",
      "boxing",
      "ufc",
      "match",
      "team",
      "club",
      "stadium",
      "medal",
      "athlete",
      "player",
      "anime",
      "manga",
      "comic",
      "comics",
      "cartoon",
      "drama",
      "comedy",
      "thriller",
      "soundtrack",
    ],
  ],
  [
    "reef",
    [
      "social",
      "community",
      "forum",
      "reddit",
      "twitter",
      "facebook",
      "instagram",
      "tiktok",
      "youtube",
      "influencer",
      "celebrity",
      "celebrities",
      "blog",
      "blogger",
      "podcast",
      "chat",
      "messaging",
      "dating",
      "wedding",
      "relationship",
      "friendship",
      "fandom",
      "fan",
      "fans",
    ],
  ],
];

/**
 * Maps a Wikimedia top-article title to a region for day-over-day attention
 * trends, or null for skipped/sensitive/unmatched titles. Curated keywords only;
 * no page content or player data is involved.
 */
export function bustleArticleBiome(title: string): BiomeId | null {
  const cleaned = title.replace(/_/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  if (cleaned.length === 0) {
    return null;
  }
  if (ARTICLE_SKIP_PREFIXES.some((prefix) => cleaned.startsWith(prefix))) {
    return null;
  }
  const words = cleaned.split(/[^a-z0-9]+/).filter((word) => word.length > 0);
  if (words.some((word) => ARTICLE_SENSITIVE.includes(word))) {
    return null;
  }
  for (const [biome, keywords] of ARTICLE_KEYWORDS) {
    if (keywords.some((keyword) => words.includes(keyword))) {
      return biome;
    }
  }
  return null;
}

export interface WikimediaArticle {
  article: string;
  views: number;
}

/** Traffic-weighted Wikimedia top-article views summed per region. */
export function sumWikimediaViews(
  articles: readonly WikimediaArticle[],
): Partial<Record<BiomeId, number>> {
  const out: Partial<Record<BiomeId, number>> = {};
  for (const article of articles) {
    if (typeof article.article !== "string" || !Number.isFinite(article.views)) {
      continue;
    }
    const views = Math.max(0, Math.floor(article.views));
    if (views === 0) {
      continue;
    }
    const biome = bustleArticleBiome(article.article);
    if (biome === null) {
      continue;
    }
    out[biome] = (out[biome] ?? 0) + views;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fixed-URL sites table (domain -> tier 0-7, one per line)

export function formatBustleSites(rows: readonly { domain: string; tier: number }[]): string {
  if (rows.length === 0) {
    return "";
  }
  return `${[...rows]
    .sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0))
    .map((row) => `${row.domain} ${Math.round(clamp(row.tier, 0, BUSTLE.tiers - 1))}`)
    .join("\n")}\n`;
}

/** Parses the fixed-URL table locally; malformed lines are ignored. */
export function parseBustleSites(text: string): Map<string, number> {
  const out = new Map<string, number>();
  if (typeof text !== "string" || text.length === 0 || text.length > BUSTLE.maxSitesBytes) {
    return out;
  }
  let count = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    if (count >= BUSTLE.maxSitesLines) {
      break;
    }
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length !== 2) {
      continue;
    }
    const domain = parts[0] as string;
    const tierText = parts[1] as string;
    if (!/^[a-z0-9][a-z0-9.-]{0,252}$/.test(domain) || !/^[0-7]$/.test(tierText)) {
      continue;
    }
    out.set(domain, Number(tierText));
    count += 1;
  }
  return out;
}

/** Looks up a site's tier on the device, by its registrable domain. */
export function lookupBustleTier(
  sites: ReadonlyMap<string, number>,
  urlOrHostname: string,
): number | null {
  const hostname = normalizeHostname(urlOrHostname);
  if (hostname === null) {
    return null;
  }
  const domain = registrableDomainOf(hostname) ?? hostname;
  const tier = sites.get(domain) ?? sites.get(hostname);
  return typeof tier === "number" && Number.isInteger(tier) && tier >= 0 && tier <= 7 ? tier : null;
}
