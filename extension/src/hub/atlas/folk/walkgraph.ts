// Walk graph for living villages C6 (ADR-0527, people.md F2): the Close-view
// route network a settlement's stateless walkers move along. It is built in
// the map worker (never on the main thread) from the same seed features and
// Close geometry the painter uses, so routes follow footpaths and roads, never
// cross still water or a river, and never pass through a lair body. The same
// features, cell and den list always produce the same routes: nothing here
// depends on the clock, a player or (ADR-0043) a domain.
import { cellCol, cellRow, denCellAt, MAP_CELL_TILES } from "@wildweb/shared";
import { closeRiverPts, closeRoadPts, riverRadius } from "../close/paths";
import { lairSpurs } from "../close/spurs";
import type { AtlasFeatures, Pt } from "../features";
import type { LairTier } from "../lairs/kit";
import { ART_PX } from "../lod";
import { hash2, mulberry } from "../noise";
import { hamletLairs, LAIR_FOOT } from "../places";
import { sample } from "../terrain";

/** Bump when the route layout changes so cached graphs and their keys go stale. */
export const WALKGRAPH_VERSION = 1;
/** At most 64 routes per settlement (people.md 3.1). */
export const MAX_ROUTES = 64;
/** At most 24 points per route (people.md 3.1). */
export const MAX_ROUTE_POINTS = 24;
/** The nine activity pools of the folk model: route ids are grouped in this order. */
export const ROUTE_ACTIVITIES = 9;
/** Tiles in front of a lair's ground line where its door stands (close/spurs.ts uses the same). */
export const LAIR_DOOR = 0.25;
/** Tiles past the cell edge whose dry land counts toward walkableTiles. */
export const WALKABLE_MARGIN = 3;
const MAX_ROUTE_TILES = 12;
const MIN_ROUTE_TILES = 0.4;
const VARIANTS = 6;
const DOORS = 16;
const STEP_TILES = 0.15;
const LAIR_BUCKET = 2;

/** A den or hamlet lair a walker may start from or walk past. */
export interface WalkLair {
  x: number;
  y: number;
  tier: LairTier;
}

/**
 * The packed route network of one settlement cell. Points and cumulative
 * lengths are Close art pixels (40 per tile) so the renderer draws them
 * without rescaling; the per-route bounding box lets the allocator skip a
 * route that misses the view. All typed arrays are transferred, not copied.
 */
export interface WalkGraph {
  v: number;
  cell: number;
  /** Dry, lair-free tiles around the cell: the honest crowd bound. */
  walkableTiles: number;
  routes: number;
  /** x, y pairs per point. */
  points: Float32Array;
  /** Distance from the route start to each point. */
  cum: Float32Array;
  routeStart: Int32Array;
  /** Point count per route. */
  routeLen: Int32Array;
  /** x0, y0, x1, y1 per route. */
  routeBounds: Float32Array;
  /** Total length of each route in Close art px. */
  routeLength: Float32Array;
  /** Route index range [actStart[a], actStart[a] + actCount[a]) for activity a. */
  actStart: Int32Array;
  actCount: Int32Array;
  buildMs: number;
}

export function emptyWalkGraph(cell: number, buildMs = 0): WalkGraph {
  return {
    v: WALKGRAPH_VERSION,
    cell,
    walkableTiles: 0,
    routes: 0,
    points: new Float32Array(0),
    cum: new Float32Array(0),
    routeStart: new Int32Array(0),
    routeLen: new Int32Array(0),
    routeBounds: new Float32Array(0),
    routeLength: new Float32Array(0),
    actStart: new Int32Array(ROUTE_ACTIVITIES + 1),
    actCount: new Int32Array(ROUTE_ACTIVITIES),
    buildMs,
  };
}

// ---- lair bodies and rivers: the two things a walker never stands in ----

const bucketKey = (i: number, j: number): number => i * 4096 + j;

