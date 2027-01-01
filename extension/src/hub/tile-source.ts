import {
  type BiomeId,
  biomeForDenKey,
  cellBiome,
  closeTileIndex,
  type DenTier,
  denCell,
  denPosition,
  isDenTier,
  landmarkFor,
  MAP_CLOSE_COLS,
  MAP_FLAG_BLIGHT,
  MAP_FLAG_CONTESTED,
  MAP_FLAG_TITAN,
  MAP_PROMOTED_MAX,
  MAP_TOP_DENS,
  type MapCloseCellWire,
  type MapCloseTile,
  mapKeyPrefix,
  parseMapCloseTile,
  parseMapCuratedOwners,
  parseMapWorldFile,
  type TribeId,
  tribeFromIndex,
} from "@wildweb/shared";
import type { TileCache } from "../map-tile-cache";
import { IndexedDbTileCache } from "../map-tile-cache";
import {
  CELL_COLS,
  CELL_TILES,
  type DenPoint,
  MAX_CLOSE_PLACES,
  MAX_REGION_PLACES,
  type MapDataSource,
  type RegionData,
  type TribeCell,
  type VisitedPlace,
  visitedPointsFor,
} from "./atlas/datasource";
import type { Lod, TileRect } from "./atlas/lod";

// Server map tiles behind the existing MapDataSource interface (ADR-0132).
// World and Region read the World file; Close reads the versioned Close tiles
// covering the view. Rendered lairs are the tile's top K dens per cell, with
// up to 3 personal promotions on the device (nothing sent). Files cache in
// IndexedDB; requests carry credentials: "omit", no auth and no query.

export const TILE_CLOSE_TILES = 16;
export const TILE_MAX_CLOSE_FETCH = 12;
export const TILE_REGION_TOP_CELLS = 80;
export const TILE_WORLD_MAX_AGE_MS = 60_000;

export interface TilePromotion {
  guarded: ReadonlyArray<{ key: string; biome: BiomeId; tribe: TribeId; tier: DenTier }>;
  acted: ReadonlyArray<{ key: string; biome: BiomeId }>;
  myClanId?: string | null;
}

interface TileEntry {
  tile: MapCloseTile;
  ver: number;
}

interface PromotedCellEntry {
  key: string;
  biome: BiomeId;
  tribe?: TribeId;
  tier?: DenTier;
}

export interface TileDataSourceOptions {
  apiUrl: string | null;
  cache?: TileCache;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

function overlap(rect: TileRect, x0: number, y0: number, x1: number, y1: number): boolean {
  return x1 >= rect.x0 && x0 <= rect.x1 && y1 >= rect.y0 && y0 <= rect.y1;
}

export class TileDataSource implements MapDataSource {
  version = 0;
  private readonly apiUrl: string | null;
  private readonly cache: TileCache;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private world: ReturnType<typeof parseMapWorldFile> = null;
  private lastWorldFetch = 0;
  private owners = new Map<string, TribeId>();
  private tiles = new Map<number, TileEntry>();
  private rosters = new Map<number, Map<string, { tribeIdx: number; tier: DenTier }>>();
  private knownOwners = new Map<string, TribeId>();
  private guardedByCell = new Map<number, PromotedCellEntry[]>();
  private actedByCell = new Map<number, PromotedCellEntry[]>();
  private myClanId: string | null = null;
  private shares: [number, number, number] = [0, 0, 0];
  private totalHeld = 0;
  private visited: readonly VisitedPlace[] = [];
  private visitedPoints: DenPoint[] = [];

  constructor(options: TileDataSourceOptions) {
    this.apiUrl = options.apiUrl;
    this.cache = options.cache ?? new IndexedDbTileCache();
    this.fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
  }

  private async fetchJson(url: string): Promise<unknown> {
    const fetchImpl = this.fetchImpl;
    const response = await fetchImpl(url, {
      method: "GET",
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`map_fetch_failed_${response.status}`);
    }
    return response.json();
  }

