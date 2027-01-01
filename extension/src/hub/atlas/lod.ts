// Zoom levels, chunk maths and zoom stops for the painted atlas (ADR-0044).
// The camera's zoom is in screen pixels per world tile. Each level of detail
// (LOD) is painted at a fixed number of art pixels per tile and shown scaled,
// so zooming in brings new detail instead of bigger blocks.
import { WORLD_HEIGHT, WORLD_WIDTH } from "@wildweb/shared";

export type Lod = 0 | 1 | 2;
export const LOD_NAMES = ["world", "region", "close"] as const;
export type LodName = (typeof LOD_NAMES)[number];

/** Art pixels per world tile at each LOD. */
export const ART_PX: Readonly<Record<Lod, number>> = { 0: 3, 1: 8, 2: 40 };
/** Chunk edge in art pixels: painted, cached and uploaded one chunk at a time. */
export const CHUNK = 256;

/** Zoom (screen px per tile) at which each LOD takes over. */
export const REGION_FROM = 12;
export const CLOSE_FROM = 50;
export const MAX_ZOOM = 160;
/** Where the +/- buttons and the level rail stop: whole art-pixel scales, so pixels stay square. */
export const ZOOM_STOPS: readonly number[] = [6, 9, 16, 24, 32, 80, 120, 160];
/** The rail's three levels. */
export const LEVEL_ZOOM: Readonly<Record<LodName, number>> = { world: 6, region: 16, close: 80 };

export function lodForZoom(zoom: number): Lod {
  return zoom >= CLOSE_FROM ? 2 : zoom >= REGION_FROM ? 1 : 0;
}

/** Screen pixels per art pixel for a zoom at its LOD. */
export function artScale(zoom: number): number {
  return zoom / ART_PX[lodForZoom(zoom)];
}

/** The nearest zoom with a whole art scale at the same LOD (used when the camera comes to rest). */
export function snapZoom(zoom: number, minZoom: number): number {
  const art = ART_PX[lodForZoom(zoom)];
  const scale = zoom / art;
  if (scale < 1.5 || zoom <= minZoom * 1.02) return zoom;
  const snapped = Math.round(scale) * art;
  return lodForZoom(snapped) === lodForZoom(zoom) ? Math.max(minZoom, snapped) : zoom;
}

/**
 * Level hysteresis: a level takes over at its threshold on the way in, but is
 * only given up below LOD_HYSTERESIS x that threshold on the way out, so a zoom
 * resting near a threshold never bounces between two levels (and re-fades).
 */
export const LOD_HYSTERESIS = 0.92;
export function lodWithHysteresis(zoom: number, current: Lod): Lod {
  const raw = lodForZoom(zoom);
  if (raw >= current) return raw;
  const from = current === 2 ? CLOSE_FROM : REGION_FROM;
  if (zoom >= from * LOD_HYSTERESIS) return current;
  return lodWithHysteresis(zoom, (current - 1) as Lod);
}

/** How far a resting zoom may be nudged to land on whole art pixels (fraction of the zoom). */
export const REST_NUDGE = 0.06;
/**
 * Where a wheel gesture comes to rest. It lands on whole art pixels only when
 * that is a small nudge in the gesture's own direction; it never moves back
 * toward where the gesture started, so a single wheel notch always sticks
 * (Mikey 2026-12-31: one notch zoomed, then sprang back).
 */
export function restZoom(zoom: number, startZoom: number, lod: Lod, minZoom: number): number {
  const art = ART_PX[lod];
  const scale = zoom / art;
  const dir = Math.sign(zoom - startZoom);
  if (dir === 0 || scale < 1.5 || zoom <= minZoom * 1.02) return zoom;
  const snapped = (dir > 0 ? Math.ceil(scale) : Math.floor(scale)) * art;
  if (Math.abs(snapped - zoom) / zoom > REST_NUDGE) return zoom;
  if (snapped > MAX_ZOOM || snapped < minZoom) return zoom;
  if (lodWithHysteresis(snapped, lod) !== lod) return zoom;
  return snapped;
}

/** Zoom factor for one wheel event: lines and pages normalised to pixels, a notch (100 px) = ~16%. */
export const WHEEL_RATE = 0.0015;
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 800 : deltaY;
  return Math.exp(-Math.max(-300, Math.min(300, px)) * WHEEL_RATE);
}

/** Next zoom stop in a direction (+1 in, -1 out), clamped to [minZoom, MAX_ZOOM]. */
export function nextZoomStop(zoom: number, dir: 1 | -1, minZoom: number): number {
  const stops = [minZoom, ...ZOOM_STOPS.filter((s) => s > minZoom * 1.05)];
  if (dir > 0) return stops.find((s) => s > zoom * 1.01) ?? MAX_ZOOM;
  const lower = stops.filter((s) => s < zoom * 0.99);
  return lower.length ? lower[lower.length - 1]! : minZoom;
}

export interface TileRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Chunk grid size for a LOD. */
export function chunkGrid(lod: Lod): { cols: number; rows: number } {
  return {
    cols: Math.ceil((WORLD_WIDTH * ART_PX[lod]) / CHUNK),
    rows: Math.ceil((WORLD_HEIGHT * ART_PX[lod]) / CHUNK),
  };
}

/** Chunks covering a rectangle of the world (in tiles), with `margin` extra chunks around it. */
export function chunksFor(lod: Lod, view: TileRect, margin = 0): { cx: number; cy: number }[] {
  const tilesPerChunk = CHUNK / ART_PX[lod];
  const { cols, rows } = chunkGrid(lod);
  const x0 = Math.max(0, Math.floor(view.x0 / tilesPerChunk) - margin);
  const y0 = Math.max(0, Math.floor(view.y0 / tilesPerChunk) - margin);
  const x1 = Math.min(cols - 1, Math.floor(view.x1 / tilesPerChunk) + margin);
  const y1 = Math.min(rows - 1, Math.floor(view.y1 / tilesPerChunk) + margin);
  const out: { cx: number; cy: number }[] = [];
  for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) out.push({ cx, cy });
  const mx = (view.x0 + view.x1) / 2 / tilesPerChunk;
  const my = (view.y0 + view.y1) / 2 / tilesPerChunk;
  // Centre first, so the middle of the screen fills in before the edges.
  return out.sort(
    (a, b) =>
      Math.hypot(a.cx + 0.5 - mx, a.cy + 0.5 - my) - Math.hypot(b.cx + 0.5 - mx, b.cy + 0.5 - my),
  );
}

export function chunkKey(layer: string, lod: Lod, cx: number, cy: number): string {
  return `${layer}:${lod}:${cx}:${cy}`;
}