/** Whether a point lies inside a drawn lair body (never a walkable spot). */
export function lairBodyAt(lairs: readonly WalkLair[], x: number, y: number): boolean {
  for (const l of lairs) {
    const f = LAIR_FOOT[l.tier];
    if (Math.abs(x - l.x) < f.hw + 0.05 && y > l.y - f.up - 0.05 && y < l.y + 0.05) return true;
  }
  return false;
}

interface RiverSeg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  r: number;
}

interface RiverGrid {
  buckets: Map<number, RiverSeg[]>;
}

function buildRiverGrid(features: AtlasFeatures, box: Box): RiverGrid {
  const buckets = new Map<number, RiverSeg[]>();
  const m = 2;
  for (const rv of features.rivers) {
    if (
      !rv.pts.some(
        (p) =>
          p.x > box.x0 - m - 1 &&
          p.x < box.x1 + m + 1 &&
          p.y > box.y0 - m - 1 &&
          p.y < box.y1 + m + 1,
      )
    )
      continue;
    const pts = closeRiverPts(rv);
    let near = false;
    for (const p of pts)
      if (p.x > box.x0 - m && p.x < box.x1 + m && p.y > box.y0 - m && p.y < box.y1 + m) {
        near = true;
        break;
      }
    if (!near) continue;
    const n = pts.length;
    for (let k = 0; k < n - 1; k++) {
      const a = pts[k]!;
      const b = pts[k + 1]!;
      const r =
        (riverRadius(rv, k / Math.max(1, n - 1)) + riverRadius(rv, (k + 1) / Math.max(1, n - 1))) /
          2 /
          ART_PX[2] +
        0.12;
      const seg: RiverSeg = { ax: a.x, ay: a.y, bx: b.x, by: b.y, r };
      const i0 = Math.floor(Math.min(a.x, b.x) / LAIR_BUCKET) - 1;
      const i1 = Math.floor(Math.max(a.x, b.x) / LAIR_BUCKET) + 1;
      const j0 = Math.floor(Math.min(a.y, b.y) / LAIR_BUCKET) - 1;
      const j1 = Math.floor(Math.max(a.y, b.y) / LAIR_BUCKET) + 1;
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const kk = bucketKey(i, j);
          const list = buckets.get(kk);
          if (list) list.push(seg);
          else buckets.set(kk, [seg]);
        }
    }
  }
  return { buckets };
}

/** Whether a point is in or on the bank of a river. */
export function inRiverAt(grid: RiverGrid, x: number, y: number): boolean {
  const list = grid.buckets.get(
    bucketKey(Math.floor(x / LAIR_BUCKET), Math.floor(y / LAIR_BUCKET)),
  );
  if (!list) return false;
  for (const s of list) {
    const dx = s.bx - s.ax;
    const dy = s.by - s.ay;
    const L = dx * dx + dy * dy;
    const t = L > 0 ? Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / L)) : 0;
    const qx = s.ax + dx * t;
    const qy = s.ay + dy * t;
    if (Math.hypot(x - qx, y - qy) < s.r) return true;
  }
  return false;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

// ---- route building ----

function dedupe(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 0.02) continue;
    out.push(p);
  }
  return out;
}

/** Thins a polyline to at most `max` points, keeping both ends. */
function downsample(pts: readonly Pt[], max: number): Pt[] {
  let cur: readonly Pt[] = pts;
  while (cur.length > max) {
    const next: Pt[] = [cur[0]!];
    for (let i = 1; i < cur.length - 1; i += 2) next.push(cur[i]!);
    next.push(cur[cur.length - 1]!);
    cur = next;
  }
  return cur as Pt[];
}

function polylineTiles(pts: readonly Pt[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++)
    total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  return total;
}