  /** Fetch the World file and curated owners; cheap enough to call on Hub open and once a minute. */
  async ensureWorld(force = false): Promise<boolean> {
    if (!this.apiUrl) return false;
    if (this.world && !force && this.now() - this.lastWorldFetch < TILE_WORLD_MAX_AGE_MS) {
      return false;
    }
    try {
      const [worldRaw, ownersRaw] = await Promise.all([
        this.fetchJson(`${this.apiUrl}/map/v1/world`),
        this.fetchJson(`${this.apiUrl}/map/v1/owners`).catch(() => null),
      ]);
      const world = parseMapWorldFile(worldRaw);
      if (!world) return false;
      const ownersFile = ownersRaw === null ? null : parseMapCuratedOwners(ownersRaw);
      const owners = new Map<string, TribeId>();
      if (ownersFile) {
        for (const [domain, idx] of ownersFile.d) {
          const tribe = tribeFromIndex(idx);
          if (tribe) owners.set(domain, tribe);
        }
      }
      const changed =
        this.world === null ||
        JSON.stringify(this.world) !== JSON.stringify(world) ||
        JSON.stringify([...owners].sort()) !== JSON.stringify([...this.owners].sort());
      this.world = world;
      this.lastWorldFetch = this.now();
      this.owners = owners;
      for (const [domain, tribe] of owners) this.knownOwners.set(domain, tribe);
      const totals: [number, number, number] = [0, 0, 0];
      let total = 0;
      for (const row of world.c) {
        totals[0] += row[2];
        totals[1] += row[3];
        totals[2] += row[4];
        total += row[1];
      }
      const sum = totals[0] + totals[1] + totals[2];
      this.shares = sum
        ? [
            Math.round((totals[0] / sum) * 100),
            Math.round((totals[1] / sum) * 100),
            100 - Math.round((totals[0] / sum) * 100) - Math.round((totals[1] / sum) * 100),
          ]
        : [0, 0, 0];
      this.totalHeld = total;
      if (changed) this.version++;
      return changed;
    } catch {
      return false;
    }
  }

