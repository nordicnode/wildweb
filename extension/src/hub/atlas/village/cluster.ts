// A bazaar village cluster (living villages M1 part 1, ADR-0556): the six
// building pieces and a handful of folk arranged around a plaza, painted
// into the Close-view terrain where a named bazaar place stands. This is
// the narrow seam that exists on main today: C5's villageSpec() layout and
// C6's stateless walkers are not merged yet, so the arrangement is a seeded
// two-row layout here, and the folk are baked at a seeded walk frame. When
// C6 lands, its walkers take the folk atlas (folk/atlas.ts) and
// folkFrameAt() and animate over this same ground; reduced motion freezes
// them on frame 0 either way.
import type { BiomeId } from "@wildweb/shared";
import {
  BUILDING_BIOME,
  type BuildingArt,
  type BuildingKind,
  composeBuilding,
} from "../buildings/kit";
import {
  FOLK_ROLES,
  type FolkDirection,
  type FolkRole,
  folkFrameAt,
  folkSprite,
} from "../folk/kit";
import { hashString, mulberry } from "../noise";
import { hex, type PixBuf } from "../pix";

/** The one biome this first kit is authored and wired for. */
export const VILLAGE_BIOME: BiomeId = BUILDING_BIOME;

/**
 * Ground a cluster covers, in world tiles from the place centre (Close view
 * is 40 art px per tile): scenery keeps clear of it, like a lair clearing.
 */
export const VILLAGE_FOOT = { hw: 3.2, up: 2.6, down: 1.8 } as const;

export interface VillagePiece {
  kind: BuildingKind;
  /** Anchor offset from the cluster centre, in Close art px. */
  dx: number;
  dy: number;
}

export interface VillageFolk {
  role: FolkRole;
  direction: FolkDirection;
  variant: 0 | 1 | 2;
  dx: number;
  dy: number;
  /** Walk-cycle phase and the frame baked when no clock is given. */
  phase: number;
  seed: string;
}

export interface VillageLayout {
  pieces: VillagePiece[];
  folk: VillageFolk[];
}

// Two rows around a plaza: tavern and shrine at the back, the well and the
// market stall at the front where the folk gather, wall guarding the lane.
const PIECE_SPOTS: readonly { kind: BuildingKind; dx: number; dy: number }[] = [
  { kind: "house", dx: -68, dy: -4 },
  { kind: "tavern", dx: 4, dy: -12 },
  { kind: "shrine", dx: 74, dy: -6 },
  { kind: "wall", dx: -66, dy: 46 },
  { kind: "well", dx: -4, dy: 50 },
  { kind: "market-stall", dx: 56, dy: 44 },
];

const FOLK_SPOTS: readonly { dx: number; dy: number }[] = [
  { dx: -38, dy: 24 },
  { dx: -20, dy: 36 },
  { dx: 14, dy: 26 },
  { dx: 34, dy: 38 },
  { dx: 48, dy: 20 },
  { dx: -52, dy: 42 },
  { dx: 72, dy: 34 },
  { dx: -84, dy: 26 },
  { dx: 92, dy: 22 },
  { dx: 0, dy: 64 },
  { dx: -14, dy: 58 },
  { dx: 26, dy: 56 },
  { dx: -44, dy: 60 },
  { dx: 64, dy: 58 },
];

/** The seeded arrangement for one village. Same seed, same village. */
export function villageLayout(seed: string): VillageLayout {
  const rng = mulberry(hashString(`village-cluster:${seed}`));
  const jitter = (span: number): number => Math.round((rng() - 0.5) * 2 * span);
  const pieces = PIECE_SPOTS.map((spot) => ({
    kind: spot.kind,
    dx: spot.dx + jitter(5),
    dy: spot.dy + jitter(3),
  }));
  const folk = FOLK_SPOTS.map((spot, i) => {
    const role = FOLK_ROLES[Math.floor(rng() * FOLK_ROLES.length)]!;
    const directions: FolkDirection[] = ["front", "side", "back", "side"];
    return {
      role,
      direction: directions[Math.floor(rng() * directions.length)]!,
      variant: Math.floor(rng() * 3) as 0 | 1 | 2,
      dx: spot.dx + jitter(7),
      dy: spot.dy + jitter(4),
      phase: Math.floor(rng() * 4),
      seed: `${seed}:folk:${i}`,
    };
  });
  return { pieces, folk };
}

const buildingCache = new Map<string, BuildingArt>();
function buildingArt(kind: BuildingKind, seed: string): BuildingArt {
  const key = `${kind}:${seed}`;
  let art = buildingCache.get(key);
  if (!art) {
    art = composeBuilding(kind, VILLAGE_BIOME, seed);
    if (buildingCache.size > 240) buildingCache.clear();
    buildingCache.set(key, art);
  }
  return art;
}

