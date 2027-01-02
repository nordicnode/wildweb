// Where each den's lair stands up close (ADR-0049, ADR-0077), and where a single
// site is marked at every zoom. Pure and seed-derived: the Close terrain clears
// ground under exactly these lairs, the den markers stand on them, and the
// "You are here" pin, the centre-on-me button and the search jump all ask
// `placeSite` so the pin can never drift away from the lair it marks.
import { type BiomeId, landmarkFor, mapPositionFor } from "@wildweb/shared";
import type { DenPoint, MapDataSource } from "./datasource";
import type { AtlasFeatures } from "./features";
import { type LairTier, lairTierOf } from "./lairs/kit";
import {
  hamletLairs,
  LAIR_FOOT,
  lairSpot,
  lairsClash,
  lairWet,
  nearLandmark,
  wildlifeAt,
} from "./places";

/** Offsets (tiles) an unclaimed place tries, nearest first, when its own spot is taken (ADR-0077). */
export const PLACE_NUDGES: readonly (readonly [number, number])[] = [
  [0, 0],
  [2.6, 0.6],
  [-2.6, 0.6],
  [0, 2.4],
  [0, -2.4],
  [3.4, 2.6],
  [-3.4, 2.6],
  [3.4, -2.2],
  [-3.4, -2.2],
  [5, 0],
  [-5, 0],
  [0, 4.2],
];

/** How far (tiles) a lair can end up from its den point: nudges plus lairSpot's own. */
const LAIR_REACH = 10;

export interface LaidDen {
  d: DenPoint;
  x: number;
  y: number;
  tier: LairTier;
  extra: number;
}

interface FixedSpots {
  hamlets: { x: number; y: number; tier: LairTier }[];
  wild: { x: number; y: number }[];
}
const fixedCache = new WeakMap<AtlasFeatures, FixedSpots>();

/** What every Close lair keeps clear of: hamlet lairs, wild creatures, landmarks. */
export function blockedSpot(
  features: AtlasFeatures,
  me: { x: number; y: number; tier: LairTier },
): boolean {
  let fixed = fixedCache.get(features);
  if (!fixed) {
    fixed = {
      hamlets: features.places.flatMap((p) => hamletLairs(p, features)),
      wild: features.places.flatMap((p) => {
        const w = wildlifeAt(p, features);
        return w ? [{ x: w.x, y: w.y }] : [];
      }),
    };
    fixedCache.set(features, fixed);
  }
  const f = LAIR_FOOT[me.tier];
  return (
    nearLandmark(me.x, me.y, f.hw, f.up) ||
    fixed.hamlets.some(
      (h) => Math.abs(h.x - me.x) < 6 && Math.abs(h.y - me.y) < 6 && lairsClash(h, me),
    ) ||
    fixed.wild.some((w) => Math.abs(w.x - me.x) < 0.9 + f.hw && Math.abs(w.y - me.y) < 1.4)
  );
}

/**
 * The den lairs drawn up close (ADR-0049), the same whatever part of the map
 * is on screen: each den stands on its dry spot unless a stronger den's lair
 * (held before unclaimed, then higher weight, then key) would overlap it, in
 * which case it folds into that lair's "+n".
 */
export function layoutDens(
  features: AtlasFeatures,
  source: MapDataSource,
  rect: { x0: number; y0: number; x1: number; y1: number },
): LaidDen[] {
  return layoutAll(features, source, rect)
    .filter((c) => !c.host)
    .filter((c) => c.x >= rect.x0 && c.x <= rect.x1 && c.y >= rect.y0 && c.y <= rect.y1);
}

/**
 * Per-chunk memo for the Close den layout (task #144, ADR-0579). Panning runs
 * updateChunks() every frame and asked closeDens() for every inner+ring chunk
 * twice (terrain and roads); each call re-ran layoutDens over the chunk plus
 * its spur reach. A chunk's dens only change when the data does, so lay each
 * chunk out once per (source, source.version) and serve every later frame and
 * layer from the cache. Oldest chunks evict past the cap.
 */
