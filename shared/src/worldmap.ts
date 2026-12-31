import { parseWildDenKey } from "./den-key";
import { DOMAIN_BIOMES } from "./domains";
import { createRng } from "./rng";
import type { BiomeId } from "./types";

// The fixed world map (ADR-0028). Six biome continents generated procedurally
// from a seeded value-noise field, so every player sees the same world. Every
// function here is pure: same inputs, same output, on the client and the server.
// Coordinates are in tiles; (0, 0) is the top-left corner of the world.

export const WORLD_SEED = "wildweb-world-v1";
export const WORLD_WIDTH = 256;
export const WORLD_HEIGHT = 160;

/** Terrain codes stored per tile. Only LAND tiles can hold a den. */
export const TERRAIN = {
  deep: 0,
  ocean: 1,
  shallow: 2,
  beach: 3,
  land: 4,
  lake: 5,
} as const;

export type TerrainCode = (typeof TERRAIN)[keyof typeof TERRAIN];

/** Biome order used to encode a tile's biome as a byte (NO_BIOME for open sea). */
export const WORLD_BIOMES: readonly BiomeId[] = [
  "swamp",
  "bazaar",
  "caverns",
  "reef",
  "jungle",
  "highlands",
];
export const NO_BIOME = 255;

export interface Continent {
  biome: BiomeId;
  /** Centre in tiles. */
  cx: number;
  cy: number;
  /** Base half-width and half-height in tiles, before the coastline noise. */
  rx: number;
  ry: number;
}

// Laid out like the concept art: swamp, bazaar, caverns on top; reef, jungle,
// highlands below. Radii keep a sea strait between every pair even at the
// noise's widest coastline (|warp| <= COAST_WARP).
export const CONTINENTS: Readonly<Record<BiomeId, Continent>> = {
  swamp: { biome: "swamp", cx: 46, cy: 44, rx: 33, ry: 27 },
  bazaar: { biome: "bazaar", cx: 128, cy: 44, rx: 33, ry: 26 },
  caverns: { biome: "caverns", cx: 210, cy: 44, rx: 33, ry: 27 },
  reef: { biome: "reef", cx: 46, cy: 116, rx: 34, ry: 28 },
  jungle: { biome: "jungle", cx: 128, cy: 116, rx: 34, ry: 28 },
  highlands: { biome: "highlands", cx: 210, cy: 116, rx: 33, ry: 27 },
};

/** Coastline warp amplitude, land and beach thresholds of the continent field (exported for the Hub atlas, ADR-0044). */
export const COAST_WARP = 0.32;
export const LAND_EDGE = 0.86;
export const BEACH_EDGE = 0.8;
const SHALLOW_EDGE = 1.0;
const OCEAN_EDGE = 1.45;

export interface WorldTile {
  terrain: TerrainCode;
  /** The continent this tile belongs to, or null for open sea. */
  biome: BiomeId | null;
  /** 0-3 pixel-art variant, stable per tile. */
  variant: number;
  /** 0 = none, otherwise a biome feature drawn on the tile (tree, tent, crystal...). */
  feature: number;
}

export interface WorldMap {
  seed: string;
  width: number;
  height: number;
  terrain: Uint8Array;
  biome: Uint8Array;
  variant: Uint8Array;
  feature: Uint8Array;
}

