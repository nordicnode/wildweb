// Footpaths from lair doors to the road network (ADR-0049; Mikey 2026-12-30:
// roads must actually reach the buildings). Each hamlet lair and each den
// lair drawn up close gets a short worn path from its threshold to the
// nearest point on a road, bending out of the door first so it reads as
// leaving the lair. Shared by the roads layer (draws them) and the terrain
// (keeps trees off them), so both agree for the same den list.
//
// A lair with no road close in front of it (remote dens, or a short path
// blocked by water) gets a trail instead (ADR-0066): a narrower, lighter
// footpath found by a least-cost search over the terrain (uphill and ridges
// cost more, sea and lakes are closed, a river is crossed only straight over,
// where the roads layer draws planks), from the door to the nearest road or
// hamlet door path. It depends only on the map and the lair, so every chunk and
// every worker draws the same trail.
//
// Neither ever comes near still water (ADR-0072): a door path that would is
// dropped for a trail, and the trail search closes every cell within a shore
// band plus the trail's half-width of the sea or a lake, and prices the next
// band up, so trails run inland of the shore instead of along its rim.
import { LANDMARKS } from "@wildweb/shared";
import type { AtlasFeatures, Pt } from "../features";
import type { LairTier } from "../lairs/kit";
import { hash2 } from "../noise";
import { hamletLairs, LAIR_FOOT } from "../places";
import { sample } from "../terrain";
import { closeRiverPts, closeRoadPts, riverRadius } from "./paths";
import { awayFromWater, shoreGap, waterWithin } from "./shore";

/** A den lair on the page (world tiles). */
export interface SpurDen {
  x: number;
  y: number;
  tier: LairTier;
}

const MAX_REACH = 5; // tiles: a door this close to a road gets the short curve
/** Tiles: the farthest road a trail searches for (remote dens are at most ~20 tiles out). */
export const TRAIL_REACH = 24;
/** Tiles: how far from its lair a lair's path can reach (dens this far off a chunk matter to it). */
export const SPUR_REACH = TRAIL_REACH + 3;
const CELL = 4; // tiles per index cell
const G = 4; // trail search cells per tile

type Seg = { a: Pt; b: Pt };
type RiverPt = { p: Pt; r: number };
interface Index {
  segs: Map<number, Seg[]>;
  rivers: Map<number, RiverPt[]>;
  hamlets: Pt[][];
  /** Hamlet lairs with no short door path: their trails are laid on first use. */
  remote: { x: number; y: number; tier: LairTier }[];
  /** Hamlet paths as trail targets, by index cell. */
  hamletSegs: Map<number, Seg[]>;
  /** Where ferries land: an island's trail may end at its landing. */
  landings: Pt[];
  /** Paths already worked out for den lairs, by position and tier. */
  dens: Map<string, Pt[] | null>;
  lairs: { x: number; y: number; tier: LairTier }[];
}
const trails = new WeakSet<readonly Pt[]>();
/** Whether a path is a long trail (drawn narrower and lighter) rather than a short door path. */
export const isTrail = (pts: readonly Pt[]): boolean => trails.has(pts);
const cache = new WeakMap<AtlasFeatures, Index>();
const key = (i: number, j: number): number => i * 4096 + j;

