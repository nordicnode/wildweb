import {
  type BiomeId,
  classifySite,
  DOMAIN_BIOMES,
  findListedDomain,
  isBiomeId,
  isRegistrableDomain,
  isWildDenKey,
  lookupSite,
  type SiteTable,
  utcDay,
  WILD_DAILY,
  WILDS_KEY_PREFIX,
  wildOddsFactor,
  wildSiteKey,
} from "@wildweb/shared";
import type { Context } from "hono";
import type { ServerEnv } from "./config";
import { normalizeDomain, type ResolvedDen, resolveDenKey } from "./domains";
import { type ErrorCode, errorResponse } from "./errors";
import type { Logger } from "./logging";
import type { GameRepository } from "./repository";
import { serverSiteTable } from "./site-table";

// Verified wild dens (ADR-0043). A player action on a long-tail site sends that
// site's registrable domain. The Worker:
//   1. checks it is exactly a syntactically valid registrable domain (bundled PSL);
//   2. resolves the biome with the lookup order of ADR-0135: curated list, then a
//      biome already stored for this den (stable dens), then the embedded category
//      table, then the first acting device's valid biome hint, then the name rules.
//      Sensitive table/page classifications and sensitive names (when no hint or
//      table entry decides) are refused;
//   3. checks it exists by resolving it over DNS-over-HTTPS (A, then AAAA), failing
//      closed when the resolver cannot answer;
//   4. computes the stable den key with a SECRET pepper (HMAC-SHA256, no biome in
//      the key), and the public site key that seeds spawns;
//   5. returns the keys and drops the domain.
// The domain is never logged, stored, put in an error message or echoed back:
// it lives only in this request's memory. Only the den key leaves this module.

/** What a DNS lookup found. "unavailable" means we could not tell (fail closed). */
export type DomainLookup = "resolves" | "no_records" | "unavailable";
export type DomainResolver = (domain: string) => Promise<DomainLookup>;

export const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
export const DOH_TIMEOUT_MS = 2_500;

const DNS_TYPE_A = 1;
const DNS_TYPE_AAAA = 28;
const DNS_NOERROR = 0;
const DNS_NXDOMAIN = 3;

interface DohAnswer {
  type?: unknown;
}
interface DohResponse {
  Status?: unknown;
  Answer?: unknown;
}

type RecordLookup = "found" | "none" | "error";

/**
 * DNS-over-HTTPS resolver (RFC 8484 JSON form, as served by Cloudflare). The
 * query leaves from the Worker, so the resolver never sees the player's address.
 * Nothing about the query is logged here.
 */
export function createDohResolver(
  options: { fetch?: typeof fetch; endpoint?: string; timeoutMs?: number } = {},
): DomainResolver {
  const fetchImpl = options.fetch ?? fetch;
  const endpoint = options.endpoint ?? DOH_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? DOH_TIMEOUT_MS;

  const lookup = (domain: string, type: "A" | "AAAA"): Promise<RecordLookup> => {
    // A hard deadline on top of the fetch signal, so a stuck body read still fails closed.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<RecordLookup>((resolve) => {
      timer = setTimeout(() => resolve("error"), timeoutMs);
    });
    return Promise.race([query(domain, type), deadline]).finally(() => clearTimeout(timer));
  };

  const query = async (domain: string, type: "A" | "AAAA"): Promise<RecordLookup> => {
    try {
      const url = `${endpoint}?name=${encodeURIComponent(domain)}&type=${type}`;
      const response = await fetchImpl(url, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return "error";
      }
      const body = (await response.json()) as DohResponse;
      if (body.Status === DNS_NXDOMAIN) {
        return "none";
      }
      if (body.Status !== DNS_NOERROR) {
        return "error";
      }
      const answers = Array.isArray(body.Answer) ? (body.Answer as DohAnswer[]) : [];
      const wanted = type === "A" ? DNS_TYPE_A : DNS_TYPE_AAAA;
      return answers.some((answer) => answer?.type === wanted) ? "found" : "none";
    } catch {
      return "error";
    }
  };

  return async (domain) => {
    const [a, aaaa] = await Promise.all([lookup(domain, "A"), lookup(domain, "AAAA")]);
    if (a === "found" || aaaa === "found") {
      return "resolves";
    }
    if (a === "error" || aaaa === "error") {
      return "unavailable";
    }
    return "no_records";
  };
}

/** Den-key format version, mixed into the HMAC input; bump with a re-key plan. */
export const WILD_DEN_KEY_VERSION = 2;

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

/** Stable den key `wilds:<HMAC-SHA256(secret, "wildweb:den:v2:" + domain)>` (ADR-0135). Worker only. */
export async function secretWildDenKey(secret: string, registrableDomain: string): Promise<string> {
  const mac = await hmacHex(secret, `wildweb:den:v${WILD_DEN_KEY_VERSION}:${registrableDomain}`);
  return `${WILDS_KEY_PREFIX}${mac}`;
}