/** FNV-1a 32-bit string hash (the world generator's salt hash). */
export function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Integer lattice hash to [0, 1). */
export function hash2(ix: number, iy: number, salt: number): number {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ salt;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Smoothstep-interpolated lattice value noise in [0, 1). */
export function valueNoise(x: number, y: number, salt: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash2(ix, iy, salt);
  const b = hash2(ix + 1, iy, salt);
  const c = hash2(ix, iy + 1, salt);
  const d = hash2(ix + 1, iy + 1, salt);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fy;
}

/** Fractal value noise in [0, 1); three octaves unless asked otherwise (the world uses three). */
export function fbm(x: number, y: number, salt: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave++) {
    sum += amp * valueNoise(x * freq, y * freq, salt + octave * 0x9e37);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

interface SeedSalts {
  coast: number[];
  detail: number;
  feature: number;
}

const saltCache = new Map<string, SeedSalts>();

function saltsFor(seed: string): SeedSalts {
  let salts = saltCache.get(seed);
  if (!salts) {
    salts = {
      coast: WORLD_BIOMES.map((biome) => hashString(`${seed}:coast:${biome}`)),
      detail: hashString(`${seed}:detail`),
      feature: hashString(`${seed}:feature`),
    };
    saltCache.set(seed, salts);
  }
  return salts;
}

/** Warped distance from a continent's centre: < LAND_EDGE is land. */
function continentField(
  continent: Continent,
  index: number,
  x: number,
  y: number,
  salts: SeedSalts,
): number {
  const dx = (x + 0.5 - continent.cx) / continent.rx;
  const dy = (y + 0.5 - continent.cy) / continent.ry;
  const distance = Math.sqrt(dx * dx + dy * dy);
  const warp = (fbm(x / 13, y / 13, salts.coast[index] ?? 0) - 0.5) * 2 * COAST_WARP;
  return distance - warp;
}

function inWorld(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < WORLD_WIDTH && y < WORLD_HEIGHT;
}

/**
 * Samples one tile of the world. Pure and cheap: placement and fog code call it
 * per tile without generating the whole map.
 */
export function sampleWorldTile(x: number, y: number, seed: string = WORLD_SEED): WorldTile {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  if (!inWorld(tx, ty)) {
    return { terrain: TERRAIN.deep, biome: null, variant: 0, feature: 0 };
  }
  const salts = saltsFor(seed);
  let best = Number.POSITIVE_INFINITY;
  let bestIndex = -1;
  for (let i = 0; i < WORLD_BIOMES.length; i++) {
    const continent = CONTINENTS[WORLD_BIOMES[i] as BiomeId];
    const field = continentField(continent, i, tx, ty, salts);
    if (field < best) {
      best = field;
      bestIndex = i;
    }
  }
  const biome = WORLD_BIOMES[bestIndex] as BiomeId;
  const variant = Math.floor(hash2(tx, ty, salts.detail) * 4);
  const detail = fbm(tx / 6, ty / 6, salts.detail ^ 0x5bd1);
  const roll = hash2(tx, ty, salts.feature);

  if (best >= LAND_EDGE) {
    const terrain =
      best < SHALLOW_EDGE ? TERRAIN.shallow : best < OCEAN_EDGE ? TERRAIN.ocean : TERRAIN.deep;
    return { terrain, biome: terrain === TERRAIN.deep ? null : biome, variant, feature: 0 };
  }

  // Reef is an archipelago: inside its coastline, only the high ground breaks the surface.
  if (biome === "reef" && best >= 0.18 && detail < 0.5) {
    return { terrain: TERRAIN.shallow, biome, variant, feature: roll < 0.08 ? 1 : 0 };
  }
  if (best >= BEACH_EDGE || (biome === "reef" && best >= 0.18 && detail < 0.56)) {
    return { terrain: TERRAIN.beach, biome, variant, feature: 0 };
  }
  // Inland water: swamp pools and highland lakes.
  if ((biome === "swamp" && detail > 0.66) || (biome === "highlands" && detail > 0.72)) {
    return { terrain: TERRAIN.lake, biome, variant, feature: roll < 0.15 ? 1 : 0 };
  }
  return { terrain: TERRAIN.land, biome, variant, feature: landFeature(biome, roll, detail) };
}

const FEATURE_CHANCE: Record<BiomeId, number> = {
  swamp: 0.18,
  bazaar: 0.06,
  caverns: 0.12,
  reef: 0.2,
  jungle: 0.42,
  highlands: 0.1,
};

function landFeature(biome: BiomeId, roll: number, detail: number): number {
  const chance =
    FEATURE_CHANCE[biome] * (biome === "jungle" || biome === "swamp" ? 0.5 + detail : 1);
  if (roll >= chance) {
    return 0;
  }
  // Two feature kinds per biome; which one depends on the roll.
  return roll < chance / 2 ? 1 : 2;
}

const worldCache = new Map<string, WorldMap>();

/** Generates (and caches) the whole tile grid for a seed. */
export function generateWorld(seed: string = WORLD_SEED): WorldMap {
  const cached = worldCache.get(seed);
  if (cached) {
    return cached;
  }
  const size = WORLD_WIDTH * WORLD_HEIGHT;
  const world: WorldMap = {
    seed,
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT,
    terrain: new Uint8Array(size),
    biome: new Uint8Array(size),
    variant: new Uint8Array(size),
    feature: new Uint8Array(size),
  };
  for (let y = 0; y < WORLD_HEIGHT; y++) {
    for (let x = 0; x < WORLD_WIDTH; x++) {
      const tile = sampleWorldTile(x, y, seed);
      const index = y * WORLD_WIDTH + x;
      world.terrain[index] = tile.terrain;
      world.biome[index] = tile.biome === null ? NO_BIOME : WORLD_BIOMES.indexOf(tile.biome);
      world.variant[index] = tile.variant;
      world.feature[index] = tile.feature;
    }
  }
  worldCache.set(seed, world);
  return world;
}

/** The continent a tile's land belongs to, or null for water or open sea. */
export function continentAt(x: number, y: number, seed: string = WORLD_SEED): BiomeId | null {
  const tile = sampleWorldTile(x, y, seed);
  return tile.terrain === TERRAIN.land || tile.terrain === TERRAIN.beach ? tile.biome : null;
}

/** True when a den can stand on this tile for this biome: dry inland ground of its continent. */
export function isDenGround(
  x: number,
  y: number,
  biome: BiomeId,
  seed: string = WORLD_SEED,
): boolean {
  const tile = sampleWorldTile(x, y, seed);
  return tile.terrain === TERRAIN.land && tile.biome === biome;
}

export interface MapPoint {
  /** Position in tiles (fractional: dens sit anywhere inside a tile). */
  x: number;
  y: number;
}

const PLACEMENT_TRIES = 96;

/**
 * Deterministic map position for any den key (a curated domain or a hashed
 * long-tail key) inside its biome's continent. Same key and biome, same spot,
 * for every player and the server. Always on dry land of that continent.
 */
export function placeDen(denKey: string, biome: BiomeId, seed: string = WORLD_SEED): MapPoint {
  const continent = CONTINENTS[biome];
  const rng = createRng(`den:v2:${seed}:${biome}:${denKey}`);
  const spanX = continent.rx * (1 + COAST_WARP);
  const spanY = continent.ry * (1 + COAST_WARP);
  for (let i = 0; i < PLACEMENT_TRIES; i++) {
    const x = continent.cx - spanX + rng.nextFloat() * spanX * 2;
    const y = continent.cy - spanY + rng.nextFloat() * spanY * 2;
    if (isDenGround(x, y, biome, seed)) {
      return { x, y };
    }
  }
  return nearestDenGround(continent, rng.nextFloat(), seed);
}

/** Fallback: walk outward from the centre in rings; first dry tile of the continent wins. */
function nearestDenGround(continent: Continent, jitter: number, seed: string): MapPoint {
  const cx = Math.floor(continent.cx);
  const cy = Math.floor(continent.cy);
  const maxRing = Math.ceil(Math.max(continent.rx, continent.ry) * (1 + COAST_WARP));
  for (let ring = 0; ring <= maxRing; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) {
          continue;
        }
        if (isDenGround(cx + dx, cy + dy, continent.biome, seed)) {
          return { x: cx + dx + jitter, y: cy + dy + 0.5 };
        }
      }
    }
  }
  throw new Error(`continent ${continent.biome} has no dry land for seed ${seed}`);
}

