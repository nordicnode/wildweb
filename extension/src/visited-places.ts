import { type BiomeId, isBiomeId, isWildDenKey, type SiteInfo } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// The player's visited places (ADR-0077), kept ONLY on this device so every site
// they have really visited stands as a place on THEIR map, even when nobody holds
// it. The service worker adds a site here where the fog already records a real
// visit (ADR-0043); the Hub reads it. Like the wild-key cache (ADR-0043) this is
// "domain -> map key" in chrome.storage.local: it is never sent, never synced
// (storage.local, not storage.sync), capped, cleared on sign-out and from Settings.

export const VISITED_PLACES_KEY = "wildweb.visitedPlaces";
export const VISITED_PLACES_VERSION = 1;
/** At most this many sites are remembered; the least recently visited go first. */
export const VISITED_PLACES_MAX = 300;
/** A revisit within this long does not rewrite the record (no write per page view). */
const TOUCH_MS = 60 * 60 * 1000;
const MAX_NAME = 253;

export interface VisitedEntry {
  /** The site's registrable domain, as the den card shows it. */
  name: string;
  /** Its map key when visited: the cached den key, else the on-device site key. */
  key: string;
  /** Last visit (ms). */
  at: number;
  /** The biome it was placed in (stable den keys do not name one, ADR-0135). */
  biome: BiomeId;
}

interface StoredVisited {
  v: number;
  /** Most recent first. */
  places: [string, string, number, BiomeId][];
}

function validKey(key: unknown): key is string {
  if (typeof key !== "string" || key.length > 200) return false;
  return key.startsWith("wilds:") ? isWildDenKey(key) : !key.includes(":");
}

/** Decodes the stored list; anything malformed is dropped, never thrown. */
export function decodeVisited(value: unknown): VisitedEntry[] {
  if (typeof value !== "object" || value === null) return [];
  const stored = value as Partial<StoredVisited>;
  if (stored.v !== VISITED_PLACES_VERSION || !Array.isArray(stored.places)) return [];
  const out: VisitedEntry[] = [];
  const seen = new Set<string>();
  for (const row of stored.places) {
    if (!Array.isArray(row)) continue;
    const [name, key, at, biome] = row;
    if (typeof name !== "string" || !name || name.length > MAX_NAME || seen.has(name)) continue;
    if (!validKey(key) || typeof at !== "number" || !isBiomeId(biome)) continue;
    seen.add(name);
    out.push({ name, key, at, biome });
    if (out.length >= VISITED_PLACES_MAX) break;
  }
  return out;
}

function encode(entries: readonly VisitedEntry[]): StoredVisited {
  return {
    v: VISITED_PLACES_VERSION,
    places: entries.slice(0, VISITED_PLACES_MAX).map((e) => [e.name, e.key, e.at, e.biome]),
  };
}

export async function readVisitedPlaces(store: KeyValueStore): Promise<VisitedEntry[]> {
  return decodeVisited(await store.get(VISITED_PLACES_KEY));
}

/**
 * Puts a really visited site at the front of the list (most recent first),
 * keeping at most VISITED_PLACES_MAX. Returns true when the record was written.
 */
export async function rememberVisitedPlace(
  store: KeyValueStore,
  site: SiteInfo,
  key: string,
  biome: BiomeId,
  nowMs: number,
): Promise<boolean> {
  if (!validKey(key) || !isBiomeId(biome) || !site.domain || site.domain.length > MAX_NAME)
    return false;
  const list = await readVisitedPlaces(store);
  const first = list[0];
  const at = Math.floor(nowMs / TOUCH_MS) * TOUCH_MS;
  if (
    first &&
    first.name === site.domain &&
    first.key === key &&
    first.biome === biome &&
    nowMs - first.at < TOUCH_MS
  )
    return false;
  const next = [
    { name: site.domain, key, at, biome },
    ...list.filter((e) => e.name !== site.domain),
  ].slice(0, VISITED_PLACES_MAX);
  await store.set(VISITED_PLACES_KEY, encode(next));
  return true;
}

/** Forgets every visited place (Settings "Forget my visited places", sign-out). */
export function clearVisitedPlaces(store: KeyValueStore): Promise<void> {
  return store.remove(VISITED_PLACES_KEY);
}