function indexOf(f: AtlasFeatures): Index {
  let ix = cache.get(f);
  if (ix) return ix;
  const segs = new Map<number, Seg[]>();
  for (const r of f.roads) {
    if (r.kind === "ferry") continue;
    const pts = closeRoadPts(r, f);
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
  const lairs = f.places.flatMap((p) => hamletLairs(p, f));
  const landings = f.roads
    .filter((r) => r.kind === "ferry")
    .flatMap((r) => [r.pts[0]!, r.pts[r.pts.length - 1]!])
    // A ferry from a grand landmark leaves from its front step.
    .map((p) =>
      LANDMARKS.some((l) => Math.abs(l.x + 0.5 - p.x) < 0.1 && Math.abs(l.y + 0.5 - p.y) < 0.1)
        ? { x: p.x, y: p.y + 0.6 }
        : p,
    )
    .filter((p) => sample(p.x, p.y, 1).land)
    // A trail ends just inland of a landing, clear of the shore band.
    .map((p) => awayFromWater(p, TRAIL_GAP + 0.06, 1.2));
  ix = {
    segs,
    rivers,
    hamlets: [],
    remote: [],
    hamletSegs: new Map(),
    dens: new Map(),
    lairs,
    landings,
  };
  cache.set(f, ix);
  // Short door paths now (cheap; trails may end on them); the hamlet lairs
  // left without one get a trail when a chunk near them is painted. A trail
  // never ends on another trail, so each depends only on the map and its lair.
  for (const h of lairs) {
    const s = spurFor(f, ix, h.x, h.y, h.tier);
    if (s) addHamlet(ix, s);
    else ix.remote.push(h);
  }
  return ix;
}

function addHamlet(ix: Index, pts: Pt[]): void {
  ix.hamlets.push(pts);
  for (let k = 0; k < pts.length - 1; k++) {
    const seg = { a: pts[k]!, b: pts[k + 1]! };
    const kk = key(Math.floor(seg.a.x / CELL), Math.floor(seg.a.y / CELL));
    const l = ix.hamletSegs.get(kk);
    if (l) l.push(seg);
    else ix.hamletSegs.set(kk, [seg]);
  }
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
    if (wet(ix, p) || waterWithin(p.x, p.y, SPUR_GAP)) return null;
    pts.push(p);
  }
  return pts;
}

/** Points every ~0.2 tile along every road and hamlet path within r tiles of p. */
function targetPts(ix: Index, p: Pt, r: number): Pt[] {
  const out: Pt[] = [];
  const seen = new Set<Seg>();
  const i0 = Math.floor((p.x - r) / CELL);
  const i1 = Math.floor((p.x + r) / CELL);
  const j0 = Math.floor((p.y - r) / CELL);
  const j1 = Math.floor((p.y + r) / CELL);
  for (const m of [ix.segs, ix.hamletSegs])
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (const sg of m.get(key(i, j)) ?? []) {
          if (seen.has(sg)) continue;
          seen.add(sg);
          const L = Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y);
          const n = Math.max(1, Math.ceil(L / 0.2));
          for (let s = 0; s <= n; s++) {
            const q = {
              x: sg.a.x + ((sg.b.x - sg.a.x) * s) / n,
              y: sg.a.y + ((sg.b.y - sg.a.y) * s) / n,
            };
            if (Math.hypot(q.x - p.x, q.y - p.y) <= r) out.push(q);
          }
        }
  for (const q of ix.landings) if (Math.hypot(q.x - p.x, q.y - p.y) <= r) out.push(q);
  return out;
}

/** In a river (not sea or lake): crossable over planks. */
function inRiver(ix: Index, p: Pt): boolean {
  const ci = Math.floor(p.x / CELL);
  const cj = Math.floor(p.y / CELL);
  for (let i = ci - 1; i <= ci + 1; i++)
    for (let j = cj - 1; j <= cj + 1; j++)
      for (const e of ix.rivers.get(key(i, j)) ?? [])
        if (Math.abs(e.p.x - p.x) < 2 && Math.abs(e.p.y - p.y) < 2)
          if (Math.hypot(e.p.x - p.x, e.p.y - p.y) < e.r + 0.3) return true;
  return false;
}

