import { BIOMES } from "./constants";
import { DOMAIN_BIOMES, type DomainBiomeMap, findListedDomain, normalizeHostname } from "./domains";
import { createRng } from "./rng";
import type { BiomeId } from "./types";

// On-device classifier for any website (ADR-0023, ADR-0024). Runs locally from the
// hostname only: no page content, no network. Curated sites keep their hand-tuned
// biome; every other site lands in the "wilds" tier with a biome from keyword
// rules, or a stable hash when nothing matches. Sensitive sites are never playable.

export type SiteTier = "curated" | "wilds";

export type SiteInfo = {
  /** Registrable domain (approximate for long-tail sites): the den's identity. */
  domain: string;
  biome: BiomeId;
  tier: SiteTier;
};

/** Common two-part public suffixes, so `shop.example.co.uk` resolves to `example.co.uk`. */
export const SECOND_LEVEL_SUFFIXES: ReadonlySet<string> = new Set([
  "ac.jp",
  "ac.kr",
  "ac.nz",
  "ac.uk",
  "ac.za",
  "co.id",
  "co.in",
  "co.jp",
  "co.ke",
  "co.kr",
  "co.nz",
  "co.th",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.cn",
  "com.co",
  "com.hk",
  "com.mx",
  "com.my",
  "com.ph",
  "com.sg",
  "com.tr",
  "com.tw",
  "com.ua",
  "com.vn",
  "edu.au",
  "edu.cn",
  "edu.hk",
  "edu.in",
  "edu.sg",
  "gov.uk",
  "ne.jp",
  "net.au",
  "or.jp",
  "or.kr",
  "org.au",
  "org.nz",
  "org.uk",
]);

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

/** Approximate registrable domain from a normalized hostname. */
export function registrableDomain(hostname: string): string {
  const labels = hostname.split(".");
  if (labels.length <= 2) {
    return hostname;
  }
  const lastTwo = labels.slice(-2).join(".");
  if (SECOND_LEVEL_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

function words(domain: string): string[] {
  // Labels without the public suffix, split on dashes and digits.
  const labels = domain.split(".");
  const suffixLength = SECOND_LEVEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 2 : 1;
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

/**
 * Classifies any URL or hostname, locally. Returns null for non-web URLs, IPs,
 * localhost and sensitive sites; otherwise the den domain, biome and tier.
 */
export function classifySite(
  urlOrHostname: string,
  curated: DomainBiomeMap = DOMAIN_BIOMES,
): SiteInfo | null {
  // Curated sites were hand-checked (M2-1), so they win over the keyword filters below.
  const listed = findListedDomain(urlOrHostname, curated);
  if (listed) {
    return { domain: listed.domain, biome: listed.biome, tier: "curated" };
  }
  const hostname = normalizeHostname(urlOrHostname);
  if (hostname === null) {
    return null;
  }
  const domain = registrableDomain(hostname);
  // Check the full hostname, so login.example.com or bank.example.co.uk stay out too.
  if (isSensitiveDomain(hostname)) {
    return null;
  }
  return { domain, biome: keywordBiome(domain) ?? hashedBiome(domain), tier: "wilds" };
}
