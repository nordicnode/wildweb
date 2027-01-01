import { TRIBE_IDS } from "./constants";
import { type DenTier, denTierAt } from "./den";
import { denPosition } from "./den-position";
import type { BiomeId, TribeId } from "./types";
import { hashString, WORLD_HEIGHT, WORLD_WIDTH } from "./worldmap";

// Map scale MS1 (ADR-0132, docs/design/map-scale.md): fixed cell pyramid,
// compact wire files served by the Worker and ranked dens per 4x4-tile cell.
// Everything here is pure and shared by SQL parity tests, the Worker and the
// extension.

export const MAP_FILE_VERSION = 1;
export const MAP_CELL_TILES = 4;
export const MAP_CELL_COLS = Math.ceil(WORLD_WIDTH / MAP_CELL_TILES);
export const MAP_CELL_ROWS = Math.ceil(WORLD_HEIGHT / MAP_CELL_TILES);
export const MAP_CELL_COUNT = MAP_CELL_COLS * MAP_CELL_ROWS;
export const MAP_CLOSE_CELLS = 4;
export const MAP_CLOSE_COLS = MAP_CELL_COLS / MAP_CLOSE_CELLS;
export const MAP_CLOSE_ROWS = MAP_CELL_ROWS / MAP_CLOSE_CELLS;
export const MAP_CLOSE_TILE_COUNT = MAP_CLOSE_COLS * MAP_CLOSE_ROWS;
export const MAP_CLOSE_TILE_TILES = MAP_CELL_TILES * MAP_CLOSE_CELLS;
export const MAP_TOP_DENS = 9;
export const MAP_PROMOTED_MAX = 3;
export const MAP_ROSTER_MAX_CELL_DENS = 200;
export const MAP_VILLAGE_PAGE_LIMIT = 48;
export const MAP_TILE_CACHE_BYTES = 20 * 1024 * 1024;

export const MAP_CONTESTED_WINDOW_MS = 6 * 60 * 60 * 1000;
export const MAP_FLIPPED_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAP_HOURS_HELD_CAP = 72;

export const MAP_FLAG_CONTESTED = 1;
export const MAP_FLAG_FLIPPED = 2;
export const MAP_FLAG_BLIGHT = 4;
export const MAP_FLAG_TITAN = 8;

// Higher terms win; map_bits is the 31-bit tie-break ordered after map_score.
export const MAP_SCORE_BLIGHT = 1_000_000;
export const MAP_SCORE_CONTESTED = 100_000;
export const MAP_SCORE_FLIPPED = 50_000;
export const MAP_SCORE_STRONGHOLD = 10_000;
export const MAP_SCORE_TIER = 1_000;

/** 0 lone dens, 1 hamlet, 2 village, 3 town, 4 city. */
export type SettlementClass = 0 | 1 | 2 | 3 | 4;
export const SETTLEMENT_CLASS_NAMES = ["lone", "hamlet", "village", "town", "city"] as const;
/** Minimum held dens for each class (index 0 is lone dens: 1-2). */
export const SETTLEMENT_CLASS_MIN = [1, 3, 13, 61, 400] as const;

export function isSettlementClass(value: unknown): value is SettlementClass {
  return value === 0 || value === 1 || value === 2 || value === 3 || value === 4;
}

/** Settlement class with 80% hysteresis: a class only falls below 80% of its threshold. */
export function settlementClassFor(total: number, previous: SettlementClass = 0): SettlementClass {
  if (!Number.isFinite(total) || total <= 0) {
    return 0;
  }
  let cls = 0;
  for (let c = 1; c <= 4; c++) {
    const up = SETTLEMENT_CLASS_MIN[c] as number;
    const keep = previous >= c && total >= up * 0.8;
    if (total >= up || keep) {
      cls = c;
    }
  }
  return cls as SettlementClass;
}

/** FNV-1a 31-bit tie-break from a den key (mirrors SQL map_bits_for). */
export function mapBits(key: string): number {
  return hashString(key) & 0x7fffffff;
}