export function chunkDenMemo<T>(
  cap = 512,
): (source: { readonly version: number } | null, cx: number, cy: number, compute: () => T) => T {
  let heldSource: { readonly version: number } | null | undefined;
  let heldVersion = -1;
  const cache = new Map<string, T>();
  return (source, cx, cy, compute) => {
    const version = source?.version ?? -1;
    if (source !== heldSource || version !== heldVersion) {
      cache.clear();
      heldSource = source;
      heldVersion = version;
    }
    const key = `${cx},${cy}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const value = compute();
    cache.set(key, value);
    if (cache.size > cap) cache.delete(cache.keys().next().value as string);
    return value;
  };
}

function layoutAll(
  features: AtlasFeatures,
  source: MapDataSource,
  rect: { x0: number; y0: number; x1: number; y1: number },
): (LaidDen & { host?: LaidDen })[] {
  const m = 6;
  const wide = { x0: rect.x0 - m, y0: rect.y0 - m, x1: rect.x1 + m, y1: rect.y1 + m };
  const cands: (LaidDen & { host?: LaidDen })[] = [];
  for (const d of source.getRegion(wide, 2).dens) {
    if (d.landmark) continue;
    const tier = lairTierOf(d);
    // A held den stands on its spot or not at all; the player's own unclaimed
    // place looks a little further for free, dry ground so it always exists (ADR-0077).
    const tries = d.unclaimed ? PLACE_NUDGES : PLACE_NUDGES.slice(0, 1);
    for (const [dx, dy] of tries) {
      const at = lairSpot(features, d.x + dx, d.y + dy, tier);
      if (!at) continue;
      const me = { x: at.x, y: at.y, tier };
      if (blockedSpot(features, me)) continue;
      cands.push({ d, ...me, extra: 0 });
      break;
    }
  }
  const rank = (c: LaidDen): number => (c.d.unclaimed ? 0 : 1);
  const stronger = (a: LaidDen, b: LaidDen) =>
    rank(a) > rank(b) ||
    (rank(a) === rank(b) &&
      (a.d.weight > b.d.weight || (a.d.weight === b.d.weight && a.d.key < b.d.key)));
  const shown = cands.filter(
    (c) => !cands.some((e) => e !== c && stronger(e, c) && lairsClash(e, c)),
  );
  for (const c of cands) {
    if (shown.includes(c)) continue;
    const host = shown.find((s) => lairsClash(s, c));
    if (host) {
      host.extra++;
      c.host = host;
    }
  }
  return cands;
}

export interface SitePlacement {
  /** The lair's anchor (its ground line, centred): where the site is marked at every zoom. */
  x: number;
  y: number;
  /** The lair standing there up close, or null when none could (then (x, y) is still dry when possible). */
  tier: LairTier | null;
  /** A curated landmark's grand lair. */
  landmark: boolean;
  /** Set when the site's own lair folded into a stronger neighbour's: the pin marks that lair. */
  hostKey?: string;
}

/** The data point a site stands on: its held den, its visited place, else its own spot. */
function siteDen(source: MapDataSource, key: string): DenPoint | null {
  const held = source.denPoint?.(key);
  if (held) return held;
  const visited = source.visitedPlaces?.().find((p) => p.key === key);
  if (visited) return visited;
  return null;
}

/**
 * Where a site is marked on the map, the same at World, Region and Close: the
 * anchor of the lair the Close view draws for it (relocated onto nearby dry,
 * free ground for an unclaimed place; a held den only on its own spot), the
 * landmark's grand lair for a curated site, or, failing a lair, the nearest
 * dry ground to its spot. Never in water when any dry ground is near.
 */
export function placeSite(
  features: AtlasFeatures,
  source: MapDataSource | null,
  key: string,
  biome: BiomeId,
): SitePlacement {
  const landmark = landmarkFor(key);
  if (landmark && landmark.biome === biome)
    return { x: landmark.x + 0.5, y: landmark.y + 0.5, tier: null, landmark: true };
  const den = source ? siteDen(source, key) : null;
  const p = den ?? mapPositionFor(key, biome);
  if (source && den) {
    const r = LAIR_REACH;
    const all = layoutAll(features, source, { x0: p.x - r, y0: p.y - r, x1: p.x + r, y1: p.y + r });
    const mine = all.find((c) => c.d.key === key);
    if (mine && !mine.host) return { x: mine.x, y: mine.y, tier: mine.tier, landmark: false };
    if (mine?.host)
      return {
        x: mine.host.x,
        y: mine.host.y,
        tier: mine.host.tier,
        landmark: false,
        hostKey: mine.host.d.key,
      };
  }
  // No lair stands for it: the nearest dry ground to its spot, never the water.
  const tier: LairTier = den ? lairTierOf(den) : 0;
  for (const [dx, dy] of PLACE_NUDGES) {
    const at = lairSpot(features, p.x + dx, p.y + dy, tier);
    if (at) return { x: at.x, y: at.y, tier: null, landmark: false };
  }
  return { x: p.x, y: p.y, tier: null, landmark: false };
}

/** Whether a site's mark would sit in water (test and debug helper). */
export function placementWet(features: AtlasFeatures, at: { x: number; y: number }): boolean {
  return lairWet(features, at.x, at.y, 0);
}