/** A min-heap of search cells by cost, ties broken by cell id (deterministic). */
class Heap {
  private f: number[] = [];
  private id: number[] = [];
  get size(): number {
    return this.f.length;
  }
  private less(a: number, b: number): boolean {
    return this.f[a]! < this.f[b]! || (this.f[a] === this.f[b] && this.id[a]! < this.id[b]!);
  }
  private swap(a: number, b: number): void {
    [this.f[a], this.f[b]] = [this.f[b]!, this.f[a]!];
    [this.id[a], this.id[b]] = [this.id[b]!, this.id[a]!];
  }
  push(f: number, id: number): void {
    this.f.push(f);
    this.id.push(id);
    let i = this.f.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.id[0]!;
    const lf = this.f.pop()!;
    const li = this.id.pop()!;
    if (this.f.length > 0) {
      this.f[0] = lf;
      this.id[0] = li;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.f.length && this.less(l, m)) m = l;
        if (r < this.f.length && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
}

/**
 * A trail from a lair door to the nearest road or hamlet path, following the
 * terrain (least-cost search on a quarter-tile grid), or null when none is
 * within TRAIL_REACH over land.
 */
function trailFor(
  ix: Index,
  x: number,
  y: number,
  tier: LairTier,
  hamlets: readonly { x: number; y: number; tier: LairTier }[],
): Pt[] | null {
  const foot = LAIR_FOOT[tier];
  const door = { x, y: y + 0.25 };
  // Step out of the door: straight ahead, else round the front corners.
  const out = [
    { x, y: door.y + 0.55 },
    // A shorter step when the long one would reach the shore band.
    { x, y: door.y + 0.3 },
    { x: x - foot.hw * 0.6, y: door.y + 0.45 },
    { x: x + foot.hw * 0.6, y: door.y + 0.45 },
  ].find((p) => sample(p.x, p.y, 1).land && !inRiver(ix, p) && !waterWithin(p.x, p.y, TRAIL_GAP));
  if (!out) return null;
  const all = targetPts(ix, out, TRAIL_REACH);
  if (all.length === 0) return null;
  let dmin = Number.POSITIVE_INFINITY;
  for (const q of all) dmin = Math.min(dmin, Math.hypot(q.x - out.x, q.y - out.y));
  // Land on the search grid, shared by every run (the shore test reads it).
  const landAt = new Map<number, boolean>();
  const lk = (i: number, j: number): number => (i + 4096) * 16384 + (j + 4096);
  const isLand = (i: number, j: number): boolean => {
    const k = lk(i, j);
    let v = landAt.get(k);
    if (v === undefined) {
      v = sample(i / G, j / G, 1).land;
      landAt.set(k, v);
    }
    return v;
  };
  /** Squared distance in cells to the nearest sea or lake cell, up to 3 cells (else 99). */
  const shore2 = (i: number, j: number): number => {
    let m = 99;
    for (let dj = -3; dj <= 3; dj++)
      for (let di = -3; di <= 3; di++) {
        const d2 = di * di + dj * dj;
        if (d2 <= 9 && d2 < m && !isLand(i + di, j + dj)) m = d2;
      }
    return m;
  };
  const run = (tg: Pt[], ban: ReadonlySet<number>): Pt[] | null => {
    const goal = new Set<number>();
    const R = TRAIL_REACH * G + 12;
    const si = Math.round(out.x * G);
    const sj = Math.round(out.y * G);
    const W = R * 2 + 1;
    const id = (i: number, j: number): number => (j - sj + R) * W + (i - si + R);
    for (const q of tg) goal.add(id(Math.round(q.x * G), Math.round(q.y * G)));
    const near = hamlets.filter(
      (h) => Math.abs(h.x - x) < TRAIL_REACH + 3 && Math.abs(h.y - y) < TRAIL_REACH + 3,
    );
    // Per-cell step weight (lazy): NaN = closed.
    const wcache = new Map<number, { w: number; h: number; river: boolean }>();
    const cellOf = (i: number, j: number, k: number) => {
      let c = wcache.get(k);
      if (c) return c;
      const px = i / G;
      const py = j / G;
      const s = sample(px, py, 1);
      let w = Number.NaN;
      let river = false;
      const ownBody =
        Math.abs(px - x) < foot.hw + 0.2 && py < door.y + 0.2 && py > y - foot.up - 0.3;
      const otherBody = () =>
        near.some((h) => {
          if (h.x === x && h.y === y) return false;
          const fh = LAIR_FOOT[h.tier];
          return Math.abs(px - h.x) < fh.hw + 0.1 && py < h.y + 0.3 && py > h.y - fh.up;
        });
      // The first steps out of the door are always open (a lair may stand
      // close to a neighbour or a landmark's front).
      const doorstep = Math.hypot(px - out.x, py - out.y) < 0.6 && py > door.y + 0.1;
      const landmark = () =>
        LANDMARKS.some((l) => {
          const dx = px - (l.x + 0.5);
          const dy = py - (l.y + 0.5);
          return Math.abs(dx) < 2 && dy > -3 && dy < 0.3;
        });
      // Shore band (ADR-0072): closed within 1.5 cells of still water, dearer
      // out to 3 cells, so a trail keeps its distance instead of hugging the rim.
      const sh = s.land && !ban.has(lk(i, j)) ? shore2(i, j) : 0;
      if (sh > 2.25 && (doorstep || (!ownBody && !otherBody() && !landmark()))) {
        river = inRiver(ix, { x: px, y: py });
        // Ridges and rock cost more; a little seeded unevenness makes it wander.
        w = 1 + s.mtn * 3 + (river ? 6 : 0) + (sh <= 9 ? 3 : 0) + hash2(i, j, 4242) * 0.35;
      }
      c = { w, h: s.h, river };
      wcache.set(k, c);
      return c;
    };
    // Every third target is close enough for the estimate (points 0.2 apart).
    const hq = tg.filter((_, k) => k % 3 === 0);
    const hdist = (i: number, j: number): number => {
      let m = Number.POSITIVE_INFINITY;
      for (const q of hq) {
        const d = Math.hypot(q.x * G - i, q.y * G - j);
        if (d < m) m = d;
      }
      return m;
    };
    const gcost = new Map<number, number>();
    const from = new Map<number, number>();
    const heap = new Heap();
    const s0 = id(si, sj);
    gcost.set(s0, 0);
    heap.push(hdist(si, sj) * 1.3, s0);
    const closed = new Set<number>();
    let end = -1;
    const DIRS = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ] as const;
    let budget = 60_000;
    while (heap.size > 0 && budget-- > 0) {
      const k = heap.pop();
      if (closed.has(k)) continue;
      closed.add(k);
      const i = (k % W) - R + si;
      const j = Math.floor(k / W) - R + sj;
      if (goal.has(k)) {
        end = k;
        break;
      }
      const here = cellOf(i, j, k);
      const g = gcost.get(k)!;
      for (const [di, dj] of DIRS) {
        const ni = i + di;
        const nj = j + dj;
        if (Math.abs(ni - si) > R || Math.abs(nj - sj) > R) continue;
        const nk = id(ni, nj);
        if (closed.has(nk)) continue;
        const c = cellOf(ni, nj, nk);
        if (Number.isNaN(c.w)) continue;
        // Rivers are crossed straight over, never walked along.
        if (here.river && c.river && di !== 0 && dj !== 0) continue;
        // The step between the two cells stays on land too (thin inlets).
        if (!sample((i + di / 2) / G, (j + dj / 2) / G, 1).land) continue;
        const len = di !== 0 && dj !== 0 ? Math.SQRT2 : 1;
        const climb = Math.abs(c.h - here.h) * 40;
        const ng = g + len * ((c.w + here.w) / 2) + climb;
        if (ng < (gcost.get(nk) ?? Number.POSITIVE_INFINITY)) {
          gcost.set(nk, ng);
          from.set(nk, k);
          heap.push(ng + hdist(ni, nj) * 1.3, nk);
        }
      }
    }
    if (end < 0) return null;
    const cells: Pt[] = [];
    for (let k: number | undefined = end; k !== undefined; k = from.get(k))
      cells.push({ x: ((k % W) - R + si) / G, y: (Math.floor(k / W) - R + sj) / G });
    cells.reverse();
    return cells;
  };
  // Only targets not much farther than the nearest first (a trail never
  // detours to a far road past a near one, and the search stays small); all
  // of them when the near ones are across water.
  const near0 = all.filter((q) => Math.hypot(q.x - out.x, q.y - out.y) <= dmin * 1.5 + 4);
  // Smooth the grid steps (Chaikin), keeping both ends, then join the door;
  // smooth less where a full smoothing would cut a corner into the shore band.
  // A grid path that still grazes the band somewhere (water finer than the
  // grid) is searched again with those cells closed.
  const ban = new Set<number>();
  const clear = (p: Pt) => sample(p.x, p.y, 1).land && !waterWithin(p.x, p.y, TRAIL_GAP);
  for (let attempt = 0; attempt < 3; attempt++) {
    const cells = run(near0, ban) ?? (near0.length < all.length ? run(all, ban) : null);
    if (!cells) return null;
    for (const passes of [3, 2, 1, 0]) {
      const dense = smoothTrail([door, out, ...cells.slice(1)], passes);
      if (dense.every(clear)) {
        trails.add(dense);
        return dense;
      }
    }
    for (const c of cells) if (!clear(c)) ban.add(lk(Math.round(c.x * G), Math.round(c.y * G)));
    if (!clear(door)) return null;
  }
  return null;
}

function smoothTrail(src: Pt[], passes: number): Pt[] {
  let pts = src;
  for (let pass = 0; pass < passes; pass++) {
    const n: Pt[] = [pts[0]!, pts[1]!];
    for (let k = 1; k < pts.length - 1; k++) {
      const a = pts[k]!;
      const b = pts[k + 1]!;
      n.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
      n.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    n.push(pts[pts.length - 1]!);
    pts = n;
  }
  // Densify so the trees' keep-out boxes along it join up.
  const dense: Pt[] = [pts[0]!];
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]!;
    const b = pts[k]!;
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.15);
    for (let s = 1; s <= n; s++)
      dense.push({ x: a.x + ((b.x - a.x) * s) / n, y: a.y + ((b.y - a.y) * s) / n });
  }
  return dense;
}