/** Shortest secret pepper the Worker accepts (bytes of text). */
export const MIN_PEPPER_LENGTH = 32;

export function usablePepper(secret: string | undefined): string | null {
  const trimmed = secret?.trim() ?? "";
  return trimmed.length >= MIN_PEPPER_LENGTH ? trimmed : null;
}

/**
 * The key an encounter attempt row is stored under (ADR-0043): the den's biome and
 * a 16-bit bucket of a secret hash of its key. It keeps "one try per spawn" working
 * (two sites only collide 1 time in 65,536, and only within the same hour) while the
 * row cannot say which site a player was on.
 */
export async function attemptBucketKey(
  gameSeed: string,
  denKey: string,
  biome: BiomeId,
): Promise<string> {
  const mac = await hmacHex(gameSeed, `wildweb:attempt:v1:${denKey}`);
  return `${WILDS_KEY_PREFIX}${biome}:${mac.slice(0, 4)}`;
}

export interface VerifiedDen extends Omit<ResolvedDen, "biome"> {
  /** The chosen biome (stored for a known den, else table/hint/name rules). */
  biome: BiomeId;
  /** Seeds spawns (shared `siteKeyFor`); held in memory for this request only. */
  siteKey: string;
}

export type DenTargetResult =
  | { ok: true; den: VerifiedDen }
  | { ok: false; status: 400 | 422 | 503; code: ErrorCode; message: string };

export interface DenTargetContext {
  /** WILDS_SECRET_PEPPER; null when unset or too short (wild actions then fail closed). */
  pepper: string | null;
  resolver: DomainResolver;
  /** Positive-answer cache (ADR-0111); absent means every call asks DNS. */
  dnsCache?: DnsCache;
  /** Stored biome of an existing den (ADR-0135); absent means every den is new. */
  lookupDenBiome?: (denKey: string) => Promise<BiomeId | null>;
  /** Category table override for tests; undefined uses the embedded table, null disables it. */
  table?: SiteTable | null;
}

/** How long a "resolves" answer is trusted (ADR-0111): at most 10 minutes. */
export const DNS_CACHE_TTL_MS = 10 * 60 * 1000;
/** Most entries the cache holds; the oldest goes first. */
export const DNS_CACHE_MAX = 2000;

/**
 * Per-isolate memory of domains that resolved, so a busy site is not looked up on
 * every action. Only positive answers are kept (a failure is retried at once). Held in
 * Worker memory only, never stored or logged (ADR-0043).
 */
export interface DnsCache {
  has(domain: string): boolean;
  add(domain: string): void;
}

export function createDnsCache(
  now: () => number = Date.now,
  ttlMs: number = DNS_CACHE_TTL_MS,
  max: number = DNS_CACHE_MAX,
): DnsCache {
  const expiry = new Map<string, number>();
  return {
    has(domain) {
      const until = expiry.get(domain);
      if (until === undefined) {
        return false;
      }
      if (until <= now()) {
        expiry.delete(domain);
        return false;
      }
      return true;
    },
    add(domain) {
      expiry.delete(domain);
      expiry.set(domain, now() + Math.min(ttlMs, DNS_CACHE_TTL_MS));
      while (expiry.size > max) {
        const oldest = expiry.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        expiry.delete(oldest);
      }
    },
  };
}

/**
 * Resolves the den a player action targets. The body names it with `site` (the
 * registrable domain, curated or wild; ADR-0043) or `denKey` (a curated domain;
 * `domain` is an old alias). A bare wild key is refused: the server only accepts a
 * wild den it has verified itself, so a client can no longer address an invented
 * ("ghost") den or a site that does not exist.
 */
export async function resolveDenTarget(
  body: Record<string, unknown> | null,
  ctx: DenTargetContext,
): Promise<DenTargetResult> {
  const site = body?.site;
  if (site !== undefined && site !== null) {
    return verifySite(site, body, ctx);
  }
  const raw = body?.denKey ?? body?.domain;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, status: 400, code: "invalid_domain", message: "site is required" };
  }
  if (raw.startsWith(WILDS_KEY_PREFIX) || isWildDenKey(raw)) {
    return {
      ok: false,
      status: 400,
      code: "wild_site_required",
      message: "Wild sites are named by their site; update Wildweb",
    };
  }
  const den = resolveDenKey(raw);
  if (!den || den.biome === null) {
    return { ok: false, status: 400, code: "invalid_domain", message: "Unknown den key" };
  }
  return { ok: true, den: { ...den, biome: den.biome, siteKey: den.key } };
}

