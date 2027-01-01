import { type CharterIndex, charterIndex, parseCharter } from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// On-device Charter loader (living villages C1, ADR-0521, villages.md §1).
// The Charter says which sites may be a village or bigger. It is one fixed
// URL (/charter: no query, no domain, no hash) fetched at most weekly, cached
// in chrome.storage.local, with the copy bundled in the release as the offline
// fallback. Tier lookups never leave the device, so the Worker cannot learn
// which site a player is on.

export const CHARTER_KEY = "wildweb.charter";
/** The Charter changes at a season boundary; a week of local caching is safe. */
export const CHARTER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredCharter {
  text: string;
  fetchedAt: number;
}

export async function readStoredCharter(store: KeyValueStore): Promise<StoredCharter | null> {
  const value = (await store.get(CHARTER_KEY)) as Partial<StoredCharter> | undefined | null;
  if (
    typeof value !== "object" ||
    value === null ||
    typeof value.text !== "string" ||
    typeof value.fetchedAt !== "number"
  ) {
    return null;
  }
  return { text: value.text, fetchedAt: value.fetchedAt };
}

/** True while a stored copy is inside the weekly window. */
export function charterIsFresh(stored: StoredCharter | null, now: number): boolean {
  if (!stored) {
    return false;
  }
  const age = now - stored.fetchedAt;
  return age >= 0 && age < CHARTER_TTL_MS;
}

export interface LoadedCharter {
  index: CharterIndex;
  source: "cache" | "fixed" | "bundled";
}

/**
 * Loads the Charter: the cached copy when it is younger than a week, else the
 * fixed URL, else the copy this release bundles. `fetchFixed` takes no
 * arguments, so nothing about the current site can end up in the request.
 */
export async function loadCharter(options: {
  store: KeyValueStore;
  fetchFixed: () => Promise<string>;
  fetchBundled: () => Promise<string>;
  now: () => number;
}): Promise<LoadedCharter> {
  const nowMs = options.now();
  const cached = await readStoredCharter(options.store);
  if (cached && charterIsFresh(cached, nowMs)) {
    try {
      return { index: charterIndex(parseCharter(cached.text)), source: "cache" };
    } catch {
      // A corrupt cache falls through to the network copy.
    }
  }
  try {
    const text = await options.fetchFixed();
    const index = charterIndex(parseCharter(text));
    await options.store.set(CHARTER_KEY, { text, fetchedAt: nowMs });
    return { index, source: "fixed" };
  } catch {
    const text = await options.fetchBundled();
    return { index: charterIndex(parseCharter(text)), source: "bundled" };
  }
}