  /** Fetch the Close tiles on screen when their version differs from the World file. */
  async ensureView(bounds: TileRect, lod: Lod): Promise<boolean> {
    if (!this.apiUrl) return false;
    let changed = await this.ensureWorld(false);
    if (lod < 2 || !this.world) return changed;
    const world = this.world;
    const tx0 = Math.max(0, Math.floor(bounds.x0 / TILE_CLOSE_TILES));
    const tx1 = Math.min(MAP_CLOSE_COLS - 1, Math.floor(bounds.x1 / TILE_CLOSE_TILES));
    const ty0 = Math.max(0, Math.floor(bounds.y0 / TILE_CLOSE_TILES));
    const ty1 = Math.min(9, Math.floor(bounds.y1 / TILE_CLOSE_TILES));
    const cx = (bounds.x0 + bounds.x1) / 2;
    const cy = (bounds.y0 + bounds.y1) / 2;
    const wanted: Array<{ index: number; tx: number; ty: number; d: number }> = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const index = closeTileIndex(tx, ty);
        if ((world.tv[index] ?? 0) === 0) continue;
        const d = Math.hypot(
          (tx + 0.5) * TILE_CLOSE_TILES - cx,
          (ty + 0.5) * TILE_CLOSE_TILES - cy,
        );
        wanted.push({ index, tx, ty, d });
      }
    }
    wanted.sort((a, b) => a.d - b.d || a.index - b.index);
    const selected = wanted.slice(0, TILE_MAX_CLOSE_FETCH);
    for (let i = 0; i < selected.length; i += 4) {
      await Promise.all(
        selected.slice(i, i + 4).map(async ({ index, tx, ty }) => {
          const ver = world.tv[index] ?? 0;
          if (ver === 0) return;
          const existing = this.tiles.get(index);
          if (existing && existing.ver === ver) return;
          const url = `${this.apiUrl}/map/v1/close/${tx}/${ty}/${ver}`;
          let text = await this.cache.get(url);
          if (text === null) {
            try {
              const fetchImpl = this.fetchImpl;
              const response = await fetchImpl(url, {
                method: "GET",
                credentials: "omit",
                headers: { Accept: "application/json" },
              });
              if (!response.ok) return;
              text = await response.text();
              await this.cache.put(url, text);
            } catch {
              return;
            }
          }
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            return;
          }
          const tile = parseMapCloseTile(raw);
          if (!tile) return;
          this.storeTile(index, tile, ver);
          changed = true;
        }),
      );
    }
    return changed;
  }

  private storeTile(index: number, tile: MapCloseTile, ver: number) {
    this.tiles.set(index, { tile, ver });
    for (const row of tile.c) {
      const roster = row[11];
      if (roster) {
        const map = new Map<string, { tribeIdx: number; tier: DenTier }>();
        for (const [prefix, tribeIdx, tier] of roster) {
          if (isDenTier(tier)) map.set(prefix, { tribeIdx, tier });
        }
        this.rosters.set(row[0], map);
      } else {
        this.rosters.delete(row[0]);
      }
      for (const [key, tribeIdx] of row[10]) {
        const tribe = tribeFromIndex(tribeIdx);
        if (tribe) this.knownOwners.set(key, tribe);
      }
    }
  }

  setPromotion(promotion: TilePromotion): void {
    this.guardedByCell = new Map();
    this.actedByCell = new Map();
    this.myClanId = promotion.myClanId ?? null;
    for (const entry of promotion.guarded) {
      const cell = denCell(entry.key, entry.biome);
      if (cell === null) continue;
      const list = this.guardedByCell.get(cell) ?? [];
      list.push({ key: entry.key, biome: entry.biome, tribe: entry.tribe, tier: entry.tier });
      this.guardedByCell.set(cell, list);
      this.knownOwners.set(entry.key, entry.tribe);
    }
    for (const entry of promotion.acted) {
      const cell = denCell(entry.key, entry.biome);
      if (cell === null) continue;
      const list = this.actedByCell.get(cell) ?? [];
      list.push({ key: entry.key, biome: entry.biome });
      this.actedByCell.set(cell, list);
    }
    this.version++;
  }

  heldCount(): number {
    return this.totalHeld;
  }

  hasWorld(): boolean {
    return this.world !== null;
  }

  tribeShares(): [number, number, number] {
    return this.shares;
  }

  /** The player's visited sites (ADR-0077): sites nobody holds become unclaimed places. */
  setVisited(places: readonly VisitedPlace[]): void {
    this.visited = places;
    this.visitedPoints = visitedPointsFor(places, (key) => this.ownerOf(key));
    this.version++;
  }

  visitedPlaces(): readonly DenPoint[] {
    return this.visitedPoints.filter((p) => this.ownerOf(p.key) === null);
  }

  ownerOf(key: string): TribeId | null {
    return this.owners.get(key) ?? this.knownOwners.get(key) ?? null;
  }

  private worldCells(rect: TileRect): TribeCell[] {
    if (!this.world) return [];
    const cells: TribeCell[] = [];
    for (const row of this.world.c) {
      const cell = row[0];
      const col = cell % CELL_COLS;
      const r = Math.floor(cell / CELL_COLS);
      const x0 = col * CELL_TILES;
      const y0 = r * CELL_TILES;
      if (!overlap(rect, x0, y0, x0 + CELL_TILES, y0 + CELL_TILES)) continue;
      cells.push({
        col,
        row: r,
        counts: [row[2], row[3], row[4]],
        total: row[1],
        x: (col + 0.5) * CELL_TILES,
        y: (r + 0.5) * CELL_TILES,
        settlementClass: row[7],
        flags: row[8],
        topClanId: row[5] === null ? null : (this.world.clans[row[5]] ?? null),
        topClanCount: row[6],
      });
    }
    return cells;
  }

  private point(
    key: string,
    biome: BiomeId,
    tribe: TribeId,
    tier: DenTier,
    clanId: string | null,
    flags: number,
  ): DenPoint | null {
    const pos = denPosition(key, biome);
    if (!pos) return null;
    return {
      key,
      biome,
      tribe,
      x: pos.x,
      y: pos.y,
      landmark: landmarkFor(key),
      weight: 0.5,
      tier,
      hasTier: true,
      clanId,
      flags,
    };
  }

  private cellDens(
    tile: MapCloseTile,
    row: MapCloseCellWire,
    rect: TileRect,
  ): { dens: DenPoint[]; truncated: boolean } {
    const cell = row[0];
    const fallbackBiome = cellBiome(cell);
    const featured: DenPoint[] = [];
    for (const [key, tribeIdx, tier, clanIdx, flags] of row[10]) {
      const tribe = tribeFromIndex(tribeIdx);
      if (!tribe) continue;
      const biome = biomeForDenKey(key) ?? fallbackBiome;
      if (!biome || !isDenTier(tier)) continue;
      const clanId = clanIdx === null ? null : (tile.clans[clanIdx] ?? null);
      const p = this.point(key, biome, tribe, tier, clanId, flags);
      if (p) featured.push(p);
    }
    const promoted: DenPoint[] = [];
    const add = (p: DenPoint | null) => {
      if (!p || promoted.length >= MAP_PROMOTED_MAX) return;
      if (promoted.some((x) => x.key === p.key)) return;
      promoted.push(p);
    };
    for (const entry of this.guardedByCell.get(cell) ?? []) {
      const tribe = entry.tribe;
      const tier = entry.tier;
      if (!tribe || tier === undefined) continue;
      add(this.point(entry.key, entry.biome, tribe, tier, null, 0));
    }
    if (promoted.length < MAP_PROMOTED_MAX) {
      const roster = this.rosters.get(cell);
      for (const entry of this.actedByCell.get(cell) ?? []) {
        if (!roster) break;
        const match = roster.get(mapKeyPrefix(entry.key));
        const tribe = match ? tribeFromIndex(match.tribeIdx) : null;
        if (!match || !tribe) continue;
        const p = this.point(entry.key, entry.biome, tribe, match.tier, null, 0);
        if (p) {
          this.knownOwners.set(entry.key, tribe);
          add(p);
        }
      }
    }
    if (promoted.length < MAP_PROMOTED_MAX && this.myClanId) {
      for (const d of featured) {
        if (d.clanId === this.myClanId) add(d);
      }
    }
    const promotedKeys = new Set(promoted.map((p) => p.key));
    const final: DenPoint[] = [];
    for (const p of promoted) final.push(p);
    for (const p of featured) {
      if (final.length >= MAP_TOP_DENS) break;
      if (!promotedKeys.has(p.key)) final.push(p);
    }
    final.length = Math.min(final.length, MAP_TOP_DENS);
    const placed = final
      .map((p, index) => ({ ...p, weight: 1 - index / (MAP_TOP_DENS + 1) }))
      .filter((p) => p.x >= rect.x0 && p.x <= rect.x1 && p.y >= rect.y0 && p.y <= rect.y1);
    return { dens: placed, truncated: row[1] > final.length };
  }

  /** Unclaimed visited places inside the bounds, on dry ground (ADR-0077). */
  private placesIn(bounds: TileRect): DenPoint[] {
    // Ownership can arrive after setVisited (a tile or owner file loads later), so
    // a place that turns out to be held is dropped here, not only when it was set.
    return this.visitedPoints.filter(
      (p) =>
        !p.landmark &&
        this.ownerOf(p.key) === null &&
        p.x >= bounds.x0 &&
        p.y >= bounds.y0 &&
        p.x <= bounds.x1 &&
        p.y <= bounds.y1,
    );
  }

  getRegion(bounds: TileRect, lod: Lod): RegionData {
    if (lod < 2) {
      const cells = this.worldCells(bounds);
      if (lod === 0) {
        return { lod, cells, dens: [], places: [], truncated: false };
      }
      const flagged = (cell: TribeCell) =>
        ((cell.flags ?? 0) & (MAP_FLAG_CONTESTED | MAP_FLAG_BLIGHT | MAP_FLAG_TITAN)) !== 0;
      const chosen: TribeCell[] = [];
      const seen = new Set<number>();
      for (const cell of cells) {
        if (flagged(cell)) {
          chosen.push(cell);
          seen.add(cell.row * CELL_COLS + cell.col);
        }
      }
      const ranked = [...cells].sort((a, b) => b.total - a.total || a.col - b.col || a.row - b.row);
      for (const cell of ranked) {
        if (chosen.length >= TILE_REGION_TOP_CELLS) break;
        const id = cell.row * CELL_COLS + cell.col;
        if (seen.has(id)) continue;
        chosen.push(cell);
        seen.add(id);
      }
      const places = this.placesIn(bounds);
      if (places.length > MAX_REGION_PLACES) {
        places.sort((a, b) => a.weight - b.weight);
        places.length = MAX_REGION_PLACES;
      }
      return { lod, cells: chosen, dens: [], places, truncated: chosen.length < cells.length };
    }
    const cells: TribeCell[] = [];
    const dens: DenPoint[] = [];
    let truncated = false;
    for (const index of [...this.tiles.keys()].sort((a, b) => a - b)) {
      const entry = this.tiles.get(index);
      if (!entry) continue;
      for (const row of entry.tile.c) {
        const cell = row[0];
        const col = cell % CELL_COLS;
        const r = Math.floor(cell / CELL_COLS);
        const x0 = col * CELL_TILES;
        const y0 = r * CELL_TILES;
        if (!overlap(bounds, x0, y0, x0 + CELL_TILES, y0 + CELL_TILES)) continue;
        cells.push({
          col,
          row: r,
          counts: [row[2], row[3], row[4]],
          total: row[1],
          x: (col + 0.5) * CELL_TILES,
          y: (r + 0.5) * CELL_TILES,
          settlementClass: row[7],
          flags: row[8],
          topClanId: row[5] === null ? null : (entry.tile.clans[row[5]] ?? null),
          topClanCount: row[6],
        });
        const result = this.cellDens(entry.tile, row, bounds);
        dens.push(...result.dens);
        truncated = truncated || result.truncated;
      }
    }
    dens.sort((a, b) => b.weight - a.weight || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    // Up close the unclaimed visited places are drawn as lairs alongside the dens (ADR-0077).
    const places = this.placesIn(bounds);
    if (places.length > MAX_CLOSE_PLACES) {
      places.sort((a, b) => a.weight - b.weight);
      places.length = MAX_CLOSE_PLACES;
    }
    dens.push(...places);
    return { lod, cells, dens, places: [], truncated };
  }
}
