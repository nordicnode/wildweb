// Footpaths from lair doors to the road network (ADR-0049; Mikey 2026-12-30:
// roads must actually reach the buildings). Each hamlet lair and each den
// lair drawn up close gets a short worn path from its threshold to the
// nearest point on a road, bending out of the door first so it reads as
// leaving the lair. Shared by the roads layer (draws them) and the terrain
// (keeps trees off them), so both agree for the same den list.
import type { AtlasFeatures, Pt } from "../features";
import type { LairTier } from "../lairs/kit";
import { hamletLairs, LAIR_FOOT } from "../places";
import { sample } from "../terrain";
import { closeRiverPts, closeRoadPts, riverRadius } from "./paths";

/** A den lair on the page (world tiles). */
export interface SpurDen {
  x: number;
  y: number;
  tier: LairTier;
}

const MAX_REACH = 5; // tiles: farther lairs keep no path
const CELL = 4; // tiles per index cell

type Seg = { a: Pt; b: Pt };
type RiverPt = { p: Pt; r: number };
interface Index {
  segs: Map<number, Seg[]>;
  rivers: Map<number, RiverPt[]>;
  hamlets: Pt[][];
}
const cache = new WeakMap<AtlasFeatures, Index>();
const key = (i: number, j: number): number => i * 4096 + j;

function indexOf(f: AtlasFeatures): Index {
  let ix = cache.get(f);
  if (ix) return ix;
  const segs = new Map<number, Seg[]>();
  for (const r of f.roads) {
    if (r.kind === "ferry") continue;
    const pts = closeRoadPts(r);
    for (let k = 0; k < pts.length - 1; k++) {
      const seg = { a: pts[k]!, b: pts[k + 1]! };
      const i0 = Math.floor(Math.min(seg.a.x, seg.b.x) / CELL);
      const i1 = Math.floor(Math.max(seg.a.x, seg.b.x) / CELL);
      const j0 = Math.floor(Math.min(seg.a.y, seg.b.y) / CELL);
      const j1 = Math.floor(Math.max(seg.a.y, seg.b.y) / CELL);
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const kk = key(i, j);
          const l = segs.get(kk);
          if (l) l.push(seg);
          else segs.set(kk, [seg]);
        }
    }
  }
  const rivers = new Map<number, RiverPt[]>();
  for (const rv of f.rivers) {
    const pts = closeRiverPts(rv);
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k]!;
      const kk = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL));
      const e = { p, r: riverRadius(rv, k / pts.length) / 40 };
      const l = rivers.get(kk);
      if (l) l.push(e);
      else rivers.set(kk, [e]);
    }
  }
  ix = { segs, rivers, hamlets: [] };
  cache.set(f, ix);
  for (const p of f.places)
    for (const h of hamletLairs(p, f)) {
      const s = spurFor(f, ix, h.x, h.y, h.tier);
      if (s) ix.hamlets.push(s);
    }
  return ix;
}

function nearestOnRoads(ix: Index, p: Pt, ok: (q: Pt) => boolean): { q: Pt; d: number } | null {
  let best: { q: Pt; d: number } | null = null;
  const seen = new Set<Seg>();
  const i0 = Math.floor((p.x - MAX_REACH) / CELL);
  const i1 = Math.floor((p.x + MAX_REACH) / CELL);
  const j0 = Math.floor((p.y - MAX_REACH) / CELL);
  const j1 = Math.floor((p.y + MAX_REACH) / CELL);
  for (let i = i0; i <= i1; i++)
    for (let j = j0; j <= j1; j++)
      for (const sg of ix.segs.get(key(i, j)) ?? []) {
        if (seen.has(sg)) continue;
        seen.add(sg);
        const { a, b } = sg;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const L = dx * dx + dy * dy;
        const t = L > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0;
        const q = { x: a.x + dx * t, y: a.y + dy * t };
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if ((!best || d < best.d) && ok(q)) best = { q, d };
      }
  return best;
}

function wet(ix: Index, p: Pt): boolean {
  if (!sample(p.x, p.y, 1).land) return true;
  const ci = Math.floor(p.x / CELL);
  const cj = Math.floor(p.y / CELL);
  for (let i = ci - 1; i <= ci + 1; i++)
    for (let j = cj - 1; j <= cj + 1; j++)
      for (const e of ix.rivers.get(key(i, j)) ?? [])
        if (Math.abs(e.p.x - p.x) < 2 && Math.abs(e.p.y - p.y) < 2)
          if (Math.hypot(e.p.x - p.x, e.p.y - p.y) < e.r + 0.35) return true;
  return false;
}

function spurFor(_f: AtlasFeatures, ix: Index, x: number, y: number, tier: LairTier): Pt[] | null {
  const door = { x, y: y + 0.25 };
  // Only road points in front of the lair or well off to its side: a path
  // never runs through the building to a road behind it.
  const hw = LAIR_FOOT[tier].hw;
  const n = nearestOnRoads(ix, door, (q) => q.y >= door.y - 0.05 || Math.abs(q.x - x) >= hw + 0.6);
  if (!n || n.d < 0.45 || n.d > MAX_REACH) return null;
  // Quadratic curve: straight out of the door (south), then over to the road.
  // To a road behind and beside the lair: out of the door, then swing wide
  // round the corner (the control point sits in front, under the road point).
  const c =
    n.q.y >= door.y - 0.05
      ? { x: door.x, y: door.y + Math.min(1.2, n.d * 0.5) }
      : { x: n.q.x, y: door.y + 0.7 };
  const pts: Pt[] = [];
  const steps = Math.max(6, Math.ceil(n.d * 5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const p = {
      x: u * u * door.x + 2 * u * t * c.x + t * t * n.q.x,
      y: u * u * door.y + 2 * u * t * c.y + t * t * n.q.y,
    };
    if (wet(ix, p)) return null;
    pts.push(p);
  }
  return pts;
}

/** Every footpath whose lair is one of these dens or any hamlet near the box. */
export function lairSpurs(
  f: AtlasFeatures,
  dens: readonly SpurDen[],
  box: { x0: number; y0: number; x1: number; y1: number },
): Pt[][] {
  const c = indexOf(f);
  const m = MAX_REACH + 1;
  const inBox = (s: readonly Pt[]) =>
    s.some((p) => p.x > box.x0 - 1 && p.x < box.x1 + 1 && p.y > box.y0 - 1 && p.y < box.y1 + 1);
  const out = c.hamlets.filter(inBox);
  for (const d of dens) {
    if (d.x < box.x0 - m || d.x > box.x1 + m || d.y < box.y0 - m || d.y > box.y1 + m) continue;
    const s = spurFor(f, c, d.x, d.y, d.tier);
    if (s && inBox(s)) out.push(s);
  }
  return out;
}

/** Footpath half-width (art px). */
export const SPUR_HALF = 3;
