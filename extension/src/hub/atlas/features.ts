// Seed-derived map features (ADR-0044): rivers, roads, harbours, sea lanes and
// the named places of the wilds. Everything here depends only on the world
// seed, so it is computed once per seed (in the atlas worker) and cached; it
// carries no player or browsing data.
import {
  type BiomeId,
  CONTINENTS,
  LANDMARKS,
  placeDen,
  WORLD_BIOMES,
  WORLD_HEIGHT,
  WORLD_SEED,
  WORLD_WIDTH,
} from "@wildweb/shared";
import { fbm, hashString, mulberry } from "./noise";
import { sample } from "./terrain";

export interface Pt {
  x: number;
  y: number;
}

export interface River {
  pts: Pt[];
  biome: BiomeId;
}

export type RoadKind = "highway" | "track" | "ferry";
export interface Road {
  pts: Pt[];
  kind: RoadKind;
}

export interface SeaLane {
  a: Pt;
  b: Pt;
  /** Quadratic control point: lanes bow gently instead of running straight. */
  c: Pt;
}

/** A named place of the wilds: a hamlet of unclaimed lairs, labelled in the Region view. */
export interface Place {
  id: string;
  name: string;
  biome: BiomeId;
  x: number;
  y: number;
  /** 0..1, higher places win label space first. */
  rank: number;
}

export interface AtlasFeatures {
  seed: string;
  version: number;
  rivers: River[];
  roads: Road[];
  harbours: Pt[];
  seaLanes: SeaLane[];
  places: Place[];
}

/** Bump when the feature generator changes so caches drop old copies. */
export const FEATURES_VERSION = 2;

/** Grid cells per tile for rivers. */
const GS = 2;
const GW = WORLD_WIDTH * GS;
const GH = WORLD_HEIGHT * GS;

const RIVERS_PER: Record<BiomeId, number> = {
  jungle: 9,
  highlands: 8,
  swamp: 7,
  caverns: 4,
  bazaar: 2,
  reef: 0,
};

/** Continent pairs joined by a sea lane. */
export const SEA_LANE_PAIRS: readonly (readonly [BiomeId, BiomeId])[] = [
  ["swamp", "bazaar"],
  ["bazaar", "caverns"],
  ["reef", "jungle"],
  ["jungle", "highlands"],
  ["swamp", "reef"],
  ["bazaar", "jungle"],
  ["caverns", "highlands"],
];

export const PLACES_PER_BIOME = 44;

const SYL: Record<BiomeId, readonly [readonly string[], readonly string[]]> = {
  jungle: [
    [
      "Vine",
      "Fern",
      "Liana",
      "Thorn",
      "Drum",
      "Orchid",
      "Jade",
      "Monkey",
      "Root",
      "Leaf",
      "Tangle",
      "Howl",
      "Mango",
      "Ember",
      "Glow",
    ],
    [
      "hollow",
      "glade",
      "reach",
      "nest",
      "fall",
      "wick",
      "drop",
      "crown",
      "den",
      "ford",
      "brake",
      "rest",
    ],
  ],
  swamp: [
    [
      "Bog",
      "Mire",
      "Reed",
      "Murk",
      "Fen",
      "Newt",
      "Peat",
      "Silt",
      "Toad",
      "Rush",
      "Willow",
      "Heron",
    ],
    ["mere", "wallow", "moor", "hollow", "pool", "end", "stead", "marsh", "wick", "sink", "fen"],
  ],
  bazaar: [
    [
      "Spice",
      "Copper",
      "Saffron",
      "Lantern",
      "Silk",
      "Dune",
      "Brass",
      "Amber",
      "Coin",
      "Date",
      "Jackal",
    ],
    ["row", "market", "gate", "well", "stall", "cross", "yard", "court", "post", "warren"],
  ],
  caverns: [
    ["Glim", "Quartz", "Echo", "Shard", "Ember", "Gloom", "Ore", "Moth", "Flint", "Rune", "Geode"],
    ["delve", "hollow", "vault", "pit", "drift", "deep", "seam", "grotto", "forge"],
  ],
  reef: [
    ["Coral", "Shell", "Puffer", "Tide", "Kelp", "Pearl", "Gull", "Salt", "Brine", "Conch"],
    ["key", "cay", "shoal", "cove", "bar", "spit", "isle", "reach", "point"],
  ],
  highlands: [
    ["Ibex", "Cairn", "Heather", "Crag", "Slate", "Wind", "Frost", "Stone", "Thistle", "Eagle"],
    ["ridge", "fell", "tor", "crest", "moor", "pass", "knoll", "scar", "law"],
  ],
};