/** 48-bit key prefix used by close-tile rosters (12 lowercase hex, mirrors SQL). */
export function mapKeyPrefix(key: string): string {
  const a = hashString(`p1:${key}`);
  const b = hashString(`p2:${key}`);
  return `${(a & 0xffff).toString(16).padStart(4, "0")}${b.toString(16).padStart(8, "0")}`;
}

export function cellCol(cell: number): number {
  return cell % MAP_CELL_COLS;
}

export function cellRow(cell: number): number {
  return Math.floor(cell / MAP_CELL_COLS);
}

export function cellOfColRow(col: number, row: number): number {
  return row * MAP_CELL_COLS + col;
}

export function denCellAt(x: number, y: number): number {
  const col = Math.max(0, Math.min(MAP_CELL_COLS - 1, Math.floor(x / MAP_CELL_TILES)));
  const row = Math.max(0, Math.min(MAP_CELL_ROWS - 1, Math.floor(y / MAP_CELL_TILES)));
  return cellOfColRow(col, row);
}

/** The 4x4-tile cell a den stands in, or null when its biome is unknown. */
export function denCell(key: string, biome?: BiomeId | null): number | null {
  const point = denPosition(key, biome);
  return point ? denCellAt(point.x, point.y) : null;
}

export function closeTileIndex(tx: number, ty: number): number {
  return ty * MAP_CLOSE_COLS + tx;
}

export function closeTileOfCell(cell: number): { tx: number; ty: number; index: number } {
  const tx = Math.floor(cellCol(cell) / MAP_CLOSE_CELLS);
  const ty = Math.floor(cellRow(cell) / MAP_CLOSE_CELLS);
  return { tx, ty, index: closeTileIndex(tx, ty) };
}

export function cellInCloseTile(cell: number, tx: number, ty: number): boolean {
  const col = cellCol(cell);
  const row = cellRow(cell);
  return (
    col >= tx * MAP_CLOSE_CELLS &&
    col < (tx + 1) * MAP_CLOSE_CELLS &&
    row >= ty * MAP_CLOSE_CELLS &&
    row < (ty + 1) * MAP_CLOSE_CELLS
  );
}

export interface MapScoreInput {
  blightHeart: boolean;
  contested: boolean;
  flippedRecently: boolean;
  stronghold: boolean;
  tier: DenTier;
  hoursHeld: number;
}

/** Server rank score (terms 1-5); map_bits breaks ties after it. */
export function mapScore(input: MapScoreInput): number {
  const hours = Number.isFinite(input.hoursHeld)
    ? Math.max(0, Math.min(MAP_HOURS_HELD_CAP, Math.floor(input.hoursHeld)))
    : 0;
  const tier = input.tier >= 0 && input.tier <= 3 ? Math.floor(input.tier) : 0;
  return (
    (input.blightHeart ? MAP_SCORE_BLIGHT : 0) +
    (input.contested ? MAP_SCORE_CONTESTED : 0) +
    (input.flippedRecently ? MAP_SCORE_FLIPPED : 0) +
    (input.stronghold ? MAP_SCORE_STRONGHOLD : 0) +
    tier * MAP_SCORE_TIER +
    hours
  );
}

/** Tier from a stored strength (same thresholds as den_tierAt). */
export function mapTierForStrength(strength: number): DenTier {
  return denTierAt(strength);
}

export function tribeIndexOf(tribe: TribeId | null | undefined): 0 | 1 | 2 | null {
  if (!tribe) {
    return null;
  }
  const index = TRIBE_IDS.indexOf(tribe);
  return index === 0 || index === 1 || index === 2 ? index : null;
}

export function tribeFromIndex(index: unknown): TribeId | null {
  return typeof index === "number" && Number.isInteger(index) && index >= 0 && index < 3
    ? (TRIBE_IDS[index] ?? null)
    : null;
}

// Compact wire files (short keys keep payload budgets; parsers validate strictly).

export type MapWorldCellWire = [
  cell: number,
  total: number,
  mossborn: number,
  emberclaw: number,
  tidewalkers: number,
  topClanIndex: number | null,
  topClanCount: number,
  settlementClass: number,
  flags: number,
];

