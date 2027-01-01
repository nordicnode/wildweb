// Villagers of the living villages (docs/design/living-villages/people.md §7,
// ADR-0556). A villager is a 5×8 art px body inside a 7×10 cell with one pixel
// of padding, in three directions (front, side, back — the renderer mirrors
// side), a four-frame walk, five roles and three tunic variants per biome.
// Everything is a pure function of its spec: the same role, biome, variant,
// direction, frame and seed always paint the same pixels.
//
// Style (docs/ART.md "Map art style", docs/art-reference/good-*): chunky
// chibi silhouettes like the creature sprites, a dark outline that follows
// the silhouette (never two black bars down the sides), light from the top
// left (the tunic's light tone on the left, its dark tone on the right and
// the legs), flat fills, no anti-aliasing, and at most six colours per
// figure including the outline. The role reads from the silhouette: the
// farmer's wide straw brim, the trader's turban and sash, the guard's helmet
// and spear, the child's big head and short body, the elder's grey beard,
// robe and cane.
//
// This replaces the art/walkers-folk attempt, whose every row began and
// ended with the outline colour: at 5 px wide that left a 3 px interior
// between two black bars, no face, and roles that differed only by colour.
import type { BiomeId } from "@wildweb/shared";
import { hashString } from "../noise";

type RGB = readonly [number, number, number];
const hex = (value: string): RGB => [
  Number.parseInt(value.slice(1, 3), 16),
  Number.parseInt(value.slice(3, 5), 16),
  Number.parseInt(value.slice(5, 7), 16),
];

export const FOLK_CELL_W = 7;
export const FOLK_CELL_H = 10;
export const FOLK_BODY_W = 5;
export const FOLK_BODY_H = 8;
/** The ground point under a villager, in cell pixels: feet rest on row 8. */
export const FOLK_ANCHOR = { x: 3, y: 9 } as const;
export const FOLK_FRAMES = 4;

export const FOLK_ROLES = ["farmer", "trader", "guard", "child", "elder"] as const;
export type FolkRole = (typeof FOLK_ROLES)[number];

export const FOLK_DIRECTIONS = ["front", "side", "back"] as const;
export type FolkDirection = (typeof FOLK_DIRECTIONS)[number];

export const FOLK_BIOMES: readonly BiomeId[] = [
  "swamp",
  "bazaar",
  "caverns",
  "reef",
  "jungle",
  "highlands",
];
export const FOLK_VARIANTS = [0, 1, 2] as const;
export type FolkVariant = (typeof FOLK_VARIANTS)[number];

/** The shared outline colour for every villager (people.md §7). */
export const FOLK_OUTLINE = "#2b1d16";

/** Hair and skin tones; the seed picks one of each. */
export const FOLK_HAIR = ["#5b3a1e", "#7a4a22", "#a06a2c", "#c9944a", "#e6d3a3"] as const;
export const FOLK_SKIN = ["#f0c9a0", "#d8a172", "#b0764a", "#7f5230"] as const;
/** Elders always wear this neutral grey, whatever the seed. */
export const FOLK_ELDER_HAIR = "#c9c6bb";

/** Each biome's four-colour tunic ramp: [dark, base, light, accent]. */
export const FOLK_TUNIC_RAMPS: Readonly<
  Record<BiomeId, readonly [string, string, string, string]>
> = {
  swamp: ["#3f4a26", "#5f7a33", "#a8964a", "#d6c477"],
  bazaar: ["#6e2420", "#c2452e", "#e0aa4e", "#f2d27a"],
  caverns: ["#3b3f4a", "#5a6172", "#8b93a6", "#45d0dc"],
  reef: ["#2f6f6d", "#cfe0dc", "#eef6f4", "#5fc9bf"],
  jungle: ["#3d2a18", "#7a5636", "#3f8f3a", "#6fc94b"],
  highlands: ["#4d5a75", "#9aa2ad", "#c4ccd6", "#9a6aa8"],
};

/** Hat colours carry the role; they are fixed, not biome colours. */
const ROLE_HAT: Record<FolkRole, string | null> = {
  farmer: "#e0aa4e", // straw
  trader: "#a8322c", // crimson turban, gold jewel
  guard: "#9aa6b4", // steel helmet
  child: null, // bare hair, from the seed
  elder: FOLK_ELDER_HAIR,
};

export interface FolkSpec {
  role: FolkRole;
  biome: BiomeId;
  variant: FolkVariant;
  direction: FolkDirection;
  frame: number;
  /** Any stable string: changes the hair and skin tones only. */
  seed?: string | undefined;
}

export interface FolkSprite {
  w: number;
  h: number;
  /** RGBA, row-major, FOLK_CELL_W × FOLK_CELL_H. */
  data: Uint8ClampedArray;
  /** The six (or fewer) colours actually painted, outline first. */
  colours: string[];
}

