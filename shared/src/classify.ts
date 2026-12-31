import { BIOMES, isBiomeId } from "./constants";
import { DOMAIN_BIOMES, type DomainBiomeMap, findListedDomain, normalizeHostname } from "./domains";
import {
  classifyPage,
  PAGE_CLASSIFY_ENABLED,
  type PageClass,
  type PageNbModel,
  type PageSignals,
} from "./page-classify";
import { publicSuffix, registrableDomainOf } from "./public-suffix";
import { createRng } from "./rng";
import { lookupSite, type SiteTable } from "./site-table";
import type { BiomeId } from "./types";

// On-device classifier for any website (ADR-0023, ADR-0024, ADR-0135). Runs locally
// with no network. Lookup order (docs/design/site-sorting.md):
//   1. curated hand list;
//   2. a biome already fixed for this den (stable dens);
//   3. the weekly category table (a biome or sensitive);
//   4. on-device page signals (title, meta, schema.org, markers + Naive Bayes);
//   5. today's name rules, then a stable hash.
// Sensitive sites are never playable.

export type SiteTier = "curated" | "wilds";

export type SiteInfo = {
  /** Registrable domain (by the bundled Public Suffix List, ADR-0043): the site's identity. */
  domain: string;
  biome: BiomeId;
  tier: SiteTier;
};

/**
 * Sites that are never part of the game, whatever they are called: money, health,
 * government, adult, gambling, dating. Matched against the hostname's words.
 */
const SENSITIVE_WORDS = [
  "bank",
  "banking",
  "credit",
  "loan",
  "loans",
  "mortgage",
  "invest",
  "broker",
  "crypto",
  "wallet",
  "insurance",
  "tax",
  "irs",
  "health",
  "clinic",
  "hospital",
  "medical",
  "pharmacy",
  "doctor",
  "patient",
  "therapy",
  "rehab",
  "porn",
  "xxx",
  "sex",
  "adult",
  "escort",
  "nsfw",
  "casino",
  "bet",
  "betting",
  "poker",
  "gamble",
  "lottery",
  "dating",
  "hookup",
  "gov",
  "court",
  "police",
  "vpn",
  "password",
  "login",
  "auth",
  "sso",
  "mail",
];

const SENSITIVE_TLD_LABELS = new Set([
  "gov",
  "mil",
  "bank",
  "health",
  "xxx",
  "porn",
  "sex",
  "adult",
  "casino",
  "bet",
  "poker",
]);

const BIOME_KEYWORDS: ReadonlyArray<readonly [BiomeId, readonly string[]]> = [
  [
    "highlands",
    [
      "wiki",
      "edu",
      "learn",
      "academy",
      "school",
      "college",
      "univ",
      "library",
      "dict",
      "course",
      "study",
      "science",
      "research",
      "museum",
      "history",
      "encyclopedia",
      "tutor",
      "math",
    ],
  ],
  [
    "caverns",
    [
      "dev",
      "code",
      "git",
      "api",
      "docs",
      "cloud",
      "tech",
      "linux",
      "hack",
      "data",
      "stack",
      "soft",
      "app",
      "apps",
      "host",
      "server",
      "js",
      "py",
      "rust",
      "ai",
    ],
  ],
  [
    "swamp",
    [
      "news",
      "times",
      "post",
      "daily",
      "herald",
      "journal",
      "press",
      "gazette",
      "tribune",
      "report",
      "weekly",
      "magazine",
      "mag",
      "blog",
      "observer",
      "chronicle",
    ],
  ],
  [
    "bazaar",
    [
      "shop",
      "store",
      "buy",
      "deal",
      "deals",
      "market",
      "cart",
      "mall",
      "outlet",
      "sale",
      "boutique",
      "goods",
      "supply",
      "wholesale",
    ],
  ],
  [
    "jungle",
    [
      "tv",
      "video",
      "stream",
      "music",
      "movie",
      "movies",
      "film",
      "game",
      "games",
      "gaming",
      "play",
      "anime",
      "radio",
      "fm",
      "comic",
      "fun",
      "arcade",
    ],
  ],
  [
    "reef",
    [
      "social",
      "chat",
      "forum",
      "community",
      "talk",
      "club",
      "board",
      "friends",
      "meet",
      "net",
      "hub",
      "connect",
      "space",
    ],
  ],
];

const TLD_BIOMES: Readonly<Record<string, BiomeId>> = {
  edu: "highlands",
  dev: "caverns",
  io: "caverns",
  tech: "caverns",
  news: "swamp",
  shop: "bazaar",
  store: "bazaar",
  tv: "jungle",
  game: "jungle",
  games: "jungle",
  social: "reef",
  chat: "reef",
};

