// Close-view geometry for rivers and roads (ADR-0049): roads meander gently
// (a smooth displacement field, so roads that share a point stay joined),
// and both are drawn from distance fields so junctions, banks and edges are
// clean outlined shapes instead of stamped discs.
import { LANDMARKS } from "@wildweb/shared";
import { type AtlasFeatures, LANDMARK_PORCH, type Pt, type River, type Road } from "../features";
import { fbm, hashString } from "../noise";
import { sample } from "../terrain";
import { awayFromWater, BANK_CLEAR, PATH_EDGE, shoreGap, waterWithin } from "./shore";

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

/**
 * The straight last stretch from a landmark's porch to its door is not
 * meandered, so it never wanders into the landmark's footprint (ADR-0078).
 */
function atLandmarkDoor(p: Pt): boolean {
  for (const l of LANDMARKS) {
    const dy = p.y - (l.y + 0.5);
    if (Math.abs(p.x - (l.x + 0.5)) < 1 && dy > -0.5 && dy < LANDMARK_PORCH + 0.6) return true;
  }
  return false;
}

const meandered = new WeakMap<Road, Pt[]>();
/**
 * Tiles every road point keeps from still water (ADR-0072): a highway's edge
 * plus a full shore band. One radius for tracks and highways, so a track that
 * joins a highway at a shared point is moved with it and stays joined.
 */
const ROAD_GAP = shoreGap(6) + 0.08;
/** Tiles between a road's centre line and a river's edge away from a crossing: its edge plus a full bank band. */
const ROAD_RIVER_GAP = (6 + PATH_EDGE + BANK_CLEAR) / 40 + 0.05;

type RiverSeg = { ax: number; ay: number; bx: number; by: number; r: number };
const riverIndex = new WeakMap<readonly River[], Map<number, RiverSeg[]>>();
/** What a road needs of the map to settle its Close-view course. */
type RiverWorld = { readonly rivers: readonly River[] };
const rkey = (i: number, j: number): number => i * 4096 + j;

function riverSegs(f: RiverWorld): Map<number, RiverSeg[]> {
  let ix = riverIndex.get(f.rivers);
  if (ix) return ix;
  ix = new Map();
  for (const rv of f.rivers) {
    const pts = closeRiverPts(rv);
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k]!;
      const b = pts[k + 1]!;
      const sg = { ax: a.x, ay: a.y, bx: b.x, by: b.y, r: riverRadius(rv, k / pts.length) / 40 };
      for (let i = Math.floor(Math.min(a.x, b.x)); i <= Math.floor(Math.max(a.x, b.x)); i++)
        for (let j = Math.floor(Math.min(a.y, b.y)); j <= Math.floor(Math.max(a.y, b.y)); j++) {
          const l = ix.get(rkey(i, j));
          if (l) l.push(sg);
          else ix.set(rkey(i, j), [sg]);
        }
    }
  }
  riverIndex.set(f.rivers, ix);
  return ix;
}

type RiverNear = { qx: number; qy: number; d: number; r: number };

/** The nearest river course to a point within a tile or so: where, how far, and its radius. */
function nearestRiver(p: Pt, f: RiverWorld): RiverNear | null {
  const ix = riverSegs(f);
  let best: RiverNear | null = null;
  for (let i = Math.floor(p.x) - 1; i <= Math.floor(p.x) + 1; i++)
    for (let j = Math.floor(p.y) - 1; j <= Math.floor(p.y) + 1; j++)
      for (const sg of ix.get(rkey(i, j)) ?? []) {
        const dx = sg.bx - sg.ax;
        const dy = sg.by - sg.ay;
        const L = dx * dx + dy * dy;
        const t =
          L > 0 ? Math.max(0, Math.min(1, ((p.x - sg.ax) * dx + (p.y - sg.ay) * dy) / L)) : 0;
        const qx = sg.ax + dx * t;
        const qy = sg.ay + dy * t;
        const d = Math.hypot(p.x - qx, p.y - qy);
        if (d - sg.r < (best ? best.d - best.r : Number.POSITIVE_INFINITY))
          best = { qx, qy, d, r: sg.r };
      }
  return best;
}

/** Whether a point's edge would reach a river's bank band. */
function byRiver(n: RiverNear | null): n is RiverNear {
  return !!n && n.d - n.r < ROAD_RIVER_GAP;
}

/**
 * A road point beside a river (not crossing it) moved straight out from the
 * river until its edge clears the bank band (ADR-0072).
 */
