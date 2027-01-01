import { denPosition } from "../den-position";
import type { BiomeId } from "../types";
import { generateWorld, TERRAIN, WORLD_BIOMES } from "../worldmap";
import type { WorldPulse } from "./pulse";

// The Blight (living world L3, ADR-0037). A 64 x 40 grid of 4 x 4-tile cells,
// the same grid as the fog of war (ADR-0028). A cell is a land cell when at least
// one of its tiles is dry land; only land cells can be Blighted. The grid lives in
// the hourly World Pulse as a land-packed bitset (one bit per land cell, in cell
// order), base64: 784 land cells = 98 bytes = 132 characters.
//
// The Blight moves once an hour inside Postgres `world_tick()`
// (supabase/migrations/0011_blight.sql). That SQL is a port of `stepBlight` and
// `placeHearts` below, and a test runs both on the same inputs and compares the
// results bit for bit, so this file is the readable spec. All the maths is integer
// (per-mille rolls from a 32-bit hash), so SQL and TypeScript cannot drift on
// floating point. Every roll comes from the pulse seed, which is drawn at tick
// time: nobody can compute where the Blight goes next.

export const BLIGHT_COLS = 64;
export const BLIGHT_ROWS = 40;
export const BLIGHT_CELL_TILES = 4;
export const BLIGHT_CELL_COUNT = BLIGHT_COLS * BLIGHT_ROWS;
/** Hours in a Blight week (hearts are placed once per week index `floor(hour / 168)`). */
export const BLIGHT_WEEK_HOURS = 168;

export const BLIGHT = {
  /** Coverage bounds, in percent of land cells. Every pulse's grid is inside them. */
  minPct: 3,
  maxPct: 25,
  /** Spread pressure is neutral at this coverage, doubles at 0 and stops at twice it. */
  targetPct: 12,
  /** Coverage of the seeded first grid. */
  initialPct: 8,
  initialClusters: 3,
  /** Squared cell distance between initial cluster centres and between hearts. */
  clusterSpacingSq: 144,
  heartSpacingSq: 100,
  /** A clean land cell turns with (per mille) this x its Blighted 4-neighbours, before factors. */
  spreadPermillePerNeighbour: 40,
  /** A Blighted cell recedes with (per mille) this x its clean 4-sides. */
  recedePermillePerOpenSide: 25,
  /** Percent multipliers: biome and night (night spreads 1.5x, living-world 1.5). */
  biomePct: {
    swamp: 140,
    bazaar: 80,
    caverns: 110,
    reef: 90,
    jungle: 130,
    highlands: 70,
  } as Readonly<Record<BiomeId, number>>,
  nightPct: 150,
  /** Cleanse points that clear a cell at the next pulse (one point per Cleanse). */
  cellClearPoints: 3,
  /** Hearts. */
  heartDamage: 10,
  heartHpPerActivePlayer: 20,
  heartMinHp: 300,
  heartMaxHp: 20_000,
  /** A broken heart clears every cell within this radius (in cells) at the next pulse. */
  heartClearRadius: 3,
  /** Cleanse action. */
  cleanseCost: 2,
  cleanseIntervalMs: 3_000,
  dailyCleanseCap: 40,
  /** Catch chance multiplier for a Blighted spawn (battle stats are untouched). */
  catchChanceFactor: 0.8,
  /** Distinct UTC days of care (a successful tend) that purify a Blighted creature (ADR-0108). */
  careDays: 7,
} as const;

/**
 * The weekly Blight surge (ADR-0281): one 24-hour push each Blight week when
 * the Blight spreads faster, so the week has a rhythm and a reason to strike
 * Hearts before the wave hits.
 */
export const BLIGHT_SURGE = {
  /** First hour of the surge inside a Blight week (0 is the week's first pulse). */
  startHour: 120,
  /** How many hours the surge lasts. */
  hours: 24,
  /** Spread probability during the surge, in percent of the normal rate. */
  spreadPct: 160,
} as const;