async function verifySite(
  site: unknown,
  body: Record<string, unknown> | null,
  ctx: DenTargetContext,
): Promise<DenTargetResult> {
  // Exact form only: no trimming or case folding, so one site never has two spellings.
  if (!isRegistrableDomain(site)) {
    return { ok: false, status: 400, code: "invalid_domain", message: "Not a site name" };
  }
  const domain = normalizeDomain(site);
  // 1. Curated sites keep their hand-tuned biome and skip DNS and the table.
  const listed = findListedDomain(domain, DOMAIN_BIOMES);
  if (listed && listed.domain === domain) {
    return {
      ok: true,
      den: { key: listed.domain, biome: listed.biome, tier: "curated", siteKey: listed.domain },
    };
  }
  if (!ctx.pepper) {
    return {
      ok: false,
      status: 503,
      code: "wilds_unavailable",
      message: "The deep wilds are closed right now",
    };
  }
  const key = await secretWildDenKey(ctx.pepper, domain);
  // 2. A den's biome is fixed when first claimed: an existing den adopts its stored biome.
  const stored = await ctx.lookupDenBiome?.(key);
  let biome: BiomeId | null = isBiomeId(stored) ? stored : null;
  if (biome === null) {
    // 3. The embedded category table is authoritative when it has an entry.
    const table = ctx.table === undefined ? serverSiteTable() : ctx.table;
    const entry = table ? lookupSite(domain, table) : { biome: null };
    if (entry.biome === "sensitive") {
      return {
        ok: false,
        status: 400,
        code: "site_not_playable",
        message: "That site is not part of the game",
      };
    }
    if (entry.biome) {
      biome = entry.biome;
    } else {
      // 4. The first acting device's classification hint, validated as a biome id.
      const hint = body?.biome;
      if (isBiomeId(hint)) {
        biome = hint;
      } else {
        // 5. Name rules, then hash.
        const fallback = classifySite(domain, DOMAIN_BIOMES, { table: null });
        if (!fallback) {
          return {
            ok: false,
            status: 400,
            code: "site_not_playable",
            message: "That site is not part of the game",
          };
        }
        biome = fallback.biome;
      }
    }
  }
  const cached = ctx.dnsCache?.has(domain) ?? false;
  const lookup = cached ? "resolves" : await ctx.resolver(domain);
  if (lookup === "resolves" && !cached) {
    ctx.dnsCache?.add(domain);
  }
  if (lookup === "unavailable") {
    return {
      ok: false,
      status: 503,
      code: "site_check_unavailable",
      message: "Could not check that site right now",
    };
  }
  if (lookup !== "resolves") {
    return {
      ok: false,
      status: 422,
      code: "site_unverified",
      message: "That site could not be found on the web",
    };
  }
  const siteKey = await wildSiteKey(domain, biome);
  return { ok: true, den: { key, biome, tier: "wilds", siteKey } };
}

/** Den targeting and the soft daily cap, shared by every route that takes a den. */
export interface DenTargets {
  resolve(
    env: ServerEnv,
    repository: Pick<GameRepository, "denBiome">,
    body: Record<string, unknown> | null,
  ): Promise<DenTargetResult>;
  /**
   * Counts one verified wild-site action for the player today (a number only, no
   * site) and returns the reward factor for it: 1 up to WILD_DAILY.fullOddsActions,
   * then tapering, never zero. Curated dens are not counted (factor 1). Best
   * effort: if the counter fails the action keeps full rewards.
   */
  rewardFactor(
    repository: Pick<GameRepository, "countWildAction">,
    userId: string,
    den: VerifiedDen,
    nowMs: number,
  ): Promise<number>;
}

export function createDenTargets(options: {
  resolver: DomainResolver;
  logger: Logger;
}): DenTargets {
  const dnsCache = createDnsCache();
  return {
    resolve: (env, repository, body) =>
      resolveDenTarget(body, {
        pepper: usablePepper(env.WILDS_SECRET_PEPPER),
        resolver: options.resolver,
        dnsCache,
        lookupDenBiome: (denKey) => repository.denBiome(denKey),
      }),
    async rewardFactor(repository, userId, den, nowMs) {
      if (den.tier !== "wilds") {
        return 1;
      }
      try {
        const count = await repository.countWildAction(userId, utcDay(nowMs));
        return wildOddsFactor(count, WILD_DAILY.fullOddsActions);
      } catch (error) {
        options.logger.warn("wild_action_count_failed", {
          name: error instanceof Error ? error.name : "UnknownError",
        });
        return 1;
      }
    },
  };
}

/** The error response for a refused den target. */
export function denTargetError(
  c: Context,
  result: Extract<DenTargetResult, { ok: false }>,
): Response {
  return errorResponse(c, result.status, result.code, result.message);
}