export interface Landmark {
  /** Curated registrable domain (its den key). */
  domain: string;
  biome: BiomeId;
  /** Fantasy name shown on the map. */
  name: string;
  /** Hand-picked tile position (tile centre is x + 0.5). */
  x: number;
  y: number;
}

// Curated headline sites as landmark cities at fixed, hand-picked spots. Every
// other curated site and every long-tail den is placed by placeDen.
export const LANDMARKS: readonly Landmark[] = [
  { domain: "cnn.com", biome: "swamp", name: "Bogwatch", x: 30, y: 30 },
  { domain: "bbc.co.uk", biome: "swamp", name: "Mirehaven", x: 60, y: 34 },
  { domain: "nytimes.com", biome: "swamp", name: "Inkfen", x: 38, y: 56 },
  { domain: "theguardian.com", biome: "swamp", name: "Reedcrown", x: 62, y: 56 },
  { domain: "amazon.com", biome: "bazaar", name: "Grand Souk", x: 128, y: 42 },
  { domain: "ebay.com", biome: "bazaar", name: "Haggler's Rest", x: 110, y: 30 },
  { domain: "etsy.com", biome: "bazaar", name: "Loomgate", x: 144, y: 34 },
  { domain: "aliexpress.com", biome: "bazaar", name: "Caravan Cross", x: 117, y: 56 },
  { domain: "github.com", biome: "caverns", name: "Forkdeep", x: 206, y: 40 },
  { domain: "stackoverflow.com", biome: "caverns", name: "Echo Vault", x: 190, y: 30 },
  { domain: "mozilla.org", biome: "caverns", name: "Embergrotto", x: 226, y: 34 },
  { domain: "npmjs.com", biome: "caverns", name: "Crate Hollow", x: 212, y: 58 },
  { domain: "reddit.com", biome: "reef", name: "Thousand Shoals", x: 46, y: 114 },
  { domain: "instagram.com", biome: "reef", name: "Glasslagoon", x: 33, y: 108 },
  { domain: "discord.com", biome: "reef", name: "Chorus Atoll", x: 64, y: 106 },
  { domain: "x.com", biome: "reef", name: "Chatter Key", x: 39, y: 131 },
  { domain: "youtube.com", biome: "jungle", name: "Canopy Throne", x: 128, y: 114 },
  { domain: "netflix.com", biome: "jungle", name: "Duskvine", x: 110, y: 104 },
  { domain: "twitch.tv", biome: "jungle", name: "Howler's Drum", x: 148, y: 106 },
  { domain: "spotify.com", biome: "jungle", name: "Songroot", x: 120, y: 130 },
  { domain: "wikipedia.org", biome: "highlands", name: "Lorepeak", x: 210, y: 112 },
  { domain: "khanacademy.org", biome: "highlands", name: "Slate Ridge", x: 192, y: 104 },
  { domain: "coursera.org", biome: "highlands", name: "Scholar's Ford", x: 228, y: 106 },
  { domain: "britannica.com", biome: "highlands", name: "Old Cairn", x: 204, y: 130 },
];

