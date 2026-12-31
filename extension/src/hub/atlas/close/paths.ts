// Close-view geometry for rivers and roads (ADR-0049): roads meander gently
// (a smooth displacement field, so roads that share a point stay joined),
// and both are drawn from distance fields so junctions, banks and edges are
// clean outlined shapes instead of stamped discs.
import type { AtlasFeatures, Pt, River, Road } from "../features";
import { fbm, hashString } from "../noise";
import { sample } from "../terrain";

const S_MX = hashString("close:meander:x");
const S_MY = hashString("close:meander:y");
/** Meander amplitude in tiles. */
const AMP = 0.55;

function displace(p: Pt): Pt {
  const dx = (fbm(p.x / 2.3, p.y / 2.3, S_MX, 2) - 0.5) * 2 * AMP;
  const dy = (fbm(p.x / 2.3, p.y / 2.3, S_MY, 2) - 0.5) * 2 * AMP;
  const q = { x: p.x + dx, y: p.y + dy };
  // Never push a road into the water.
  return sample(q.x, q.y, 1).land ? q : p;
}

const meandered = new WeakMap<Road, Pt[]>();

/** A road's Close-view polyline: resampled every quarter tile and meandered. */
export function closeRoadPts(r: Road): Pt[] {
  let pts = meandered.get(r);
  if (pts) return pts;
  pts = [];
  for (let k = 0; k < r.pts.length - 1; k++) {
    const a = r.pts[k]!;
    const b = r.pts[k + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.25));
    for (let s = 0; s < n; s++) {
      const t = s / n;
      const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      // Endpoints (landmarks, harbours) stay put.
      pts.push(k === 0 && s === 0 ? p : r.kind === "ferry" ? p : displace(p));
    }
  }
  const last = r.pts[r.pts.length - 1];
  if (last) pts.push(last);
  meandered.set(r, pts);
  return pts;
}

const S_RX = hashString("close:river:x");
const S_RY = hashString("close:river:y");
const riverBends = new WeakMap<River, Pt[]>();

/**
 * A river's Close-view course: the seed course bent by a smooth field (up to
 * about 0.75 tiles), easing to nothing at its source and mouth, so long
 * straight reaches wind like water instead of running like a pipe.
 */
export function closeRiverPts(rv: River): Pt[] {
  let pts = riverBends.get(rv);
  if (pts) return pts;
  const src = rv.pts;
  // Length along the course, for the easing at both ends.
  const along: number[] = [0];
  for (let k = 1; k < src.length; k++)
    along.push(along[k - 1]! + Math.hypot(src[k]!.x - src[k - 1]!.x, src[k]!.y - src[k - 1]!.y));
  const total = along[along.length - 1] ?? 0;
  pts = src.map((p, k) => {
    const ease = Math.min(1, along[k]! / 1.5, (total - along[k]!) / 1.5);
    if (ease <= 0) return p;
    const amp = 0.75 * ease;
    const q = {
      x: p.x + (fbm(p.x / 2.6, p.y / 2.6, S_RX, 2) - 0.5) * 2 * amp,
      y: p.y + (fbm(p.x / 2.6, p.y / 2.6, S_RY, 2) - 0.5) * 2 * amp,
    };
    return sample(q.x, q.y, 1).land ? q : p;
  });
  riverBends.set(rv, pts);
  return pts;
}

/** River radius in art px at a fraction t along it (source 0 .. mouth 1). */
export function riverRadius(rv: River, t: number): number {
  return (rv.biome === "swamp" ? 6 : 5) + t * 9;
}

/** Road half-width in art px. */
export function roadHalf(r: Road): number {
  return r.kind === "track" ? 4 : 6;
}

export interface Field {
  /** Signed distance to the shape's edge in art px (negative inside). */
  d: Float32Array;
  /** Radius of the nearest segment (rivers) or tangent angle (roads). */
  aux: Float32Array;
  ox: number;
  oy: number;
  w: number;
  h: number;
}

function newField(ox: number, oy: number, w: number, h: number): Field {
  return { d: new Float32Array(w * h).fill(1e9), aux: new Float32Array(w * h), ox, oy, w, h };
}