/** A fantasy name from biome syllables, stable per key. Never derived from a domain. */
export function placeName(key: string, biome: BiomeId): string {
  const r = mulberry(hashString(key));
  const [a, b] = SYL[biome];
  let n = a[Math.floor(r() * a.length)]! + b[Math.floor(r() * b.length)]!;
  const q = r();
  if (q < 0.1) n = `Old ${n}`;
  else if (q < 0.18) n = `Little ${n}`;
  else if (q < 0.24) n = `${n} Camp`;
  else if (q < 0.3) n = `Upper ${n}`;
  return n;
}

export function chaikin(pts: readonly Pt[], n: number): Pt[] {
  let p = [...pts];
  for (let k = 0; k < n; k++) {
    if (p.length < 3) return p;
    const q: Pt[] = [p[0]!];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i]!;
      const b = p[i + 1]!;
      q.push(
        { x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 },
        { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 },
      );
    }
    q.push(p[p.length - 1]!);
    p = q;
  }
  return p;
}

interface Grids {
  f: Float32Array;
  h: Float32Array;
  land: Uint8Array;
}

function buildGrids(seed: string): Grids {
  const f = new Float32Array(GW * GH);
  const h = new Float32Array(GW * GH);
  const land = new Uint8Array(GW * GH);
  for (let y = 0; y < GH; y++)
    for (let x = 0; x < GW; x++) {
      const s = sample((x + 0.5) / GS, (y + 0.5) / GS, 0.6, seed);
      const i = y * GW + x;
      f[i] = s.f;
      h[i] = s.h;
      land[i] = s.land ? 1 : 0;
    }
  return { f, h, land };
}

function traceRivers(seed: string, g: Grids, riverMask: Int32Array): River[] {
  const rivers: River[] = [];
  const meander = hashString(`${seed}:atlas:meander`);
  const pot = (x: number, y: number): number => {
    const i = y * GW + x;
    return g.f[i]! - g.h[i]! * 0.35 + (fbm(x / 7, y / 7, meander) - 0.5) * 0.08;
  };
  for (const biome of WORLD_BIOMES) {
    const c = CONTINENTS[biome];
    const r = mulberry(hashString(`${seed}:atlas:rivers:${biome}`));
    let made = 0;
    let tries = 0;
    while (made < RIVERS_PER[biome] && tries++ < 400) {
      const sx = Math.floor((c.cx + (r() * 2 - 1) * c.rx * 0.8) * GS);
      const sy = Math.floor((c.cy + (r() * 2 - 1) * c.ry * 0.8) * GS);
      if (sx < 1 || sy < 1 || sx >= GW - 1 || sy >= GH - 1) continue;
      const si = sy * GW + sx;
      if (!g.land[si] || g.f[si]! > 0.55 || riverMask[si]! >= 0) continue;
      if (rivers.some((rv) => Math.hypot(rv.pts[0]!.x - sx / GS, rv.pts[0]!.y - sy / GS) < 9))
        continue;
      const path: Pt[] = [];
      const cells: [number, number][] = [];
      const seen = new Set<number>();
      let x = sx;
      let y = sy;
      let ok = false;
      for (let step = 0; step < 600; step++) {
        path.push({ x: (x + 0.5) / GS, y: (y + 0.5) / GS });
        cells.push([x, y]);
        // Never double back next to our own earlier course: no knotted oxbows.
        if (cells.length > 3) {
          const [ox, oy] = cells[cells.length - 4]!;
          for (let j = -2; j <= 2; j++)
            for (let i = -2; i <= 2; i++) seen.add((oy + j) * GW + ox + i);
        }
        seen.add(y * GW + x);
        const i = y * GW + x;
        if (!g.land[i]) {
          ok = true;
          break;
        }
        if (riverMask[i]! >= 0 && step > 0) {
          ok = true; // joins an earlier river as a tributary
          break;
        }
        let bx = -1;
        let by = -1;
        let bv = Number.NEGATIVE_INFINITY;
        const cur = pot(x, y);
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= GW || ny >= GH || seen.has(ny * GW + nx)) continue;
            const v = (pot(nx, ny) - cur) / Math.hypot(dx, dy);
            if (v > bv) {
              bv = v;
              bx = nx;
              by = ny;
            }
          }
        if (bx < 0) break;
        x = bx;
        y = by;
      }
      if (!ok || path.length < 14) continue;
      const id = rivers.length;
      for (const p of path) riverMask[Math.floor(p.y * GS) * GW + Math.floor(p.x * GS)] = id;
      rivers.push({ pts: chaikin(path, 3), biome });
      made++;
    }
  }
  return rivers;
}

