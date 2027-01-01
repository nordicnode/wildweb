// Live den data for the map behind one interface (ADR-0044). The renderer only
// ever asks for a region of the world at a level of detail: aggregated tribe
// counts per cell at World and Region, individual dens (capped) at Close. Today
// the source is the cached den snapshot; at scale it becomes server
// pre-aggregated quadtree tiles (cached files) with the same interface, so the
// renderer does not change. Nothing here iterates every den per frame: the
// snapshot is indexed into buckets once when it changes.
import {
  type BiomeId,
  biomeOfDenKey,
  type DenTier,
  hashString,
  isBiomeId,
  isDenTier,
  type Landmark,
  landmarkFor,
  mapPositionFor,
  TRIBE_IDS,
  type TribeId,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from "@wildweb/shared";
import type { Lod, TileRect } from "./lod";

/** Aggregation cell edge in tiles (the fog/territory grid). */
export const CELL_TILES = 4;
export const CELL_COLS = Math.ceil(WORLD_WIDTH / CELL_TILES);
export const CELL_ROWS = Math.ceil(WORLD_HEIGHT / CELL_TILES);
/** Most individual dens returned for one Close-view request. */
export const MAX_CLOSE_DENS = 160;
/** Most unclaimed visited places (ADR-0077) in one Close request, on top of the dens. */
export const MAX_CLOSE_PLACES = 60;
/** Most unclaimed visited places marked in one Region request. */
export const MAX_REGION_PLACES = 120;

/** A site the player visited, from the on-device list (ADR-0077): never sent anywhere. */
export interface VisitedPlace {
  key: string;
  /** Domain-derived name, as the den card shows it. */
  name: string;
  /** Its biome, for stable den keys that do not name one (ADR-0135). */
  biome?: BiomeId;
}

export interface TribeCell {
  col: number;
  row: number;
  /** Den counts per tribe, in TRIBE_IDS order. */
  counts: [number, number, number];
  total: number;
  /** Mean den position in the cell, for the cluster marker. */
  x: number;
  y: number;
  /** Settlement class 0-4 and cell flags (ADR-0132); used by the settlement art later. */
  settlementClass?: number;
  flags?: number;
  topClanId?: string | null;
  topClanCount?: number;
}

export interface DenPoint {
  key: string;
  biome: BiomeId;
  tribe: TribeId | null;
  x: number;
  y: number;
  landmark: Landmark | null;
  /** 0..1 stable per key; the art's size tier uses it until the source carries real strength. */
  weight: number;
  /** Real strength tier 0-3 from the den snapshot (ADR-0104); 0 when unknown. */
  tier: DenTier;
  /** True when the snapshot carried a real tier for this den (ADR-0058); false falls back to `weight`. */
  hasTier?: boolean;
  /** Majority clan id and map flags from the close tile (ADR-0132). */
  clanId?: string | null;
  flags?: number;
  /** A site the player visited that nobody holds: drawn as its unclaimed lair (ADR-0077). */
  unclaimed?: boolean;
  /** The visited site's name (on-device only), when the player has been there. */
  name?: string;
}

export interface RegionData {
  lod: Lod;
  cells: TribeCell[];
  dens: DenPoint[];
  /** Unclaimed visited places in the bounds, for the Region view's small markers (ADR-0077). */
  places: DenPoint[];
  /** True when the Close view had more dens than MAX_CLOSE_DENS in the bounds. */
  truncated: boolean;
}

export interface MapDataSource {
  /** Bumps whenever the data changes, so cached layers know to refresh. */
  readonly version: number;
  getRegion(bounds: TileRect, lod: Lod): RegionData;
  /** Tribe share of all held dens, 0..100 each, in TRIBE_IDS order. */
  tribeShares(): [number, number, number];
  /** Owner of one den (used for the 24 landmarks and the selected den's card). */
  ownerOf(key: string): TribeId | null;
  /** The player's visited places with their names, for search (ADR-0077). */
  visitedPlaces?(): readonly DenPoint[];
  /** The player's visited sites, from the on-device list (ADR-0077). */
  setVisited?(places: readonly VisitedPlace[]): void;
  /** One held den's point (after spreading), or null when nobody holds it. */
  denPoint?(key: string): DenPoint | null;
}

function hash01(text: string): number {
  return hashString(text) / 4294967296;
}

/** Sites nobody holds as unclaimed map points (ADR-0077), spread so they never stack. */
export function visitedPointsFor(
  visited: readonly VisitedPlace[],
  ownerOf: (key: string) => TribeId | null,
): DenPoint[] {
  const points: DenPoint[] = [];
  const seen = new Set<string>();
  for (const v of visited) {
    if (seen.has(v.key)) continue;
    seen.add(v.key);
    const biome = v.biome ?? biomeOfDenKey(v.key);
    if (!biome) continue;
    const p = mapPositionFor(v.key, biome);
    const tribe = ownerOf(v.key);
    if (tribe !== null) continue;
    points.push({
      key: v.key,
      biome,
      tribe,
      x: p.x,
      y: p.y,
      landmark: landmarkFor(v.key),
      weight: hash01(`w:${v.key}`),
      tier: 1,
      hasTier: true,
      unclaimed: true,
      name: v.name,
    });
  }
  return spreadDens(points);
}

/**
 * Dens that land on the same tile are spread around its centre on a golden-angle
 * spiral, in key order, so they never stack and every player sees the same layout.
 */
export function spreadDens(points: readonly DenPoint[]): DenPoint[] {
  const byTile = new Map<string, DenPoint[]>();
  for (const p of points) {
    if (p.landmark) continue;
    const k = `${Math.floor(p.x)},${Math.floor(p.y)}`;
    byTile.set(k, [...(byTile.get(k) ?? []), p]);
  }
  const moved = new Map<string, DenPoint>();
  for (const group of byTile.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    group.forEach((p, k) => {
      const tx = Math.floor(p.x) + 0.5;
      const ty = Math.floor(p.y) + 0.5;
      const angle = k * 2.39996323 + hash01(p.key) * 0.3;
      const radius = Math.min(0.46, 0.16 * Math.sqrt(k + 1));
      moved.set(p.key, {
        ...p,
        x: tx + Math.cos(angle) * radius,
        y: ty + Math.sin(angle) * radius * 0.8,
      });
    });
  }
  return points.map((p) => moved.get(p.key) ?? p);
}

/** The den snapshot (key -> owning tribe) as a MapDataSource. */
export class SnapshotDataSource implements MapDataSource {
  version = 0;
  private buckets: DenPoint[][] = [];
  private cells: (TribeCell | null)[] = [];
  private shares: [number, number, number] = [0, 0, 0];
  private owners: Readonly<Record<string, TribeId>> = {};
  private tiers: Readonly<Record<string, DenTier>> = {};
  private visited: readonly VisitedPlace[] = [];
  private visitedPoints: DenPoint[] = [];
  private placeBuckets: DenPoint[][] = [];
  private heldByKey = new Map<string, DenPoint>();

  constructor(
    owners: Readonly<Record<string, TribeId>> = {},
    tiers: Readonly<Record<string, DenTier>> = {},
    biomes: Readonly<Record<string, BiomeId>> = {},
  ) {
    this.setOwners(owners, tiers, biomes);
  }

  setOwners(
    owners: Readonly<Record<string, TribeId>>,
    tiers: Readonly<Record<string, DenTier>> = {},
    biomes: Readonly<Record<string, BiomeId>> = {},
  ): void {
    this.owners = owners;
    this.tiers = tiers;
    const points: DenPoint[] = [];
    for (const [key, tribe] of Object.entries(owners)) {
      const snapshotBiome = Object.hasOwn(biomes, key) ? biomes[key] : undefined;
      const biome = biomeOfDenKey(key) ?? (isBiomeId(snapshotBiome) ? snapshotBiome : null);
      if (!biome || !TRIBE_IDS.includes(tribe)) continue;
      const p = mapPositionFor(key, biome);
      points.push({
        key,
        biome,
        tribe,
        x: p.x,
        y: p.y,
        landmark: landmarkFor(key),
        weight: hash01(`w:${key}`),
        tier: isDenTier(this.tiers[key]) ? (this.tiers[key] as DenTier) : 0,
        hasTier: isDenTier(this.tiers[key]),
      });
    }
    const spread = spreadDens(points);
    this.heldByKey = new Map(spread.map((p) => [p.key, p]));
    this.buckets = Array.from({ length: CELL_COLS * CELL_ROWS }, () => []);
    this.cells = new Array(CELL_COLS * CELL_ROWS).fill(null);
    const totals: [number, number, number] = [0, 0, 0];
    for (const p of spread) {
      const col = Math.min(CELL_COLS - 1, Math.floor(p.x / CELL_TILES));
      const row = Math.min(CELL_ROWS - 1, Math.floor(p.y / CELL_TILES));
      const i = row * CELL_COLS + col;
      this.buckets[i]!.push(p);
      const t = TRIBE_IDS.indexOf(p.tribe as TribeId);
      let cell = this.cells[i];
      if (!cell) {
        cell = { col, row, counts: [0, 0, 0], total: 0, x: 0, y: 0 };
        this.cells[i] = cell;
      }
      cell.counts[t] = (cell.counts[t] ?? 0) + 1;
      cell.x = (cell.x * cell.total + p.x) / (cell.total + 1);
      cell.y = (cell.y * cell.total + p.y) / (cell.total + 1);
      cell.total++;
      totals[t] = (totals[t] ?? 0) + 1;
    }
    for (const b of this.buckets) b.sort((a, c) => (a.key < c.key ? -1 : a.key > c.key ? 1 : 0));
    const sum = totals[0] + totals[1] + totals[2];
    this.shares = sum
      ? [
          Math.round((totals[0] / sum) * 100),
          Math.round((totals[1] / sum) * 100),
          100 - Math.round((totals[0] / sum) * 100) - Math.round((totals[1] / sum) * 100),
        ]
      : [0, 0, 0];
    this.indexVisited();
    this.version++;
  }

  /**
   * The player's visited sites (ADR-0077), from the on-device list. Sites nobody
   * holds become unclaimed places, bucketed once here like the dens.
   */
  setVisited(places: readonly VisitedPlace[]): void {
    this.visited = places;
    this.indexVisited();
    this.version++;
  }

  visitedPlaces(): readonly DenPoint[] {
    return this.visitedPoints;
  }

  denPoint(key: string): DenPoint | null {
    return this.heldByKey.get(key) ?? null;
  }

  private indexVisited(): void {
    const points: DenPoint[] = [];
    const seen = new Set<string>();
    for (const v of this.visited) {
      if (seen.has(v.key)) continue;
      seen.add(v.key);
      const biome = v.biome ?? biomeOfDenKey(v.key);
      if (!biome) continue;
      const p = mapPositionFor(v.key, biome);
      const tribe = this.ownerOf(v.key);
      points.push({
        key: v.key,
        biome,
        tribe,
        x: p.x,
        y: p.y,
        landmark: landmarkFor(v.key),
        weight: hash01(`w:${v.key}`),
        // A site nobody holds draws its future lair at the established size (tier 1,
        // ADR-0058), big enough to read next to hamlet lairs. A held one falls back to its weight.
        tier: tribe === null ? 1 : 0,
        hasTier: tribe === null,
        unclaimed: tribe === null,
        name: v.name,
      });
    }
    // Held dens keep their own spread; unclaimed places spread among themselves.
    const open = spreadDens(points.filter((p) => p.unclaimed));
    const moved = new Map(open.map((p) => [p.key, p]));
    this.visitedPoints = points.map((p) => moved.get(p.key) ?? p);
    this.placeBuckets = Array.from({ length: CELL_COLS * CELL_ROWS }, () => []);
    for (const p of open) {
      if (p.landmark) continue;
      const col = Math.min(CELL_COLS - 1, Math.max(0, Math.floor(p.x / CELL_TILES)));
      const row = Math.min(CELL_ROWS - 1, Math.max(0, Math.floor(p.y / CELL_TILES)));
      this.placeBuckets[row * CELL_COLS + col]!.push(p);
    }
    for (const b of this.placeBuckets)
      b.sort((a, c) => (a.key < c.key ? -1 : a.key > c.key ? 1 : 0));
  }

  tribeShares(): [number, number, number] {
    return this.shares;
  }

  ownerOf(key: string): TribeId | null {
    return Object.hasOwn(this.owners, key) ? (this.owners[key] ?? null) : null;
  }

  /** Every aggregated cell (World view and territory). */
  allCells(): TribeCell[] {
    return this.cells.filter((c): c is TribeCell => c !== null);
  }

  getRegion(bounds: TileRect, lod: Lod): RegionData {
    const c0 = Math.max(0, Math.floor(bounds.x0 / CELL_TILES));
    const r0 = Math.max(0, Math.floor(bounds.y0 / CELL_TILES));
    const c1 = Math.min(CELL_COLS - 1, Math.floor(bounds.x1 / CELL_TILES));
    const r1 = Math.min(CELL_ROWS - 1, Math.floor(bounds.y1 / CELL_TILES));
    const cells: TribeCell[] = [];
    const dens: DenPoint[] = [];
    const places: DenPoint[] = [];
    let truncated = false;
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        const i = r * CELL_COLS + c;
        if (lod >= 1)
          for (const p of this.placeBuckets[i] ?? []) {
            if (p.x < bounds.x0 || p.y < bounds.y0 || p.x > bounds.x1 || p.y > bounds.y1) continue;
            places.push(p);
          }
        if (lod < 2) {
          const cell = this.cells[i];
          if (cell) cells.push(cell);
          continue;
        }
        for (const p of this.buckets[i]!) {
          if (p.x < bounds.x0 || p.y < bounds.y0 || p.x > bounds.x1 || p.y > bounds.y1) continue;
          dens.push(p);
        }
      }
    if (dens.length > MAX_CLOSE_DENS) {
      // Landmarks first, then a stable per-key order, so the same dens survive the cap.
      dens.sort((a, b) => Number(!!b.landmark) - Number(!!a.landmark) || a.weight - b.weight);
      dens.length = MAX_CLOSE_DENS;
      truncated = true;
    }
    const cap = lod >= 2 ? MAX_CLOSE_PLACES : MAX_REGION_PLACES;
    if (places.length > cap) {
      places.sort((a, b) => a.weight - b.weight);
      places.length = cap;
    }
    // Up close the unclaimed places are drawn as lairs alongside the dens.
    if (lod >= 2) dens.push(...places);
    return { lod, cells, dens, places: lod === 1 ? places : [], truncated };
  }
}

