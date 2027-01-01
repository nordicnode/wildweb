import { type BiomeId, isBiomeId, parseWildDenKey, type SiteInfo } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Wild den keys, cached on the device (ADR-0043, ADR-0135). A wild den's key is
// an HMAC with a secret only the Worker has, so the device learns it from the
// response to the player's first action on that site (scout, guard, catch,
// challenge, cleanse) and keeps "domain -> key + fixed biome" here, in
// chrome.storage.local, so the badge, the snapshot lookup and the map can find
// the den afterwards. Stable wild keys are `wilds:<hash>` and carry no biome, so
// the entry remembers the biome the server fixed; legacy `wilds:<biome>:<hash>`
// keys still read. This map never leaves the device. Curated sites need no
// cache: their key is their domain.

export const WILD_KEYS_KEY = "wildweb.wildKeys";
export const WILD_KEYS_VERSION = 1;
/** At most this many sites are remembered; the least recently used go first. */
export const WILD_KEYS_MAX = 500;

interface StoredWildKeys {
  v: number;
  /** domain -> [den key, last used (ms), fixed biome] */
  entries: Record<string, [string, number, BiomeId]>;
}

export interface CachedDenInfo {
  key: string;
  biome: BiomeId;
}

function emptyKeys(): StoredWildKeys {
  return { v: WILD_KEYS_VERSION, entries: {} };
}

function decode(value: unknown): StoredWildKeys {
  if (typeof value !== "object" || value === null) {
    return emptyKeys();
  }
  const stored = value as Partial<StoredWildKeys>;
  if (stored.v !== WILD_KEYS_VERSION || typeof stored.entries !== "object" || !stored.entries) {
    return emptyKeys();
  }
  const entries: StoredWildKeys["entries"] = {};
  for (const [domain, entry] of Object.entries(stored.entries)) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || typeof entry[1] !== "number") {
      continue;
    }
    const parsed = parseWildDenKey(entry[0]);
    if (!parsed) {
      continue;
    }
    if (entry[2] !== undefined && !isBiomeId(entry[2])) {
      continue;
    }
    const biome = isBiomeId(entry[2]) ? entry[2] : parsed.biome;
    // A stable key without a remembered biome cannot be placed on the map.
    if (!biome) {
      continue;
    }
    entries[domain] = [entry[0], entry[1], biome];
  }
  return { v: WILD_KEYS_VERSION, entries };
}

/** The cached den key and fixed biome for a domain, if this device knows them. */
export async function cachedDenInfo(
  store: KeyValueStore,
  domain: string,
): Promise<CachedDenInfo | null> {
  const keys = decode(await store.get(WILD_KEYS_KEY));
  const entry = keys.entries[domain];
  return entry ? { key: entry[0], biome: entry[2] } : null;
}

/** Every remembered wild site, read once for a batch of lookups (ADR-0077). */
export async function cachedDenInfos(store: KeyValueStore): Promise<Map<string, CachedDenInfo>> {
  const keys = decode(await store.get(WILD_KEYS_KEY));
  const out = new Map<string, CachedDenInfo>();
  for (const [domain, entry] of Object.entries(keys.entries)) {
    out.set(domain, { key: entry[0], biome: entry[2] });
  }
  return out;
}

/**
 * The den key for a site as far as this device knows: the domain for a curated
 * site, the cached key for a wild site, or null for a wild site never acted on.
 */
export async function cachedDenKey(
  store: KeyValueStore,
  site: SiteInfo | null,
): Promise<string | null> {
  if (!site) {
    return null;
  }
  if (site.tier === "curated") {
    return site.domain;
  }
  const cached = await cachedDenInfo(store, site.domain);
  if (!cached) {
    return null;
  }
  const parsed = parseWildDenKey(cached.key);
  // A legacy key from another biome (classifier retuned since) is stale: ignore it.
  // A stable key keeps the biome it was claimed with; the classifier adopts it.
  if (parsed && parsed.biome !== null && parsed.biome !== site.biome) {
    return null;
  }
  return cached.key;
}

/**
 * Remembers the den key the server returned for a wild site, with the fixed
 * biome. Ignores curated sites, malformed keys and legacy keys of another biome.
 * Returns true when the cache changed.
 */
export async function rememberDenKey(
  store: KeyValueStore,
  site: SiteInfo,
  denKey: unknown,
  nowMs: number,
  biome?: BiomeId | null,
): Promise<boolean> {
  if (site.tier !== "wilds") {
    return false;
  }
  const parsed = parseWildDenKey(denKey);
  if (!parsed) {
    return false;
  }
  let fixedBiome: BiomeId;
  if (parsed.biome !== null) {
    if (parsed.biome !== site.biome) {
      return false;
    }
    fixedBiome = parsed.biome;
  } else {
    const adopted = biome ?? site.biome;
    if (!isBiomeId(adopted)) {
      return false;
    }
    fixedBiome = adopted;
  }
  const keys = decode(await store.get(WILD_KEYS_KEY));
  const current = keys.entries[site.domain];
  if (
    current &&
    current[0] === denKey &&
    current[2] === fixedBiome &&
    nowMs - current[1] < 60 * 60 * 1000
  ) {
    return false;
  }
  keys.entries[site.domain] = [denKey as string, nowMs, fixedBiome];
  const domains = Object.keys(keys.entries);
  if (domains.length > WILD_KEYS_MAX) {
    domains
      .sort((a, b) => (keys.entries[a]?.[1] ?? 0) - (keys.entries[b]?.[1] ?? 0))
      .slice(0, domains.length - WILD_KEYS_MAX)
      .forEach((domain) => {
        delete keys.entries[domain];
      });
  }
  await store.set(WILD_KEYS_KEY, keys);
  return true;
}

/** Every cached wild den, most recently used first (local promotion, ADR-0132). */
export async function listCachedDenKeys(
  store: KeyValueStore,
): Promise<Array<CachedDenInfo & { domain: string; lastUsed: number }>> {
  const keys = decode(await store.get(WILD_KEYS_KEY));
  return Object.entries(keys.entries)
    .map(([domain, entry]) => ({ domain, key: entry[0], lastUsed: entry[1], biome: entry[2] }))
    .sort((a, b) => b.lastUsed - a.lastUsed || a.domain.localeCompare(b.domain));
}

/** Forgets every cached wild den key (sign-out). */
export function clearWildKeys(store: KeyValueStore): Promise<void> {
  return store.remove(WILD_KEYS_KEY);
}