class RoadPlanner {
  private readonly cost = new Float32Array(WORLD_WIDTH * WORLD_HEIGHT);
  readonly roadTiles = new Uint8Array(WORLD_WIDTH * WORLD_HEIGHT);

  constructor(g: Grids, riverMask: Int32Array) {
    for (let y = 0; y < WORLD_HEIGHT; y++)
      for (let x = 0; x < WORLD_WIDTH; x++) {
        let land = 0;
        let h = 0;
        let riv = 0;
        for (let j = 0; j < GS; j++)
          for (let i = 0; i < GS; i++) {
            const k = (y * GS + j) * GW + x * GS + i;
            land += g.land[k]!;
            h += g.h[k]!;
            if (riverMask[k]! >= 0) riv = 1;
          }
        h /= GS * GS;
        this.cost[y * WORLD_WIDTH + x] =
          land < GS * GS ? Number.POSITIVE_INFINITY : 1 + Math.max(0, h - 0.4) * 22 + riv * 3;
      }
  }

  isLand(p: Pt): boolean {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    return (
      x >= 0 &&
      y >= 0 &&
      x < WORLD_WIDTH &&
      y < WORLD_HEIGHT &&
      Number.isFinite(this.cost[y * WORLD_WIDTH + x]!)
    );
  }

  /** A* over the tile grid. Existing road tiles cost 0.35x, so roads share trunks. */
  route(a: Pt, b: Pt): Pt[] | null {
    const TW = WORLD_WIDTH;
    const N = TW * WORLD_HEIGHT;
    const sx = Math.floor(a.x);
    const sy = Math.floor(a.y);
    const ex = Math.floor(b.x);
    const ey = Math.floor(b.y);
    const gs = new Float32Array(N).fill(Number.POSITIVE_INFINITY);
    const from = new Int32Array(N).fill(-1);
    const heapF: number[] = [];
    const heapI: number[] = [];
    const push = (f: number, i: number): void => {
      heapF.push(f);
      heapI.push(i);
      let c = heapF.length - 1;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (heapF[p]! <= heapF[c]!) break;
        [heapF[p], heapF[c]] = [heapF[c]!, heapF[p]!];
        [heapI[p], heapI[c]] = [heapI[c]!, heapI[p]!];
        c = p;
      }
    };
    const pop = (): number => {
      const top = heapI[0]!;
      const lf = heapF.pop()!;
      const li = heapI.pop()!;
      if (heapF.length) {
        heapF[0] = lf;
        heapI[0] = li;
        let c = 0;
        for (;;) {
          const l = c * 2 + 1;
          const r = l + 1;
          let m = c;
          if (l < heapF.length && heapF[l]! < heapF[m]!) m = l;
          if (r < heapF.length && heapF[r]! < heapF[m]!) m = r;
          if (m === c) break;
          [heapF[m], heapF[c]] = [heapF[c]!, heapF[m]!];
          [heapI[m], heapI[c]] = [heapI[c]!, heapI[m]!];
          c = m;
        }
      }
      return top;
    };
    const s = sy * TW + sx;
    const e = ey * TW + ex;
    gs[s] = 0;
    push(0, s);
    while (heapF.length) {
      const i = pop();
      if (i === e) break;
      const x = i % TW;
      const y = (i / TW) | 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= TW || ny >= WORLD_HEIGHT) continue;
          const j = ny * TW + nx;
          let c = j === e ? 1 : this.cost[j]!;
          if (!Number.isFinite(c)) continue;
          if (this.roadTiles[j]) c *= 0.35;
          const ng = gs[i]! + c * (dx && dy ? Math.SQRT2 : 1);
          if (ng < gs[j]!) {
            gs[j] = ng;
            from[j] = i;
            push(ng + Math.hypot(nx - ex, ny - ey) * 0.35, j);
          }
        }
    }
    if (from[e]! < 0) return null;
    const out: Pt[] = [];
    for (let i = e; i >= 0; i = from[i]!) {
      out.push({ x: (i % TW) + 0.5, y: ((i / TW) | 0) + 0.5 });
      if (i === s) break;
    }
    for (const p of out) this.roadTiles[Math.floor(p.y) * TW + Math.floor(p.x)] = 1;
    return out.reverse();
  }
}