const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];

/**
 * Registrable domain ("eTLD+1") from a normalized hostname, by the bundled Public
 * Suffix List (ADR-0043). A hostname that is itself a public suffix is returned as is.
 */
export function registrableDomain(hostname: string): string {
  return registrableDomainOf(hostname) ?? hostname;
}

function words(domain: string): string[] {
  // Labels without the public suffix, split on dashes and digits.
  const labels = domain.split(".");
  const suffixLength = publicSuffix(domain).split(".").length;
  return labels
    .slice(0, labels.length - suffixLength)
    .flatMap((label) => label.split(/[-0-9]+/))
    .filter((word) => word.length > 0);
}

function containsWord(domainWords: readonly string[], keyword: string): boolean {
  // Short keywords must be a whole word; longer ones may sit inside a word ("newsbeat").
  return domainWords.some((word) =>
    keyword.length <= 3 ? word === keyword : word.includes(keyword),
  );
}

export function isSensitiveDomain(domain: string): boolean {
  const labels = domain.split(".");
  if (labels.some((label) => SENSITIVE_TLD_LABELS.has(label))) {
    return true;
  }
  const domainWords = words(domain);
  return SENSITIVE_WORDS.some((keyword) => containsWord(domainWords, keyword));
}

function keywordBiome(domain: string): BiomeId | null {
  const domainWords = words(domain);
  for (const [biome, keywords] of BIOME_KEYWORDS) {
    if (keywords.some((keyword) => containsWord(domainWords, keyword))) {
      return biome;
    }
  }
  const tld = domain.split(".").at(-1) ?? "";
  return TLD_BIOMES[tld] ?? null;
}

function hashedBiome(domain: string): BiomeId {
  const rng = createRng(`biome:v2:${domain}`);
  return BIOME_IDS[rng.nextInt(0, BIOME_IDS.length)] as BiomeId;
}

export interface ClassifySiteOptions {
  /** Category table to consult (step 3); null/undefined skips it. */
  table?: SiteTable | null;
  /** Biome already fixed for this den (step 2); wins over table, page and name rules. */
  stableBiome?: BiomeId | null;
  /** On-device page signals (step 4), e.g. title-only or full read. */
  pageSignals?: PageSignals | null;
  /** Parsed page Naive Bayes model for the page signals; null runs rules only. */
  pageModel?: PageNbModel | null;
  /** Explicit page verdict (for example a locked vote); overrides pageSignals. */
  pageBiome?: PageClass | null;
}

/**
 * Classifies any URL or hostname, locally. Returns null for non-web URLs, IPs,
 * localhost and sensitive sites; otherwise the den domain, biome and tier.
 */
export function classifySite(
  urlOrHostname: string,
  curated: DomainBiomeMap = DOMAIN_BIOMES,
  options: ClassifySiteOptions = {},
): SiteInfo | null {
  // 1. Curated sites were hand-checked (M2-1), so they win over every other source.
  const listed = findListedDomain(urlOrHostname, curated);
  if (listed) {
    return { domain: listed.domain, biome: listed.biome, tier: "curated" };
  }
  const hostname = normalizeHostname(urlOrHostname);
  if (hostname === null) {
    return null;
  }
  const domain = registrableDomainOf(hostname);
  if (domain === null) {
    return null;
  }
  // 2. A den's biome is fixed when it is first claimed (ADR-0135).
  if (isBiomeId(options.stableBiome)) {
    return { domain, biome: options.stableBiome, tier: "wilds" };
  }
  // 3. Weekly category table.
  if (options.table) {
    const entry = lookupSite(domain, options.table);
    if (entry.biome === "sensitive") {
      return null;
    }
    if (entry.biome) {
      return { domain, biome: entry.biome, tier: "wilds" };
    }
  }
  // 4. Page signals, or an explicit verdict such as a locked on-device vote.
  const pageBiome: PageClass | null =
    options.pageBiome !== undefined
      ? options.pageBiome
      : PAGE_CLASSIFY_ENABLED && options.pageSignals
        ? classifyPage(options.pageSignals, options.pageModel ?? null).biome
        : null;
  if (pageBiome === "sensitive") {
    return null;
  }
  if (pageBiome) {
    return { domain, biome: pageBiome, tier: "wilds" };
  }
  // 5. Today's name rules, then a stable hash. Check the full hostname, so
  // login.example.com or bank.example.co.uk stay out too.
  if (isSensitiveDomain(hostname)) {
    return null;
  }
  return { domain, biome: keywordBiome(domain) ?? hashedBiome(domain), tier: "wilds" };
}
