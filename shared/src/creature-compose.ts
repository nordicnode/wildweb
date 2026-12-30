import type { CreatureGenome, EyeStyle, Pattern } from "./creature-genome";
import {
  ALL_SWATCHES,
  hexToRgb,
  outlineFor,
  type Ramp,
  type Rgb,
  SHADES,
  shiftRamp,
  swatchRamp,
} from "./creature-palette";
import { CREATURE_PARTS, type CreaturePart, getBase, type Point } from "./creature-parts";
import { CREATURE_SPRITE_SIZE, PART_SLOTS, type PartSlot } from "./creature-skeleton";

// Genome -> render recipe -> pixels (ADR-0033). Both steps are pure and
// deterministic: the recipe says which atlas rect goes where and with which
// palette; `rasterizeCreature` turns a recipe plus the decoded parts atlas into
// a 48x48 RGBA sprite. The extension draws that onto a canvas; the preview
// script writes it to a PNG. No DOM, no randomness.

/** Work canvas: parts are placed in base-sprite coordinates offset by WORK_PAD. */
const WORK = 96;
const WORK_PAD = 24;
const OUT = CREATURE_SPRITE_SIZE;
/** Sprites stand on this row and stay inside a 46 px box, like the hand-made ones. */
const GROUND_Y = 46;
const FIT = 46;
/** Render scale for each size gene (small creatures draw smaller in the 48 px frame). */
export const SIZE_SCALES: readonly number[] = [0.82, 0.88, 0.94, 1];

const EMPTY = -1;
const OUTLINE = 0;
const EYE_WHITE = 100;
const EYE_SHINE = 101;
const code = (channel: number, shade: number) => channel * SHADES + shade;

export type RenderLayer = {
  slot: PartSlot;
  base: string;
  /** Source rect in the atlas. */
  sx: number;
  sy: number;
  w: number;
  h: number;
  /** Top-left on the work canvas. */
  dx: number;
  dy: number;
};

export type CreaturePalette = {
  outline: Rgb;
  /** primary, secondary, accent */
  ramps: readonly [Ramp, Ramp, Ramp];
};

export type RenderRecipe = {
  key: string;
  layers: RenderLayer[];
  eye: { style: EyeStyle; x: number; y: number } | null;
  pattern: Pattern;
  palette: CreaturePalette;
  scale: number;
};

function rampFor(id: string): Ramp {
  const swatch = ALL_SWATCHES.find((s) => s.id === id);
  if (swatch) {
    return swatchRamp(swatch);
  }
  const dot = id.lastIndexOf(".");
  const base = getBase(id.slice(0, dot));
  const key = id.slice(dot + 1) as "p" | "s" | "a";
  return base.swatches[key].map(hexToRgb);
}

export function genomePalette(genome: CreatureGenome): CreaturePalette {
  const degrees = genome.hue * 30;
  const ramps = genome.palette.map((id) => shiftRamp(rampFor(id), degrees)) as unknown as [
    Ramp,
    Ramp,
    Ramp,
  ];
  return { outline: outlineFor(ramps[0]), ramps };
}

const add = (a: Point, b: Point): [number, number] => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Point, b: Point): [number, number] => [a[0] - b[0], a[1] - b[1]];

function layer(slot: PartSlot, base: string, part: CreaturePart, at: Point): RenderLayer {
  return { slot, base, sx: part.x, sy: part.y, w: part.w, h: part.h, dx: at[0], dy: at[1] };
}

