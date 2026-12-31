// What stands at each named place of the wilds (ADR-0044): a hamlet of
// unclaimed lairs in the Close view, and sometimes a wild creature nearby.
// Pure and seed-derived, shared by the painter (which bakes the lairs) and the
// page (which hit-tests and labels them).
import { type BiomeId, LANDMARKS, WORLD_BIOMES } from "@wildweb/shared";
import { closeRiverPts, closeRoadPts } from "./close/paths";
import type { Place, River, Road } from "./features";
import type { LairTier } from "./lairs/kit";
import { hashString, mulberry } from "./noise";
import { sample } from "./terrain";

export interface HamletLair {
  key: string;
  x: number;
  y: number;
  tier: LairTier;
}

/**
 * How much ground a Close-view lair covers, in world tiles from its anchor
 * (ADR-0049, measured on the kit at its Close scale over every biome): half
 * its width, how far it rises (top growths and banner included) and how far
 * its skirt reaches below the ground line. Hamlets, den markers and the
 * flora clearings all use it, so lairs keep clear of each other and of trees.
 */
export const LAIR_FOOT: Readonly<Record<LairTier, { hw: number; up: number; down: number }>> = {
  0: { hw: 0.98, up: 1.7, down: 0.2 },
  1: { hw: 1.2, up: 2.05, down: 0.22 },
  2: { hw: 1.45, up: 2.4, down: 0.26 },
};

/** Air kept between two lairs (tiles). */
export const LAIR_GAP = 0.25;

/**
 * Whether two Close-view lairs would overlap on screen: side by side they need
 * their half widths apart; one in front of the other needs the front one's
 * top to clear the back one's skirt.
 */
export function lairsClash(
  a: { x: number; y: number; tier: LairTier },
  b: { x: number; y: number; tier: LairTier },
  gap = LAIR_GAP,
): boolean {
  const fa = LAIR_FOOT[a.tier];
  const fb = LAIR_FOOT[b.tier];
  if (Math.abs(a.x - b.x) >= fa.hw + fb.hw + gap) return false;
  const [front, back, ff, fk] = a.y >= b.y ? [a, b, fa, fb] : [b, a, fb, fa];
  return front.y - back.y < ff.up + fk.down + gap;
}

/** The ground a lair clears of trees and rocks (tiles), so nothing grows through it. */
export function lairClearing(l: { x: number; y: number; tier: LairTier }): {
  x: number;
  y: number;
  rx: number;
  up: number;
  down: number;
} {
  const f = LAIR_FOOT[l.tier];
  // The page draws lairs over the terrain, so a tree standing in front of a
  // lair (trunk below its ground line) would be painted under it: those go,
  // as far down as a canopy reaches (about two tiles), and so do trunks in
  // the lair's lower half, which would seem to grow through it. Trees behind
  // the lair stay: it stands in front of the forest edge.
  return { x: l.x, y: l.y, rx: f.hw + 0.45, up: f.up * 0.45, down: f.down + 2.1 };
}

/**
 * A hamlet's unclaimed lairs: the biggest in the middle, the others side by
 * side in a loose row, each kept clear of the ones already placed (never
 * stacked), on dry land.
 */
/** What the lair layout needs of the seed features. */
export interface LairWorld {
  places: readonly Place[];
  rivers: readonly River[];
  roads?: readonly Road[];
}

export function hamletLairs(place: Place, world?: LairWorld): HamletLair[] {
  if (!world) return ownHamlet(place);
  let all = settled.get(world);
  if (!all) {
    all = settleHamlets(world);
    settled.set(world, all);
  }
  return all.get(place.id) ?? [];
}

/**
 * Whether a lair's ground (its width along the ground line) would sit on a
 * river or its banks: a lair never straddles water.
 */