/** Per-tribe influence on the aggregation grid, smoothed, for territory painting. */
export interface InfluenceGrid {
  cols: number;
  rows: number;
  /** TRIBE_IDS.length planes of cols * rows. */
  planes: Float32Array[];
}

export const INFLUENCE_REACH = 3;

export function influenceFrom(cells: readonly TribeCell[]): InfluenceGrid {
  const planes = TRIBE_IDS.map(() => new Float32Array(CELL_COLS * CELL_ROWS));
  for (const cell of cells)
    for (let t = 0; t < 3; t++) {
      const n = cell.counts[t] ?? 0;
      if (!n) continue;
      const plane = planes[t]!;
      const w = Math.log2(1 + n);
      for (let dr = -INFLUENCE_REACH; dr <= INFLUENCE_REACH; dr++)
        for (let dc = -INFLUENCE_REACH; dc <= INFLUENCE_REACH; dc++) {
          const c = cell.col + dc;
          const r = cell.row + dr;
          const d = Math.hypot(dc, dr);
          if (c < 0 || r < 0 || c >= CELL_COLS || r >= CELL_ROWS || d > INFLUENCE_REACH) continue;
          const i = r * CELL_COLS + c;
          plane[i] = plane[i]! + w * (1 - d / (INFLUENCE_REACH + 1));
        }
    }
  return { cols: CELL_COLS, rows: CELL_ROWS, planes };
}

/** Leading tribe at a continuous tile position (bilinear influence), or -1 when nobody holds it. */
export function territoryAt(
  grid: InfluenceGrid,
  x: number,
  y: number,
): { tribe: number; margin: number } {
  const gx = x / CELL_TILES - 0.5;
  const gy = y / CELL_TILES - 0.5;
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gy);
  const fx = gx - c0;
  const fy = gy - r0;
  let best = 0;
  let second = 0;
  let tribe = -1;
  for (let t = 0; t < grid.planes.length; t++) {
    const p = grid.planes[t]!;
    const at = (c: number, r: number): number =>
      c < 0 || r < 0 || c >= grid.cols || r >= grid.rows ? 0 : p[r * grid.cols + c]!;
    const v =
      at(c0, r0) * (1 - fx) * (1 - fy) +
      at(c0 + 1, r0) * fx * (1 - fy) +
      at(c0, r0 + 1) * (1 - fx) * fy +
      at(c0 + 1, r0 + 1) * fx * fy;
    if (v > best) {
      second = best;
      best = v;
      tribe = t;
    } else if (v > second) second = v;
  }
  if (best < 0.35) return { tribe: -1, margin: 0 };
  return { tribe, margin: best - second };
}