// Template ink: O outline, S skin, H hat/hair, T tunic light, D tunic dark
// (shade side, legs, eyes), A accent. Rows are the 5×8 body, top to bottom.
// The last two rows are the legs and boots; the walk frames rewrite them
// (and swing the hands) in folkSprite below.
type Ink = "O" | "S" | "H" | "T" | "D" | "A" | ".";
type Template = readonly [string, string, string, string, string, string, string, string];

const FRONT: Record<FolkRole, Template> = {
  farmer: [
    ".OHO.", // straw crown
    "HHHHH", // wide brim, edge to edge
    "OSSSO",
    "OOSOO", // eyes in the outline colour
    "SAADS", // pale shirt, hands out
    "ODDDO", // overalls
    ".D.D.",
    ".O.O.",
  ],
  trader: [
    "OHAHO", // turban with a jewel
    "OHHHO",
    "OSSSO",
    "OOSOO",
    "STADS", // sash crosses the chest
    "OADDO",
    ".D.D.",
    ".O.O.",
  ],
  guard: [
    "....A", // spear tip
    "OHHHO", // helmet
    "HSSSD", // helmet sides, spear shaft
    "OOSOO",
    "STADD", // shield emblem, spear
    "ODDDO",
    ".D.DD",
    ".O.OD",
  ],
  child: [
    ".....",
    ".....",
    "OHHHO", // big head, short body: six rows tall
    "OSSSO",
    "OOSOO",
    "STTDS",
    ".D.D.",
    ".O.O.",
  ],
  elder: [
    ".OHO.", // grey hair
    "OHHHO",
    "OSSSO",
    "OOSOO",
    "OHHHA", // beard, cane
    "OTTDA", // robe
    "ODDDA",
    "OOOOA", // hem on the ground, cane foot
  ],
};

const BACK: Record<FolkRole, Template> = {
  farmer: [
    ".OHO.",
    "HHHHH",
    "OHHHO", // hair under the brim
    ".OHO.",
    "STTDS",
    "ODDDO",
    ".D.D.",
    ".O.O.",
  ],
  trader: [
    "OHHHO", // turban back, no jewel
    "OHHHO",
    "OHHHO",
    ".OHO.",
    "SATDS", // sash crosses the other way
    "ODDAO",
    ".D.D.",
    ".O.O.",
  ],
  guard: [
    "....A",
    "OHHHO",
    "OHHHD", // helmet back, spear shaft
    "OHHHO",
    "SAAAD", // shield slung on the back
    "ODDDO",
    ".D.DD",
    ".O.OD",
  ],
  child: [
    ".....",
    ".....",
    "OHHHO",
    "OHHHO", // hair covers the whole head from behind
    "OHHHO",
    "STTDS",
    ".D.D.",
    ".O.O.",
  ],
  elder: [
    ".OHO.",
    "OHHHO",
    "OHHHO", // long grey hair
    "OHHHO",
    "OHHHA",
    "OTTDA",
    "ODDDA",
    "OOOOA",
  ],
};

// Side views face right; the renderer mirrors them for leftward walkers.
const SIDE: Record<FolkRole, Template> = {
  farmer: [
    ".OHO.",
    "HHHHH",
    ".OSSS", // nose at the front edge
    ".OSOS", // one eye
    ".OTTS", // arm swung forward, hand at the front
    ".ODDO",
    ".D.D.",
    ".O.O.",
  ],
  trader: [
    ".OHAO", // turban, jewel at the front
    ".OHHO",
    ".OSSS",
    ".OSOS",
    "AOTTS", // basket on the back, hand forward
    "AODDO",
    ".D.D.",
    ".O.O.",
  ],
  guard: [
    "....A", // spear tip
    ".OHHO", // helmet
    ".HSSD", // helmet back, face, spear shaft
    ".OSOO",
    ".ATDD", // shield at the front, spear
    ".ODDO",
    ".D.DD",
    ".O.OD",
  ],
  child: [".....", ".....", ".OHHO", ".OSSS", ".OSOS", ".OTTS", ".D.D.", ".O.O."],
  elder: [
    "..OHO", // stooped: head carried forward
    ".OHHH",
    ".OSSS",
    ".OSOS",
    ".OHHA", // beard, cane planted ahead
    ".OTDA",
    ".ODDA",
    ".OOOA",
  ],
};

const TEMPLATES: Record<FolkDirection, Record<FolkRole, Template>> = {
  front: FRONT,
  side: SIDE,
  back: BACK,
};

/**
 * The walk cycle. Frames 0 and 2 are strides (legs apart, opposite hands
 * forward), 1 and 3 are passing steps (legs together under the body).
 * Elders shuffle: the robe hem sways and the cane stays planted.
 */