export function lairWet(
  world: LairWorld,
  x: number,
  y: number,
  tier: LairTier,
  /** Baked into the terrain (hamlets): the roads layer draws above it, so no road may cross any of it. */
  baked = false,
): boolean {
  const hw = LAIR_FOOT[tier].hw + 0.15;
  for (const dx of [-hw, 0, hw]) {
    const s = sample(x + dx, y, 1);
    if (!s.land) return true;
    // Mountain rock (highland crags, cavern spires) is no ground to build on:
    // the Close painter fills it with crags a lair would sit on.
    const b = WORLD_BIOMES[s.bi];
    if ((b === "highlands" && s.h > 0.56) || (b === "caverns" && s.mtn > 0.5)) return true;
  }
  for (const rv of world.rivers) {
    const pts = closeRiverPts(rv);
    if (!nearBox(pts, x, y, hw + 1)) continue;
    const n = pts.length;
    for (let i = 0; i < n; i += 2) {
      const pt = pts[i] as { x: number; y: number };
      // River half width plus its bank, in tiles (at most about 0.45).
      const r = ((rv.biome === "swamp" ? 6 : 5) + (i / Math.max(1, n - 1)) * 9 + 4) / 40;
      if (Math.abs(pt.x - x) < hw + r && pt.y > y - 1.1 - r && pt.y < y + 0.45 + r) return true;
    }
  }
  // Nor on a road (a lair's front sits on its ground line).
  for (const rd of world.roads ?? []) {
    if (rd.kind === "ferry") continue;
    const pts = closeRoadPts(rd, world);
    if (!nearBox(pts, x, y, hw + 1)) continue;
    for (const pt of pts)
      if (
        Math.abs(pt.x - x) < hw + 0.15 &&
        pt.y > y - (baked ? LAIR_FOOT[tier].up + 0.25 : 0.7) &&
        pt.y < y + 0.4
      )
        return true;
  }
  return false;
}

const boxes = new WeakMap<readonly { x: number; y: number }[], [number, number, number, number]>();
/** Whether a polyline's bounding box comes within m tiles of (x, y). */
function nearBox(
  pts: readonly { x: number; y: number }[],
  x: number,
  y: number,
  m: number,
): boolean {
  let b = boxes.get(pts);
  if (!b) {
    b = [1e9, 1e9, -1e9, -1e9];
    for (const p of pts) {
      if (p.x < b[0]) b[0] = p.x;
      if (p.y < b[1]) b[1] = p.y;
      if (p.x > b[2]) b[2] = p.x;
      if (p.y > b[3]) b[3] = p.y;
    }
    boxes.set(pts, b);
  }
  return x > b[0] - m && x < b[2] + m && y > b[1] - m && y < b[3] + m;
}

/**
 * Where a den's lair stands in the Close view: its own spot, or the nearest
 * small nudge onto dry ground, or nowhere (null) when there is none.
 */
export function lairSpot(
  world: LairWorld,
  x: number,
  y: number,
  tier: LairTier,
): { x: number; y: number } | null {
  for (const [dx, dy] of CENTRE_NUDGES) {
    if (!lairWet(world, x + dx, y + dy, tier)) return { x: x + dx, y: y + dy };
  }
  return null;
}

/**
 * Hamlets a few tiles apart would overlap: settle the whole world once, every
 * place's central lair first (highest rank first), then the side lairs, each
 * kept only when it clears every lair already standing.
 */
const CENTRE_NUDGES: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 1.6],
  [1.8, 0.8],
  [-1.8, 0.8],
  [0, -1.6],
  [2.6, 1.8],
  [-2.6, 1.8],
  [0, 2.8],
  [3.4, -0.4],
  [-3.4, -0.4],
  [0, -2.8],
  [1.2, 1.1],
  [-1.2, 1.1],
  [1.2, -1.1],
  [-1.2, -1.1],
  [2.2, 3.0],
  [-2.2, 3.0],
  [4.2, 1.4],
  [-4.2, 1.4],
];

const SIDE_NUDGES: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 1.2],
  [0, -1.2],
  [0.8, 2.0],
  [-0.8, 2.0],
  [0, -2.2],
];

