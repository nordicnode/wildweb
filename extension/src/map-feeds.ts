import {
  type BiomeId,
  biomeForDenKey,
  type DenTier,
  denCell,
  isBiomeId,
  isDenTier,
  MAP_CLOSE_COLS,
  mapKeyPrefix,
  parseMapCloseTile,
  parseMapCuratedOwners,
  parseMapVillagePage,
  parseMapWorldFile,
  TRIBE_IDS,
  type TribeId,
} from "@wildweb/shared";
import { DEN_SNAPSHOT_KEY, type StoredDenSnapshot } from "./dens";
import { IndexedDbTileCache, type TileCache } from "./map-tile-cache";
import type { KeyValueStore } from "./session";
import { listCachedDenKeys } from "./wild-keys";

// Badge and side-panel feeds (ADR-0132 §2.6). The badge reads local caches only
// and never fetches on a tab change. The existing alarm refreshes the curated
// owners file (fixed URL); once an hour it also refreshes the Close tiles or
// Village pages covering the 50 most recently used cached wild keys, all at
// once and whatever tab is open. Requests carry credentials: "omit", no auth
// header, no query, no domain or den key.

export const MAP_OWNERS_KEY = "wildweb.mapOwners";
export const WILD_BADGES_KEY = "wildweb.wildBadges";
export const CURATED_OWNERS_MAX_AGE_MS = 10 * 60 * 1000;
export const WILD_BADGES_MAX_AGE_MS = 60 * 60 * 1000;
export const WILD_BADGE_KEY_LIMIT = 50;
export const WILD_BADGE_VILLAGE_LIMIT = 8;

export interface MapOwnersCache {
  fetchedAt: number;
  owners: Record<string, TribeId>;
  tiers: Record<string, DenTier>;
}

export interface WildBadgesCache {
  fetchedAt: number;
  owners: Record<string, TribeId>;
  tiers: Record<string, DenTier>;
  biomes: Record<string, BiomeId>;
}

const TRIBE_SET = new Set<string>(TRIBE_IDS);

function validTribe(value: unknown): value is TribeId {
  return typeof value === "string" && TRIBE_SET.has(value);
}

function decodeOwners(value: unknown): MapOwnersCache | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Partial<MapOwnersCache>;
  if (typeof raw.fetchedAt !== "number" || typeof raw.owners !== "object" || !raw.owners) {
    return null;
  }
  const owners: Record<string, TribeId> = {};
  const tiers: Record<string, DenTier> = {};
  for (const [key, tribe] of Object.entries(raw.owners)) {
    if (validTribe(tribe)) {
      owners[key] = tribe;
      const tier = (raw.tiers as Record<string, unknown> | undefined)?.[key];
      if (isDenTier(tier)) tiers[key] = tier;
    }
  }
  return { fetchedAt: raw.fetchedAt, owners, tiers };
}

function decodeWildBadges(value: unknown): WildBadgesCache | null {
  const base = decodeOwners(value);
  if (!base) return null;
  const raw = value as Partial<WildBadgesCache>;
  const biomes: Record<string, BiomeId> = {};
  if (raw.biomes && typeof raw.biomes === "object") {
    for (const [key, biome] of Object.entries(raw.biomes)) {
      if (isBiomeId(biome)) biomes[key] = biome;
    }
  }
  return { ...base, biomes };
}

function isFresh(cache: { fetchedAt: number } | null, now: number, maxAge: number): boolean {
  return cache !== null && now - cache.fetchedAt >= 0 && now - cache.fetchedAt < maxAge;
}

async function fetchText(
  fetchImpl: typeof fetch,
  url: string,
): Promise<{ text: string; json: unknown }> {
  const response = await fetchImpl(url, {
    method: "GET",
    credentials: "omit",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`map_fetch_failed_${response.status}`);
  }
  const text = await response.text();
  return { text, json: JSON.parse(text) as unknown };
}

