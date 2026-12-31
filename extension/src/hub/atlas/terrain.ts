// Continuous version of the world generator's continent field (ADR-0044).
// Sampled at a tile centre with fineAmp = 0 it gives the same land/sea/biome
// answer as sampleWorldTile (a test checks every tile); between centres it
// interpolates smoothly, and a low-amplitude fine octave turns the blocky
// coastline into a fractal one. On top it derives elevation, moisture and
// micro texture for the painter.
import {
  BEACH_EDGE,
  type BiomeId,
  COAST_WARP,
  CONTINENTS,
  LAND_EDGE,
  WORLD_BIOMES,
  WORLD_SEED,
} from "@wildweb/shared";
import { clamp, fbm, hashString, ridged, sstep } from "./noise";

export { BEACH_EDGE, LAND_EDGE };

export interface Sample {
  /** Warped distance from the nearest continent's centre: < LAND_EDGE is land. */
  f: number;
  /** Index into WORLD_BIOMES of the nearest continent. */
  bi: number;
  land: boolean;
  lake: boolean;
  reefWater: boolean;
  /** Elevation 0..1 on land. */
  h: number;
  /** Low-frequency moisture 0..1. */
  moist: number;
  /** High-frequency surface texture 0..1. */
  micro: number;
  /** Ridge (mountain) strength 0..1. */
  mtn: number;
}

interface Salts {
  coast: number[];
  detail: number;
  fine: number;
  ridge: number;
  moist: number;
  micro: number;
}
const saltCache = new Map<string, Salts>();
function salts(seed: string): Salts {
  let s = saltCache.get(seed);
  if (!s) {
    s = {
      coast: WORLD_BIOMES.map((b) => hashString(`${seed}:coast:${b}`)),
      detail: hashString(`${seed}:detail`),
      fine: hashString(`${seed}:atlas:fine`),
      ridge: hashString(`${seed}:atlas:ridge`),
      moist: hashString(`${seed}:atlas:moist`),
      micro: hashString(`${seed}:atlas:micro`),
    };
    saltCache.set(seed, s);
  }
  return s;
}

const CONTS = WORLD_BIOMES.map((b) => CONTINENTS[b]);

/** Samples the world at continuous tile coordinates (tile (x, y) has its centre at x + 0.5). */
export function sample(px: number, py: number, fineAmp = 1, seed: string = WORLD_SEED): Sample {
  const S = salts(seed);
  let best = Number.POSITIVE_INFINITY;
  let bi = 0;
  const wx = (px - 0.5) / 13;
  const wy = (py - 0.5) / 13;
  for (let i = 0; i < CONTS.length; i++) {
    const c = CONTS[i]!;
    const dx = (px - c.cx) / c.rx;
    const dy = (py - c.cy) / c.ry;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist - COAST_WARP > best) continue;
    const v = dist - (fbm(wx, wy, S.coast[i]!) - 0.5) * 2 * COAST_WARP;
    if (v < best) {
      best = v;
      bi = i;
    }
  }
  const fine = fineAmp === 0 ? 0 : (fbm(px / 2.3, py / 2.3, S.fine, 3) - 0.5) * 0.07 * fineAmp;
  const f = best + fine;
  const biome = WORLD_BIOMES[bi] as BiomeId;
  const detail = fbm((px - 0.5) / 6, (py - 0.5) / 6, S.detail ^ 0x5bd1);
  let land = f < LAND_EDGE;
  let reefWater = false;
  let lake = false;
  if (land && biome === "reef" && best >= 0.18 && detail < 0.5 + fine * 0.6) {
    land = false;
    reefWater = true;
  }
  if (
    land &&
    f < BEACH_EDGE &&
    ((biome === "swamp" && detail > 0.66 - fine * 0.5) ||
      (biome === "highlands" && detail > 0.72 - fine * 0.5))
  ) {
    land = false;
    lake = true;
  }
  const moist = fbm(px / 9, py / 9, S.moist, 3);
  const micro = fbm(px * 1.7, py * 1.7, S.micro, 2);
  let h = 0;
  let mtn = 0;
  const inland = sstep(LAND_EDGE, 0.15, f);
  const r = ridged(px / 11, py / 11, S.ridge + bi * 77, 4);
  switch (biome) {
    case "highlands":
      mtn = sstep(0.42, 0.85, r) * sstep(0.0, 0.5, inland);
      h = 0.18 + 0.25 * inland + 0.6 * mtn;
      break;
    case "caverns":
      mtn = sstep(0.38, 0.8, r) * sstep(0.0, 0.4, inland);
      h = 0.2 + 0.25 * inland + 0.55 * mtn;
      break;
    case "jungle":
      mtn = sstep(0.6, 0.95, r) * sstep(0.2, 0.7, inland) * 0.7;
      h = 0.15 + 0.35 * inland + 0.4 * mtn;
      break;
    case "bazaar": {
      const dune = Math.sin(px * 0.9 + fbm(px / 4, py / 4, S.moist + 9) * 9) * 0.5 + 0.5;
      mtn = sstep(0.7, 0.95, r) * sstep(0.3, 0.8, inland) * 0.5;
      h = 0.15 + 0.3 * inland + 0.12 * dune * inland + 0.3 * mtn;
      break;
    }
    case "swamp":
      h = 0.1 + 0.15 * inland + 0.06 * micro;
      break;
    case "reef":
      h = 0.12 + 0.3 * sstep(0.5, 0.62, 1 - detail) + 0.1 * inland;
      break;
  }
  return { f, bi, land, lake, reefWater, h: clamp(h), moist, micro, mtn };
}

export function biomeAt(px: number, py: number): BiomeId {
  return WORLD_BIOMES[sample(px, py, 0).bi] as BiomeId;
}
