// Villagers of the living world (docs/design/living-villages/people.md §7).
// A villager is drawn as a 5×8 art px body inside a 7×10 cell with one pixel
// of padding, in three directions (front, side, back), a four-frame walk, five
// roles and three tunic variants per biome. Everything is a pure function of
// its spec: the same role, biome, variant, direction, frame and seed always
// paint the same pixels.
//
// Style (docs/ART.md): one dark outline 1 px thick all round, a single
// connected silhouette, light from the top left, no anti-aliasing, and at most
// six colours per figure including the outline. Rows are five characters wide
// and read top to bottom; the first and last character of every row is the
// outline.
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
/** The ground point under a villager: the foot outline sits on row y − 1. */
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
/** Elders always wear this neutral grey, whatever the seed (not a new hue). */
export const FOLK_ELDER_HAIR = "#b9b6ad";

/** Each biome's four-colour tunic ramp: [dark, base, light, accent]. */
export const FOLK_TUNIC_RAMPS: Readonly<
  Record<BiomeId, readonly [string, string, string, string]>
> = {
  swamp: ["#3f4a26", "#5f7a33", "#a8964a", "#d6c477"],
  bazaar: ["#7a2a26", "#b83a34", "#d9a23a", "#f2d27a"],
  caverns: ["#3b3f4a", "#5a6172", "#8b93a6", "#45d0dc"],
  reef: ["#2f6f6d", "#cfe0dc", "#eef6f4", "#5fc9bf"],
  jungle: ["#4a3520", "#6c4a2e", "#3f8f3a", "#6fc94b"],
  highlands: ["#4d5a75", "#9aa2ad", "#c4ccd6", "#9a6aa8"],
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

type Ink = "O" | "E" | "H" | "S" | "T" | "D" | "R";

/**
 * Head and body rows, top to bottom (body rows 0..5 of the 8-row box), keyed:
 * O outline, E eye, H hair, S skin, T tunic base, D tunic shade, R tunic trim.
 * A short figure leaves its leading rows blank so it stands on the same
 * ground line: the child is two rows shorter, the elder one.
 */
const ROLE_ROWS: Readonly<Record<FolkRole, Readonly<Record<FolkDirection, readonly string[]>>>> = {
  // Straw hat, plain tunic.
  farmer: {
    front: [".OOO.", "ORRRO", "OSSSO", "OESEO", "OTTDO", "OTDDO"],
    side: [".OOO.", "ORRRO", "ORSSO", "ORSEO", "OTTDO", "OTDDO"],
    back: [".OOO.", "ORRRO", "OHHHO", "OHHHO", "OTTDO", "OTDDO"],
  },
  // Cap and a purse belt; a pack on the back.
  trader: {
    front: [".OOO.", "ODDDO", "OSSSO", "OESEO", "OTTDO", "ORRRO"],
    side: [".OOO.", "ODDDO", "ODSSO", "ODSEO", "OTTDO", "ORRRO"],
    back: [".OOO.", "ODDDO", "OHHHO", "OHHHO", "ORRRO", "ORRRO"],
  },
  // Helmet and breastplate.
  guard: {
    front: [".OOO.", "ORRRO", "ORRRO", "OESEO", "ORRRO", "OTDDO"],
    side: [".OOO.", "ORRRO", "ORRRO", "ORSEO", "ORRRO", "OTDDO"],
    back: [".OOO.", "ORRRO", "ORRRO", "ORRRO", "ORRRO", "OTDDO"],
  },
  // Two rows shorter: a big head over a short body.
  child: {
    front: [".....", ".....", ".OOO.", "OHHHO", "OESEO", "OTTDO"],
    side: [".....", ".....", ".OOO.", "OHHHO", "OHSEO", "OTTDO"],
    back: [".....", ".....", ".OOO.", "OHHHO", "OHHHO", "OTTDO"],
  },
  // One row shorter, sunk into a beard and a pale crown of hair.
  elder: {
    front: [".....", ".OOO.", "OHHHO", "OSSSO", "OESEO", "OHHHO"],
    side: [".....", ".OOO.", "OHHHO", "OHSSO", "OHSEO", "OHSHO"],
    back: [".....", ".OOO.", "OHHHO", "OHHHO", "OHHHO", "OHHHO"],
  },
};

/**
 * The four-frame walk: the leg row and the foot row, plus a one pixel lift of
 * the whole figure on the passing frames. Every leg row fills the three inner
 * columns, so the tunic above keeps its outline and the sprite stays one
 * connected piece. The middle column of a stride is outline-coloured: that is
 * the gap between the legs.
 */
interface LegFrame {
  legs: string;
  feet: string;
  lift: 0 | 1;
}

const WALK: Readonly<Record<FolkDirection, readonly LegFrame[]>> = {
  front: [
    { legs: "OTODO", feet: ".O.O.", lift: 0 },
    { legs: "OTODO", feet: ".O.O.", lift: 1 },
    { legs: "ODOTO", feet: ".O.O.", lift: 0 },
    { legs: "ODOTO", feet: ".O.O.", lift: 1 },
  ],
  side: [
    { legs: "ODOTO", feet: ".O.O.", lift: 0 },
    { legs: "ODOTO", feet: ".O.O.", lift: 1 },
    { legs: "OTODO", feet: ".O.O.", lift: 0 },
    { legs: "OTODO", feet: ".O.O.", lift: 1 },
  ],
  back: [
    { legs: "OTODO", feet: ".O.O.", lift: 0 },
    { legs: "OTODO", feet: ".O.O.", lift: 1 },
    { legs: "ODOTO", feet: ".O.O.", lift: 0 },
    { legs: "ODOTO", feet: ".O.O.", lift: 1 },
  ],
};

/**
 * The tunic colours a biome variant wears: base, shade and trim. The shade is
 * always darker than the base, so every variant is lit from the top left: a
 * plain tunic, a bright one, and a dark one worn flat.
 */
export function folkTunic(
  biome: BiomeId,
  variant: FolkVariant,
): {
  base: string;
  shade: string;
  trim: string;
} {
  const [dark, base, light, accent] = FOLK_TUNIC_RAMPS[biome];
  if (variant === 0) return { base, shade: dark, trim: light };
  if (variant === 1) return { base: light, shade: base, trim: accent };
  return { base: dark, shade: dark, trim: light };
}

/** The six colours of one figure, keyed by the body ink. */
export function folkPalette(spec: {
  role?: FolkRole | undefined;
  biome: BiomeId;
  variant: FolkVariant;
  seed?: string | undefined;
}): Record<Ink, string> {
  const n = hashString(`folk:${spec.seed ?? ""}`);
  const hair =
    spec.role === "elder" ? FOLK_ELDER_HAIR : (FOLK_HAIR[n % FOLK_HAIR.length] as string);
  const skin = FOLK_SKIN[(n >>> 3) % FOLK_SKIN.length] as string;
  const tunic = folkTunic(spec.biome, spec.variant);
  return {
    O: FOLK_OUTLINE,
    E: FOLK_OUTLINE,
    H: hair,
    S: skin,
    T: tunic.base,
    D: tunic.shade,
    R: tunic.trim,
  };
}

function put(data: Uint8ClampedArray, x: number, y: number, colour: RGB): void {
  if (x < 0 || y < 0 || x >= FOLK_CELL_W || y >= FOLK_CELL_H) return;
  const i = (y * FOLK_CELL_W + x) * 4;
  data[i] = colour[0];
  data[i + 1] = colour[1];
  data[i + 2] = colour[2];
  data[i + 3] = 255;
}

/** Paints one villager: head, body and swing on one walk frame. */
export function folkSprite(spec: FolkSpec): FolkSprite {
  const palette = folkPalette(spec);
  const rgb: Record<Ink, RGB> = {
    O: hex(palette.O),
    E: hex(palette.E),
    H: hex(palette.H),
    S: hex(palette.S),
    T: hex(palette.T),
    D: hex(palette.D),
    R: hex(palette.R),
  };
  const data = new Uint8ClampedArray(FOLK_CELL_W * FOLK_CELL_H * 4);
  const plot = (x: number, y: number, ink: Ink): void => {
    put(data, x, y, rgb[ink]);
  };

  const frame = ((Math.trunc(spec.frame) % FOLK_FRAMES) + FOLK_FRAMES) % FOLK_FRAMES;
  const step = WALK[spec.direction][frame] as LegFrame;
  const rows = [
    ...(ROLE_ROWS[spec.role][spec.direction] as readonly string[]),
    step.legs,
    step.feet,
  ];
  const top = 1 - step.lift;
  rows.forEach((row, ry) => {
    for (let rx = 0; rx < FOLK_BODY_W; rx++) {
      const ink = row[rx];
      if (ink && ink !== ".") {
        plot(rx + 1, top + ry, ink as Ink);
      }
    }
  });

  const colours: string[] = [FOLK_OUTLINE];
  for (const ink of ["H", "S", "T", "D", "R"] as const) {
    const colour = palette[ink];
    if (!colours.includes(colour)) {
      colours.push(colour);
    }
  }
  return { w: FOLK_CELL_W, h: FOLK_CELL_H, data, colours };
}

/** Every colour actually present in a painted sprite, as hex strings. */
export function spriteColours(sprite: FolkSprite): string[] {
  const seen = new Set<string>();
  for (let i = 0; i < sprite.data.length; i += 4) {
    if (sprite.data[i + 3] === 0) continue;
    const hexCode = `#${[sprite.data[i], sprite.data[i + 1], sprite.data[i + 2]]
      .map((c) => (c as number).toString(16).padStart(2, "0"))
      .join("")}`;
    seen.add(hexCode);
  }
  return [...seen].sort();
}