export async function refreshCuratedOwners(options: {
  store: KeyValueStore;
  apiUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  force?: boolean;
}): Promise<MapOwnersCache | null> {
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const cached = decodeOwners(await options.store.get(MAP_OWNERS_KEY));
  if (!options.force && isFresh(cached, now(), CURATED_OWNERS_MAX_AGE_MS)) {
    return cached;
  }
  try {
    const { json } = await fetchText(fetchImpl, `${options.apiUrl}/map/v1/owners`);
    const file = parseMapCuratedOwners(json);
    if (!file) throw new Error("map_owners_invalid");
    const owners: Record<string, TribeId> = {};
    const tiers: Record<string, DenTier> = {};
    for (const [domain, tribeIndex, tier] of file.d) {
      const tribe = tribeIndex === null ? null : (TRIBE_IDS[tribeIndex] as TribeId | undefined);
      if (tribe) {
        owners[domain] = tribe;
        if (isDenTier(tier)) tiers[domain] = tier;
      }
    }
    const fresh: MapOwnersCache = { fetchedAt: now(), owners, tiers };
    await options.store.set(MAP_OWNERS_KEY, fresh);
    return fresh;
  } catch {
    return cached;
  }
}

export async function takeRecentWildKeys(
  store: KeyValueStore,
  limit = WILD_BADGE_KEY_LIMIT,
): Promise<Array<{ key: string; biome: BiomeId; lastUsed: number }>> {
  const entries = await listCachedDenKeys(store);
  return entries.slice(0, limit).map(({ key, biome, lastUsed }) => ({ key, biome, lastUsed }));
}

export async function refreshWildBadges(options: {
  store: KeyValueStore;
  apiUrl: string;
  fetchImpl?: typeof fetch;
  cache?: TileCache;
  now?: () => number;
  force?: boolean;
}): Promise<WildBadgesCache | null> {
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const cache = options.cache ?? new IndexedDbTileCache();
  const cached = decodeWildBadges(await options.store.get(WILD_BADGES_KEY));
  if (!options.force && isFresh(cached, now(), WILD_BADGES_MAX_AGE_MS)) {
    return cached;
  }
  const recent = await takeRecentWildKeys(options.store);
  if (recent.length === 0) {
    const empty: WildBadgesCache = { fetchedAt: now(), owners: {}, tiers: {}, biomes: {} };
    await options.store.set(WILD_BADGES_KEY, empty);
    return empty;
  }
  const owners: Record<string, TribeId> = {};
  const tiers: Record<string, DenTier> = {};
  const biomes: Record<string, BiomeId> = {};
  try {
    const worldFetch = await fetchText(fetchImpl, `${options.apiUrl}/map/v1/world`);
    const world = parseMapWorldFile(worldFetch.json);
    if (!world) throw new Error("map_world_invalid");
    const byTile = new Map<number, Array<{ key: string; biome: BiomeId; cell: number }>>();
    for (const entry of recent) {
      const cell = denCell(entry.key, entry.biome);
      if (cell === null) continue;
      const tx = Math.floor((cell % 64) / 4);
      const ty = Math.floor(Math.floor(cell / 64) / 4);
      const index = ty * MAP_CLOSE_COLS + tx;
      const list = byTile.get(index) ?? [];
      list.push({ ...entry, cell });
      byTile.set(index, list);
    }
    const pendingVillage = new Map<
      number,
      { ver: number; keys: Array<{ key: string; biome: BiomeId }> }
    >();
    const tiles = [...byTile.entries()].slice(0, 12);
    for (let i = 0; i < tiles.length; i += 4) {
      await Promise.all(
        tiles.slice(i, i + 4).map(async ([index, entries]) => {
          const ver = world.tv[index] ?? 0;
          if (ver === 0) return;
          const tx = index % MAP_CLOSE_COLS;
          const ty = Math.floor(index / MAP_CLOSE_COLS);
          const url = `${options.apiUrl}/map/v1/close/${tx}/${ty}/${ver}`;
          let text = await cache.get(url);
          if (text === null) {
            const fetched = await fetchText(fetchImpl, url);
            text = fetched.text;
            await cache.put(url, text);
          }
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            return;
          }
          const tile = parseMapCloseTile(raw);
          if (!tile) return;
          const cellRows = new Map(tile.c.map((row) => [row[0], row]));
          for (const entry of entries) {
            const row = cellRows.get(entry.cell);
            if (!row) continue;
            const roster = row[11];
            if (roster) {
              const prefix = mapKeyPrefix(entry.key);
              const match = roster.find((r) => r[0] === prefix);
              const tribe = match ? TRIBE_IDS[match[1] as 0 | 1 | 2] : undefined;
              if (match && tribe) {
                owners[entry.key] = tribe;
                if (isDenTier(match[2])) tiers[entry.key] = match[2];
                biomes[entry.key] = entry.biome;
              }
            } else {
              const pending = pendingVillage.get(entry.cell) ?? { ver: row[9], keys: [] };
              pending.keys.push({ key: entry.key, biome: entry.biome });
              pendingVillage.set(entry.cell, pending);
            }
          }
        }),
      );
    }
    const villages = [...pendingVillage.entries()].slice(0, WILD_BADGE_VILLAGE_LIMIT);
    for (let i = 0; i < villages.length; i += 4) {
      await Promise.all(
        villages.slice(i, i + 4).map(async ([cell, pending]) => {
          const url = `${options.apiUrl}/map/v1/village/${cell}/0/${pending.ver}`;
          let text = await cache.get(url);
          if (text === null) {
            const fetched = await fetchText(fetchImpl, url);
            text = fetched.text;
            await cache.put(url, text);
          }
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            return;
          }
          const page = parseMapVillagePage(raw);
          if (!page) return;
          const byKey = new Map(page.d.map((entry) => [entry[0], entry]));
          for (const entry of pending.keys) {
            const found = byKey.get(entry.key);
            const tribe = found ? TRIBE_IDS[found[1] as 0 | 1 | 2] : undefined;
            if (found && tribe) {
              owners[entry.key] = tribe;
              if (isDenTier(found[2])) tiers[entry.key] = found[2];
              biomes[entry.key] = entry.biome;
            }
          }
        }),
      );
    }
    const fresh: WildBadgesCache = { fetchedAt: now(), owners, tiers, biomes };
    await options.store.set(WILD_BADGES_KEY, fresh);
    return fresh;
  } catch {
    return cached;
  }
}