function settleHamlets(world: LairWorld): Map<string, HamletLair[]> {
  const { places } = world;
  const own = new Map(places.map((p) => [p.id, ownHamlet(p)] as const));
  const byRank = [...places].sort((a, b) => b.rank - a.rank || (a.id < b.id ? -1 : 1));
  const standing: HamletLair[] = [];
  const out = new Map<string, HamletLair[]>(places.map((p) => [p.id, []]));
  const grid = new Map<string, HamletLair[]>();
  const cell = (x: number, y: number) => `${Math.floor(x / 8)},${Math.floor(y / 8)}`;
  const clear = (l: HamletLair) => {
    const cx = Math.floor(l.x / 8);
    const cy = Math.floor(l.y / 8);
    for (let j = cy - 1; j <= cy + 1; j++)
      for (let i = cx - 1; i <= cx + 1; i++)
        for (const o of grid.get(`${i},${j}`) ?? []) if (lairsClash(o, l)) return false;
    return true;
  };
  for (const pass of [0, 1]) {
    for (const p of byRank) {
      const lairs = own.get(p.id) ?? [];
      for (const [k, l0] of lairs.entries()) {
        if ((k === 0) !== (pass === 0)) continue;
        // The central lair may shift to find dry, free ground; side lairs only a step.
        const nudges = k === 0 ? CENTRE_NUDGES : SIDE_NUDGES;
        let l: HamletLair | null = null;
        for (const [dx, dy] of nudges) {
          const c = { ...l0, x: l0.x + dx, y: l0.y + dy };
          const f = LAIR_FOOT[c.tier];
          const moved = dx !== 0 || dy !== 0;
          if (lairWet(world, c.x, c.y, c.tier, true)) continue;
          if (clear(c) && (!moved || !nearLandmark(c.x, c.y, f.hw, f.up))) {
            l = c;
            break;
          }
        }
        if (!l) continue;
        standing.push(l);
        const key = cell(l.x, l.y);
        grid.set(key, [...(grid.get(key) ?? []), l]);
        out.get(p.id)?.push(l);
      }
    }
  }
  for (const list of out.values()) list.sort((a, b) => (a.key < b.key ? -1 : 1));
  return out;
}

/** Whether a footprint (half width hw, rising up) would touch a landmark's grand lair. */
export function nearLandmark(x: number, y: number, hw: number, up: number): boolean {
  return LANDMARKS.some((l) => {
    const lx = l.x + 0.5;
    const ly = l.y + 0.5;
    // In front of the grand lair a lair would cover it; behind it, it would
    // poke out around the canopy or tower: keep the whole silhouette clear.
    return Math.abs(lx - x) < 2.4 + hw && y - ly > -3.8 && y - ly < up + 0.6;
  });
}

const settled = new WeakMap<LairWorld, Map<string, HamletLair[]>>();

function ownHamlet(place: Place): HamletLair[] {
  const r = mulberry(hashString(`hamlet:${place.id}`));
  const n = 2 + Math.floor(place.rank * 2.5);
  const out: HamletLair[] = [];
  let left = place.x;
  let right = place.x;
  for (let k = 0; k < n && k < 4; k++) {
    const roll = r();
    const jy = (r() - 0.5) * 0.9;
    const jx = r() * 0.35;
    const tier = (k === 0 ? (place.rank > 0.6 ? 2 : 1) : roll < 0.6 ? 0 : 1) as LairTier;
    const f = LAIR_FOOT[tier];
    let x = place.x;
    let y = place.y;
    if (k > 0) {
      // Alternate sides of the row, just clear of the outermost lair there.
      const toLeft = k % 2 === 1;
      const edge = toLeft ? left : right;
      x = toLeft ? edge - f.hw - LAIR_GAP - jx : edge + f.hw + LAIR_GAP + jx;
      y = place.y + 0.35 + jy;
      const cand = { x, y, tier };
      if (out.some((o) => lairsClash(o, cand))) continue;
      if (!sample(x, y, 1).land) continue;
    }
    if (nearLandmark(x, y, f.hw, f.up)) continue;
    if (x - f.hw < left) left = x - f.hw;
    if (x + f.hw > right) right = x + f.hw;
    out.push({ key: `${place.id}#${k}`, x, y, tier });
  }
  return out;
}