export interface BlightSurge {
  /** True while the surge is running. */
  active: boolean;
  /** Hour of the Blight week, 0..167. */
  weekHour: number;
  /** Hours until the next surge starts (0 while it runs). */
  hoursUntil: number;
  /** Hours left of the surge (0 when it is not running). */
  hoursLeft: number;
  /** Spread multiplier in percent: 160 during the surge, 100 otherwise. */
  spreadPct: number;
}

/** The surge state at a world hour (negative or large hours wrap into the week). */
export function blightSurgeAt(hour: number): BlightSurge {
  const week = BLIGHT_WEEK_HOURS;
  const weekHour = ((Math.trunc(hour) % week) + week) % week;
  const end = BLIGHT_SURGE.startHour + BLIGHT_SURGE.hours;
  const active = weekHour >= BLIGHT_SURGE.startHour && weekHour < end;
  return {
    active,
    weekHour,
    hoursUntil: active ? 0 : (BLIGHT_SURGE.startHour - weekHour + week) % week,
    hoursLeft: active ? end - weekHour : 0,
    spreadPct: active ? BLIGHT_SURGE.spreadPct : 100,
  };
}

const SALT = { spread: 1, recede: 2, grow: 3, shrink: 4, centre: 5, heartCount: 6, heart: 7 };

// ---------------------------------------------------------------------------
// The land mask: which cells are land, their biome and their land index.

export interface BlightCells {
  /** Biome index (WORLD_BIOMES order) per cell, -1 for sea cells. */
  biome: Int8Array;
  /** Position of each land cell in the land-packed bitset, -1 for sea cells. */
  landIndex: Int16Array;
  /** Cell ids of the land cells, ascending. */
  land: number[];
}

let cellsCache: BlightCells | null = null;

/** The fixed land mask of the Blight grid, derived from the world map (cached). */
export function blightCells(): BlightCells {
  if (cellsCache) {
    return cellsCache;
  }
  const world = generateWorld();
  const biome = new Int8Array(BLIGHT_CELL_COUNT).fill(-1);
  const landIndex = new Int16Array(BLIGHT_CELL_COUNT).fill(-1);
  const land: number[] = [];
  for (let cell = 0; cell < BLIGHT_CELL_COUNT; cell++) {
    const cx = cell % BLIGHT_COLS;
    const cy = Math.floor(cell / BLIGHT_COLS);
    const counts = new Array<number>(WORLD_BIOMES.length).fill(0);
    let tiles = 0;
    for (let y = cy * BLIGHT_CELL_TILES; y < (cy + 1) * BLIGHT_CELL_TILES; y++) {
      for (let x = cx * BLIGHT_CELL_TILES; x < (cx + 1) * BLIGHT_CELL_TILES; x++) {
        const index = y * world.width + x;
        if (world.terrain[index] === TERRAIN.land) {
          const b = world.biome[index] as number;
          counts[b] = (counts[b] ?? 0) + 1;
          tiles++;
        }
      }
    }
    if (tiles > 0) {
      let best = 0;
      for (let b = 1; b < counts.length; b++) {
        if ((counts[b] ?? 0) > (counts[best] ?? 0)) {
          best = b;
        }
      }
      biome[cell] = best;
      landIndex[cell] = land.length;
      land.push(cell);
    }
  }
  cellsCache = { biome, landIndex, land };
  return cellsCache;
}

/** The land mask as one character per cell ('.' sea, '0'-'5' biome index); the SQL embeds it. */
export function blightCellCodes(): string {
  const { biome } = blightCells();
  let out = "";
  for (let cell = 0; cell < BLIGHT_CELL_COUNT; cell++) {
    const b = biome[cell] as number;
    out += b < 0 ? "." : String(b);
  }
  return out;
}

export function landCellCount(): number {
  return blightCells().land.length;
}

