// Stateless walker agents for living villages C6 (ADR-0528, people.md F2/F3):
// position = f(seed, slot, shift, t). No person exists anywhere: a slot is a
// phase and a hash, so the same clock second gives the same crowd on every
// machine, nothing is stored or synced, and a slot that was never on screen is
// already where it "would have been". Evaluating a walker allocates nothing
// (the caller owns the SoA output buffer), and the caps of people.md 4.1 and
// the on-screen allocator live here so the renderer and the tests share them.
import { ART_PX } from "../lod";
import { ROUTE_ACTIVITIES, type WalkGraph } from "./walkgraph";

/** On-screen caps (people.md 4.1): high tier and low tier. */
export const FOLK_CAP: Readonly<Record<"high" | "low", { walkers: number; throngs: number }>> = {
  high: { walkers: 1500, throngs: 300 },
  low: { walkers: 500, throngs: 120 },
};
/** Region aggregate particle cap (people.md 4). */
export const REGION_CAP = 400;

/**
 * Hard on-screen caps at each zoom level (living-villages decision 5):
 * World draws no folk, Region at most 400 aggregate particles, Close at most
 * the tier's walkers + throng tiles. The allocator and the layer both read
 * these numbers, so a zoom level can never draw past its budget.
 */
export function folkCapsForLod(
  lod: number,
  tier: "high" | "low",
): { walkers: number; throngs: number; region: number } {
  if (lod === 1) return { walkers: 0, throngs: 0, region: REGION_CAP };
  if (lod === 2)
    return { walkers: FOLK_CAP[tier].walkers, throngs: FOLK_CAP[tier].throngs, region: 0 };
  return { walkers: 0, throngs: 0, region: 0 };
}

/**
 * The folk clock. Under reduced motion the first drawn second is held for
 * every later frame — folk are frozen in place (still drawn, never moving),
 * however often the map re-renders for a pan or zoom. Otherwise time passes
 * through unchanged.
 */
export class FolkClock {
  private held: number | null = null;
  constructor(private readonly reducedMotion: boolean) {}
  now(t: number): number {
    if (!this.reducedMotion) return t;
    if (this.held === null) this.held = t;
    return this.held;
  }
  get frozen(): boolean {
    return this.reducedMotion;
  }
}
/** Seconds a slot fades in and out. */
export const WALKER_FADE_S = 0.25;
/** Tiles per second: speed = (min + span * hash01) at 40 art px per tile. */
export const WALKER_SPEED = { min: 0.5, span: 0.3 } as const;
/** Animation frames per second at Close (idle walk cycles at 8). */
export const WALKER_ANIM_FPS = 12;
/** Outdoors per walkable tile above which squares and markets also get throng tiles. */
export const THRONG_DENSITY = 40;
/** Most throng tiles one settlement gets (the global cap is enforced by the allocator). */
export const THRONG_MAX = 24;
/** Walkers per walkable tile and the crowd square-root bound (people.md 3.3). */
export const WALKERS_PER_TILE = 3;
export const DWELLER_SHIFT_S = { min: 300, max: 900 } as const;
export const WALKER_SHIFT_S = { min: 60, max: 180 } as const;
/** Which activities are dwellers (5–15 min shifts) rather than walkers (60–180 s). */
const DWELLER = [false, true, true, false, true, true, false, false, true] as const;

/** Float fields written per walker: x, y (Close art px), alpha, dir, frame, activity. */
export const WALKER_STRIDE = 6;

function mix32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * 32-bit hash of a settlement seed, activity, slot, shift and salt. Pure
 * integer arithmetic, so it never allocates a string and is identical on
 * every machine (unlike hashSeedString, which takes a string).
 */
export function walkerHash(
  seed: number,
  activity: number,
  slot: number,
  shift: number,
  salt = 0,
): number {
  let h = mix32(seed ^ 0x9e3779b9);
  h = mix32(h ^ Math.imul(activity + 1, 0x85ebca6b));
  h = mix32(h ^ Math.imul(slot + 1, 0xc2b2ae35));
  h = mix32(h ^ Math.imul(shift + 1, 0x27d4eb2f));
  h = mix32(h ^ Math.imul(salt + 1, 0x165667b1));
  return h >>> 0;
}

