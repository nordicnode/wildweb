import { hashSeedString } from "./rng";
import type { BiomeId } from "./types";
import { CONTINENTS, sampleWorldTile, TERRAIN, WORLD_SEED } from "./worldmap";

// Shared route graph pieces (ADR-0524, living villages C4): the topology the
// atlas draws and the server prices must come from one code path, so the MST
// and the coast search live here. Nothing here knows a domain or a player.

export interface RoutePoint {
  x: number;
  y: number;
}

/** Minimum spanning tree (Prim) over points. Same edges in the same order every time. */
export function mst(pts: readonly RoutePoint[]): [number, number][] {
  if (pts.length < 2) return [];
  const inT = new Set([0]);
  const edges: [number, number][] = [];
  while (inT.size < pts.length) {
    let best = Number.POSITIVE_INFINITY;
    let bi = -1;
    let bj = -1;
    for (const i of inT)
      for (let j = 0; j < pts.length; j++)
        if (!inT.has(j)) {
          const d = Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y);
          if (d < best) {
            best = d;
            bi = i;
            bj = j;
          }
        }
    inT.add(bj);
    edges.push([bi, bj]);
  }
  return edges;
}

/** Land for route purposes: dry ground or beach, never open water. */
export function routeLandAt(x: number, y: number, seed: string = WORLD_SEED): boolean {
  const tile = sampleWorldTile(x, y, seed);
  return tile.terrain === TERRAIN.land || tile.terrain === TERRAIN.beach;
}

/**
 * Where a sea lane meets the coast of `from` on its way to `to`: walk from the
 * middle of the strait back towards our own centre, and the first land tile
 * wins. Falls back to the continent centre when the whole line is water.
 */
export function coastToward(
  from: BiomeId,
  to: BiomeId,
  isLand: (p: RoutePoint) => boolean = (p) => routeLandAt(p.x, p.y),
  step = 0.25,
): RoutePoint {
  const a = CONTINENTS[from];
  const b = CONTINENTS[to];
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const L = Math.hypot(dx, dy);
  for (let t = L / 2; t > 0; t -= step) {
    const p = { x: a.cx + (dx / L) * t, y: a.cy + (dy / L) * t };
    if (isLand(p)) return { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 };
  }
  return { x: a.cx, y: a.cy };
}

export interface CaravanOptions {
  seed: string;
  nowMs: number;
  count?: number;
  /** Tiles a caravan covers in an hour. */
  speedTilesPerHour?: number;
}

export interface CaravanPoint {
  /** 0..1 along the polyline in the direction of travel. */
  t: number;
  x: number;
  y: number;
  forward: boolean;
}

export const CARAVAN_SPEED_TILES_PER_HOUR = 0.6;

/** Length of a polyline in tiles. */
export function polylineLength(pts: readonly RoutePoint[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  }
  return total;
}

/** The point `distance` tiles along a polyline, clamped to its ends. */
export function pointAlong(pts: readonly RoutePoint[], distance: number): RoutePoint {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1 || distance <= 0) return { ...pts[0]! };
  let left = distance;
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const leg = Math.hypot(b.x - a.x, b.y - a.y);
    if (leg <= 0) continue;
    if (left <= leg) {
      const f = left / leg;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    left -= leg;
  }
  return { ...pts[pts.length - 1]! };
}

/**
 * Where the caravans on one route are at a moment: each one has a phase from
 * the seed and walks the polyline at a fixed pace from the clock alone, so
 * every viewer sees the same caravan in the same place and nothing is stored.
 */
export function caravanPositions(
  pts: readonly RoutePoint[],
  options: CaravanOptions,
): CaravanPoint[] {
  const length = polylineLength(pts);
  if (pts.length < 2 || length <= 0) return [];
  const count = Math.max(0, Math.trunc(options.count ?? 1));
  const speed = options.speedTilesPerHour ?? CARAVAN_SPEED_TILES_PER_HOUR;
  const hours = options.nowMs / 3_600_000;
  const out: CaravanPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const forward = i % 2 === 0;
    const phase = hashSeedString(`caravan:${options.seed}:${i}`) / 4294967296;
    const walked = phase * length + hours * speed;
    const wrapped = ((walked % length) + length) % length;
    const distance = forward ? wrapped : length - wrapped;
    const point = pointAlong(pts, distance);
    out.push({ t: distance / length, x: point.x, y: point.y, forward });
  }
  return out;
}