function stampSegments(
  fl: Field,
  pts: readonly Pt[],
  A: number,
  radius: (k: number) => number,
  auxOf: (k: number, r: number, ang: number) => number,
  tags?: Uint8Array,
  tag = 0,
): void {
  const reach = 8;
  for (let k = 0; k < pts.length - 1; k++) {
    const ax = pts[k]!.x * A;
    const ay = pts[k]!.y * A;
    const bx = pts[k + 1]!.x * A;
    const by = pts[k + 1]!.y * A;
    const r = radius(k);
    const x0 = Math.max(fl.ox, Math.floor(Math.min(ax, bx) - r - reach));
    const x1 = Math.min(fl.ox + fl.w - 1, Math.ceil(Math.max(ax, bx) + r + reach));
    const y0 = Math.max(fl.oy, Math.floor(Math.min(ay, by) - r - reach));
    const y1 = Math.min(fl.oy + fl.h - 1, Math.ceil(Math.max(ay, by) + r + reach));
    if (x0 > x1 || y0 > y1) continue;
    const dx = bx - ax;
    const dy = by - ay;
    const L = dx * dx + dy * dy;
    const ang = Math.atan2(dy, dx);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
        const d = Math.hypot(px - ax - dx * t, py - ay - dy * t) - r;
        const i = (y - fl.oy) * fl.w + (x - fl.ox);
        if (d < fl.d[i]!) {
          fl.d[i] = d;
          fl.aux[i] = auxOf(k, r, ang);
          if (tags) tags[i] = tag;
        }
      }
  }
}

function nearBox(pts: readonly Pt[], x0: number, y0: number, x1: number, y1: number): boolean {
  for (const p of pts) if (p.x >= x0 && p.y >= y0 && p.x <= x1 && p.y <= y1) return true;
  return false;
}

/** River distance field over an art-px rectangle (aux = river radius). */
export function riverField(
  f: AtlasFeatures,
  A: number,
  ox: number,
  oy: number,
  w: number,
  h: number,
): Field {
  const fl = newField(ox, oy, w, h);
  const m = 1.2;
  for (const rv of f.rivers) {
    const pts = closeRiverPts(rv);
    if (!nearBox(pts, ox / A - m, oy / A - m, (ox + w) / A + m, (oy + h) / A + m)) continue;
    const n = pts.length;
    stampSegments(
      fl,
      pts,
      A,
      (k) => riverRadius(rv, k / n),
      (_k, r) => r,
    );
  }
  return fl;
}

/** Road distance field (aux = tangent angle; ferries excluded). Also returns track flags. */
export function roadField(
  f: AtlasFeatures,
  A: number,
  ox: number,
  oy: number,
  w: number,
  h: number,
  spurs: readonly (readonly Pt[])[] = [],
  spurHalf = 3,
  trails: readonly (readonly Pt[])[] = [],
  trailHalf = 2,
): Field & { track: Uint8Array } {
  const fl = newField(ox, oy, w, h);
  const track = new Uint8Array(w * h);
  const m = 1.2;
  // Den trails (tag 2, ADR-0066), then lair footpaths (drawn like tracks), so a
  // road wins where they join.
  for (const pts of trails)
    stampSegments(
      fl,
      pts,
      A,
      () => trailHalf,
      (_k, _r, ang) => ang,
      track,
      2,
    );
  for (const pts of spurs)
    stampSegments(
      fl,
      pts,
      A,
      () => spurHalf,
      (_k, _r, ang) => ang,
      track,
      1,
    );
  for (const r of f.roads) {
    if (r.kind === "ferry") continue;
    if (!nearBox(r.pts, ox / A - 12, oy / A - 12, (ox + w) / A + 12, (oy + h) / A + 12)) continue;
    const pts = closeRoadPts(r);
    if (!nearBox(pts, ox / A - m, oy / A - m, (ox + w) / A + m, (oy + h) / A + m)) continue;
    stampSegments(
      fl,
      pts,
      A,
      () => roadHalf(r),
      (_k, _r, ang) => ang,
      track,
      r.kind === "track" ? 1 : 0,
    );
  }
  return Object.assign(fl, { track });
}