/** Integer coverage bounds for a land count: [min, max] Blighted cells, target and initial. */
export function blightBounds(land: number = landCellCount()): {
  min: number;
  max: number;
  target: number;
  initial: number;
} {
  return {
    min: Math.trunc((land * BLIGHT.minPct + 99) / 100),
    max: Math.trunc((land * BLIGHT.maxPct) / 100),
    target: Math.trunc((land * BLIGHT.targetPct) / 100),
    initial: Math.trunc((land * BLIGHT.initialPct) / 100),
  };
}

export function cellBiome(cell: number): BiomeId | null {
  if (!Number.isInteger(cell) || cell < 0 || cell >= BLIGHT_CELL_COUNT) {
    return null;
  }
  const b = blightCells().biome[cell] as number;
  return b < 0 ? null : (WORLD_BIOMES[b] as BiomeId);
}

/** The cell containing a map point (in tiles), or null outside the map. */
export function cellOfPoint(x: number, y: number): number | null {
  const cx = Math.floor(x / BLIGHT_CELL_TILES);
  const cy = Math.floor(y / BLIGHT_CELL_TILES);
  if (cx < 0 || cy < 0 || cx >= BLIGHT_COLS || cy >= BLIGHT_ROWS) {
    return null;
  }
  return cy * BLIGHT_COLS + cx;
}

/** The Blight cell a den sits in, or null for an unknown key. Pass the biome for stable wild keys. */
export function denBlightCell(denKey: string, biome?: BiomeId | null): number | null {
  const point = denPosition(denKey, biome);
  return point ? cellOfPoint(point.x, point.y) : null;
}

export function cellDistanceSq(a: number, b: number): number {
  const dx = (a % BLIGHT_COLS) - (b % BLIGHT_COLS);
  const dy = Math.floor(a / BLIGHT_COLS) - Math.floor(b / BLIGHT_COLS);
  return dx * dx + dy * dy;
}

// ---------------------------------------------------------------------------
// Grid encoding: one byte per cell in memory, land-packed bitset on the wire.

/** One byte per cell (0 or 1). */
export type BlightGrid = Uint8Array;

export function emptyBlightGrid(): BlightGrid {
  return new Uint8Array(BLIGHT_CELL_COUNT);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number;
    const b = i + 1 < bytes.length ? (bytes[i + 1] as number) : 0;
    const c = i + 2 < bytes.length ? (bytes[i + 2] as number) : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63];
    out += B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[n & 63] : "=";
  }
  return out;
}

function base64ToBytes(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    return null;
  }
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n =
      (B64.indexOf(text[i] as string) << 18) |
      (B64.indexOf(text[i + 1] as string) << 12) |
      (Math.max(0, B64.indexOf(text[i + 2] as string)) << 6) |
      Math.max(0, B64.indexOf(text[i + 3] as string));
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/**
 * Land-packed bitset: bit j is land cell j (ascending cell order), least
 * significant bit first in each byte (Postgres `get_bit`/`set_bit` order).
 */
export function encodeBlightGrid(grid: BlightGrid): string {
  const { land } = blightCells();
  const bytes = new Uint8Array(Math.ceil(land.length / 8));
  for (let j = 0; j < land.length; j++) {
    if (grid[land[j] as number]) {
      bytes[j >> 3] = (bytes[j >> 3] as number) | (1 << (j & 7));
    }
  }
  return bytesToBase64(bytes);
}

/** Decodes a land-packed bitset; null when malformed or the wrong length. */
export function decodeBlightGrid(text: unknown): BlightGrid | null {
  if (typeof text !== "string" || text.length > 1024) {
    return null;
  }
  const bytes = base64ToBytes(text);
  const { land } = blightCells();
  if (!bytes || bytes.length !== Math.ceil(land.length / 8)) {
    return null;
  }
  const grid = emptyBlightGrid();
  for (let j = 0; j < land.length; j++) {
    if (((bytes[j >> 3] as number) >> (j & 7)) & 1) {
      grid[land[j] as number] = 1;
    }
  }
  return grid;
}