/**
 * A grand landmark's footprint in world tiles around its door (the tile
 * centre): its art is up to about 5 tiles wide and stands about 4.4 tiles
 * above the door (ADR-0049). No road may cross it (ADR-0078).
 */
export const LANDMARK_FOOT = { rx: 2.5, up: 4.4, down: 0.3 } as const;
/** Tiles a detour keeps outside the footprint: more than the Close meander (0.55). */
const FOOT_GAP = 0.85;
/** Tiles below the door where a road turns in to it. */
export const LANDMARK_PORCH = LANDMARK_FOOT.down + FOOT_GAP;

/** Whether a point is inside a landmark's footprint grown by `pad` tiles. */
export function inLandmarkFoot(p: Pt, l: { x: number; y: number }, pad = 0): boolean {
  const dx = p.x - (l.x + 0.5);
  const dy = p.y - (l.y + 0.5);
  return (
    Math.abs(dx) <= LANDMARK_FOOT.rx + pad &&
    dy >= -LANDMARK_FOOT.up - pad &&
    dy <= LANDMARK_FOOT.down + pad
  );
}

/**
 * Roads never cross a landmark's footprint and reach it at its door
 * (ADR-0066, ADR-0072, ADR-0078). A road that ends at (or inside) a landmark
 * leaves its line where it first comes near the footprint, runs down the
 * near side and along the front, and turns in to the door from the porch; a
 * road passing by goes round the front. Detour corners in the water use the
 * other side. The new stretch is rounded lightly; it keeps FOOT_GAP clear.
 */