/** Where each part goes, from the genome alone. Assumes a valid genome. */
export function genomeToRecipe(genome: CreatureGenome): RenderRecipe {
  const bodyPart = getBase(genome.body).parts.body;
  const bodyAt: Point = [bodyPart.ox + WORK_PAD, bodyPart.oy + WORK_PAD];
  const placed = new Map<PartSlot, RenderLayer>();
  placed.set("body", layer("body", genome.body, bodyPart, bodyAt));
  let headAt: Point = bodyAt;
  let headPart: CreaturePart = bodyPart;
  for (const slot of ["head", "wings", "tail", "frontLimbs", "backLimbs"] as const) {
    const id = genome[slot];
    if (!id) continue;
    const part = getBase(id).parts[slot];
    const socket = bodyPart.sockets?.[slot];
    if (!part?.anchor || !socket) continue;
    const at = sub(add(bodyAt, socket), part.anchor);
    placed.set(slot, layer(slot, id, part, at));
    if (slot === "head") {
      headAt = at;
      headPart = part;
    }
  }
  if (genome.crest) {
    const part = getBase(genome.crest).parts.crest;
    const socket = headPart.sockets?.crest;
    if (part?.anchor && socket) {
      placed.set(
        "crest",
        layer("crest", genome.crest, part, sub(add(headAt, socket), part.anchor)),
      );
    }
  }
  const layers = PART_SLOTS.map((slot) => placed.get(slot)).filter(
    (l): l is RenderLayer => l !== undefined,
  );
  const eye = headPart.eye
    ? { style: genome.eyes, x: headAt[0] + headPart.eye[0], y: headAt[1] + headPart.eye[1] }
    : null;
  return {
    key: genomeKey(genome),
    layers,
    eye,
    pattern: genome.pattern,
    palette: genomePalette(genome),
    scale: SIZE_SCALES[genome.size] ?? 1,
  };
}

/** Stable cache key for a genome (field order fixed). */
export function genomeKey(g: CreatureGenome): string {
  return [
    g.v,
    g.body,
    g.head,
    g.crest ?? "-",
    g.wings ?? "-",
    g.tail ?? "-",
    g.frontLimbs ?? "-",
    g.backLimbs ?? "-",
    g.eyes,
    g.palette.join("+"),
    g.hue,
    g.pattern,
    g.size,
    g.shiny ? 1 : 0,
  ].join("|");
}

// --- eyes ------------------------------------------------------------------------

/**
 * Eye stamps, centred on the head's eye point. `o` outline, `d` dark pupil,
 * `w` eye white, `h` shine, `a` iris (accent), `g` glow (light accent),
 * `.` leaves the head pixel.
 */
export const EYE_STAMPS: Readonly<Record<EyeStyle, readonly string[]>> = {
  bead: ["ho", "oo"],
  round: ["hd", "dd", "dd"],
  iris: ["oaa", "ahd", "oaa"],
  happy: [".o.", "o.o"],
  glow: ["gg", "ga"],
  wide: ["wwo", "whd", "wdd"],
};

function stampCode(ch: string): number | null {
  switch (ch) {
    case "o":
    case "d":
      return OUTLINE;
    case "w":
      return EYE_WHITE;
    case "h":
      return EYE_SHINE;
    case "a":
      return code(3, 4);
    case "g":
      return code(3, 7);
    default:
      return null;
  }
}

// --- patterns ---------------------------------------------------------------------

function hash(x: number, y: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}

type Box = { x0: number; y0: number; x1: number; y1: number };

function patterned(
  pattern: Pattern,
  c: number,
  x: number,
  y: number,
  slot: number,
  body: Box,
): number {
  const channel = Math.floor(c / SHADES);
  const shade = c % SHADES;
  if (channel !== 1) return c;
  const darker = (n: number) => code(1, Math.max(0, shade - n));
  const isTail = slot === SLOT_INDEX.tail;
  switch (pattern) {
    case "spots": {
      const cx = Math.floor(x / 6);
      const cy = Math.floor(y / 6);
      const h = hash(cx, cy);
      if (h % 10 >= 6) return c;
      const sx = cx * 6 + 1 + (h % 3);
      const sy = cy * 6 + 1 + ((h >>> 4) % 3);
      const dx = x - sx;
      const dy = y - sy;
      const inSpot = dx >= 0 && dx <= 1 && dy >= 0 && dy <= 1;
      return inSpot ? code(3, Math.min(SHADES - 1, Math.max(1, shade - 1))) : c;
    }
    case "stripes":
      return (x + Math.floor(y / 3)) % 6 < 2 ? darker(2) : c;
    case "saddle":
      return !isTail && y < body.y0 + (body.y1 - body.y0) * 0.35 ? darker(2) : c;
    case "belly":
      return !isTail && y > body.y0 + (body.y1 - body.y0) * 0.6
        ? code(2, Math.min(SHADES - 1, shade + 1))
        : c;
    case "mottled": {
      const h = hash(x, y) % 8;
      return h === 0 ? darker(1) : h === 1 ? code(1, Math.min(SHADES - 1, shade + 1)) : c;
    }
    case "bands":
      return isTail && x % 4 < 2 ? code(2, shade) : c;
    default:
      return c;
  }
}