/**
 * The village layout routes are computed over, structurally the roads and
 * lots of C5's `villageSpec()` (shared village layout, not yet on main):
 * plot-tile coordinates mapped to world tiles by `origin` + `tile` (world
 * tiles per plot tile). When supplied, lot fronts are the walker doors and
 * layout road points are route spots, so folk walk the village's own
 * streets; without it, routes follow the Close geometry as before. The
 * worker accepts it over the protocol so wiring C5 in needs no new message.
 */
export interface VillageWalkLayout {
  originX: number;
  originY: number;
  /** World tiles per plot tile. */
  tile: number;
  roads: readonly { pts: readonly (readonly [number, number])[] }[];
  lots: readonly { x: number; y: number; w: number; h: number }[];
}

export interface WalkGraphOptions {
  /** Extra reach of the walkable-tile count around the cell (tiles). */
  margin?: number;
  /** C5 village layout for this settlement, when the caller has one. */
  layout?: VillageWalkLayout | undefined;
}

/**
 * Builds the walk graph of the settlement standing in `cell` (a 4x4-tile map
 * cell): the page's den lairs plus the seed's hamlet lairs whose anchor is in
 * the cell. Pure and deterministic: same features, cell and dens → same graph.
 */
export function buildWalkGraph(
  features: AtlasFeatures,
  cell: number,
  dens: readonly WalkLair[] = [],
  options: WalkGraphOptions = {},
): WalkGraph {
  const t0 = performance.now();
  const col = cellCol(cell);
  const row = cellRow(cell);
  const x0 = col * MAP_CELL_TILES;
  const y0 = row * MAP_CELL_TILES;
  const x1 = x0 + MAP_CELL_TILES;
  const y1 = y0 + MAP_CELL_TILES;
  const margin = options.margin ?? WALKABLE_MARGIN;

  const lairs: WalkLair[] = [];
  for (const d of dens)
    if (d.x >= x0 && d.x < x1 && d.y >= y0 && d.y < y1)
      lairs.push({ x: d.x, y: d.y, tier: d.tier });
  for (const p of features.places) {
    if (denCellAt(p.x, p.y) !== cell) continue;
    for (const h of hamletLairs(p, features))
      if (h.x >= x0 && h.x < x1 && h.y >= y0 && h.y < y1)
        lairs.push({ x: h.x, y: h.y, tier: h.tier });
  }
  lairs.sort((a, b) => a.y - b.y || a.x - b.x || a.tier - b.tier);
  if (lairs.length === 0) return emptyWalkGraph(cell, performance.now() - t0);

  const box: Box = {
    x0: x0 - margin - 1,
    y0: y0 - margin - 1,
    x1: x1 + margin + 1,
    y1: y1 + margin + 1,
  };
  const rivers = buildRiverGrid(features, box);
  // Dry-land mask at half-tile steps. A point is walkable only when the
  // four corners of its sample cell are land, so no accepted route point can
  // round across a shoreline (a hillside or bank stays off the graph, which
  // only trims the outermost spots). One sample pass serves every attempt.
  const gs = 0.5;
  const cols = Math.ceil((box.x1 - box.x0) / gs) + 2;
  const rows = Math.ceil((box.y1 - box.y0) / gs) + 2;
  const land = new Uint8Array(cols * rows);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++)
      if (sample(box.x0 + i * gs, box.y0 + j * gs, 1).land) land[j * cols + i] = 1;
  // Lair bodies at quarter-tile steps, marked a little wide so a point can
  // never round into a lair sprite (a 400-den cell would otherwise test every
  // neighbouring lair on every sampled step).
  const bgs = 0.25;
  const bcols = Math.ceil((box.x1 - box.x0) / bgs) + 2;
  const brows = Math.ceil((box.y1 - box.y0) / bgs) + 2;
  const body = new Uint8Array(bcols * brows);
  for (const l of lairs) {
    const f = LAIR_FOOT[l.tier];
    const i0 = Math.floor((l.x - f.hw - 0.1 - box.x0) / bgs);
    const i1 = Math.floor((l.x + f.hw + 0.1 - box.x0) / bgs);
    const j0 = Math.floor((l.y - f.up - 0.1 - box.y0) / bgs);
    const j1 = Math.floor((l.y + 0.1 - box.y0) / bgs);
    for (let j = Math.max(0, j0); j <= Math.min(brows - 1, j1); j++)
      for (let i = Math.max(0, i0); i <= Math.min(bcols - 1, i1); i++) body[j * bcols + i] = 1;
  }
  const walkable = (x: number, y: number): boolean => {
    const i = Math.floor((x - box.x0) / gs);
    const j = Math.floor((y - box.y0) / gs);
    if (i < 0 || j < 0 || i >= cols - 1 || j >= rows - 1) return false;
    const a = j * cols + i;
    if (!(land[a] && land[a + 1] && land[a + cols] && land[a + cols + 1])) return false;
    const bi = Math.floor((x - box.x0) / bgs);
    const bj = Math.floor((y - box.y0) / bgs);
    if (bi >= 0 && bj >= 0 && bi < bcols && bj < brows && body[bj * bcols + bi]) return false;
    return !inRiverAt(rivers, x, y);
  };

  // Dry, lair-free tiles around the cell centre.
  let walkableTiles = 0;
  for (let ty = y0 - margin; ty < y1 + margin; ty++)
    for (let tx = x0 - margin; tx < x1 + margin; tx++)
      if (walkable(tx + 0.5, ty + 0.5)) walkableTiles++;

  // Settlement centre: the lairs' centroid.
  let sx = 0;
  let sy = 0;
  for (const l of lairs) {
    sx += l.x;
    sy += l.y;
  }
  sx /= lairs.length;
  sy /= lairs.length;

  // Doors: a seeded, evenly spread subset of the lairs whose doorstep is clear.
  // With a village layout, lot fronts are the doors (folk leave their homes).
  const doors: Pt[] = [];
  const layout = options.layout;
  if (layout && layout.tile > 0) {
    const lots = layout.lots;
    const lotStride = Math.max(1, Math.floor(lots.length / DOORS));
    for (let i = 0; i < lots.length && doors.length < DOORS; i += lotStride) {
      const lot = lots[i]!;
      const door = {
        x: layout.originX + (lot.x + lot.w / 2) * layout.tile,
        y: layout.originY + (lot.y + lot.h) * layout.tile,
      };
      if (walkable(door.x, door.y)) doors.push(door);
    }
  }
  const stride = Math.max(1, Math.floor(lairs.length / DOORS));
  for (let i = 0; doors.length === 0 && i < lairs.length && doors.length < DOORS; i += stride) {
    const l = lairs[i]!;
    const door = { x: l.x, y: l.y + LAIR_DOOR };
    if (walkable(door.x, door.y)) doors.push(door);
  }
  if (doors.length === 0) {
    const g = emptyWalkGraph(cell, performance.now() - t0);
    g.walkableTiles = walkableTiles;
    return g;
  }

  // Footpaths from the doors: the Close geometry's own spurs and trails.
  // Only the chosen doors need a path, so a 400-den cell never lays 400
  // trails just to walk a handful of routes.
  const pageDens = dens.filter((d) => d.x >= x0 && d.x < x1 && d.y >= y0 && d.y < y1);
  const doorDens = pageDens.filter((d) =>
    doors.some((p) => Math.abs(p.x - d.x) < 0.01 && Math.abs(p.y - (d.y + LAIR_DOOR)) < 0.01),
  );
  const spurs = lairSpurs(features, doorDens, { x0: x0 - 1, y0: y0 - 1, x1: x1 + 1, y1: y1 + 1 });
  const spurOf = (door: Pt): Pt[] | null => {
    for (const s of spurs) {
      const p = s[0];
      if (p && Math.abs(p.x - door.x) < 0.02 && Math.abs(p.y - door.y) < 0.02) return s;
    }
    return null;
  };

  // Road points near the settlement: where `gate` and `road` folk stand.
  const roadPts: Pt[] = [];
  for (const rd of features.roads) {
    if (rd.kind === "ferry") continue;
    if (
      !rd.pts.some(
        (p) => p.x > box.x0 - 1 && p.x < box.x1 + 1 && p.y > box.y0 - 1 && p.y < box.y1 + 1,
      )
    )
      continue;
    const pts = closeRoadPts(rd, features);
    let near = false;
    for (const p of pts)
      if (p.x > box.x0 && p.x < box.x1 && p.y > box.y0 && p.y < box.y1) {
        near = true;
        break;
      }
    if (!near) continue;
    for (const p of pts)
      if (walkable(p.x, p.y) && Math.hypot(p.x - sx, p.y - sy) < 6) roadPts.push(p);
  }

  if (layout && layout.tile > 0) {
    for (const road of layout.roads)
      for (const [px, py] of road.pts) {
        const p = { x: layout.originX + px * layout.tile, y: layout.originY + py * layout.tile };
        if (walkable(p.x, p.y) && Math.hypot(p.x - sx, p.y - sy) < 6) roadPts.push(p);
      }
  }

  const nearWater = (x: number, y: number): boolean => {
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      if (!sample(x + Math.cos(a) * 0.7, y + Math.sin(a) * 0.7, 1).land) return true;
    }
    return false;
  };

  const seed = hash2(col, row, 0x5a17);
  const rand = mulberry(seed);

  /** Seeded walkable spots for one activity, scattered by its ring around the centre. */
  const spotsFor = (activity: number): Pt[] => {
    const out: Pt[] = [];
    const ring = RINGS[activity] ?? [0.5, 3];
    if ((activity === 3 || activity === 7) && roadPts.length > 0) {
      for (let k = 0; k < 8 && out.length < 8; k++)
        out.push(roadPts[Math.floor(rand() * roadPts.length)]!);
      if (out.length > 0) return out;
    }
    for (let k = 0; k < 32 && out.length < 8; k++) {
      const ang = rand() * Math.PI * 2;
      const r = ring[0] + rand() * (ring[1] - ring[0]);
      const p = { x: sx + Math.cos(ang) * r, y: sy + Math.sin(ang) * r };
      if (p.x < x0 - margin || p.x > x1 + margin || p.y < y0 - margin || p.y > y1 + margin)
        continue;
      if (!walkable(p.x, p.y)) continue;
      if (activity === 4 && !nearWater(p.x, p.y)) continue;
      out.push(p);
    }
    return out;
  };

  /** Whether every sampled step of a segment is walkable. */
  const cleanLine = (a: Pt, b: Pt): boolean => {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(d / STEP_TILES));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (!walkable(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false;
    }
    return true;
  };

  const cleanRoute = (pts: readonly Pt[]): Pt[] | null => {
    const thin = downsample(dedupe(pts), MAX_ROUTE_POINTS);
    if (thin.length < 2) return null;
    const len = polylineTiles(thin);
    if (len < MIN_ROUTE_TILES || len > MAX_ROUTE_TILES) return null;
    for (let i = 1; i < thin.length; i++) if (!cleanLine(thin[i - 1]!, thin[i]!)) return null;
    return thin;
  };

  const makeRoute = (door: Pt, spot: Pt): Pt[] | null => {
    const line = cleanRoute([door, spot]);
    if (line) return line;
    const spur = spurOf(door);
    if (!spur) return null;
    const half = spur.slice(0, Math.max(2, Math.ceil(spur.length / 2)));
    const partial = cleanRoute([...half, spot]);
    if (partial) return partial;
    return cleanRoute([...spur, spot]);
  };

  const routes: Pt[][] = [];
  const actStart = new Int32Array(ROUTE_ACTIVITIES + 1);
  const actCount = new Int32Array(ROUTE_ACTIVITIES);
  for (let a = 0; a < ROUTE_ACTIVITIES; a++) {
    actStart[a] = routes.length;
    const spots = spotsFor(a);
    if (spots.length === 0) continue;
    let made = 0;
    for (let v = 0; v < VARIANTS && routes.length < MAX_ROUTES; v++) {
      let route: Pt[] | null = null;
      for (let attempt = 0; attempt < 3 && !route; attempt++) {
        const door = doors[(a * 5 + v * 3 + attempt) % doors.length]!;
        const spot = spots[(v * 7 + a + attempt * 3) % spots.length]!;
        route = makeRoute(door, spot);
      }
      if (route) {
        routes.push(route);
        made++;
      }
    }
    actCount[a] = made;
  }
  actStart[ROUTE_ACTIVITIES] = routes.length;

  const nPts = routes.reduce((sum, r) => sum + r.length, 0);
  const points = new Float32Array(nPts * 2);
  const cum = new Float32Array(nPts);
  const routeStart = new Int32Array(routes.length);
  const routeLen = new Int32Array(routes.length);
  const routeBounds = new Float32Array(routes.length * 4);
  const routeLength = new Float32Array(routes.length);
  const A = ART_PX[2];
  let at = 0;
  for (let r = 0; r < routes.length; r++) {
    const pts = routes[r]!;
    routeStart[r] = at;
    routeLen[r] = pts.length;
    let dist = 0;
    let bx0 = Number.POSITIVE_INFINITY;
    let by0 = Number.POSITIVE_INFINITY;
    let bx1 = Number.NEGATIVE_INFINITY;
    let by1 = Number.NEGATIVE_INFINITY;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k]!;
      const px = p.x * A;
      const py = p.y * A;
      if (k > 0) {
        const q = pts[k - 1]!;
        dist += Math.hypot(p.x - q.x, p.y - q.y) * A;
      }
      points[at * 2] = px;
      points[at * 2 + 1] = py;
      cum[at] = dist;
      if (px < bx0) bx0 = px;
      if (py < by0) by0 = py;
      if (px > bx1) bx1 = px;
      if (py > by1) by1 = py;
      at++;
    }
    routeLength[r] = dist;
    routeBounds[r * 4] = bx0;
    routeBounds[r * 4 + 1] = by0;
    routeBounds[r * 4 + 2] = bx1;
    routeBounds[r * 4 + 3] = by1;
  }

  return {
    v: WALKGRAPH_VERSION,
    cell,
    walkableTiles,
    routes: routes.length,
    points,
    cum,
    routeStart,
    routeLen,
    routeBounds,
    routeLength,
    actStart,
    actCount,
    buildMs: performance.now() - t0,
  };
}

/** Ring around the settlement centre (tiles: min, max) where each activity's folk stand. */
const RINGS: readonly (readonly [number, number])[] = [
  [0.5, 1.5], // home
  [2.2, 4.2], // field
  [0.4, 1.8], // market
  [2.4, 4.4], // gate
  [1.2, 4.4], // shore
  [0.5, 2.2], // workshop
  [0.3, 1.4], // square
  [0.8, 3.2], // road
  [0.5, 2.2], // lore
];

/** Stable cache key for a graph: cell, geometry version and the page dens in the cell. */
export function walkGraphKey(
  cell: number,
  dens: readonly WalkLair[],
  layout?: VillageWalkLayout,
): string {
  let sig = "";
  for (const d of dens) sig += `${d.x.toFixed(2)},${d.y.toFixed(2)},${d.tier};`;
  if (layout)
    sig += `|v:${layout.originX.toFixed(2)},${layout.originY.toFixed(2)},${layout.tile},${layout.lots.length},${layout.roads.length}`;
  return `${cell}:${WALKGRAPH_VERSION}:${sig}`;
}