/** Merge the curated owners and wild badge caches into the local owner snapshot. */
export function mergeOwnerSnapshot(
  curated: MapOwnersCache | null,
  wild: WildBadgesCache | null,
  now: number,
): StoredDenSnapshot {
  const owners: Record<string, TribeId> = {};
  const tiers: Record<string, DenTier> = {};
  const biomes: Record<string, BiomeId> = {};
  if (curated) {
    for (const [domain, tribe] of Object.entries(curated.owners)) {
      owners[domain] = tribe;
      const tier = curated.tiers[domain];
      if (isDenTier(tier)) tiers[domain] = tier;
      const biome = biomeForDenKey(domain);
      if (biome) biomes[domain] = biome;
    }
  }
  if (wild) {
    for (const [key, tribe] of Object.entries(wild.owners)) {
      owners[key] = tribe;
      const tier = wild.tiers[key];
      if (isDenTier(tier)) tiers[key] = tier;
      const biome = wild.biomes[key];
      if (biome) biomes[key] = biome;
    }
  }
  return { fetchedAt: now, owners, tiers, biomes };
}

export interface RefreshMapFeedsResult {
  curated: MapOwnersCache | null;
  wild: WildBadgesCache | null;
  snapshot: StoredDenSnapshot;
}

/** Alarm refresh: curated owners now; wild badges at most once an hour. */
export async function refreshMapFeeds(options: {
  store: KeyValueStore;
  apiUrl: string;
  fetchImpl?: typeof fetch;
  cache?: TileCache;
  now?: () => number;
  forceCurated?: boolean;
  forceWild?: boolean;
}): Promise<RefreshMapFeedsResult> {
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const [curated, wild] = await Promise.all([
    refreshCuratedOwners({
      store: options.store,
      apiUrl: options.apiUrl,
      fetchImpl,
      now,
      force: options.forceCurated === true,
    }),
    refreshWildBadges({
      store: options.store,
      apiUrl: options.apiUrl,
      fetchImpl,
      cache: options.cache ?? new IndexedDbTileCache(),
      now,
      force: options.forceWild === true,
    }),
  ]);
  const snapshot = mergeOwnerSnapshot(curated, wild, now());
  await options.store.set(DEN_SNAPSHOT_KEY, snapshot);
  return { curated, wild, snapshot };
}
