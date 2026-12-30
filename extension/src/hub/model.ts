import {
  type BiomeId,
  biomeOfDenKey,
  type Landmark,
  landmarkFor,
  mapPositionFor,
  NO_BIOME,
  type PhaseId,
  TERRAIN,
  TRIBE_IDS,
  TRIBES,
  type TribeId,
  WORLD_BIOMES,
  type WorldMap,
} from "@wildweb/shared";
import type { StoredDenSnapshot } from "../dens";
import { FOG_CELL_TILES, type FogState, isRevealed, revealedCount } from "../fog";

// Pure view model for the Hub map (ADR-0028): den markers from the cached den
// snapshot, tribe territory aggregated into blocks, and the fog overlay. The
// Pixi layer only draws what these return.

export interface DenMarker {
  key: string;
  biome: BiomeId;
  tribe: TribeId;
  x: number;
  y: number;
  landmark: Landmark | null;
}

/**
 * Markers for every owned den in the snapshot. Keys are den keys (ADR-0027):
 * curated domains, or `wilds:<biome>:<hash>` whose biome is read from the key.
 * Anything else is skipped.
 */
export function denMarkers(snapshot: StoredDenSnapshot | null): DenMarker[] {
  if (!snapshot) {
    return [];
  }
  const markers: DenMarker[] = [];
  for (const [key, tribe] of Object.entries(snapshot.owners)) {
    const biome = biomeOfDenKey(key);
    if (!biome || !TRIBE_IDS.includes(tribe)) {
      continue;
    }
    const point = mapPositionFor(key, biome);
    markers.push({ key, biome, tribe, x: point.x, y: point.y, landmark: landmarkFor(key) });
  }
  return markers.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Territory is aggregated on the fog grid: one block = FOG_CELL_TILES tiles square. */
export const TERRITORY_BLOCK_TILES = FOG_CELL_TILES;
/** How far (in blocks) a den's influence reaches. */
export const TERRITORY_REACH = 3;

export interface TerritoryGrid {
  cols: number;
  rows: number;
  /** Per block: 0 = nobody, otherwise TRIBE_IDS index + 1. */
  owner: Uint8Array;
  /** Per block: 0-255, how strongly the leading tribe holds it. */
  strength: Uint8Array;
}

/** Each den spreads influence to nearby blocks; a block goes to the tribe with the most. Ties stay neutral. */
export function territoryGrid(markers: readonly DenMarker[], world: WorldMap): TerritoryGrid {
  const cols = Math.ceil(world.width / TERRITORY_BLOCK_TILES);
  const rows = Math.ceil(world.height / TERRITORY_BLOCK_TILES);
  const influence = TRIBE_IDS.map(() => new Float32Array(cols * rows));
  for (const marker of markers) {
    const tribeIndex = TRIBE_IDS.indexOf(marker.tribe);
    const layer = influence[tribeIndex];
    if (!layer) {
      continue;
    }
    const bc = Math.floor(marker.x / TERRITORY_BLOCK_TILES);
    const br = Math.floor(marker.y / TERRITORY_BLOCK_TILES);
    for (let dr = -TERRITORY_REACH; dr <= TERRITORY_REACH; dr++) {
      for (let dc = -TERRITORY_REACH; dc <= TERRITORY_REACH; dc++) {
        const c = bc + dc;
        const r = br + dr;
        if (c < 0 || r < 0 || c >= cols || r >= rows) {
          continue;
        }
        const distance = Math.sqrt(dc * dc + dr * dr);
        if (distance > TERRITORY_REACH) {
          continue;
        }
        const index = r * cols + c;
        layer[index] = (layer[index] ?? 0) + (1 - distance / (TERRITORY_REACH + 1));
      }
    }
  }
  const owner = new Uint8Array(cols * rows);
  const strength = new Uint8Array(cols * rows);
  for (let i = 0; i < cols * rows; i++) {
    let best = 0;
    let second = 0;
    let bestTribe = -1;
    for (let t = 0; t < influence.length; t++) {
      const value = influence[t]?.[i] ?? 0;
      if (value > best) {
        second = best;
        best = value;
        bestTribe = t;
      } else if (value > second) {
        second = value;
      }
    }
    if (bestTribe >= 0 && best > second) {
      owner[i] = bestTribe + 1;
      strength[i] = Math.round(Math.min(1, (best - second) / 1.5) * 255);
    }
  }
  return { cols, rows, owner, strength };
}

export function tribeAt(grid: TerritoryGrid, x: number, y: number): TribeId | null {
  const c = Math.floor(x / TERRITORY_BLOCK_TILES);
  const r = Math.floor(y / TERRITORY_BLOCK_TILES);
  if (c < 0 || r < 0 || c >= grid.cols || r >= grid.rows) {
    return null;
  }
  const code = grid.owner[r * grid.cols + c] ?? 0;
  return code === 0 ? null : (TRIBE_IDS[code - 1] ?? null);
}

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

const TRIBE_RGB = TRIBE_IDS.map((id) => hexToRgb(TRIBES[id].colour));

/** RGBA, one pixel per tile: tribe colour over that tribe's land, transparent elsewhere. */
export function territoryPixels(grid: TerritoryGrid, world: WorldMap): Uint8ClampedArray {
  const data = new Uint8ClampedArray(world.width * world.height * 4);
  for (let y = 0; y < world.height; y++) {
    for (let x = 0; x < world.width; x++) {
      const index = y * world.width + x;
      const terrain = world.terrain[index];
      if (
        world.biome[index] === NO_BIOME ||
        (terrain !== TERRAIN.land && terrain !== TERRAIN.beach && terrain !== TERRAIN.lake)
      ) {
        continue;
      }
      const block =
        Math.floor(y / TERRITORY_BLOCK_TILES) * grid.cols + Math.floor(x / TERRITORY_BLOCK_TILES);
      const code = grid.owner[block] ?? 0;
      const rgb = code === 0 ? undefined : TRIBE_RGB[code - 1];
      if (!rgb) {
        continue;
      }
      data[index * 4] = rgb[0];
      data[index * 4 + 1] = rgb[1];
      data[index * 4 + 2] = rgb[2];
      data[index * 4 + 3] = 45 + Math.round(((grid.strength[block] ?? 0) / 255) * 75);
    }
  }
  return data;
}

const FOG_RGB = [8, 12, 26] as const;
export const FOG_ALPHA = 196;

/**
 * RGBA, one pixel per tile: dark over unexplored cells, clear over revealed
 * ones, and a checkerboard dither on the dark side of each revealed edge so the
 * fog's border reads as pixel-art cloud rather than a hard grid.
 */
export function fogPixels(fog: FogState, width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const col = Math.floor(x / FOG_CELL_TILES);
      const row = Math.floor(y / FOG_CELL_TILES);
      if (isRevealed(fog, col, row)) {
        continue;
      }
      const nearRevealed =
        isRevealed(fog, Math.floor((x - 1) / FOG_CELL_TILES), row) ||
        isRevealed(fog, Math.floor((x + 1) / FOG_CELL_TILES), row) ||
        isRevealed(fog, col, Math.floor((y - 1) / FOG_CELL_TILES)) ||
        isRevealed(fog, col, Math.floor((y + 1) / FOG_CELL_TILES));
      const index = (y * width + x) * 4;
      data[index] = FOG_RGB[0];
      data[index + 1] = FOG_RGB[1];
      data[index + 2] = FOG_RGB[2];
      data[index + 3] = nearRevealed ? ((x + y) % 2 === 0 ? FOG_ALPHA : 90) : FOG_ALPHA;
    }
  }
  return data;
}