const SLOT_INDEX: Readonly<Record<PartSlot, number>> = Object.fromEntries(
  PART_SLOTS.map((slot, i) => [slot, i]),
) as Record<PartSlot, number>;

// --- raster ---------------------------------------------------------------------------

/** A decoded RGBA image (canvas ImageData, or raw bytes in Node). */
export type RgbaImage = {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
};

/** Reads the (channel, shade) code stored at an atlas pixel, or EMPTY. */
export function atlasCode(atlas: RgbaImage, x: number, y: number): number {
  const i = (y * atlas.width + x) * 4;
  if ((atlas.data[i + 3] ?? 0) < 128) return EMPTY;
  const grey = atlas.data[i] ?? 0;
  const { channelStep, shadeStep } = CREATURE_PARTS.encoding;
  const channel = Math.min(3, Math.floor((grey + shadeStep / 2) / channelStep));
  if (channel === 0) return OUTLINE;
  const shade = Math.min(
    SHADES - 1,
    Math.max(0, Math.round((grey - channel * channelStep) / shadeStep)),
  );
  return code(channel, shade);
}

/** Specks smaller than this, cut off from the main silhouette, are removed. */
const MIN_ISLAND = 6;

/** Removes tiny islands (thin antenna tips, stray pixels) left off the main shape. */
function dropSpecks(codes: Int16Array): void {
  const label = new Int32Array(WORK * WORK).fill(-1);
  const sizes: number[] = [];
  for (let start = 0; start < WORK * WORK; start++) {
    if (codes[start] === EMPTY || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [start];
    label[start] = id;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      size++;
      const x = i % WORK;
      const y = Math.floor(i / WORK);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= WORK || ny >= WORK) continue;
          const j = ny * WORK + nx;
          if (codes[j] !== EMPTY && label[j] === -1) {
            label[j] = id;
            stack.push(j);
          }
        }
      }
    }
    sizes.push(size);
  }
  for (let i = 0; i < WORK * WORK; i++) {
    const id = label[i] as number;
    if (id >= 0 && (sizes[id] as number) < MIN_ISLAND) codes[i] = EMPTY;
  }
}

