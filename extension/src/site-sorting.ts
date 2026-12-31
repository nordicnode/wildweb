import {
  type BiomeId,
  classifyPage,
  classifySite,
  DOMAIN_BIOMES,
  decodeSiteTable,
  isBiomeId,
  normalizeHostname,
  type PageClass,
  type PageNbModel,
  type PageSignals,
  parsePageNb,
  registrableDomain,
  type SiteInfo,
  type SiteTable,
} from "@wildweb/shared";
import { biomeVoteState, isHomepage, recordBiomeVote } from "./biome-votes";
import { readPageSignals, SHARPER_SORTING_PERMISSIONS, titleOnlySignals } from "./page-signals";
import type { KeyValueStore } from "./session";
import { loadSettings } from "./settings";
import { cachedDenInfo } from "./wild-keys";

// Site sorting v2 on the device (ADR-0130, ADR-0131, ADR-0135).
//
// The extension bundles the same category table and page model as the release
// and classifies every site locally: curated list, a biome already fixed for a
// den, the table, page signals (title alone with the tabs permission; full page
// metadata only after the player opts in to Sharper sorting) and finally the
// name rules and hash. Nothing read here is sent or stored; full page metadata
// is scored on the device and discarded. Votes are kept as salted hashes in
// chrome.storage.local (biome-votes.ts).

export const SITE_TABLE_ASSET = "site-table.bin";
export const PAGE_MODEL_ASSET = "page-nb.bin";

let tablePromise: Promise<SiteTable | null> | null = null;
let modelPromise: Promise<PageNbModel | null> | null = null;

async function fetchAsset(asset: string): Promise<Uint8Array | null> {
  try {
    const response = await fetch(chrome.runtime.getURL(asset));
    if (!response.ok) {
      return null;
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return null;
  }
}

/** Loads the bundled category table and page model once per extension context. */
export function loadSortingAssets(): Promise<{
  table: SiteTable | null;
  model: PageNbModel | null;
}> {
  tablePromise ??= fetchAsset(SITE_TABLE_ASSET).then((bytes) => {
    if (!bytes) {
      return null;
    }
    try {
      return decodeSiteTable(bytes);
    } catch {
      return null;
    }
  });
  modelPromise ??= fetchAsset(PAGE_MODEL_ASSET).then((bytes) => {
    if (!bytes) {
      return null;
    }
    try {
      return parsePageNb(bytes);
    } catch {
      return null;
    }
  });
  return Promise.all([tablePromise, modelPromise]).then(([table, model]) => ({ table, model }));
}

/** Test hook: forget the cached assets (never called by the extension itself). */
export function resetSortingAssetsForTests(): void {
  tablePromise = null;
  modelPromise = null;
}

/** The registrable domain of a URL or hostname, or null when it is not a web site. */
export function siteDomainOf(urlOrHostname: string): string | null {
  const hostname = normalizeHostname(urlOrHostname);
  return hostname ? registrableDomain(hostname) : null;
}

export interface DeviceClassifyOptions {
  store?: KeyValueStore | undefined;
  /** Title from the tabs permission (title-only page signals). */
  title?: string | undefined;
  /** Full or title-only signals; takes precedence over `title`. */
  signals?: PageSignals | null | undefined;
  /** Explicit table/model for tests; undefined loads the bundled assets. */
  table?: SiteTable | null | undefined;
  model?: PageNbModel | null | undefined;
  /** Read a locked on-device vote; defaults to true. */
  useVotes?: boolean | undefined;
}

/**
 * Classifies a URL or hostname on the device with the bundled table, page
 * signals, a locked vote and any cached stable den biome. Returns null for
 * sites outside the game (including sensitive ones).
 */
export async function classifySiteOnDevice(
  urlOrHostname: string,
  options: DeviceClassifyOptions = {},
): Promise<SiteInfo | null> {
  let table = options.table;
  let model = options.model;
  if (table === undefined || model === undefined) {
    const assets = await loadSortingAssets();
    if (table === undefined) {
      table = assets.table;
    }
    if (model === undefined) {
      model = assets.model;
    }
  }
  const domain = siteDomainOf(urlOrHostname);
  let stableBiome: BiomeId | null = null;
  if (options.store && domain) {
    const cached = await cachedDenInfo(options.store, domain);
    if (cached && isBiomeId(cached.biome)) {
      stableBiome = cached.biome;
    }
  }
  const signals =
    options.signals !== undefined
      ? options.signals
      : options.title !== undefined
        ? titleOnlySignals(options.title)
        : null;
  let pageBiome: PageClass | null | undefined;
  if (options.store && domain && options.useVotes !== false) {
    const votes = await biomeVoteState(options.store, domain);
    if (votes.locked) {
      pageBiome = votes.locked;
    }
  }
  return classifySite(urlOrHostname, DOMAIN_BIOMES, {
    table: table ?? null,
    stableBiome,
    pageSignals: signals,
    pageModel: model ?? null,
    ...(pageBiome !== undefined ? { pageBiome } : {}),
  });
}

/** The page-signal verdict alone (null when the scorer abstains). */
export function pageVerdictOf(
  signals: PageSignals | null | undefined,
  model: PageNbModel | null,
): PageClass | null {
  return signals ? classifyPage(signals, model).biome : null;
}

/** Records one counted visit's page verdict in the on-device vote book. */
export async function recordVisitVote(
  store: KeyValueStore,
  url: string,
  domain: string,
  signals: PageSignals,
  model: PageNbModel | null,
  nowMs: number,
): Promise<PageClass | null> {
  const verdict = pageVerdictOf(signals, model);
  await recordBiomeVote(store, domain, verdict, { homepage: isHomepage(url) }, nowMs);
  return verdict;
}

function sharperPermissions() {
  return {
    permissions: [...SHARPER_SORTING_PERMISSIONS.permissions],
    origins: [...SHARPER_SORTING_PERMISSIONS.origins],
  };
}

export async function hasSharperSortingPermission(): Promise<boolean> {
  try {
    return await (chrome.permissions.contains(sharperPermissions()) as Promise<boolean>);
  } catch {
    return false;
  }
}

/** Must be called from a user gesture (the Settings toggle change). */
export async function requestSharperSortingPermission(): Promise<boolean> {
  try {
    return await (chrome.permissions.request(sharperPermissions()) as Promise<boolean>);
  } catch {
    return false;
  }
}

export async function removeSharperSortingPermission(): Promise<void> {
  try {
    await (chrome.permissions.remove(sharperPermissions()) as Promise<boolean>);
  } catch {
    // Permission already gone or unavailable; the setting is still turned off.
  }
}

/** True when the player opted in and the browser still grants the permissions. */
export async function sharperSortingActive(store: KeyValueStore): Promise<boolean> {
  const settings = await loadSettings(store);
  return settings.sharperSorting && (await hasSharperSortingPermission());
}

/**
 * Reads full page signals in the given tab, only when Sharper sorting is on and
 * permitted. The signals are returned for on-device scoring and discarded; they
 * are never stored or sent.
 */
export async function readFullPageSignals(
  tabId: number,
  store: KeyValueStore,
): Promise<PageSignals | null> {
  if (!(await sharperSortingActive(store))) {
    return null;
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: readPageSignals,
    });
    const result = results[0]?.result;
    return result && typeof result === "object" ? (result as PageSignals) : null;
  } catch {
    return null;
  }
}
