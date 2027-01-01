// Fog of war as a dithered veil (ADR-0074), shared by the World, Region and
// Close painters. Unexplored land stays readable underneath: the coastline and
// the biome's ground show through an ordered-dither veil (about 55-70% cover)
// tinted faintly toward the biome, so a fresh map still shows its continents.
// Open water gets only a flat, thin darkening, so sea reads as sea and never
// as the fog's texture. Everything is a pure function of the explored field and
// the world seed (deterministic, painted once per fog change).
import { WORLD_HEIGHT, WORLD_WIDTH } from "@wildweb/shared";
import { fbm, hashString, sstep } from "./noise";
import { hex, mix, type PixBuf, type RGB } from "./pix";
import { sampleLand } from "./terrain";

/** Explored share per fog cell, row-major (1 = explored), as `fogField` builds it. */
export interface ExploredField {
  cols: number;
  rows: number;
  cellTiles: number;
  explored: Float32Array | number[];
}

/** Bilinear explored share at a world point (tiles). */
export function exploredAt(field: ExploredField, x: number, y: number): number {
  const gx = x / field.cellTiles - 0.5;
  const gy = y / field.cellTiles - 0.5;
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gy);
  const fx = gx - c0;
  const fy = gy - r0;
  const at = (c: number, r: number): number =>
    c < 0 || r < 0 || c >= field.cols || r >= field.rows
      ? 0
      : (field.explored[r * field.cols + c] as number);
  return (
    at(c0, r0) * (1 - fx) * (1 - fy) +
    at(c0 + 1, r0) * fx * (1 - fy) +
    at(c0, r0 + 1) * (1 - fx) * fy +
    at(c0 + 1, r0 + 1) * fx * fy
  );
}

/** Raw fog depth (0 explored .. 1 unexplored), before edge noise: the map's rim always fogs. */
export function fogDepth(field: ExploredField, x: number, y: number): number {
  const edge = Math.min(x, y, WORLD_WIDTH - x, WORLD_HEIGHT - y);
  return Math.max(1 - sstep(2, 26, edge), 1 - sstep(0.1, 0.75, exploredAt(field, x, y)));
}

// 4x4 Bayer matrix, normalised to (0, 1).
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
export const bayer = (ax: number, ay: number): number => BAYER[(ay & 3) * 4 + (ax & 3)]!;

/** Veil colours: a dusk navy on land (tinted per biome), a deep blue on water. */
export const VEIL_LAND = hex("#262f52");
export const VEIL_WATER = hex("#141d3a");
/** Rim of a cloud bank where the veil begins (World/Region). */
export const VEIL_RIM = hex("#8a9cc8");
// Faint biome tints, in WORLD_BIOMES order (swamp, bazaar, caverns, reef, jungle, highlands).
const BIOME_TINT: readonly RGB[] = [
  hex("#4f6a48"),
  hex("#a07c4c"),
  hex("#5e4c78"),
  hex("#3f8c8a"),
  hex("#3c7040"),
  hex("#78826a"),
];
const TINT = 0.2;
/** Alpha of the veil's dense and sparse pixels on land, and of the flat wash on water. */
export const VEIL_DENSE = 0.86;
export const VEIL_SPARSE = 0.42;
export const VEIL_WATER_ALPHA = 0.34;
/** Share of dense pixels at full depth (before the slow mist banding). */
const DENSE_SHARE = 0.5;
const S_MIST = hashString("atlas:fog:mist");
const S_EDGE = hashString("atlas:fog:edge");

/** Depth with a little noise on the fog's edge, so the border wanders instead of following cells. */
export function veilDepth(field: ExploredField, x: number, y: number, scale: number): number {
  return fogDepth(field, x, y) + (fbm(x / (5 * scale), y / (4 * scale), S_EDGE, 3) - 0.5) * 0.4;
}

/** How strongly the veil applies at a depth: 0 outside the fog, 1 well inside. */
export const veilStrength = (depth: number): number => sstep(0.42, 0.72, depth);

// Precomputed veil colours per continent: [dense, sparse].
const TINTS: readonly (readonly [RGB, RGB])[] = BIOME_TINT.map((b) => {
  const t = mix(VEIL_LAND, b, TINT);
  return [t, mix(t, VEIL_WATER, 0.25)] as const;
});