function clearLandmarks(pts: readonly Pt[], planner: RoadPlanner): Pt[] {
  let out = [...pts];
  for (const l of LANDMARKS) {
    const cx = l.x + 0.5;
    const cy = l.y + 0.5;
    const inE = (p: Pt) => inLandmarkFoot(p, l, FOOT_GAP * 0.9);
    if (!out.some(inE)) continue;
    const xs = cx + LANDMARK_FOOT.rx + FOOT_GAP;
    const side = (s: number, y: number): Pt => ({ x: cx + s * (xs - cx), y });
    const bottom = cy + LANDMARK_PORCH;
    const dry = (q: Pt[]) => q.every((p) => planner.isLand(p));
    /** From an outside point round to the front-bottom corner on side s. */
    const toFront = (p: Pt, s: number): Pt[] =>
      p.y >= bottom - 0.05
        ? []
        : [side(s, Math.max(p.y, cy - LANDMARK_FOOT.up - FOOT_GAP)), side(s, bottom)];
    const pick = (p: Pt, build: (s: number) => Pt[]): Pt[] => {
      const s0 = Math.sign(p.x - cx) || 1;
      const a = build(s0);
      if (dry(a)) return a;
      const b = build(-s0);
      return dry(b) ? b : a;
    };
    const door: Pt = { x: cx, y: cy };
    const onDoor = (p: Pt) => Math.hypot(p.x - cx, p.y - cy) < 1e-6;
    // A short track lying beside the footprint (both ends in its margin and
    // neither at the door) is pushed out to the nearest side instead.
    if (
      inE(out[0]!) &&
      inE(out[out.length - 1]!) &&
      !onDoor(out[0]!) &&
      !onDoor(out[out.length - 1]!)
    ) {
      out = out.map((p) => (inE(p) ? pushOut(p, cx, cy) : p));
      continue;
    }
    // Make the landmark end (if any) the last point.
    const endsHere = inE(out[out.length - 1]!);
    const startsHere = inE(out[0]!);
    if (startsHere && !endsHere) out.reverse();
    if (startsHere || endsHere) {
      const i = out.findIndex(inE);
      if (i <= 0) continue; // the whole road is inside: leave it (no such road)
      const from = out[i - 1]!;
      const tail = pick(from, (s) => [...toFront(from, s), { x: cx, y: bottom }]);
      const seg = densify([
        from,
        ...chaikin([from, ...tail], 2).slice(1, -1),
        { x: cx, y: bottom },
        door,
      ]);
      out = [...out.slice(0, i), ...seg.slice(1)];
      if (startsHere && !endsHere) out.reverse();
      continue;
    }
    // Passing by: replace the run inside with a detour round the front.
    const i = out.findIndex(inE);
    let j = out.length - 1;
    while (j > i && !inE(out[j]!)) j--;
    const a = out[i - 1]!;
    const b = out[j + 1]!;
    const sa = Math.sign(a.x - cx) || 1;
    const sb = Math.sign(b.x - cx) || -sa;
    const mid = [...toFront(a, sa), ...toFront(b, sb).reverse()];
    const seg = densify(chaikin([a, ...mid, b], 2)).slice(1, -1);
    out = [...out.slice(0, i), ...seg, ...out.slice(j + 1)];
  }
  return out;
}

/** Adds points so no step is longer than half a tile (keeps endpoints and corners). */
function densify(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5));
    for (let k = 1; k <= n; k++)
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** Moves a point in a landmark's footprint margin to the nearest outside edge. */
function pushOut(p: Pt, cx: number, cy: number): Pt {
  const xs = LANDMARK_FOOT.rx + FOOT_GAP;
  const top = cy - LANDMARK_FOOT.up - FOOT_GAP;
  const bottom = cy + LANDMARK_PORCH;
  const opts: [number, Pt][] = [
    [cx + xs - p.x, { x: cx + xs, y: p.y }],
    [p.x - (cx - xs), { x: cx - xs, y: p.y }],
    [p.y - top, { x: p.x, y: top }],
    [bottom - p.y, { x: p.x, y: bottom }],
  ];
  opts.sort((a, b) => a[0] - b[0]);
  return opts[0]![1];
}