const LANDMARK_BY_DOMAIN: ReadonlyMap<string, Landmark> = new Map(
  LANDMARKS.map((landmark) => [landmark.domain, landmark]),
);

export function landmarkFor(domain: string): Landmark | null {
  return LANDMARK_BY_DOMAIN.get(domain) ?? null;
}

/**
 * Where a den is drawn on the map: its landmark city when it has one, otherwise
 * its deterministic placement inside its biome's continent.
 */
export function mapPositionFor(
  denKey: string,
  biome: BiomeId,
  seed: string = WORLD_SEED,
): MapPoint {
  const landmark = landmarkFor(denKey);
  if (landmark && landmark.biome === biome) {
    return { x: landmark.x + 0.5, y: landmark.y + 0.5 };
  }
  return placeDen(denKey, biome, seed);
}

/** Biome of a curated den key, or null when the key is not curated. */
export function curatedBiome(denKey: string): BiomeId | null {
  return Object.hasOwn(DOMAIN_BIOMES, denKey) ? (DOMAIN_BIOMES[denKey] ?? null) : null;
}

/**
 * Biome of any den key (ADR-0027): a curated domain's listed biome, or the biome
 * carried in a `wilds:<biome>:<hash>` key. Null for anything else.
 */
export function biomeOfDenKey(denKey: string): BiomeId | null {
  return curatedBiome(denKey) ?? parseWildDenKey(denKey)?.biome ?? null;
}

/**
 * Map position of a den by its key alone: landmark city or deterministic spot in
 * its biome's continent. Null for keys that are neither curated nor valid wild keys.
 * A wild den is placed by its full key, so every player (and the server) puts it
 * at the same spot without ever knowing the site's domain.
 */
export function denKeyPosition(denKey: string, seed: string = WORLD_SEED): MapPoint | null {
  const biome = biomeOfDenKey(denKey);
  return biome ? mapPositionFor(denKey, biome, seed) : null;
}