function blitRgba(
  buf: PixBuf,
  art: { w: number; h: number; data: Uint8ClampedArray },
  left: number,
  top: number,
): void {
  for (let j = 0; j < art.h; j++) {
    for (let k = 0; k < art.w; k++) {
      const s = (j * art.w + k) * 4;
      const a = art.data[s + 3]!;
      if (a === 0) continue;
      buf.set(left + k, top + j, [art.data[s]!, art.data[s + 1]!, art.data[s + 2]!], a / 255);
    }
  }
}

export interface PaintVillageOptions {
  /**
   * Clock for the folk walk cycle. Omit when baking into terrain: each
   * villager then stands at a seeded frame, varied but still. Reduced
   * motion always freezes folk on frame 0.
   */
  timeMs?: number | undefined;
  reducedMotion?: boolean | undefined;
}

/**
 * Paint one village cluster centred on (cx, cy) Close art px. Buildings and
 * folk are y-sorted together so front pieces overlap back ones correctly.
 */
export function paintVillageCluster(
  buf: PixBuf,
  cx: number,
  cy: number,
  seed: string,
  options: PaintVillageOptions = {},
): void {
  const layout = villageLayout(seed);
  // A packed-dirt plaza grounds the pieces so they do not float on the
  // terrain texture: two flat ellipses, hard-edged like the ground classes.
  const plazaOuter = hex("#a87c4c");
  const plazaInner = hex("#bc905c");
  const plazaRng = mulberry(hashString(`village-plaza:${seed}`));
  const wobble = Array.from({ length: 64 }, () => 0.92 + plazaRng() * 0.16);
  for (let j = -52; j <= 52; j++) {
    for (let k = -118; k <= 118; k++) {
      const angle = Math.atan2(j / 52, k / 118);
      const edge = wobble[Math.floor(((angle + Math.PI) / (2 * Math.PI)) * 64) % 64]!;
      const d = ((k * k) / (118 * 118) + (j * j) / (52 * 52)) / (edge * edge);
      if (d <= 1) buf.set(cx + k, cy + 22 + j, d <= 0.72 ? plazaInner : plazaOuter, 0.38);
    }
  }
  const drawables: { y: number; draw: () => void }[] = [];
  for (const piece of layout.pieces) {
    const art = buildingArt(piece.kind, `${seed}:${piece.kind}`);
    const x = cx + piece.dx;
    const y = cy + piece.dy;
    drawables.push({
      y,
      draw: () => blitRgba(buf, art, x - art.anchorX, y - art.anchorY),
    });
  }
  for (const person of layout.folk) {
    const frame =
      options.timeMs === undefined && !options.reducedMotion
        ? person.phase
        : folkFrameAt(options.timeMs ?? 0, options.reducedMotion ?? false, person.phase);
    const art = folkSprite({
      role: person.role,
      biome: VILLAGE_BIOME,
      variant: person.variant,
      direction: person.direction,
      frame,
      seed: person.seed,
    });
    const x = cx + person.dx;
    const y = cy + person.dy;
    drawables.push({
      y,
      // Cell anchor: feet centre at (3, 9) inside the 7×10 cell.
      draw: () => blitRgba(buf, art, x - 3, y - 9),
    });
  }
  drawables.sort((a, b) => a.y - b.y);
  for (const d of drawables) d.draw();
}

/**
 * Region-view village icon for the bazaar: three little rooftops with cream
 * walls and dark doors, readable at 8 art px per tile where the full
 * buildings would be mush. Other biomes keep their hamlet mounds for now.
 */
export function paintVillageIcon(buf: PixBuf, x: number, y: number): void {
  const roof = hex("#c8522e");
  const roofLight = hex("#e07848");
  const wall = hex("#e6b47c");
  const outline = hex("#2b1d16");
  const door = hex("#4a2c18");
  // Back house, then the two front houses over it. Each is 8 wide: a
  // four-row stepped roof (lit from the top left), three rows of wall with
  // a door, and an outline foot.
  for (const [hx, hy] of [
    [0, -6],
    [-6, 0],
    [6, 1],
  ] as const) {
    const left = x + hx - 4;
    for (let row = 0; row < 4; row++) {
      const inset = 3 - row;
      for (let k = inset; k < 8 - inset; k++) {
        const edge = k === inset || k === 7 - inset;
        buf.set(left + k, y + hy + row, edge ? outline : k < 4 ? roofLight : roof);
      }
    }
    for (let row = 4; row < 7; row++) {
      for (let k = 1; k < 7; k++) {
        const isDoor = (k === 3 || k === 4) && row > 4;
        buf.set(left + k, y + hy + row, isDoor ? door : wall);
      }
      buf.set(left, y + hy + row, outline);
      buf.set(left + 7, y + hy + row, outline);
    }
    for (let k = 0; k < 8; k++) buf.set(left + k, y + hy + 7, outline);
  }
}
