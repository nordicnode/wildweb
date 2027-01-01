import {
  type BiomeId,
  denPosition,
  isWildDenKey,
  type SiteInfo,
  siteKeyFor,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from "@wildweb/shared";
import type { KeyValueStore } from "./session";
import { rememberVisitedPlace } from "./visited-places";
import { cachedDenInfo } from "./wild-keys";

// Personal fog of war for the Hub map (ADR-0028). A REAL visit (ADR-0043: loaded
// page, ~20 s in the foreground) reveals a patch of the map around the site's
// spot. That spot comes from the site's den key when the device knows it (curated
// domain, or a wild key the server returned after an action and cached on the
// device), else from the on-device site key (public pepper, never sent). The
// revealed patches are kept ONLY in chrome.storage.local, as a fixed-size bitset of
// coarse map cells: no domain, URL, time or visit list is stored, and nothing is
// ever sent to the server. (The separate visited-places list, ADR-0077, keeps the
// player's own sites on the device so the Hub can show them; see visited-places.ts.)

export const FOG_KEY = "wildweb.fog";
export const FOG_VERSION = 2;
/** One fog cell covers FOG_CELL_TILES x FOG_CELL_TILES map tiles. */
export const FOG_CELL_TILES = 4;
export const FOG_COLS = Math.ceil(WORLD_WIDTH / FOG_CELL_TILES);
export const FOG_ROWS = Math.ceil(WORLD_HEIGHT / FOG_CELL_TILES);
const FOG_BYTES = Math.ceil((FOG_COLS * FOG_ROWS) / 8);
/** Upper bound on the stored record; anything larger is treated as corrupt and reset. */
export const FOG_MAX_STORED_CHARS = 1024;
/** Patch radius in cells: a curated site reveals a wider area than a deep-wilds den. */
export const FOG_REVEAL_RADIUS = 2;
export const FOG_LANDMARK_RADIUS = 3;

export interface FogState {
  cols: number;
  rows: number;
  bits: Uint8Array;
}

export interface StoredFog {
  v: number;
  cols: number;
  rows: number;
  /** Base64 of the bitset, row-major, one bit per cell. */
  cells: string;
}

export function emptyFog(): FogState {
  return { cols: FOG_COLS, rows: FOG_ROWS, bits: new Uint8Array(FOG_BYTES) };
}

export function isRevealed(fog: FogState, col: number, row: number): boolean {
  if (col < 0 || row < 0 || col >= fog.cols || row >= fog.rows) {
    return false;
  }
  const index = row * fog.cols + col;
  return ((fog.bits[index >> 3] ?? 0) & (1 << (index & 7))) !== 0;
}

function setRevealed(fog: FogState, col: number, row: number): boolean {
  const index = row * fog.cols + col;
  const byte = index >> 3;
  const mask = 1 << (index & 7);
  const current = fog.bits[byte] ?? 0;
  if (current & mask) {
    return false;
  }
  fog.bits[byte] = current | mask;
  return true;
}

/** Reveals a round patch of cells around a map point (in tiles). Returns true when anything changed. */
export function revealAround(fog: FogState, x: number, y: number, radius: number): boolean {
  const col = Math.floor(x / FOG_CELL_TILES);
  const row = Math.floor(y / FOG_CELL_TILES);
  let changed = false;
  for (let dr = -radius; dr <= radius; dr++) {
    for (let dc = -radius; dc <= radius; dc++) {
      const c = col + dc;
      const r = row + dr;
      if (c < 0 || r < 0 || c >= fog.cols || r >= fog.rows) {
        continue;
      }
      if (dc * dc + dr * dr > radius * radius + radius) {
        continue;
      }
      changed = setRevealed(fog, c, r) || changed;
    }
  }
  return changed;
}

export function revealedCount(fog: FogState): number {
  let count = 0;
  for (let row = 0; row < fog.rows; row++) {
    for (let col = 0; col < fog.cols; col++) {
      if (isRevealed(fog, col, row)) {
        count++;
      }
    }
  }
  return count;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function encodeFog(fog: FogState): StoredFog {
  return { v: FOG_VERSION, cols: fog.cols, rows: fog.rows, cells: toBase64(fog.bits) };
}

/** Decodes a stored record; anything malformed, oversized or from another grid size becomes empty fog. */
export function decodeFog(value: unknown): FogState {
  if (typeof value !== "object" || value === null) {
    return emptyFog();
  }
  const stored = value as Partial<StoredFog>;
  if (
    stored.v !== FOG_VERSION ||
    stored.cols !== FOG_COLS ||
    stored.rows !== FOG_ROWS ||
    typeof stored.cells !== "string" ||
    stored.cells.length > FOG_MAX_STORED_CHARS
  ) {
    return emptyFog();
  }
  const bits = fromBase64(stored.cells);
  if (!bits || bits.length !== FOG_BYTES) {
    return emptyFog();
  }
  return { cols: FOG_COLS, rows: FOG_ROWS, bits };
}

export async function readFog(store: KeyValueStore): Promise<FogState> {
  return decodeFog(await store.get(FOG_KEY));
}

/**
 * Records a visit to a den on the device: reveals the patch around the den's
 * map spot and writes the bitset only when it changed. Keys that are neither
 * curated nor valid wild keys reveal nothing.
 */
export async function recordDenVisit(
  store: KeyValueStore,
  denKey: string,
  biome?: BiomeId | null,
): Promise<boolean> {
  const point = denPosition(denKey, biome);
  if (!point) {
    return false;
  }
  const fog = await readFog(store);
  const radius = isWildDenKey(denKey) ? FOG_REVEAL_RADIUS : FOG_LANDMARK_RADIUS;
  if (!revealAround(fog, point.x, point.y, radius)) {
    return false;
  }
  await store.set(FOG_KEY, encodeFog(fog));
  return true;
}

/**
 * Records a real visit to a classified site: reveals around its cached den key,
 * or around its on-device site key when the den key is not known yet.
 */
export async function recordVisit(
  store: KeyValueStore,
  site: SiteInfo,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const cached = site.tier === "wilds" ? await cachedDenInfo(store, site.domain) : null;
  const key = cached?.key ?? (await siteKeyFor(site));
  const biome = cached?.biome ?? site.biome;
  // The site also becomes a place on the player's own map (ADR-0077): a separate,
  // capped on-device list, never sent; the fog bitset itself stays site-free.
  await rememberVisitedPlace(store, site, key, biome, nowMs).catch(() => false);
  return recordDenVisit(store, key, biome);
}

/** Serialises visit writes so two tab events never race on the same record. */
export function createVisitRecorder(store: KeyValueStore): (site: SiteInfo) => Promise<boolean> {
  let queue: Promise<unknown> = Promise.resolve();
  return (site) => {
    const next = queue.then(() => recordVisit(store, site));
    queue = next.catch(() => undefined);
    return next;
  };
}

/** Radius in cells of the patch always shown around the "you are here" pin (ADR-0074). */
export const FOG_HERE_RADIUS = 2;

/**
 * The fog as the Hub shows it (ADR-0074): the stored fog plus a patch around
 * the "you are here" pin, so the player's current spot is never under fog even
 * before a real visit is credited (or on a site that never counts). A copy, on
 * the device, never written back: the stored record keeps ADR-0043's rule.
 */
export function withHerePatch(fog: FogState, here: { x: number; y: number } | null): FogState {
  const shown: FogState = { cols: fog.cols, rows: fog.rows, bits: fog.bits.slice() };
  if (here) revealAround(shown, here.x, here.y, FOG_HERE_RADIUS);
  return shown;
}