/** Share of the world's fog cells the player has revealed, 0-100, one decimal. */
export function exploredPercent(fog: FogState): number {
  return Math.round((revealedCount(fog) / (fog.cols * fog.rows)) * 1000) / 10;
}

/** Light over each continent by its phase (ADR-0034): RGB and alpha 0-255. Day is clear. */
export const PHASE_TINT: Readonly<Record<PhaseId, readonly [number, number, number, number]>> = {
  dawn: [255, 170, 110, 46],
  day: [0, 0, 0, 0],
  dusk: [150, 60, 120, 70],
  night: [6, 10, 40, 135],
};

/**
 * RGBA, one pixel per tile: each continent's land and coast tinted by its
 * biome's phase (night darker, dawn warm, dusk violet). Open sea stays clear.
 */
export function skyPixels(
  world: WorldMap,
  phases: Readonly<Record<BiomeId, PhaseId>>,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(world.width * world.height * 4);
  const tints = WORLD_BIOMES.map((biome) => PHASE_TINT[phases[biome]]);
  for (let i = 0; i < world.width * world.height; i++) {
    const code = world.biome[i] ?? NO_BIOME;
    const tint = code === NO_BIOME ? undefined : tints[code];
    if (!tint || tint[3] === 0) {
      continue;
    }
    data[i * 4] = tint[0];
    data[i * 4 + 1] = tint[1];
    data[i * 4 + 2] = tint[2];
    data[i * 4 + 3] = tint[3];
  }
  return data;
}