/**
 * Land mask and continent index for a chunk, sampled every `step` art pixels
 * (nearest), so the veil follows the painted coastline at a fraction of the
 * terrain painter's cost. Seed-only, so each worker keeps recent chunks.
 */
const landCache = new Map<string, { land: Uint8Array; bi: Uint8Array; n: number; step: number }>();
const LAND_CACHE_MAX = 96;
export function landGrid(
  ox: number,
  oy: number,
  size: number,
  A: number,
  step: number,
): { land: Uint8Array; bi: Uint8Array; n: number; step: number } {
  const key = `${A}:${ox}:${oy}:${size}:${step}`;
  const hit = landCache.get(key);
  if (hit) {
    landCache.delete(key);
    landCache.set(key, hit);
    return hit;
  }
  const n = Math.ceil(size / step);
  const land = new Uint8Array(n * n);
  const bi = new Uint8Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const s = sampleLand((ox + i * step + step / 2) / A, (oy + j * step + step / 2) / A);
      land[j * n + i] = s.land ? 1 : 0;
      bi[j * n + i] = s.bi;
    }
  const g = { land, bi, n, step };
  landCache.set(key, g);
  if (landCache.size > LAND_CACHE_MAX) landCache.delete(landCache.keys().next().value as string);
  return g;
}

/** A coarse grid of a smooth field over a chunk (plus a pad), read back bilinearly. */
function coarse(
  ox: number,
  oy: number,
  size: number,
  pad: number,
  step: number,
  fn: (ax: number, ay: number) => number,
): (x: number, y: number) => number {
  const n = Math.ceil((size + pad * 2) / step) + 2;
  const g = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) g[j * n + i] = fn(ox - pad + i * step, oy - pad + j * step);
  return (x, y) => {
    const gx = Math.max(0, Math.min(n - 1.001, (x + pad) / step));
    const gy = Math.max(0, Math.min(n - 1.001, (y + pad) / step));
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const fx = gx - i;
    const fy = gy - j;
    const a = g[j * n + i]!;
    const b = g[j * n + i + 1]!;
    const c = g[(j + 1) * n + i]!;
    const d = g[(j + 1) * n + i + 1]!;
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  };
}

/**
 * Paints the veil over a chunk buffer at art scale A (art px per tile) and
 * returns its depth sampler in chunk-local art px (pad included), or null when
 * no fog reaches the chunk. `scale` sets the edge noise size per level.
 */
export function paintVeil(
  buf: PixBuf,
  field: ExploredField,
  A: number,
  scale: number,
  landStep: number,
  gridStep: number,
  pad: number,
): ((x: number, y: number) => number) | null {
  const { ox, oy, w } = buf;
  const depth = coarse(ox, oy, w, pad, gridStep, (ax, ay) =>
    veilDepth(field, ax / A, ay / A, scale),
  );
  let any = false;
  for (let y = -pad; y < w + pad && !any; y += gridStep)
    for (let x = -pad; x < w + pad; x += gridStep)
      if (depth(x, y) > 0.4) {
        any = true;
        break;
      }
  if (!any) return null;
  const mist = coarse(
    ox,
    oy,
    w,
    0,
    gridStep,
    (ax, ay) => (fbm(ax / A / 6, ay / A / 3.5, S_MIST, 2) - 0.5) * 0.16,
  );
  const g = landGrid(ox, oy, w, A, landStep);
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const k = veilStrength(depth(x, y));
      if (k <= 0.01) continue;
      const gi = Math.floor(y / landStep) * g.n + Math.floor(x / landStep);
      if (g.land[gi] !== 1) {
        buf.set(ox + x, oy + y, VEIL_WATER, VEIL_WATER_ALPHA * k);
        continue;
      }
      const dense = bayer(ox + x, oy + y) < DENSE_SHARE + mist(x, y);
      const t = TINTS[g.bi[gi]!] ?? TINTS[0]!;
      buf.set(ox + x, oy + y, dense ? t[0] : t[1], (dense ? VEIL_DENSE : VEIL_SPARSE) * k);
    }
  return depth;
}