/** First two mixes of walkerHash (seed + activity), shared by a whole activity. */
function hashPrefix(seed: number, activity: number): number {
  return mix32(mix32(seed ^ 0x9e3779b9) ^ Math.imul(activity + 1, 0x85ebca6b));
}

function hashFromPrefix(prefix: number, slot: number, shift: number, salt: number): number {
  let h = mix32(prefix ^ Math.imul(slot + 1, 0xc2b2ae35));
  h = mix32(h ^ Math.imul(shift + 1, 0x27d4eb2f));
  h = mix32(h ^ Math.imul(salt + 1, 0x165667b1));
  return h >>> 0;
}

export function hash01(h: number): number {
  return (h >>> 0) / 4294967296;
}

/** Shift length in seconds for one slot: dwellers 5–15 min, walkers 60–180 s. */
export function shiftSeconds(seed: number, activity: number, slot: number): number {
  const range = DWELLER[activity] ? DWELLER_SHIFT_S : WALKER_SHIFT_S;
  const r = (walkerHash(seed, activity, slot, -1, 11) >>> 16) / 65536;
  return range.min + r * (range.max - range.min);
}

/** Honest visible walkers of one settlement (people.md 3.3). */
export function visibleWalkers(walkableTiles: number, outdoors: number): number {
  if (!(walkableTiles > 0) || !(outdoors > 0)) return 0;
  return Math.min(WALKERS_PER_TILE * Math.floor(walkableTiles), Math.round(Math.sqrt(outdoors)));
}

/** Throng tiles of one settlement: none below the honest density, then a few crowded patches. */
export function throngTiles(outdoors: number, walkableTiles: number): number {
  if (!(walkableTiles > 0) || !(outdoors > 0)) return 0;
  const density = outdoors / walkableTiles;
  if (density <= THRONG_DENSITY) return 0;
  return Math.min(THRONG_MAX, Math.floor((density / THRONG_DENSITY) * 3));
}

export interface WalkerDemand {
  walkableTiles: number;
  /** Outdoor pool count O_s from the folk model (C3). */
  outdoors: number;
  /** On-screen area times (1.5 − distance from the screen centre): who keeps the budget. */
  weight: number;
}

export interface WalkerAlloc {
  walkers: number;
  throngs: number;
}

/** Largest-remainder scaling of integer requests to a budget, never above a request. */
export function scaleToBudget(
  requests: ArrayLike<number>,
  weights: ArrayLike<number>,
  budget: number,
  out: Int32Array,
): number {
  let sum = 0;
  for (let i = 0; i < requests.length; i++) sum += requests[i]!;
  if (sum <= budget || sum === 0) {
    let total = 0;
    for (let i = 0; i < requests.length; i++) {
      out[i] = requests[i]!;
      total += requests[i]!;
    }
    return total;
  }
  let wsum = 0;
  for (let i = 0; i < requests.length; i++) wsum += Math.max(0, weights[i] ?? 0);
  const shares = new Float64Array(requests.length);
  let used = 0;
  for (let i = 0; i < requests.length; i++) {
    const w = wsum > 0 ? Math.max(0, weights[i] ?? 0) / wsum : 1 / requests.length;
    const share = Math.min(requests[i]!, budget * w);
    const base = Math.floor(share);
    out[i] = base;
    used += base;
    shares[i] = share - base;
  }
  // Hand the leftover to the largest remainders that still have room.
  let left = Math.min(budget, sum) - used;
  while (left > 0) {
    let best = -1;
    let bestR = 0;
    for (let i = 0; i < requests.length; i++) {
      if (out[i]! >= requests[i]!) continue;
      if (shares[i]! > bestR) {
        bestR = shares[i]!;
        best = i;
      }
    }
    if (best < 0) break;
    out[best] = out[best]! + 1;
    shares[best] = 0;
    left--;
  }
  let total = 0;
  for (let i = 0; i < requests.length; i++) total += out[i]!;
  return total;
}

/**
 * Splits the on-screen budget across visible settlements: each asks for its
 * honest visible count and throng tiles; when they do not fit, the budget is
 * shared by weight with largest remainders. `out` must hold `demands.length`
 * entries. Returns the walkers granted.
 */
