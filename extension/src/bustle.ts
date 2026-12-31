import {
  type BiomeId,
  BUSTLE,
  bustleSiteValue,
  lookupBustleTier,
  parseBustleRegions,
  parseBustleSites,
  phaseAt,
  WORLD_BIOMES,
} from "@wildweb/shared";
import type { KeyValueStore } from "./session";

// Region bustle on the device (L1, ADR-0120, docs/design/bustle.md). Every
// client fetches ONE fixed URL (/sites: no domain, no hash, no query) and looks
// up its own current site locally, like classifySite. No browsing data leaves
// the device. The bundled copy is the offline fallback; the fixed table is
// cached for a day in chrome.storage.local.

export const BUSTLE_SITES_KEY = "wildweb.bustleSites";
export const BUSTLE_SITES_TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredBustleSites {
  text: string;
  fetchedAt: number;
  source: "fixed" | "bundled";
}

export async function readStoredBustleSites(
  store: KeyValueStore,
): Promise<StoredBustleSites | null> {
  const value = (await store.get(BUSTLE_SITES_KEY)) as
    | Partial<StoredBustleSites>
    | undefined
    | null;
  if (
    typeof value !== "object" ||
    value === null ||
    typeof value.text !== "string" ||
    typeof value.fetchedAt !== "number" ||
    (value.source !== "fixed" && value.source !== "bundled")
  ) {
    return null;
  }
  return { text: value.text, fetchedAt: value.fetchedAt, source: value.source };
}

export interface LoadedBustleSites {
  sites: Map<string, number>;
  text: string;
  source: "cache" | "fixed" | "bundled";
}

/**
 * Loads the fixed-URL sites table at most once a day, falling back to the copy
 * bundled with the extension. `fetchFixed` takes no arguments: nothing about
 * the current site can be put into the URL.
 */
export async function loadBustleSites(options: {
  store: KeyValueStore;
  fetchFixed: () => Promise<string>;
  fetchBundled: () => Promise<string>;
  now: () => number;
}): Promise<LoadedBustleSites> {
  const nowMs = options.now();
  const cached = await readStoredBustleSites(options.store);
  if (cached) {
    const age = nowMs - cached.fetchedAt;
    if (age >= 0 && age < BUSTLE_SITES_TTL_MS) {
      const sites = parseBustleSites(cached.text);
      if (sites.size > 0) {
        return { sites, text: cached.text, source: "cache" };
      }
    }
  }
  try {
    const text = await options.fetchFixed();
    const sites = parseBustleSites(text);
    if (sites.size > 0) {
      await options.store.set(BUSTLE_SITES_KEY, {
        text,
        fetchedAt: nowMs,
        source: "fixed",
      } satisfies StoredBustleSites);
      return { sites, text, source: "fixed" };
    }
  } catch {
    // Offline or server not ready: use the bundled snapshot.
  }
  try {
    const text = await options.fetchBundled();
    const sites = parseBustleSites(text);
    if (sites.size > 0) {
      await options.store.set(BUSTLE_SITES_KEY, {
        text,
        fetchedAt: nowMs,
        source: "bundled",
      } satisfies StoredBustleSites);
      return { sites, text, source: "bundled" };
    }
  } catch {
    // Fall through to any stale cached copy.
  }
  if (cached) {
    const sites = parseBustleSites(cached.text);
    if (sites.size > 0) {
      return { sites, text: cached.text, source: "cache" };
    }
  }
  return { sites: new Map(), text: "", source: "bundled" };
}

/** Region bustle values 0-1 per biome for the ADR-0073 living-world layer. */
export function bustleBiomeValues(regions: unknown): Record<BiomeId, number> {
  const parsed = parseBustleRegions(regions);
  if (parsed) {
    return parsed.bustle;
  }
  return Object.fromEntries(WORLD_BIOMES.map((biome) => [biome, 0.5])) as Record<BiomeId, number>;
}

export interface SiteBustle {
  /** 0-1 after region bustle, site tier (unranked x 0.6) and biome clock night x 0.7. */
  value: number;
  tier: number | null;
  festival: boolean;
  quiet: boolean;
}

/** Looks up the current site's tier on the device and returns its bustle. */
export function bustleForSite(input: {
  domain: string;
  biome: BiomeId;
  regions: unknown;
  sites: ReadonlyMap<string, number>;
  nowMs: number;
}): SiteBustle {
  const parsed = parseBustleRegions(input.regions);
  const regionBustle = parsed?.bustle[input.biome] ?? 0.5;
  const tier = lookupBustleTier(input.sites, input.domain);
  const phase = phaseAt(input.biome, input.nowMs).phase;
  return {
    value: bustleSiteValue(regionBustle, tier, phase),
    tier,
    festival: parsed?.festival.includes(input.biome) ?? false,
    quiet: parsed?.quiet.includes(input.biome) ?? false,
  };
}

/** Short text line for the site card (Hark owns the visual layer). */
export function bustleText(view: SiteBustle): string {
  const pct = Math.round(Math.max(0, Math.min(1, view.value)) * 100);
  const tags: string[] = [];
  if (view.festival) {
    tags.push("festival");
  } else if (view.quiet) {
    tags.push("quiet");
  }
  return tags.length > 0 ? `Bustle: ${pct}% · ${tags.join(" · ")}` : `Bustle: ${pct}%`;
}

/** The one fixed URL path used for the sites table (no query, no hash, no domain). */
export const BUSTLE_SITES_PATH = BUSTLE.sitesPath;