function awayFromRiver(p: Pt, n: RiverNear | null): Pt {
  if (!byRiver(n) || n.d < 1e-6) return p;
  const k = (n.r + ROAD_RIVER_GAP) / n.d;
  const q = { x: n.qx + (p.x - n.qx) * k, y: n.qy + (p.y - n.qy) * k };
  return sample(q.x, q.y, 1).land ? q : p;
}

/** A road's Close-view polyline: resampled every quarter tile and meandered. */
export function closeRoadPts(r: Road, f: RiverWorld): Pt[] {
  let pts = meandered.get(r);
  if (pts) return pts;
  pts = [];
  const raw: Pt[] = [];
  for (let k = 0; k < r.pts.length - 1; k++) {
    const a = r.pts[k]!;
    const b = r.pts[k + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.25));
    for (let s = 0; s < n; s++) {
      const t = s / n;
      raw.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  const last = r.pts[r.pts.length - 1];
  if (last) raw.push(last);
  if (r.kind === "ferry") {
    meandered.set(r, raw);
    return raw;
  }
  // Endpoints (landmarks, harbours) are not meandered; every point of a land
  // road keeps a clear shore band (ADR-0072). A stretch running beside a
  // river is moved off its bank, all but the few points that carry it over
  // the water on planks.
  const end = raw.length - 1;
  const disp = raw.map((p, k) => (k === 0 || k === end || atLandmarkDoor(p) ? p : displace(p)));
  const near = disp.map((p) => nearestRiver(p, f));
  const offBank = near.map(() => false);
  for (let k = 0; k <= end; ) {
    if (!byRiver(near[k]!)) {
      k++;
      continue;
    }
    let e = k;
    while (e + 1 <= end && byRiver(near[e + 1]!)) e++;
    // Where it crosses, the points over the water and one either side make
    // the bridge; the rest of the stretch still leaves the bank. A track that
    // ends on a bridge keeps its end there (it joins the road crossing).
    let c0 = e + 1;
    let c1 = k - 1;
    for (let i = k; i <= e; i++)
      if (near[i]!.d < near[i]!.r) {
        c0 = Math.min(c0, i - 1);
        c1 = Math.max(c1, i + 1);
      }
    for (let i = k; i <= e; i++)
      offBank[i] = (i < c0 || i > c1) && !((i === 0 || i === end) && near[i]!.d < near[i]!.r + 0.1);
    k = e + 1;
  }
  const settle = (p: Pt, bank: boolean): Pt =>
    awayFromWater(bank ? awayFromRiver(p, nearestRiver(p, f)) : p, ROAD_GAP);
  // Where two neighbours were moved apart (one each side of a headland),
  // points between them are settled too, so the road bends round instead of
  // cutting a long chord.
  const fill = (a: Pt, b: Pt, sa: Pt, sb: Pt, bank: boolean, depth: number): void => {
    if (depth === 0 || Math.hypot(sb.x - sa.x, sb.y - sa.y) <= 0.4) return;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const sm = settle(displace(m), bank);
    fill(a, m, sa, sm, bank, depth - 1);
    pts!.push(sm);
    fill(m, b, sm, sb, bank, depth - 1);
  };
  let prev = settle(disp[0]!, offBank[0]!);
  pts.push(prev);
  for (let k = 1; k <= end; k++) {
    const cur = settle(disp[k]!, offBank[k]!);
    fill(raw[k - 1]!, raw[k]!, prev, cur, offBank[k - 1]! && offBank[k]!, 3);
    pts.push(cur);
    prev = cur;
  }
  // Near the shore, ease out the little zigzags the push leaves (two light
  // passes), keeping each eased point clear; elsewhere the road is untouched.
  const shore = pts.map((p) => waterWithin(p.x, p.y, ROAD_GAP + 0.3));
  for (let pass = 0; pass < 2; pass++) {
    const prevPts = pts.slice();
    for (let k = 1; k < pts.length - 1; k++) {
      if (!shore[k]) continue;
      const a = prevPts[k - 1]!;
      const b = prevPts[k]!;
      const c = prevPts[k + 1]!;
      const q = { x: (a.x + 2 * b.x + c.x) / 4, y: (a.y + 2 * b.y + c.y) / 4 };
      if (!waterWithin(q.x, q.y, ROAD_GAP - 0.04) && !byRiver(nearestRiver(q, f))) pts[k] = q;
    }
  }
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
    const pts = closeRoadPts(r, f);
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