export function blightedCount(grid: BlightGrid): number {
  let n = 0;
  for (const v of grid) {
    n += v ? 1 : 0;
  }
  return n;
}

// ---------------------------------------------------------------------------
// Deterministic rolls.

/** First 32 bits of a pulse seed (32 hex chars). */
export function seedWord(seedHex: string): number {
  return Number.parseInt(seedHex.slice(0, 8), 16) >>> 0;
}

/** murmur3 fmix32 of (seed, cell, salt); the SQL `blight_hash` is the same function. */
export function blightHash(seed: number, cell: number, salt: number): number {
  let h = (seed ^ Math.imul(cell + 1, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca77)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function isNight(biomeIndex: number, hour: number): boolean {
  const h = (((hour - biomeIndex) % 6) + 6) % 6;
  return h >= 4;
}

const NEIGHBOURS: number[][] = (() => {
  const out: number[][] = [];
  for (let cell = 0; cell < BLIGHT_CELL_COUNT; cell++) {
    const cx = cell % BLIGHT_COLS;
    const cy = Math.floor(cell / BLIGHT_COLS);
    const list: number[] = [];
    if (cy > 0) list.push(cell - BLIGHT_COLS);
    if (cx > 0) list.push(cell - 1);
    if (cx < BLIGHT_COLS - 1) list.push(cell + 1);
    if (cy < BLIGHT_ROWS - 1) list.push(cell + BLIGHT_COLS);
    out.push(list);
  }
  return out;
})();

function blightedNeighbours(grid: BlightGrid, cell: number): number {
  let k = 0;
  for (const n of NEIGHBOURS[cell] as number[]) {
    k += grid[n] ? 1 : 0;
  }
  return k;
}

/**
 * Grows the grid to `target` cells in rounds: each round takes the frontier (clean
 * land cells next to the Blight, or every land cell for an empty grid) in hash
 * order. Cells in `exclude` are only used when nothing else is left.
 */
function grow(grid: BlightGrid, target: number, seed: number, exclude: ReadonlySet<number>): void {
  const { land } = blightCells();
  let count = blightedCount(grid);
  let skip = exclude;
  for (let round = 0; round < 256 && count < target; round++) {
    const empty = count === 0;
    const frontier: Array<[number, number]> = [];
    for (const cell of land) {
      if (grid[cell] || skip.has(cell)) continue;
      if (empty || blightedNeighbours(grid, cell) > 0) {
        frontier.push([blightHash(seed, cell, SALT.grow), cell]);
      }
    }
    if (frontier.length === 0) {
      if (skip.size === 0) break;
      skip = new Set();
      continue;
    }
    frontier.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const take = empty ? 1 : Math.min(frontier.length, target - count);
    for (let i = 0; i < take; i++) {
      grid[(frontier[i] as [number, number])[1]] = 1;
    }
    count += take;
  }
}

/** The seeded first grid: a few spaced clusters grown to the initial coverage. */
export function initialBlight(seedHex: string): BlightGrid {
  const seed = seedWord(seedHex);
  const { land } = blightCells();
  const grid = emptyBlightGrid();
  const order = land
    .map((cell) => [blightHash(seed, cell, SALT.centre), cell] as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const centres: number[] = [];
  for (const [, cell] of order) {
    if (centres.length >= BLIGHT.initialClusters) break;
    if (centres.every((c) => cellDistanceSq(c, cell) >= BLIGHT.clusterSpacingSq)) {
      centres.push(cell);
      grid[cell] = 1;
    }
  }
  grow(grid, blightBounds(land.length).initial, seed, new Set());
  return grid;
}

export interface BlightStepInput {
  /** Last pulse's grid; null seeds the initial grid. */
  prev: BlightGrid | null;
  /** This hour's pulse seed. */
  seedHex: string;
  /** This hour's index (drives the night factor). */
  hour: number;
  /** Cells whose cleanse points reached `cellClearPoints` since the last pulse. */
  cleansed: Iterable<number>;
  /** Cells of live hearts: always Blighted, never recede or shrink. */
  heartCells: Iterable<number>;
  /** Cells of hearts broken since the last pulse: clear their radius. */
  brokenHeartCells: Iterable<number>;
}

/**
 * One hourly Blight step. Spread, recede, cleanse, broken hearts, then the hard
 * bounds: regrow along the frontier (avoiding cells cleared this hour) below the
 * minimum, trim the most exposed cells above the maximum.
 */
export function stepBlight(input: BlightStepInput): BlightGrid {
  const cells = blightCells();
  const bounds = blightBounds(cells.land.length);
  const seed = seedWord(input.seedHex);
  const hearts = new Set(input.heartCells);
  if (!input.prev) {
    const grid = initialBlight(input.seedHex);
    for (const h of hearts) grid[h] = 1;
    return grid;
  }
  const prev = input.prev;
  const next = emptyBlightGrid();
  const surgePct = blightSurgeAt(input.hour).spreadPct;
  const covered = blightedCount(prev);
  const adapt = Math.min(
    200,
    Math.max(0, 100 + Math.trunc((100 * (bounds.target - covered)) / bounds.target)),
  );

  for (const cell of cells.land) {
    const k = blightedNeighbours(prev, cell);
    if (prev[cell]) {
      if (hearts.has(cell)) {
        next[cell] = 1;
        continue;
      }
      const recede = BLIGHT.recedePermillePerOpenSide * (4 - k);
      next[cell] = blightHash(seed, cell, SALT.recede) % 1000 < recede ? 0 : 1;
    } else if (k > 0) {
      const b = cells.biome[cell] as number;
      const p = Math.trunc(
        (BLIGHT.spreadPermillePerNeighbour *
          k *
          (BLIGHT.biomePct[WORLD_BIOMES[b] as BiomeId] as number) *
          adapt *
          (isNight(b, input.hour) ? BLIGHT.nightPct : 100) *
          surgePct) /
          100_000_000,
      );
      next[cell] = blightHash(seed, cell, SALT.spread) % 1000 < p ? 1 : 0;
    }
  }

  const cleared = new Set<number>();
  for (const cell of input.cleansed) {
    if (
      !hearts.has(cell) &&
      cells.biome[cell] !== undefined &&
      (cells.biome[cell] as number) >= 0
    ) {
      next[cell] = 0;
      cleared.add(cell);
    }
  }
  const r2 = BLIGHT.heartClearRadius * BLIGHT.heartClearRadius;
  for (const heart of input.brokenHeartCells) {
    for (const cell of cells.land) {
      if (!hearts.has(cell) && cellDistanceSq(cell, heart) <= r2) {
        next[cell] = 0;
        cleared.add(cell);
      }
    }
  }
  for (const h of hearts) next[h] = 1;

  let count = blightedCount(next);
  if (count < bounds.min) {
    grow(next, bounds.min, seed, cleared);
    count = blightedCount(next);
  }
  if (count > bounds.max) {
    const candidates: Array<[number, number, number]> = [];
    for (const cell of cells.land) {
      if (next[cell] && !hearts.has(cell)) {
        candidates.push([
          blightedNeighbours(next, cell),
          blightHash(seed, cell, SALT.shrink),
          cell,
        ]);
      }
    }
    candidates.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    for (let i = 0; i < count - bounds.max && i < candidates.length; i++) {
      next[(candidates[i] as [number, number, number])[2]] = 0;
    }
  }
  return next;
}

/** How many hearts a week gets (1-3), from the week's first pulse seed. */
export function heartCount(seedHex: string): number {
  return 1 + (blightHash(seedWord(seedHex), 0, SALT.heartCount) % 3);
}

/**
 * The week's hearts: deep Blight first (most Blighted neighbours), then hash
 * order, at least `heartSpacingSq` apart. Placed on the week's first grid.
 */
export function placeHearts(grid: BlightGrid, seedHex: string): number[] {
  const seed = seedWord(seedHex);
  const want = heartCount(seedHex);
  const candidates: Array<[number, number, number]> = [];
  for (const cell of blightCells().land) {
    if (grid[cell]) {
      candidates.push([blightedNeighbours(grid, cell), blightHash(seed, cell, SALT.heart), cell]);
    }
  }
  candidates.sort((a, b) => b[0] - a[0] || a[1] - b[1] || a[2] - b[2]);
  const hearts: number[] = [];
  for (const [, , cell] of candidates) {
    if (hearts.length >= want) break;
    if (hearts.every((h) => cellDistanceSq(h, cell) >= BLIGHT.heartSpacingSq)) {
      hearts.push(cell);
    }
  }
  return hearts;
}

/** Max HP of each of a week's hearts, scaled by players active in the last 7 days. */
export function heartMaxHp(activePlayers: number): number {
  return Math.min(
    BLIGHT.heartMaxHp,
    Math.max(BLIGHT.heartMinHp, BLIGHT.heartHpPerActivePlayer * Math.max(0, activePlayers)),
  );
}

// ---------------------------------------------------------------------------
// The Blight in the pulse.

export interface BlightHeart {
  id: number;
  cell: number;
  hp: number;
  maxHp: number;
}

export interface PulseBlight {
  /** Land-packed bitset, base64. */
  grid: string;
  /** Blighted cells in the grid. */
  cells: number;
  /** Heart week index (`floor(hour / 168)`). */
  week: number;
  /** The week's hearts, HP as of the tick (broken ones at 0). */
  hearts: BlightHeart[];
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Validates the pulse's `blight` member; null when absent or malformed. */
export function parsePulseBlight(value: unknown): PulseBlight | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const v = value as Record<string, unknown>;
  if (
    typeof v.grid !== "string" ||
    !decodeBlightGrid(v.grid) ||
    !isCount(v.cells) ||
    !isCount(v.week)
  ) {
    return null;
  }
  if (!Array.isArray(v.hearts) || v.hearts.length > 8) {
    return null;
  }
  const hearts: BlightHeart[] = [];
  for (const raw of v.hearts) {
    if (typeof raw !== "object" || raw === null) return null;
    const h = raw as Record<string, unknown>;
    if (!isCount(h.id) || !isCount(h.cell) || !isCount(h.hp) || !isCount(h.maxHp)) return null;
    if (h.cell >= BLIGHT_CELL_COUNT || h.hp > h.maxHp) return null;
    hearts.push({ id: h.id, cell: h.cell, hp: h.hp, maxHp: h.maxHp });
  }
  return { grid: v.grid, cells: v.cells, week: v.week, hearts };
}

/** The decoded grid of a pulse, or null when the pulse carries no Blight. */
export function pulseBlightGrid(pulse: WorldPulse | null | undefined): BlightGrid | null {
  const blight = pulse?.state.blight;
  return blight ? decodeBlightGrid(blight.grid) : null;
}

export function isCellBlighted(grid: BlightGrid | null, cell: number | null): boolean {
  return grid !== null && cell !== null && grid[cell] === 1;
}

/** True when the den's cell is Blighted in this pulse. Pass the biome for stable wild keys. */
export function isDenBlighted(
  pulse: WorldPulse | null | undefined,
  denKey: string,
  biome?: BiomeId | null,
): boolean {
  return isCellBlighted(pulseBlightGrid(pulse), denBlightCell(denKey, biome));
}

/** Blighted share of land cells, 0..1. */
export function blightCoverage(grid: BlightGrid): number {
  return blightedCount(grid) / landCellCount();
}