export function allocateWalkers(
  demands: readonly WalkerDemand[],
  budgetWalkers: number,
  budgetThrongs: number,
  out: WalkerAlloc[],
): number {
  const n = demands.length;
  const rawWalkers = new Int32Array(n);
  const rawThrongs = new Int32Array(n);
  const weights = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const d = demands[i]!;
    rawWalkers[i] = visibleWalkers(d.walkableTiles, d.outdoors);
    rawThrongs[i] = throngTiles(d.outdoors, d.walkableTiles);
    weights[i] = Math.max(0, d.weight);
  }
  const walkers = new Int32Array(n);
  const throngs = new Int32Array(n);
  const granted = scaleToBudget(
    rawWalkers,
    weights,
    Math.max(0, Math.floor(budgetWalkers)),
    walkers,
  );
  scaleToBudget(rawThrongs, weights, Math.max(0, Math.floor(budgetThrongs)), throngs);
  for (let i = 0; i < n; i++) out[i] = { walkers: walkers[i]!, throngs: throngs[i]! };
  return granted;
}

/** Splits one settlement's walker count across the nine activity pools using the pool counts. */
export function allocateActivities(
  pools: ArrayLike<number>,
  total: number,
  out: Int32Array,
): number {
  const n = Math.min(ROUTE_ACTIVITIES, pools.length);
  let sum = 0;
  for (let a = 0; a < n; a++) sum += Math.max(0, pools[a] ?? 0);
  if (sum <= 0 || total <= 0) {
    for (let a = 0; a < ROUTE_ACTIVITIES; a++) out[a] = 0;
    return 0;
  }
  let used = 0;
  const remainders = new Float64Array(ROUTE_ACTIVITIES);
  for (let a = 0; a < ROUTE_ACTIVITIES; a++) {
    const share = a < n ? (total * Math.max(0, pools[a] ?? 0)) / sum : 0;
    const base = Math.floor(share);
    out[a] = base;
    used += base;
    remainders[a] = share - base;
  }
  let left = total - used;
  while (left > 0) {
    let best = 0;
    let bestR = -1;
    for (let a = 0; a < ROUTE_ACTIVITIES; a++)
      if (remainders[a]! > bestR) {
        bestR = remainders[a]!;
        best = a;
      }
    out[best] = out[best]! + 1;
    remainders[best] = -1;
    left--;
  }
  return total;
}

/** Writes the point `dist` art px along route `route` into out[offset..+3] (x, y, dir). */
function pointOnRoute(
  graph: WalkGraph,
  route: number,
  dist: number,
  out: Float32Array,
  offset: number,
): void {
  const start = graph.routeStart[route]!;
  const len = graph.routeLen[route]!;
  const length = graph.routeLength[route]!;
  const d = dist < 0 ? 0 : dist > length ? length : dist;
  let lo = 0;
  let hi = len - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (graph.cum[start + mid]! <= d) lo = mid;
    else hi = mid;
  }
  const a = start + lo;
  const b = Math.min(start + len - 1, a + 1);
  const ax = graph.points[a * 2]!;
  const ay = graph.points[a * 2 + 1]!;
  const bx = graph.points[b * 2]!;
  const by = graph.points[b * 2 + 1]!;
  const da = graph.cum[a]!;
  const db = graph.cum[b]!;
  const t = db > da ? Math.max(0, Math.min(1, (d - da) / (db - da))) : 0;
  const dx = bx - ax;
  out[offset] = ax + dx * t;
  out[offset + 1] = ay + (by - ay) * t;
  out[offset + 3] = dx < 0 ? -1 : 1;
}

/**
 * Evaluates one slot of one activity at clock second `t` and writes its
 * WALKER_STRIDE floats into `out` at `offset`: x, y (Close art px), alpha,
 * dir (+1/-1), frame, activity index. Returns false (alpha 0) when the
 * settlement has no route for that activity or the slot is between shifts.
 */
export function evalWalker(
  graph: WalkGraph,
  seed: number,
  activity: number,
  slot: number,
  t: number,
  out: Float32Array,
  offset: number,
): boolean {
  return evalWalkerPrefixed(graph, hashPrefix(seed, activity), activity, slot, t, out, offset);
}