export interface MapWorldFile {
  v: 1;
  clans: string[];
  c: MapWorldCellWire[];
  /** Close tile versions, row-major (ty * 16 + tx); 0 means the tile is empty. */
  tv: number[];
}

export type MapCloseDenWire = [
  key: string,
  tribeIndex: number,
  tier: number,
  clanIndex: number | null,
  flags: number,
];

export type MapRosterWire = [prefix: string, tribeIndex: number, tier: number];

export type MapCloseCellWire = [
  cell: number,
  total: number,
  mossborn: number,
  emberclaw: number,
  tidewalkers: number,
  topClanIndex: number | null,
  topClanCount: number,
  settlementClass: number,
  flags: number,
  cellVer: number,
  top: MapCloseDenWire[],
  roster: MapRosterWire[] | null,
];

export interface MapCloseTile {
  v: 1;
  tx: number;
  ty: number;
  ver: number;
  clans: string[];
  c: MapCloseCellWire[];
}

export type MapVillageDenWire = [
  key: string,
  tribeIndex: number,
  tier: number,
  clanIndex: number | null,
  flags: number,
];

export interface MapVillagePage {
  v: 1;
  cell: number;
  ward: number;
  ver: number;
  total: number;
  clans: string[];
  d: MapVillageDenWire[];
}

export type MapCuratedOwnerWire = [domain: string, tribeIndex: number | null, tier: number];

export interface MapCuratedOwnersFile {
  v: 1;
  d: MapCuratedOwnerWire[];
}

const CLAN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX_RE = /^[0-9a-f]{12}$/;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const WILD_RE = /^wilds:(?:[a-z]+:)?[0-9a-f]{64}$/;

function isInt(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isCount(value: unknown): value is number {
  return isInt(value, 0, 100_000_000);
}

function isTier(value: unknown): value is number {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function isClanIndex(value: unknown, clans: readonly string[]): value is number | null {
  return value === null || (isInt(value, 0, clans.length - 1) && typeof clans[value] === "string");
}

function isClanList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string" && CLAN_RE.test(id));
}

function isKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    (WILD_RE.test(value) || DOMAIN_RE.test(value))
  );
}

function parseCounts(row: unknown[]): boolean {
  return isCount(row[1]) && isCount(row[2]) && isCount(row[3]) && isCount(row[4]);
}

function parseCellHead(row: unknown[], clans: readonly string[]): boolean {
  return (
    isInt(row[0], 0, MAP_CELL_COUNT - 1) &&
    parseCounts(row) &&
    isClanIndex(row[5], clans) &&
    isCount(row[6]) &&
    isSettlementClass(row[7]) &&
    isCount(row[8])
  );
}

export function parseMapWorldFile(value: unknown): MapWorldFile | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const raw = value as Partial<MapWorldFile>;
  if (raw.v !== MAP_FILE_VERSION || !isClanList(raw.clans) || !Array.isArray(raw.c)) {
    return null;
  }
  const clans = raw.clans;
  const cells: MapWorldCellWire[] = [];
  for (const row of raw.c) {
    if (!Array.isArray(row) || row.length !== 9 || !parseCellHead(row, clans)) {
      return null;
    }
    cells.push([
      row[0] as number,
      row[1] as number,
      row[2] as number,
      row[3] as number,
      row[4] as number,
      row[5] as number | null,
      row[6] as number,
      row[7] as number,
      row[8] as number,
    ]);
  }
  if (
    !Array.isArray(raw.tv) ||
    raw.tv.length !== MAP_CLOSE_TILE_COUNT ||
    !raw.tv.every((v) => isInt(v, 0, Number.MAX_SAFE_INTEGER))
  ) {
    return null;
  }
  return { v: 1, clans, c: cells, tv: raw.tv as number[] };
}

function parseCloseDen(value: unknown, clans: readonly string[]): MapCloseDenWire | null {
  if (!Array.isArray(value) || value.length !== 5) {
    return null;
  }
  const [key, tribe, tier, clan, flags] = value;
  if (
    !isKey(key) ||
    !isInt(tribe, 0, 2) ||
    !isTier(tier) ||
    !isClanIndex(clan, clans) ||
    !isCount(flags)
  ) {
    return null;
  }
  return [key, tribe, tier, clan, flags];
}

