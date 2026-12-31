// Shore clearance for Close-view roads, door paths and den trails (ADR-0072;
// Mikey 2026-12-31: roads and trails never overlap water, and keep a clear
// shore band). Still water (sea, lakes, reef water) gets a sandy or muddy
// rim up to 7 art px wide (close/ground.ts), so a path's drawn edge, outline
// included, stays at least SHORE_CLEAR px from any water pixel. Paths are
// routed clear of it rather than masked, so their edges stay whole. Rivers
// are not still water: roads cross them on plank bridges (close/roads.ts).
import type { Pt } from "../features";
import { ART_PX } from "../lod";
import { sample } from "../terrain";

/** Art px between a path's outer edge and the nearest still water: past the widest shore rim. */
export const SHORE_CLEAR = 8;
/** Art px between a road's outer edge and a river's edge away from a bridge: past its bank (under 4 px). */
export const BANK_CLEAR = 5;
/** Art px a path's distance-field edge reaches past its half-width (the outline, close/roads.ts). */
export const PATH_EDGE = 1.5;

/** Tiles a path's centre line keeps from still water, for a path of this half-width (art px). */
export function shoreGap(half: number): number {
  return (half + PATH_EDGE + SHORE_CLEAR) / ART_PX[2];
}

const RINGS = [
  [1 / 3, 8],
  [2 / 3, 12],
  [1, 16],
] as const;

/** Whether still water lies within r tiles of (x, y) (sampled on three rings; finer than the shore's wiggles). */
export function waterWithin(x: number, y: number, r: number): boolean {
  if (!sample(x, y, 1).land) return true;
  for (const [f, n] of RINGS)
    for (let k = 0; k < n; k++) {
      const a = ((k + f) / n) * Math.PI * 2;
      if (!sample(x + Math.cos(a) * r * f, y + Math.sin(a) * r * f, 1).land) return true;
    }
  return false;
}

/**
 * The point moved straight away from nearby still water until it is at least
 * r tiles clear (at most `reach` tiles), or the point unchanged when it is
 * already clear or no clear spot is that close (a thin spit). A pure function
 * of the point, so paths that share a point stay joined.
 */
export function awayFromWater(p: Pt, r: number, reach = 0.9): Pt {
  if (!waterWithin(p.x, p.y, r)) return p;
  // Away from the water: against the pull of every water sample on four rings.
  let vx = 0;
  let vy = 0;
  for (const f of [0.5, 1, 1.5, 2])
    for (let k = 0; k < 48; k++) {
      const a = ((k + f) / 48) * Math.PI * 2;
      if (!sample(p.x + Math.cos(a) * r * f, p.y + Math.sin(a) * r * f, 1).land) {
        vx -= Math.cos(a) / f;
        vy -= Math.sin(a) / f;
      }
    }
  const L = Math.hypot(vx, vy);
  if (L < 1e-6) return p;
  const at = (t: number): Pt => ({ x: p.x + (vx / L) * t, y: p.y + (vy / L) * t });
  // The first clear spot along that line, found to a tenth of an art pixel.
  let hi = -1;
  for (let t = 0.05; t <= reach + 1e-9; t += 0.05)
    if (!waterWithin(at(t).x, at(t).y, r)) {
      hi = t;
      break;
    }
  if (hi < 0) return p;
  let lo = hi - 0.05;
  while (hi - lo > 0.0025) {
    const m = (lo + hi) / 2;
    const q = at(m);
    if (waterWithin(q.x, q.y, r)) lo = m;
    else hi = m;
  }
  return at(hi);
}