/** Composes a recipe into a 48x48 RGBA sprite (row-major, 4 bytes per pixel). */
export function rasterizeCreature(recipe: RenderRecipe, atlas: RgbaImage): Uint8ClampedArray {
  const codes = new Int16Array(WORK * WORK).fill(EMPTY);
  const slots = new Int8Array(WORK * WORK).fill(-1);
  let body: Box = { x0: 0, y0: 0, x1: WORK, y1: WORK };
  for (const l of recipe.layers) {
    if (l.slot === "body") {
      body = { x0: l.dx, y0: l.dy, x1: l.dx + l.w, y1: l.dy + l.h };
    }
    for (let y = 0; y < l.h; y++) {
      const ty = l.dy + y;
      if (ty < 0 || ty >= WORK) continue;
      for (let x = 0; x < l.w; x++) {
        const tx = l.dx + x;
        if (tx < 0 || tx >= WORK) continue;
        const c = atlasCode(atlas, l.sx + x, l.sy + y);
        if (c === EMPTY) continue;
        codes[ty * WORK + tx] = c;
        slots[ty * WORK + tx] = SLOT_INDEX[l.slot];
      }
    }
  }
  if (recipe.pattern !== "none") {
    for (let i = 0; i < WORK * WORK; i++) {
      const c = codes[i] as number;
      const s = slots[i] as number;
      if (c > 0 && (s === SLOT_INDEX.body || s === SLOT_INDEX.tail)) {
        codes[i] = patterned(recipe.pattern, c, i % WORK, Math.floor(i / WORK), s, body);
      }
    }
  }
  // Seal the silhouette: an edge pixel that is not outline becomes outline, so
  // joints between parts from different bases never show an open edge.
  const sealed = Int16Array.from(codes);
  for (let y = 0; y < WORK; y++) {
    for (let x = 0; x < WORK; x++) {
      const c = codes[y * WORK + x] as number;
      if (c <= 0) continue;
      const open = [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ].some(([nx, ny]) => {
        const xx = nx as number;
        const yy = ny as number;
        return xx < 0 || yy < 0 || xx >= WORK || yy >= WORK || codes[yy * WORK + xx] === EMPTY;
      });
      if (open) sealed[y * WORK + x] = OUTLINE;
    }
  }
  if (recipe.eye) {
    const stamp = EYE_STAMPS[recipe.eye.style];
    const h = stamp.length;
    const w = (stamp[0] as string).length;
    const ox = recipe.eye.x - Math.floor((w - 1) / 2);
    const oy = recipe.eye.y - Math.floor((h - 1) / 2);
    stamp.forEach((row, sy) => {
      [...row].forEach((ch, sx) => {
        const value = stampCode(ch);
        const tx = ox + sx;
        const ty = oy + sy;
        if (value === null || tx < 0 || ty < 0 || tx >= WORK || ty >= WORK) return;
        if (sealed[ty * WORK + tx] === EMPTY) return;
        sealed[ty * WORK + tx] = value;
      });
    });
  }
  dropSpecks(sealed);
  // Fit: bottom-centre on the ground line, scaled down (nearest) when needed.
  let x0 = WORK;
  let y0 = WORK;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < WORK * WORK; i++) {
    if (sealed[i] === EMPTY) continue;
    const x = i % WORK;
    const y = Math.floor(i / WORK);
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const out = new Uint8ClampedArray(OUT * OUT * 4);
  if (x1 < 0) return out;
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const scale = Math.min(recipe.scale, FIT / bw, FIT / bh);
  const ow = Math.max(1, Math.round(bw * scale));
  const oh = Math.max(1, Math.round(bh * scale));
  const left = Math.floor((OUT - ow) / 2);
  const top = GROUND_Y - oh;
  const { outline, ramps } = recipe.palette;
  const white: Rgb = [244, 240, 230];
  const shine: Rgb = [255, 255, 255];
  for (let y = 0; y < oh; y++) {
    // Rows are sampled from the bottom up so the feet always land on the ground line.
    const sy = y1 - Math.min(bh - 1, Math.floor((oh - 1 - y + 0.5) / scale));
    for (let x = 0; x < ow; x++) {
      const sx = x0 + Math.min(bw - 1, Math.floor((x + 0.5) / scale));
      const c = sealed[sy * WORK + sx] as number;
      if (c === EMPTY) continue;
      const rgb =
        c === OUTLINE
          ? outline
          : c === EYE_WHITE
            ? white
            : c === EYE_SHINE
              ? shine
              : ((ramps[Math.floor(c / SHADES) - 1] as Ramp)[c % SHADES] as Rgb);
      const o = ((top + y) * OUT + left + x) * 4;
      out[o] = rgb[0];
      out[o + 1] = rgb[1];
      out[o + 2] = rgb[2];
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Genome straight to pixels. */
export function composeCreature(genome: CreatureGenome, atlas: RgbaImage): Uint8ClampedArray {
  return rasterizeCreature(genomeToRecipe(genome), atlas);
}