/** Minimum spanning tree (Prim) over points. */
export function mst(pts: readonly Pt[]): [number, number][] {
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

function coastToward(planner: RoadPlanner, from: BiomeId, to: BiomeId): Pt {
  const a = CONTINENTS[from];
  const b = CONTINENTS[to];
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const L = Math.hypot(dx, dy);
  // Walk from the middle of the strait back towards our centre; first land wins.
  for (let t = L / 2; t > 0; t -= 0.25) {
    const p = { x: a.cx + (dx / L) * t, y: a.cy + (dy / L) * t };
    if (planner.isLand(p)) return { x: Math.floor(p.x) + 0.5, y: Math.floor(p.y) + 0.5 };
  }
  return { x: a.cx, y: a.cy };
}

function buildPlaces(seed: string): Place[] {
  const places: Place[] = [];
  const used = new Set<string>(LANDMARKS.map((l) => l.name));
  for (const biome of WORLD_BIOMES) {
    const r = mulberry(hashString(`${seed}:atlas:places:${biome}`));
    let made = 0;
    for (let i = 0; made < PLACES_PER_BIOME && i < PLACES_PER_BIOME * 6; i++) {
      const id = `place:${biome}:${i}`;
      const p = placeDen(id, biome, seed);
      const rank = r();
      if (LANDMARKS.some((l) => Math.hypot(l.x + 0.5 - p.x, l.y + 0.5 - p.y) < 5)) continue;
      if (places.some((q) => q.biome === biome && Math.hypot(q.x - p.x, q.y - p.y) < 4.2)) continue;
      let name = placeName(id, biome);
      for (let k = 1; used.has(name) && k < 8; k++) name = placeName(`${id}#${k}`, biome);
      if (used.has(name)) continue;
      used.add(name);
      places.push({ id, name, biome, x: p.x, y: p.y, rank });
      made++;
    }
  }
  return places;
}

const cache = new Map<string, AtlasFeatures>();

/** Builds (once per seed) every seed-derived feature of the atlas. */
export function buildFeatures(seed: string = WORLD_SEED): AtlasFeatures {
  const hit = cache.get(seed);
  if (hit) return hit;
  const g = buildGrids(seed);
  const riverMask = new Int32Array(GW * GH).fill(-1);
  const rivers = traceRivers(seed, g, riverMask);
  const planner = new RoadPlanner(g, riverMask);
  const roads: Road[] = [];
  const seaLanes: SeaLane[] = [];
  const harboursBy = new Map<BiomeId, Pt[]>();
  for (const [a, b] of SEA_LANE_PAIRS) {
    const ha = coastToward(planner, a, b);
    const hb = coastToward(planner, b, a);
    const mx = (ha.x + hb.x) / 2 + (hb.y - ha.y) * 0.12;
    const my = (ha.y + hb.y) / 2 - (hb.x - ha.x) * 0.12;
    seaLanes.push({ a: ha, b: hb, c: { x: mx, y: my } });
    harboursBy.set(a, [...(harboursBy.get(a) ?? []), ha]);
    harboursBy.set(b, [...(harboursBy.get(b) ?? []), hb]);
  }
  for (const biome of WORLD_BIOMES) {
    const pts: Pt[] = [
      ...LANDMARKS.filter((l) => l.biome === biome).map((l) => ({ x: l.x + 0.5, y: l.y + 0.5 })),
      ...(harboursBy.get(biome) ?? []),
    ];
    for (const [i, j] of mst(pts)) {
      const p = planner.route(pts[i]!, pts[j]!);
      roads.push(
        p ? { pts: chaikin(p, 3), kind: "highway" } : { pts: [pts[i]!, pts[j]!], kind: "ferry" },
      );
    }
  }
  const places = buildPlaces(seed);
  // Village tracks: each place joins the nearest road node with a short track.
  const nodes = roads
    .filter((r) => r.kind === "highway")
    .flatMap((r) => r.pts.filter((_, i) => i % 8 === 0));
  for (const v of places) {
    let best: Pt | null = null;
    let bd = Number.POSITIVE_INFINITY;
    for (const n of nodes) {
      const d = Math.hypot(n.x - v.x, n.y - v.y);
      if (d < bd) {
        bd = d;
        best = n;
      }
    }
    if (!best || bd < 1.5 || bd > 16 || v.rank < 0.35) continue;
    const p = planner.route(v, best);
    if (p && p.length > 1) roads.push({ pts: chaikin(p, 3), kind: "track" });
  }
  const features: AtlasFeatures = {
    seed,
    version: FEATURES_VERSION,
    rivers,
    roads: roads.map((r) =>
      r.kind === "ferry" ? r : { ...r, pts: clearLandmarks(r.pts, planner) },
    ),
    harbours: [...harboursBy.values()].flat(),
    seaLanes,
    places,
  };
  cache.set(seed, features);
  return features;
}