function walkRows(role: FolkRole, direction: FolkDirection, frame: number): [string, string] {
  const f = ((frame % FOLK_FRAMES) + FOLK_FRAMES) % FOLK_FRAMES;
  if (role === "elder") {
    // A shuffle: the robe hem sways side to side, cane planted throughout.
    return (
      [
        ["ODDDA", "OOOOA"],
        ["ODDDA", ".OOOA"],
        [".DDDA", ".OOOA"],
        ["ODDDA", "..OOA"],
      ] as [string, string][]
    )[f]!;
  }
  if (direction === "side") {
    if (f === 0) return [".D..D", ".O..O"]; // full stride
    if (f === 2) return [".D.D.", ".O.O."]; // stride, legs crossing back
    return ["..D..", "..O.."]; // passing step
  }
  if (role === "guard") {
    // The spear shaft (right column) never leaves the ground line.
    return (
      [
        [".D.DD", ".O.OD"],
        ["..DDD", "..OOD"],
        ["D..DD", "O..OD"],
        ["..DDD", ".OODD"],
      ] as [string, string][]
    )[f]!;
  }
  return f % 2 === 0 ? [".D.D.", ".O.O."] : ["..D..", "..O.."];
}

/** Hand swing: on passing steps one hand drops a row, alternating sides. */
function swingHands(rows: string[], role: FolkRole, direction: FolkDirection, frame: number): void {
  if (role === "elder" || role === "guard") return; // cane and spear stay put
  const f = ((frame % FOLK_FRAMES) + FOLK_FRAMES) % FOLK_FRAMES;
  if (direction === "side") {
    // The forward hand drops on passing steps.
    if (f % 2 === 1) {
      rows[4] = rows[4]!.replace(/S$/, "O");
      rows[5] = `${rows[5]!.slice(0, 4)}S`;
    }
    return;
  }
  // Adults carry their hands on the torso row (4) and drop one to the belt
  // row (5); the child's torso is row 5, so a dropped hand reaches the legs.
  const handRow = role === "child" ? 5 : 4;
  const dropRow = handRow + 1;
  if (f === 1) {
    rows[handRow] = `O${rows[handRow]!.slice(1)}`;
    rows[dropRow] = `S${rows[dropRow]!.slice(1)}`;
  } else if (f === 3) {
    rows[handRow] = `${rows[handRow]!.slice(0, 4)}O`;
    rows[dropRow] = `${rows[dropRow]!.slice(0, 4)}S`;
  }
}

function paletteFor(spec: FolkSpec): Record<Exclude<Ink, ".">, string> {
  const seed = spec.seed ?? `${spec.role}:${spec.biome}:${spec.variant}`;
  const h = hashString(`folk:${seed}`);
  const skin = FOLK_SKIN[h % FOLK_SKIN.length]!;
  const hair = FOLK_HAIR[Math.floor(h / 7) % FOLK_HAIR.length]!;
  const [dark, base, light, accent] = FOLK_TUNIC_RAMPS[spec.biome];
  // Variants rotate which ramp tones carry the tunic; the accent stays the
  // biome's accent so a crowd still reads as one village.
  const tunic =
    spec.variant === 0
      ? { T: base, D: dark, A: accent }
      : spec.variant === 1
        ? { T: light, D: base, A: accent }
        : { T: accent, D: dark, A: light };
  return {
    O: FOLK_OUTLINE,
    S: skin,
    H: ROLE_HAT[spec.role] ?? hair,
    ...tunic,
  };
}

/** Paint one villager. Pure: same spec, same pixels, always. */
export function folkSprite(spec: FolkSpec): FolkSprite {
  const rows = [...TEMPLATES[spec.direction][spec.role]];
  const [legs, boots] = walkRows(spec.role, spec.direction, spec.frame);
  rows[6] = legs;
  rows[7] = boots;
  swingHands(rows, spec.role, spec.direction, spec.frame);
  const palette = paletteFor(spec);
  const data = new Uint8ClampedArray(FOLK_CELL_W * FOLK_CELL_H * 4);
  const used = new Set<string>([FOLK_OUTLINE]);
  for (let y = 0; y < FOLK_BODY_H; y++) {
    const row = rows[y]!;
    for (let x = 0; x < FOLK_BODY_W; x++) {
      const ink = row[x] as Ink;
      if (ink === ".") continue;
      const colour = palette[ink];
      used.add(colour);
      const [r, g, b] = hex(colour);
      const i = ((y + 1) * FOLK_CELL_W + (x + 1)) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { w: FOLK_CELL_W, h: FOLK_CELL_H, data, colours: [...used] };
}

/**
 * Which walk frame a walker shows at a moment in time (the C6/M2 seam: the
 * stateless walkers will call this per agent). Reduced motion freezes folk
 * on frame 0 — a stride, standing still — whatever the clock says.
 */
export function folkFrameAt(timeMs: number, reducedMotion: boolean, phase = 0): number {
  if (reducedMotion) return 0;
  const stepMs = 180;
  const step = Math.floor(timeMs / stepMs) + phase;
  return ((step % FOLK_FRAMES) + FOLK_FRAMES) % FOLK_FRAMES;
}

/** A short stable hash of a sprite's pixels, for pinned test vectors. */
export function hashFolk(sprite: FolkSprite): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < sprite.data.length; i++) {
    h ^= sprite.data[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