/** The bundled creature that roams each biome's places (ADR-0029 art). */
export const BIOME_WILDLIFE: Readonly<Record<BiomeId, { species: string; name: string }>> = {
  swamp: { species: "bognewt", name: "Bog Newt" },
  bazaar: { species: "gilded-magpie", name: "Gilded Magpie" },
  caverns: { species: "glowmoth", name: "Glowmoth" },
  reef: { species: "reef-puffer", name: "Reef Puffer" },
  jungle: { species: "canopy-howler", name: "Canopy Howler" },
  highlands: { species: "highland-ibex", name: "Highland Ibex" },
};

export interface Wildlife {
  species: string;
  name: string;
  x: number;
  y: number;
  flip: boolean;
}

/** Creatures that live in the water: they swim in the shallows off a hamlet's shore. */
const AQUATIC = new Set(["reef-puffer"]);

/**
 * A wild creature near some places (about a third): on dry land in a clearing,
 * or, for a sea creature, in the shallow water just off the nearest shore.
 */
export function wildlifeAt(place: Place, world?: LairWorld): Wildlife | null {
  const r = mulberry(hashString(`wildlife:${place.id}`));
  if (r() > 0.38) return null;
  const a = r() * Math.PI * 2;
  const flip = r() < 0.5;
  const kind = BIOME_WILDLIFE[place.biome];
  if (AQUATIC.has(kind.species)) {
    // Walk out from the hamlet in rings; the first sea point with land close
    // by (shallows, so it reads as near the shore) holds the swimmer.
    for (const reach of [3, 4, 5, 6, 7, 8, 9])
      for (let k = 0; k < 12; k++) {
        const t = a + (k * Math.PI * 2) / 12;
        const x = place.x + Math.cos(t) * reach;
        const y = place.y + Math.sin(t) * reach * 0.7;
        if (sample(x, y, 1).land) continue;
        // Wholly in water (the sprite is about a tile wide), land within two tiles.
        if (sample(x - 0.6, y, 1).land || sample(x + 0.6, y, 1).land) continue;
        if (sample(x, y - 0.8, 1).land || sample(x, y + 0.4, 1).land) continue;
        const shore = [-2, 2].some((d) => sample(x + d, y, 1).land || sample(x, y + d, 1).land);
        if (!shore) continue;
        return { ...kind, x, y, flip };
      }
    return null;
  }
  // Out past the hamlet's lairs (a creature never stands on one).
  // Every hamlet near by, not only its own: neighbours' lairs reach this far.
  const lairs = (world ? world.places : [place])
    .filter((p) => Math.abs(p.x - place.x) < 14 && Math.abs(p.y - place.y) < 10)
    .flatMap((p) => hamletLairs(p, world));
  for (const reach of [1, 1.35, 1.7]) {
    const x = place.x + Math.cos(a) * 4.4 * reach;
    const y = place.y + Math.sin(a) * 2.6 * reach + 0.8;
    const onLair = lairs.some((l) => {
      const c = lairClearing(l);
      return Math.abs(x - c.x) < c.rx + 0.9 && y > c.y - c.up - 0.4 && y < c.y + c.down + 1;
    });
    if (onLair || nearLandmark(x, y, 0.8, 1.4)) continue;
    // Dry under the whole sprite: no sea, shore or river beneath its feet.
    const dry = [-0.6, 0, 0.6].every(
      (dx) => sample(x + dx, y, 1).land && sample(x + dx, y - 0.8, 1).land,
    );
    if (!dry || (world && lairWet(world, x, y, 0))) continue;
    return { ...kind, x, y, flip };
  }
  return null;
}