function parseRoster(value: unknown): MapRosterWire[] | null {
  if (value === null) {
    return null;
  }
  if (!Array.isArray(value) || value.length > MAP_ROSTER_MAX_CELL_DENS) {
    return null;
  }
  const roster: MapRosterWire[] = [];
  for (const entry of value) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      typeof entry[0] !== "string" ||
      !PREFIX_RE.test(entry[0]) ||
      !isInt(entry[1], 0, 2) ||
      !isTier(entry[2])
    ) {
      return null;
    }
    roster.push([entry[0], entry[1], entry[2]]);
  }
  return roster;
}

export function parseMapCloseTile(value: unknown): MapCloseTile | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const raw = value as Partial<MapCloseTile>;
  if (
    raw.v !== MAP_FILE_VERSION ||
    !isInt(raw.tx, 0, MAP_CLOSE_COLS - 1) ||
    !isInt(raw.ty, 0, MAP_CLOSE_ROWS - 1) ||
    !isInt(raw.ver, 0) ||
    !isClanList(raw.clans) ||
    !Array.isArray(raw.c)
  ) {
    return null;
  }
  const clans = raw.clans;
  const cells: MapCloseCellWire[] = [];
  for (const row of raw.c) {
    if (!Array.isArray(row) || row.length !== 12 || !parseCellHead(row, clans)) {
      return null;
    }
    const cell = row[0] as number;
    if (!cellInCloseTile(cell, raw.tx, raw.ty)) {
      return null;
    }
    if (!isInt(row[9], 0)) {
      return null;
    }
    if (!Array.isArray(row[10]) || row[10].length > MAP_TOP_DENS) {
      return null;
    }
    const top: MapCloseDenWire[] = [];
    for (const entry of row[10]) {
      const parsed = parseCloseDen(entry, clans);
      if (!parsed) {
        return null;
      }
      top.push(parsed);
    }
    const roster = parseRoster(row[11]);
    if (roster === null && row[11] !== null) {
      return null;
    }
    cells.push([
      cell,
      row[1] as number,
      row[2] as number,
      row[3] as number,
      row[4] as number,
      row[5] as number | null,
      row[6] as number,
      row[7] as number,
      row[8] as number,
      row[9],
      top,
      roster,
    ]);
  }
  return { v: 1, tx: raw.tx, ty: raw.ty, ver: raw.ver, clans, c: cells };
}

export function parseMapVillagePage(value: unknown): MapVillagePage | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const raw = value as Partial<MapVillagePage>;
  if (
    raw.v !== MAP_FILE_VERSION ||
    !isInt(raw.cell, 0, MAP_CELL_COUNT - 1) ||
    !isInt(raw.ward, 0) ||
    !isInt(raw.ver, 0) ||
    !isCount(raw.total) ||
    !isClanList(raw.clans) ||
    !Array.isArray(raw.d)
  ) {
    return null;
  }
  const clans = raw.clans;
  const dens: MapVillageDenWire[] = [];
  for (const entry of raw.d) {
    const parsed = parseCloseDen(entry, clans);
    if (!parsed) {
      return null;
    }
    dens.push(parsed);
  }
  return {
    v: 1,
    cell: raw.cell,
    ward: raw.ward,
    ver: raw.ver,
    total: raw.total,
    clans,
    d: dens,
  };
}

export function parseMapCuratedOwners(value: unknown): MapCuratedOwnersFile | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const raw = value as Partial<MapCuratedOwnersFile>;
  if (raw.v !== MAP_FILE_VERSION || !Array.isArray(raw.d)) {
    return null;
  }
  const dens: MapCuratedOwnerWire[] = [];
  for (const entry of raw.d) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      !isKey(entry[0]) ||
      entry[0].startsWith("wilds:") ||
      (entry[1] !== null && !isInt(entry[1], 0, 2)) ||
      !isTier(entry[2])
    ) {
      return null;
    }
    dens.push([entry[0], entry[1] as number | null, entry[2]]);
  }
  return { v: 1, d: dens };
}
