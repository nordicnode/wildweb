import { parseWildDenKey, type SiteInfo } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Wild den keys, cached on the device (ADR-0043). A wild den's key is an HMAC with
// a secret only the Worker has, so the device learns it from the response to the
// player's first action on that site (scout, guard, catch, challenge, cleanse) and
// keeps "domain -> key" here, in chrome.storage.local, so the badge, the snapshot
// lookup and the map can find the den afterwards. This map never leaves the
// device. Curated sites need no cache: their key is their domain.

export const WILD_KEYS_KEY = "wildweb.wildKeys";
export const WILD_KEYS_VERSION = 1;
/** At most this many sites are remembered; the least recently used go first. */
export const WILD_KEYS_MAX = 500;

interface StoredWildKeys {
  v: number;
  /** domain -> [den key, last used (ms)] */
  entries: Record<string, [string, number]>;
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
    if (
      Array.isArray(entry) &&
      typeof entry[0] === "string" &&
      parseWildDenKey(entry[0]) !== null &&
      typeof entry[1] === "number"
    ) {
      entries[domain] = [entry[0], entry[1]];
    }
  }
  return { v: WILD_KEYS_VERSION, entries };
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
  const keys = decode(await store.get(WILD_KEYS_KEY));
  const key = keys.entries[site.domain]?.[0] ?? null;
  // A key from another biome (classifier retuned since) is stale: ignore it.
  return key !== null && parseWildDenKey(key)?.biome === site.biome ? key : null;
}

/**
 * Remembers the den key the server returned for a wild site. Ignores curated
 * sites and anything that is not a wild key of the site's biome. Returns true
 * when the cache changed.
 */
export async function rememberDenKey(
  store: KeyValueStore,
  site: SiteInfo,
  denKey: unknown,
  nowMs: number,
): Promise<boolean> {
  if (site.tier !== "wilds" || parseWildDenKey(denKey)?.biome !== site.biome) {
    return false;
  }
  const keys = decode(await store.get(WILD_KEYS_KEY));
  const current = keys.entries[site.domain];
  if (current && current[0] === denKey && nowMs - current[1] < 60 * 60 * 1000) {
    return false;
  }
  keys.entries[site.domain] = [denKey as string, nowMs];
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

/** Forgets every cached wild den key (sign-out). */
export function clearWildKeys(store: KeyValueStore): Promise<void> {
  return store.remove(WILD_KEYS_KEY);
}