function evalWalkerPrefixed(
  graph: WalkGraph,
  prefix: number,
  activity: number,
  slot: number,
  t: number,
  out: Float32Array,
  offset: number,
): boolean {
  const count = graph.actCount[activity] ?? 0;
  if (count === 0) {
    out[offset + 2] = 0;
    return false;
  }
  // One hash per slot: high bits set the shift length, low bits its phase.
  const range = DWELLER[activity] ? DWELLER_SHIFT_S : WALKER_SHIFT_S;
  const slotHash = hashFromPrefix(prefix, slot, -1, 11);
  const L = range.min + ((slotHash >>> 16) / 65536) * (range.max - range.min);
  const phi = ((slotHash & 0xffff) / 65536) * L;
  const tt = t + phi;
  const k = Math.floor(tt / L);
  const u = tt / L - k;
  const h = hashFromPrefix(prefix, slot, k, 0);
  const route = graph.actStart[activity]! + (h % count);
  const speed = (WALKER_SPEED.min + WALKER_SPEED.span * ((h >>> 8) / 16777216)) * ART_PX[2];
  const len = graph.routeLength[route]!;
  const fade = WALKER_FADE_S;
  const usable = Math.max(0, L - 2 * fade);
  const oneWay = Math.min(usable / 2, len / Math.max(1e-6, speed));
  const dwell = Math.max(0, usable - 2 * oneWay);
  const walked = oneWay * speed;
  const s = u * L;
  let dist = 0;
  let alpha = 1;
  if (s < fade) {
    alpha = fade > 0 ? s / fade : 1;
  } else if (s < fade + oneWay) {
    dist = speed * (s - fade);
  } else if (s < fade + oneWay + dwell) {
    dist = walked;
  } else if (s < fade + 2 * oneWay + dwell) {
    dist = walked - speed * (s - fade - oneWay - dwell);
  } else {
    alpha = fade > 0 ? (L - s) / fade : 0;
  }
  alpha = Math.max(0, Math.min(1, alpha));
  pointOnRoute(graph, route, dist, out, offset);
  out[offset + 2] = alpha;
  out[offset + 4] = (Math.floor(t * WALKER_ANIM_FPS) + h) % 4;
  out[offset + 5] = activity;
  return alpha > 0;
}

/**
 * Evaluates `counts[a]` slots for every activity into `out` (WALKER_STRIDE
 * floats per walker) and returns how many slots were written. Zero allocations
 * after the caller has sized `out`.
 */
export function evalSettlement(
  graph: WalkGraph,
  seed: number,
  counts: ArrayLike<number>,
  t: number,
  out: Float32Array,
  offset = 0,
): number {
  let at = offset;
  for (let a = 0; a < ROUTE_ACTIVITIES; a++) {
    const n = counts[a] ?? 0;
    const prefix = hashPrefix(seed, a);
    for (let j = 0; j < n; j++) {
      evalWalkerPrefixed(graph, prefix, a, j, t, out, at * WALKER_STRIDE);
      at++;
    }
  }
  return at - offset;
}

/**
 * One throng particle: a fixed crowd patch on a market or square route. Its
 * position is the midpoint of a seeded route, so it is stable in time and
 * allocates nothing.
 */
export function evalThrong(
  graph: WalkGraph,
  seed: number,
  slot: number,
  out: Float32Array,
  offset: number,
): boolean {
  if (graph.routes === 0) return false;
  const h = walkerHash(seed, 0, slot, 0, 71);
  const route = h % graph.routes;
  const len = graph.routeLength[route]!;
  const dist = len * (0.35 + 0.3 * hash01(walkerHash(seed, 0, slot, 0, 72)));
  pointOnRoute(graph, route, dist, out, offset);
  out[offset + 2] = 1;
  out[offset + 3] = 0;
  out[offset + 4] = slot % 3;
  out[offset + 5] = 0;
  return true;
}

/** Seed of one settlement from the world seed hash and its cell. */
export function settlementSeed(worldSeed: number, cell: number): number {
  return walkerHash(worldSeed, 0, cell, 0, 5);
}