/** The path of one den lair (short door path, else trail), cached per map. */
function denPath(f: AtlasFeatures, ix: Index, d: SpurDen): Pt[] | null {
  const k = `${d.x},${d.y},${d.tier}`;
  if (ix.dens.has(k)) return ix.dens.get(k)!;
  const s = spurFor(f, ix, d.x, d.y, d.tier) ?? trailFor(ix, d.x, d.y, d.tier, ix.lairs);
  ix.dens.set(k, s);
  return s;
}

/** Every footpath whose lair is one of these dens or any hamlet near the box. */
export function lairSpurs(
  f: AtlasFeatures,
  dens: readonly SpurDen[],
  box: { x0: number; y0: number; x1: number; y1: number },
): Pt[][] {
  const c = indexOf(f);
  const m = SPUR_REACH;
  const inBox = (s: readonly Pt[]) =>
    s.some((p) => p.x > box.x0 - 1 && p.x < box.x1 + 1 && p.y > box.y0 - 1 && p.y < box.y1 + 1);
  const out = c.hamlets.filter(inBox);
  for (const d of [...c.remote, ...dens]) {
    if (d.x < box.x0 - m || d.x > box.x1 + m || d.y < box.y0 - m || d.y > box.y1 + m) continue;
    const s = denPath(f, c, d);
    if (s && inBox(s)) out.push(s);
  }
  return out;
}

/** Footpath half-width (art px). */
export const SPUR_HALF = 3;
/** Trail half-width (art px): narrower than a door path. */
export const TRAIL_HALF = 2;
/** Tiles a door path's and a trail's centre line keep from still water (ADR-0072). */
const SPUR_GAP = shoreGap(SPUR_HALF);
const TRAIL_GAP = shoreGap(TRAIL_HALF);
