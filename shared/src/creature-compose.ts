import { drawFeatures, drawWhiskers, FEATURE_CHANNEL } from "./creature-feature-art";
import {
  type CreatureFeatures,
  FEATURE_SLOTS,
  type FeatureSlot,
  featureEnabled,
} from "./creature-features";
import {
  type CreatureGenome,
  creatureVariants,
  type EyeStyle,
  genomeMorph,
  keepsOwnPart,
  type Morph,
  type Pattern,
  rampForId,
  type ShapeGene,
} from "./creature-genome";
import {
  abyssalLights,
  blightVeins,
  emberMarks,
  frostCrystals,
  type MarkCanvas,
  rimLight,
  runeGlyphs,
  titanPlating,
  verdantSprouts,
} from "./creature-marks";

export { PALE_L, spikeTip } from "./creature-marks";

import {
  hexToRgb,
  oklchToRgb,
  outlineFor,
  type Ramp,
  type Rgb,
  rgbToOklch,
  SHADES,
  shiftRamp,
} from "./creature-palette";
import { CREATURE_PARTS, type CreaturePart, getBase, type Point } from "./creature-parts";
import { CREATURE_SPRITE_SIZE, PART_SLOTS, type PartSlot } from "./creature-skeleton";
import { getVariant, type VariantOverlay, type VariantShow } from "./creature-variants";

// Genome -> render recipe -> layout -> pixels (ADR-0033, ADR-0039). Every step
// is pure and deterministic: the recipe says which atlas rect goes where, with
// which palette, shape genes and variants; the layout reshapes and places the
// parts (feet on one ground line, every part touching its parent); the
// rasteriser draws them with patterns, appendages and variant overlays into a
// 48x48 RGBA sprite, centred by its real bounds. No DOM, no randomness.

/** Work canvas: parts are placed in base-sprite coordinates offset by WORK_PAD. */
const WORK = 128;
const WORK_PAD = 40;
const OUT = CREATURE_SPRITE_SIZE;
/** Row every creature stands on in the 48 px frame (the founders' ground line, docs/ART.md). */
export const GROUND_ROW = 45;
/**
 * Box an ordinary creature may fill: [width, height]. Giants may fill the
 * whole frame above the ground line, so a giant always reads as bigger than
 * any ordinary creature, even one that already fills its box (ADR-0039).
 */
export const NORMAL_FIT: readonly [number, number] = [40, 38];
export const GIANT_FIT: readonly [number, number] = [46, 45];
/** A size multiplier at or above this is a giant; between 1 and this, Titanborn's box. */
export const GIANT_SCALE_MIN = 1.3;
export const TITAN_FIT: readonly [number, number] = [44, 40];

/** The fit box for a size multiplier (1 ordinary, above 1 giant, below 1 tiny). */
function sizeFit(k: number): [number, number] {
  if (k >= GIANT_SCALE_MIN) return [GIANT_FIT[0], GIANT_FIT[1]];
  // Titanborn (ADR-0045): bigger than ordinary, with headroom for its crown.
  if (k > 1) return [TITAN_FIT[0], TITAN_FIT[1]];
  return [Math.round(NORMAL_FIT[0] * k), Math.round(NORMAL_FIT[1] * k)];
}

/** Render scale for each size gene (small creatures draw smaller in the 48 px frame). */
export const SIZE_SCALES: readonly number[] = [0.76, 0.82, 0.88, 0.93];

const EMPTY = -1;
const OUTLINE = 0;
const FX_CHANNEL = 4;
/** The Chimera's second coat (palette.alt), ADR-0042. */
const ALT_CHANNEL = 5;
const EYE_WHITE = 100;
const EYE_SHINE = 101;
const code = (channel: number, shade: number) => channel * SHADES + shade;
const channelOf = (c: number) => Math.floor(c / SHADES);
const shadeOf = (c: number) => c % SHADES;

/** Slot index of procedural appendages (after the PART_SLOTS indices). */
export const EXTRA_SLOT_INDEX = PART_SLOTS.length;

/** Slot index of each feature anchor (ADR-0045), after the appendage index. */
export const FEATURE_SLOT_INDEX: Readonly<Record<FeatureSlot, number>> = Object.fromEntries(
  FEATURE_SLOTS.map((slot, i) => [slot, EXTRA_SLOT_INDEX + 1 + i]),
) as Record<FeatureSlot, number>;
const FEATURE_INDICES: ReadonlySet<number> = new Set(Object.values(FEATURE_SLOT_INDEX));
/** The feature anchor a slot index belongs to, if it is one. */
export function featureSlotOf(index: number): FeatureSlot | null {
  const i = index - EXTRA_SLOT_INDEX - 1;
  return i >= 0 && i < FEATURE_SLOTS.length ? (FEATURE_SLOTS[i] as FeatureSlot) : null;
}
/** Horns, tusks, claws and antlers: an ivory ramp of their own (ADR-0045). */
const HORN_CHANNEL = FEATURE_CHANNEL.horn;
/** Slot index of pixels added by variant marks (crystals, sprouts, a crown; ADR-0045). */
export const MARK_SLOT_INDEX = EXTRA_SLOT_INDEX + 1 + FEATURE_SLOTS.length;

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
  /** The variants' glow / marking ramp. */
  fx: Ramp;
  /**
   * The Chimera's second coat (ADR-0042): the primary ramp swung round the
   * colour wheel with a lightness step, worn by the back half and the foreign
   * part. Equal to the primary ramp on every other creature.
   */
  alt: Ramp;
  /** Horn and bone (ADR-0045): ivory, warm in the light and violet in the shadow. */
  horn?: Ramp;
  /** A dark coat (ADR-0045): lifted outline and a light rim so it reads on the navy panel. */
  dark?: boolean;
};

export type RenderRecipe = {
  key: string;
  layers: RenderLayer[];
  /** Head part's sockets for the crest, and its eye point, part-local (for reshaping). */
  eye: { style: EyeStyle; x: number; y: number } | null;
  pattern: Pattern;
  palette: CreaturePalette;
  scale: number;
  /** Largest box the creature may fill in the 48 px frame: [width, height]. */
  fit: [number, number];
  morph: Morph;
  /** Variant looks to draw (overlays, alpha, eyes), resolved from the data file. */
  looks: VariantShow[];
  /** Code-drawn features (ADR-0045). */
  features?: CreatureFeatures;
  /** Slots holding a Chimera part (from `chimera-<slot>` mutations); a split two-tone coat when non-empty. */
  chimeraSlots?: PartSlot[];
};

// --- palette -------------------------------------------------------------------------

/** Blends a ramp toward a tint in OKLCh (variant colours). */
function tintRamp(ramp: Ramp, t: { h: number; c: number; l: number; mix: number }): Ramp {
  return ramp.map((rgb) => {
    const lch = rgbToOklch(rgb);
    const dh = ((t.h - lch.h + 540) % 360) - 180;
    return oklchToRgb({
      l: Math.max(0.12, Math.min(0.97, lch.l + t.l * t.mix)),
      c: lch.c + (t.c - lch.c) * t.mix,
      h: (lch.h + dh * t.mix + 360) % 360,
    });
  });
}

function scaleChroma(ramp: Ramp, k: number): Ramp {
  return ramp.map((rgb) => {
    const lch = rgbToOklch(rgb);
    return oklchToRgb({ ...lch, c: Math.min(0.3, lch.c * k) });
  });
}

/**
 * Raises a ramp's chroma so its middle reaches at least `c` (ADR-0060), keeping
 * each step's lightness and hue. Pale or grey coats need it to read as a colour.
 */
function minChroma(ramp: Ramp, c: number): Ramp {
  const mid = rgbToOklch(ramp[4] as Rgb).c;
  if (mid >= c) return ramp;
  const k = mid > 0.005 ? c / mid : 0;
  return ramp.map((rgb) => {
    const lch = rgbToOklch(rgb);
    return oklchToRgb({ ...lch, c: Math.min(0.3, k > 0 ? lch.c * k : c) });
  });
}

/** A light-centred ramp around a glow colour. */
function glowRamp(hex: string): Ramp {
  const base = rgbToOklch(hexToRgb(hex));
  return [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.88, 0.95].map((l) =>
    oklchToRgb({ l, c: base.c * (l > 0.9 ? 0.6 : 1), h: base.h }),
  );
}

const RED_EYES: Ramp = glowRamp("#ff3a4a");

/**
 * The Chimera's second coat (ADR-0042): the primary ramp turned 150 degrees,
 * with at least a moderate chroma (a grey creature still gets a clearly
 * coloured half) and a lightness step away from the primary, so the split
 * reads at 48 px on any palette.
 */
export function chimeraRamp(primary: Ramp): Ramp {
  const lch = primary.map(rgbToOklch);
  const meanL = lch.reduce((a, c) => a + c.l, 0) / lch.length;
  const meanC = lch.reduce((a, c) => a + c.c, 0) / lch.length;
  const meanH = lch[Math.floor(lch.length / 2)]?.h ?? 0;
  const dl = meanL < 0.58 ? 0.12 : -0.12;
  // A grey primary has no meaningful hue: start from a warm red so the turn lands on teal.
  const hue = ((meanC < 0.03 ? 25 : meanH) + 150) % 360;
  return lch.map((c) =>
    oklchToRgb({
      l: Math.max(0.14, Math.min(0.95, c.l + dl)),
      c: Math.min(0.2, Math.max(c.c * 1.2, 0.085)),
      h: hue,
    }),
  );
}

/**
 * Horn and bone (ADR-0045): an ivory ramp whose shadows drift to violet and
 * whose lights warm to cream, leaning a little to the creature's main colour
 * so horns on a red drake and on a grey yak are both of their animal.
 */
export function hornRamp(primary: Ramp): Ramp {
  const p = rgbToOklch(primary[4] as Rgb);
  // Deep shadows purple-brown, mids tan, lights warm ivory.
  const hues = [320, 345, 20, 45, 62, 74, 84, 92];
  const chroma = [0.035, 0.04, 0.045, 0.05, 0.052, 0.048, 0.042, 0.03];
  const light = [0.26, 0.35, 0.45, 0.56, 0.67, 0.78, 0.87, 0.95];
  return light.map((l, i) => {
    const h = hues[i] as number;
    const dh = ((p.h - h + 540) % 360) - 180;
    return oklchToRgb({ l, c: chroma[i] as number, h: (h + dh * 0.15 + 360) % 360 });
  });
}

/** Mean OKLab lightness of a ramp's middle shades below this is a dark coat (ADR-0045). */
export const DARK_COAT_L = 0.42;

export function isDarkRamp(ramp: Ramp): boolean {
  const mids = ramp.slice(2, 6).map((c) => rgbToOklch(c).l);
  return mids.reduce((a, b) => a + b, 0) / mids.length < DARK_COAT_L;
}

/**
 * A dark coat's outline, lifted off the navy panel: lighter than the usual
 * 0.2 and tinted with the coat's hue, so the silhouette edge stays visible.
 */
export function liftedOutline(primary: Ramp): Rgb {
  const mid = rgbToOklch(primary[4] as Rgb);
  return oklchToRgb({ l: 0.33, c: Math.max(0.03, Math.min(0.07, mid.c * 0.8)), h: mid.h });
}

/**
 * Coat hues a Shiny may land on, round the whole wheel (ADR-0060): coral,
 * jade, teal, blue, indigo, violet, magenta, crimson. No orange or olive: those
 * land on ordinary animal browns. Each creature starts at its own
 * place in the list, so Shinies spread evenly instead of drifting one way.
 */
export const SHINY_COAT_HUES = [25, 150, 180, 230, 265, 300, 335, 0] as const;
/** Least mid-ramp OKLCH chroma of a Shiny's coat: below it reads dusty (ADR-0060). */
export const SHINY_MIN_CHROMA = 0.14;
/** Mid-ramp lightness band of a Shiny's coat: never muddy, never washed (ADR-0060). */
export const SHINY_COAT_L = [0.55, 0.7] as const;
/** Most mid-ramp chroma of a Shiny's markings, so spots never shout over the coat. */
export const SHINY_MARK_MAX_CHROMA = 0.11;

/** Why a Shiny coat colour is refused (ADR-0060), or null when it is fine. */
export function shinyCoatFault(
  mid: Rgb,
  plainMid: Rgb,
): "muddy" | "natural" | "dark" | "washed" | "frost" | "dusty" | "same" | null {
  const c = rgbToOklch(mid);
  const p = rgbToOklch(plainMid);
  const lab = (o: { l: number; c: number; h: number }) => [
    o.l,
    o.c * Math.cos((o.h * Math.PI) / 180),
    o.c * Math.sin((o.h * Math.PI) / 180),
  ];
  const [l1, a1, b1] = lab(c) as [number, number, number];
  const [l2, a2, b2] = lab(p) as [number, number, number];
  // Olive and khaki: yellow-greens and dull oranges read sickly on a coat.
  if (c.h >= 70 && c.h <= 125 && c.l < 0.72) return "muddy";
  // Tans and browns read as an ordinary animal, not a rare one.
  if (c.h >= 35 && c.h < 70 && c.c < 0.18) return "natural";
  // Dark coats sink into the dark panels.
  if (c.l < 0.5) return "dark";
  if (c.l > 0.72 || (c.l > 0.64 && c.c < 0.07)) return "washed";
  // Frost and Spectral live in pale cyan to lavender.
  if (c.h >= 185 && c.h <= 300 && c.l > 0.6) return "frost";
  // Teal and blue cannot reach the floor at this lightness in sRGB: they get
  // what the gamut allows (about 0.1), which still reads clean.
  const floor = c.h >= 160 && c.h <= 245 ? 0.09 : SHINY_MIN_CHROMA;
  if (c.c < floor - 0.015) return "dusty";
  // OKLab distance: hue alone means nothing on a grey coat.
  if (Math.hypot(l1 - l2, a1 - a2, b1 - b2) < 0.08) return "same";
  return null;
}

/** Moves a ramp's lightness so its middle step sits inside `band`. */
function clampRampL(ramp: Ramp, band: readonly [number, number]): Ramp {
  const l = rgbToOklch(ramp[4] as Rgb).l;
  const d = l < band[0] ? band[0] - l : l > band[1] ? band[1] - l : 0;
  if (d === 0) return ramp;
  return ramp.map((rgb) => {
    const lch = rgbToOklch(rgb);
    return oklchToRgb({ ...lch, l: Math.max(0.12, Math.min(0.97, lch.l + d)) });
  });
}

/** Caps a ramp's mid chroma at `c`, scaling every step alike. */
function maxChroma(ramp: Ramp, c: number): Ramp {
  const mid = rgbToOklch(ramp[4] as Rgb).c;
  return mid <= c ? ramp : scaleChroma(ramp, c / mid);
}

/**
 * A Shiny's coat (ADR-0060): the coat turned to the first hue in
 * `SHINY_COAT_HUES`, starting at `start`, that is far from the plain coat's
 * hue and passes `shinyCoatFault` once it has a chroma floor and its middle
 * step sits in the lightness band (blues sit lower, clear of Frost).
 */
export function shinyCoat(coat: Ramp, start: number): Ramp {
  const plain = rgbToOklch(coat[4] as Rgb);
  const grey = plain.c < 0.05;
  const n = SHINY_COAT_HUES.length;
  const cost = { washed: 1, dusty: 1, dark: 2, natural: 2, same: 2, frost: 3, muddy: 3 } as const;
  let best: Ramp | null = null;
  let bestCost = 9;
  for (let k = 0; k < n; k++) {
    const hue = SHINY_COAT_HUES[(start + k) % n] as number;
    const dh = Math.abs(((hue - plain.h + 540) % 360) - 180);
    if (!grey && dh < 60) continue;
    const base = grey
      ? tintRamp(coat, { h: hue, c: SHINY_MIN_CHROMA, l: 0, mix: 1 })
      : shiftRamp(coat, hue - plain.h);
    const band: readonly [number, number] =
      hue >= 160 && hue <= 300 ? [SHINY_COAT_L[0], 0.58] : SHINY_COAT_L;
    const ramp = clampRampL(minChroma(scaleChroma(base, 1.1), SHINY_MIN_CHROMA), band);
    const fault = shinyCoatFault(ramp[4] as Rgb, coat[4] as Rgb);
    if (!fault) return ramp;
    if (cost[fault] < bestCost) {
      best = ramp;
      bestCost = cost[fault];
    }
  }
  return best as Ramp;
}

/**
 * A Shiny's three ramps (ADR-0060): the coat from `shinyCoat` starting at
 * `start`, markings and accent turned round the wheel. `keepAccent` keeps the
 * accent as it is (Albino's red eyes).
 */
export function shinyRamps(
  ramps: readonly [Ramp, Ramp, Ramp],
  start: number,
  keepAccent = false,
): [Ramp, Ramp, Ramp] {
  const coat = tightenHue(shinyCoat(ramps[0], start));
  const coatHue = rgbToOklch(coat[4] as Rgb).h;
  return [
    coat,
    shinyTrim(ramps[1], 150, 1.2, SHINY_MARK_MAX_CHROMA, coatHue),
    keepAccent ? ramps[2] : shinyTrim(ramps[2], 120, 1.25, 0.16, coatHue),
  ];
}

/**
 * Hue band a Shiny's markings and accent stay out of (ADR-0071): mustard,
 * olive and khaki, plus the dull oranges that read brown at trim chroma.
 */
export const SHINY_TRIM_MUDDY = [35, 125] as const;
/** Least mid-ramp chroma of a coloured Shiny marking or accent: below it reads grey-olive (ADR-0071). */
export const SHINY_TRIM_MIN_CHROMA = 0.08;
/** Plain mid chroma under which a marking is black, white or grey and stays so (ADR-0071). */
export const SHINY_TRIM_NEUTRAL = 0.03;
/** Most a trim step's hue may wander from its middle step's (ADR-0071). */
const TRIM_HUE_SPREAD = 12;

const hueDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;

/**
 * Pulls every step's hue to within `TRIM_HUE_SPREAD` of the middle step's
 * (ADR-0071), keeping lightness and chroma: a turned coat's shadows and
 * highlights must not drift into olive or lime.
 */
function tightenHue(ramp: Ramp): Ramp {
  const mid = rgbToOklch(ramp[4] as Rgb).h;
  return ramp.map((rgb) => {
    const o = rgbToOklch(rgb);
    const d = hueDiff(o.h, mid);
    if (Math.abs(d) <= TRIM_HUE_SPREAD || o.c < 0.02) return rgb;
    return oklchToRgb({ ...o, h: (mid + Math.sign(d) * TRIM_HUE_SPREAD + 360) % 360 });
  });
}

const inTrimMud = (h: number) => h >= SHINY_TRIM_MUDDY[0] && h <= SHINY_TRIM_MUDDY[1];

/**
 * A Shiny's markings or accent (ADR-0060, ADR-0071): turned `turn` degrees
 * round the wheel with more chroma, capped at `maxC`. A black, white or grey
 * channel stays neutral. A coloured one gets a chroma floor, keeps its steps
 * within a few degrees of its middle hue (a ramp sampled from art can swing
 * 30 degrees between shadow and highlight), and never lands in the muddy band:
 * if the turn lands there, it moves to the nearest Shiny coat hue at least 30
 * degrees from the coat; a stray step is pushed to the band's nearer edge.
 */
function shinyTrim(ramp: Ramp, turn: number, gain: number, maxC: number, coatHue: number): Ramp {
  const mid = rgbToOklch(ramp[4] as Rgb);
  if (mid.c < SHINY_TRIM_NEUTRAL) return maxChroma(scaleChroma(shiftRamp(ramp, turn), gain), maxC);
  let hue = (mid.h + turn) % 360;
  if (inTrimMud(hue)) {
    const safe = SHINY_COAT_HUES.filter((h) => Math.abs(hueDiff(h, coatHue)) >= 30);
    hue = safe.reduce((a, b) =>
      Math.abs(hueDiff(b, hue)) < Math.abs(hueDiff(a, hue)) ? b : a,
    ) as number;
  }
  const c = Math.min(maxC, Math.max(SHINY_TRIM_MIN_CHROMA, mid.c * gain));
  const k = c / mid.c;
  return ramp.map((rgb) => {
    const o = rgbToOklch(rgb);
    const d = Math.max(-TRIM_HUE_SPREAD, Math.min(TRIM_HUE_SPREAD, hueDiff(o.h, mid.h)));
    let h = (hue + d + 360) % 360;
    if (inTrimMud(h)) {
      h =
        h - SHINY_TRIM_MUDDY[0] < SHINY_TRIM_MUDDY[1] - h
          ? SHINY_TRIM_MUDDY[0] - 1
          : SHINY_TRIM_MUDDY[1] + 1;
    }
    return oklchToRgb({ l: o.l, c: Math.min(0.3, o.c * k), h });
  });
}

/** A stable per-creature number that picks where a Shiny's hue search starts. */
function shinySeed(g: CreatureGenome): number {
  let h = 2166136261;
  for (const ch of `${g.body}|${g.head}|${g.palette.join(",")}|${g.hue}|${g.pattern}`) {
    h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  }
  return (h >>> 0) % SHINY_COAT_HUES.length;
}

export function genomePalette(genome: CreatureGenome): CreaturePalette {
  const degrees = genome.hue * 30;
  let ramps = genome.palette.map((id) => shiftRamp(rampForId(id), degrees)) as unknown as [
    Ramp,
    Ramp,
    Ramp,
  ];
  const looks = genomeLooks(genome);
  let fxHex = "#f4fbff";
  for (const look of looks) {
    if (look.fx) fxHex = look.fx;
    if (look.tint) {
      const tint = look.tint;
      ramps = [
        tintRamp(ramps[0], tint),
        tintRamp(ramps[1], tint),
        look.keepAccent ? ramps[2] : tintRamp(ramps[2], { ...tint, mix: tint.mix * 0.6 }),
      ];
    }
    if (look.eyes === "red") ramps = [ramps[0], ramps[1], RED_EYES];
  }
  if (genome.shiny) {
    // After any other colour variant, so a Shiny Albino or Frost still reads
    // Shiny (their overlays stay). Markings and accent swing round the wheel and
    // the coat lands on a safe hue of its own (ADR-0060); spots are capped so
    // they never shout over the coat.
    ramps = shinyRamps(
      ramps,
      shinySeed(genome),
      looks.some((l) => l.eyes === "red"),
    );
  }
  const fx = glowRamp(fxHex);
  const aura = looks.some((l) => l.overlay === "aura");
  const ghost = looks.some((l) => l.overlay === "ghost");
  const chimera = genome.mutations.some((m) => m.startsWith("chimera-"));
  const dark = !ghost && !aura && isDarkRamp(ramps[0]);
  return {
    // Spectral wears a glowing outline; Titanborn a golden one; a dark coat a lifted one.
    outline: ghost
      ? (fx[6] as Rgb)
      : aura
        ? (fx[1] as Rgb)
        : dark
          ? liftedOutline(ramps[0])
          : outlineFor(ramps[0]),
    dark,
    ramps,
    fx,
    alt: chimera ? chimeraRamp(ramps[0]) : ramps[0],
    horn: looks.reduce(
      (ramp, look) =>
        look.tint ? tintRamp(ramp, { ...look.tint, mix: look.tint.mix * 0.7 }) : ramp,
      hornRamp(ramps[0]),
    ),
  };
}

/** The `show` entries of every variant the genome shows. */
export function genomeLooks(genome: CreatureGenome): VariantShow[] {
  return creatureVariants(genome).flatMap((id) => {
    const v = getVariant(id);
    return v ? [v.show] : [];
  });
}

// --- recipe ----------------------------------------------------------------------------

const add = (a: Point, b: Point): [number, number] => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Point, b: Point): [number, number] => [a[0] - b[0], a[1] - b[1]];

function layer(slot: PartSlot, base: string, part: CreaturePart, at: Point): RenderLayer {
  return { slot, base, sx: part.x, sy: part.y, w: part.w, h: part.h, dx: at[0], dy: at[1] };
}

/** Where each part goes before reshaping, from the genome alone. Assumes a valid genome. */
export type RecipeOptions = {
  /**
   * Which features to draw: only the switched-on kinds (the default, what
   * players see, ADR-0046), or every kind the genome carries (review sheets
   * and art tests of kinds that are still off).
   */
  features?: "enabled" | "all";
};

export function genomeToRecipe(genome: CreatureGenome, options: RecipeOptions = {}): RenderRecipe {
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
  const looks = genomeLooks(genome);
  const sizeLook = looks.find((l) => l.scale !== undefined);
  return {
    key: genomeKey(genome),
    layers,
    eye,
    pattern: genome.pattern,
    palette: genomePalette(genome),
    scale: (SIZE_SCALES[genome.size] ?? 1) * (sizeLook?.scale ?? 1),
    fit: sizeFit(sizeLook?.scale ?? 1),
    morph: genomeMorph(genome),
    looks,
    chimeraSlots: PART_SLOTS.filter((slot) =>
      genome.mutations.some((m) => m === `chimera-${slot}`),
    ),
    ...drawnFeatures(genome, options.features ?? "enabled"),
  };
}

/** The features a recipe draws: switched-on kinds only unless every kind is asked for (ADR-0046). */
function drawnFeatures(
  genome: CreatureGenome,
  which: "enabled" | "all",
): { features?: CreatureFeatures } {
  const f = genome.features;
  if (!f) return {};
  if (which === "all") return { features: f };
  const kept: CreatureFeatures = {};
  for (const slot of FEATURE_SLOTS) {
    const feature = f[slot];
    if (feature && featureEnabled(feature.kind)) kept[slot] = feature;
  }
  return Object.keys(kept).length > 0 ? { features: kept } : {};
}

/** Stable cache key for a genome (field order fixed). */
export function genomeKey(g: CreatureGenome): string {
  const m = g.morph;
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
    [...g.mutations].sort().join("+"),
    m ? `${m.posture}:${Object.values(m.shape).join(",")}:${m.extra ?? "-"}${m.extraSize}` : "-",
    (g.variants ?? []).join("+"),
    FEATURE_SLOTS.map((s) => {
      const f = g.features?.[s];
      return f ? `${f.kind}${f.size}` : "-";
    }).join(","),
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
  big: ["owwo", "whdw", "wddw", "owwo"],
  slit: ["aga", "ada", "aga"],
  sleepy: ["ooo", ".a."],
};

function stampCode(ch: string, glow: boolean): number | null {
  switch (ch) {
    case "o":
    case "d":
      return OUTLINE;
    case "w":
      return glow ? code(FX_CHANNEL, 6) : EYE_WHITE;
    case "h":
      return EYE_SHINE;
    case "a":
      return glow ? code(FX_CHANNEL, 5) : code(3, 4);
    case "g":
      return glow ? code(FX_CHANNEL, 7) : code(3, 7);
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

const RUNE_GLYPHS: readonly (readonly string[])[] = [
  ["#.#", ".#.", "#.#"],
  ["##.", "#..", "##."],
  [".#.", "###", ".#."],
  ["#..", "##.", "#.#"],
];

function patterned(
  pattern: Pattern,
  c: number,
  x: number,
  y: number,
  slot: number,
  body: Box,
): number {
  const channel = channelOf(c);
  const shade = shadeOf(c);
  if (channel !== 1) return c;
  const darker = (n: number) => code(1, Math.max(0, shade - n));
  const isTail = slot === SLOT_INDEX.tail;
  const fy = (y - body.y0) / Math.max(1, body.y1 - body.y0);
  const fx = (x - body.x0) / Math.max(1, body.x1 - body.x0);
  switch (pattern) {
    case "spots": {
      const cx = Math.floor(x / 6);
      const cy = Math.floor(y / 6);
      const h = hash(cx, cy);
      // Spots on fewer than half the cells (ADR-0048: 60% read busy on a tapir's own markings).
      if (h % 20 >= 9) return c;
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
      return !isTail && fy < 0.35 ? darker(2) : c;
    case "belly":
      return !isTail && fy > 0.6 ? code(2, Math.min(SHADES - 1, shade + 1)) : c;
    case "mottled": {
      const h = hash(x, y) % 8;
      return h === 0 ? darker(1) : h === 1 ? code(1, Math.min(SHADES - 1, shade + 1)) : c;
    }
    case "bands":
      return isTail ? (x % 4 < 2 ? code(2, shade) : c) : x % 7 < 2 ? code(2, shade) : c;
    case "rosettes": {
      const cx = Math.floor(x / 7);
      const cy = Math.floor(y / 7);
      const h = hash(cx + 31, cy + 17);
      if (h % 10 >= 5) return c;
      const dx = x - (cx * 7 + 3);
      const dy = y - (cy * 7 + 3);
      const d2 = dx * dx + dy * dy;
      if (d2 <= 1) return code(3, Math.min(SHADES - 1, shade));
      return d2 <= 5 ? darker(3) : c;
    }
    case "gradient":
      return fy < 0.33 ? darker(1) : fy > 0.7 ? code(1, Math.min(SHADES - 1, shade + 2)) : c;
    case "scales": {
      const row = Math.floor(y / 3);
      const off = row % 2 === 0 ? 0 : 2;
      return (x + off) % 4 === 0 || y % 3 === 0 ? darker(1) : c;
    }
    case "runes": {
      const cx = Math.floor(x / 8);
      const cy = Math.floor(y / 8);
      const glyph = RUNE_GLYPHS[hash(cx, cy) % RUNE_GLYPHS.length] as readonly string[];
      const gx = x - cx * 8 - 2;
      const gy = y - cy * 8 - 2;
      return gx >= 0 && gy >= 0 && gx < 3 && gy < 3 && glyph[gy]?.[gx] === "#"
        ? code(3, Math.min(SHADES - 1, shade + 1))
        : c;
    }
    case "twotone":
      return fx + fy * 0.4 > 0.72 ? code(2, shade) : c;
    default:
      return c;
  }
}

const SLOT_INDEX: Readonly<Record<PartSlot, number>> = Object.fromEntries(
  PART_SLOTS.map((slot, i) => [slot, i]),
) as Record<PartSlot, number>;

// --- atlas ---------------------------------------------------------------------------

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

/**
 * Whether an atlas pixel is a copy of the parent's pixels under the part's seam
 * (stored with a lower alpha by build-creature-parts). The composer draws
 * those only inside the new parent's silhouette, so they hide the joint
 * without leaving stray bits of the donor's body (ADR-0039).
 */
export function atlasOverlap(atlas: RgbaImage, x: number, y: number): boolean {
  const a = atlas.data[(y * atlas.width + x) * 4 + 3] ?? 0;
  return a >= 128 && a < 250;
}

// --- part images and reshaping ---------------------------------------------------------

/** A part's pixels lifted out of the atlas, so the layout can reshape them. */
export type PartImage = {
  w: number;
  h: number;
  codes: Int16Array;
  /** 1 where the pixel is the parent's overlap, not the part itself. */
  overlap: Uint8Array;
};

function extract(atlas: RgbaImage, l: RenderLayer): PartImage {
  const codes = new Int16Array(l.w * l.h).fill(EMPTY);
  const overlap = new Uint8Array(l.w * l.h);
  for (let y = 0; y < l.h; y++) {
    for (let x = 0; x < l.w; x++) {
      codes[y * l.w + x] = atlasCode(atlas, l.sx + x, l.sy + y);
      overlap[y * l.w + x] = atlasOverlap(atlas, l.sx + x, l.sy + y) ? 1 : 0;
    }
  }
  return { w: l.w, h: l.h, codes, overlap };
}

type Pt = [number, number];

/**
 * Integer-safe stretch along rows: k > 0 repeats row `at` k more times, k < 0
 * removes |k| rows from `at` down. Outlines on the side edges carry through, so
 * the silhouette stays closed. Points below the change move with it.
 */
function reshapeRows(img: PartImage, at: number, k: number, pts: Pt[]): PartImage {
  if (k === 0 || at < 0 || at >= img.h) return img;
  const kk = Math.max(k, -(img.h - at - 1));
  const rows: number[] = [];
  for (let y = 0; y < img.h; y++) {
    if (kk < 0 && y >= at && y < at - kk) continue;
    rows.push(y);
    if (kk > 0 && y === at) for (let i = 0; i < kk; i++) rows.push(y);
  }
  const out: PartImage = {
    w: img.w,
    h: rows.length,
    codes: new Int16Array(img.w * rows.length),
    overlap: new Uint8Array(img.w * rows.length),
  };
  rows.forEach((sy, y) => {
    out.codes.set(img.codes.subarray(sy * img.w, (sy + 1) * img.w), y * img.w);
    out.overlap.set(img.overlap.subarray(sy * img.w, (sy + 1) * img.w), y * img.w);
  });
  for (const p of pts) {
    if (kk > 0 && p[1] > at) p[1] += kk;
    else if (kk < 0 && p[1] >= at) p[1] = Math.max(at, p[1] + kk);
  }
  return out;
}

/** Like reshapeRows, along columns. */
function reshapeCols(img: PartImage, at: number, k: number, pts: Pt[]): PartImage {
  if (k === 0 || at < 0 || at >= img.w) return img;
  const kk = Math.max(k, -(img.w - at - 1));
  const cols: number[] = [];
  for (let x = 0; x < img.w; x++) {
    if (kk < 0 && x >= at && x < at - kk) continue;
    cols.push(x);
    if (kk > 0 && x === at) for (let i = 0; i < kk; i++) cols.push(x);
  }
  const w = cols.length;
  const out: PartImage = {
    w,
    h: img.h,
    codes: new Int16Array(w * img.h),
    overlap: new Uint8Array(w * img.h),
  };
  for (let y = 0; y < img.h; y++) {
    cols.forEach((sx, x) => {
      out.codes[y * w + x] = img.codes[y * img.w + sx] as number;
      out.overlap[y * w + x] = img.overlap[y * img.w + sx] as number;
    });
  }
  for (const p of pts) {
    if (kk > 0 && p[0] > at) p[0] += kk;
    else if (kk < 0 && p[0] >= at) p[0] = Math.max(at, p[0] + kk);
  }
  return out;
}

/** First and last rows (or columns) holding own pixels. */
function ownExtent(img: PartImage, axis: "y" | "x"): [number, number] {
  let lo = -1;
  let hi = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const i = y * img.w + x;
      if (img.codes[i] === EMPTY || img.overlap[i]) continue;
      const v = axis === "y" ? y : x;
      if (lo < 0 || v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return [lo, hi];
}

/**
 * A longer neck (ADR-0039): the head's throat row (two rows above its lowest
 * own row) is repeated `k` times. Seam pixels copied from the donor's body in
 * that row become the neck's own pixels in the repeated rows; before, they
 * were dropped outside the new body, and a narrow throat became a one-pixel
 * stalk with the head floating above it.
 */
function stretchNeck(img: PartImage, k: number): PartImage {
  const [, bottom] = ownExtent(img, "y");
  if (bottom < 0 || k <= 0) return img;
  const row = Math.max(0, bottom - 2);
  const out = reshapeRows(img, row, k, []);
  for (let y = row + 1; y <= row + k; y++) {
    for (let x = 0; x < out.w; x++) out.overlap[y * out.w + x] = 0;
  }
  return out;
}

/**
 * The column (or row) between `lo` and `hi` whose repeat draws the least
 * line work (ADR-0048): the count of outline and darkest-shade pixels inside
 * the part, not counting its two edge pixels. Repeating a column that crosses
 * an inner contour (a bat's ear, a wing bone) draws a dark bar; a quiet
 * column of plain fill just makes the part longer. Ties go to `prefer`.
 */
function quietLine(
  img: PartImage,
  axis: "x" | "y",
  lo: number,
  hi: number,
  prefer: number,
): number {
  const n = axis === "x" ? img.w : img.h;
  const m = axis === "x" ? img.h : img.w;
  let best = Math.max(0, Math.min(n - 1, prefer));
  let bestCost = Number.POSITIVE_INFINITY;
  for (let a = Math.max(0, lo); a <= Math.min(n - 1, hi); a++) {
    let first = -1;
    let last = -1;
    let dark = 0;
    let own = 0;
    for (let b = 0; b < m; b++) {
      const i = axis === "x" ? b * img.w + a : a * img.w + b;
      const c = img.codes[i] as number;
      if (c === EMPTY || img.overlap[i]) continue;
      own++;
      if (first < 0) first = b;
      last = b;
      if (channelOf(c) === OUTLINE || shadeOf(c) <= 1) dark++;
    }
    if (own < 3) continue;
    // The two edge pixels are the outline every column has.
    for (const b of [first, last]) {
      const i = axis === "x" ? b * img.w + a : a * img.w + b;
      const c = img.codes[i] as number;
      if (channelOf(c) === OUTLINE || shadeOf(c) <= 1) dark--;
    }
    const cost = dark * 4 + Math.abs(a - prefer);
    if (cost < bestCost) {
      bestCost = cost;
      best = a;
    }
  }
  return best;
}

/**
 * Span gene (ADR-0048): wings, fins and humps grow or shrink by whole rows and
 * columns through their middle, away from the seam, so the root that meets
 * the back is untouched and the anchor moves with the pixels. Each step is
 * two columns and one row on a wide part (a bat's or a moth's wings, a ray's
 * fins), one of each on a small one.
 */
function spanWings(img: PartImage, anchor: Pt, span: number): PartImage {
  const [x0, x1] = ownExtent(img, "x");
  const [y0, y1] = ownExtent(img, "y");
  if (x1 < 0 || y1 < 0) return img;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const big = w >= 14 || h >= 14;
  const cols = span * (big ? 2 : 1);
  const rows = big ? span : 0;
  // Grow through the middle of the half away from the anchor, so the seam rows stay.
  const cx = anchor[0] > x0 + w / 2 ? x0 + Math.floor(w / 3) : x0 + Math.floor((2 * w) / 3);
  const cy = anchor[1] > y0 + h / 2 ? y0 + Math.floor(h / 3) : y0 + Math.floor((2 * h) / 3);
  let out = img;
  const qx = quietLine(img, "x", cx - Math.floor(w / 6), cx + Math.floor(w / 6), cx);
  if (cols !== 0) out = reshapeCols(out, qx, Math.max(cols, -Math.floor(w / 4)), [anchor]);
  const qy = quietLine(out, "y", cy - Math.floor(h / 6), cy + Math.floor(h / 6), cy);
  if (rows !== 0) out = reshapeRows(out, qy, Math.max(rows, -Math.floor(h / 4)), [anchor]);
  return out;
}

/**
 * Curl gene (ADR-0048): a lying tail's far end bends up (+) or down (-). Each
 * column away from the root is lifted a little more than the last, never
 * more than one pixel per column, so the outline stays a clean pixel
 * staircase and the fill stays closed; the tip end moves rigidly. Tails standing more upright than
 * lying (a squirrel's plume, a peacock fan) are left as cut.
 */
function curlTail(img: PartImage, anchor: Pt, curl: number): PartImage {
  const [x0, x1] = ownExtent(img, "x");
  const [y0, y1] = ownExtent(img, "y");
  if (x1 < 0 || y1 < 0) return img;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  if (w < 8 || h > w * 1.1) return img;
  const tipLeft = anchor[0] > x0 + w / 2;
  const root = tipLeft ? Math.min(x1, anchor[0]) : Math.max(x0, anchor[0]);
  const reach = tipLeft ? root - x0 : x1 - root;
  if (reach < 8) return img;
  // A short tail (a seal's flippers) only droops: lifted, its fan tears at 48 px.
  if (curl > 0 && reach < 14) return img;
  // A hair-thin whip (a ray's) bends one step at most, or it breaks into dashes.
  const counts: number[] = [];
  for (let x = x0; x <= x1; x++) {
    let n = 0;
    for (let y = y0; y <= y1; y++) if (img.codes[y * img.w + x] !== EMPTY) n++;
    if (n > 0) counts.push(n);
  }
  counts.sort((a, b) => a - b);
  const thick = counts[Math.floor(counts.length / 2)] ?? 0;
  const steps = thick <= 4 ? Math.sign(curl) : curl;
  // Total lift at the tip: about a third of the tail's reach per two steps.
  const lift = Math.round((Math.abs(steps) * reach) / 6);
  const shiftAt = new Int32Array(img.w);
  let prev = 0;
  for (let i = 0; i <= reach; i++) {
    const x = tipLeft ? root - i : root + i;
    // The bend is in the shaft; the last third (a fluke, a fan, a tuft) moves
    // as one piece, so its own drawing is never torn.
    const t = Math.min(1, i / (reach * 0.65));
    const want = Math.round(lift * t * t);
    const v = Math.min(prev + 1, want);
    shiftAt[x] = v;
    prev = v;
  }
  // Columns beyond the tip end (other side of the root) stay put.
  const pad = lift;
  const out: PartImage = {
    w: img.w,
    h: img.h + pad,
    codes: new Int16Array(img.w * (img.h + pad)).fill(EMPTY),
    overlap: new Uint8Array(img.w * (img.h + pad)),
  };
  const up = curl > 0;
  for (let x = 0; x < img.w; x++) {
    const d = shiftAt[x] as number;
    for (let y = 0; y < img.h; y++) {
      const ny = up ? y + pad - d : y + d;
      if (ny < 0 || ny >= out.h) continue;
      out.codes[ny * img.w + x] = img.codes[y * img.w + x] as number;
      out.overlap[ny * img.w + x] = img.overlap[y * img.w + x] as number;
    }
  }
  if (up) anchor[1] += pad;
  return out;
}

/**
 * Effective shape steps: the genes plus the posture's nudge, clamped to -2..+2.
 * `length` is in work-canvas columns (the length gene's two per step, plus
 * three for the long posture, ADR-0048); `span` and `curl` are steps.
 */
export function effectiveShape(
  morph: Morph,
): Record<ShapeGene | "length" | "span" | "curl", number> {
  const s = {
    ...morph.shape,
    length: (morph.shape.length ?? 0) * LENGTH_STEP,
    span: morph.shape.span ?? 0,
    curl: morph.shape.curl ?? 0,
  };
  switch (morph.posture) {
    case "crouched":
      s.legs -= 2;
      s.girth += 1;
      s.neck -= 1;
      break;
    case "tall":
      s.legs += 2;
      s.neck += 1;
      break;
    case "long":
      s.length += 3;
      s.tail += 1;
      break;
    default:
      break;
  }
  for (const k of ["neck", "tail", "legs", "girth", "crest", "span", "curl"] as const) {
    s[k] = Math.max(-2, Math.min(2, s[k]));
  }
  s.length = Math.max(-2 * LENGTH_STEP, Math.min(2 * LENGTH_STEP + 3, s.length));
  return s;
}

/** The length gene alone (the long posture before ADR-0048 keeps its old column). */
function morphLengthGene(morph: Morph): number {
  return morph.shape.length ?? 0;
}

/** Work-canvas columns per step of the length gene (ADR-0048). */
export const LENGTH_STEP = 2;

// --- layout ---------------------------------------------------------------------------

/** A placed part: reshaped pixels at a position on the work canvas. */
export type PlacedPart = {
  slot: PartSlot;
  base: string;
  img: PartImage;
  dx: number;
  dy: number;
};

/** Final placement of every part, after reshaping, grounding and snapping. */
export type CreatureLayout = {
  parts: PlacedPart[];
  /** Work-canvas row the creature stands on: the feet of a legged body, else its lowest row. */
  ground: number;
  legged: boolean;
  eye: RenderRecipe["eye"];
  /** Parts that could not be attached to their parent (a broken creature). */
  detached: PartSlot[];
};

const at = (x: number, y: number) => y * WORK + x;
const inWork = (x: number, y: number) => x >= 0 && y >= 0 && x < WORK && y < WORK;

type Mask = Uint8Array;

function ownMask(p: PlacedPart): Mask {
  const mask = new Uint8Array(WORK * WORK);
  for (let y = 0; y < p.img.h; y++) {
    for (let x = 0; x < p.img.w; x++) {
      const i = y * p.img.w + x;
      if (p.img.codes[i] === EMPTY || p.img.overlap[i]) continue;
      const tx = p.dx + x;
      const ty = p.dy + y;
      if (inWork(tx, ty)) mask[at(tx, ty)] = 1;
    }
  }
  return mask;
}

const NEAR: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Own pixels of `p`, shifted by (ox, oy), on or next to `parent`; rows below `floor` do not count. */
function contact(p: PlacedPart, parent: Mask, ox: number, oy: number, floor: number): number {
  let n = 0;
  for (let y = 0; y < p.img.h; y++) {
    if (p.dy + y + oy > floor) break;
    for (let x = 0; x < p.img.w; x++) {
      const i = y * p.img.w + x;
      if (p.img.codes[i] === EMPTY || p.img.overlap[i]) continue;
      const tx = p.dx + x + ox;
      const ty = p.dy + y + oy;
      for (const [dx, dy] of NEAR) {
        const nx = tx + dx;
        const ny = ty + dy;
        if (inWork(nx, ny) && parent[at(nx, ny)]) {
          n++;
          break;
        }
      }
    }
  }
  return n;
}

/** Offsets within 8 px, nearest first, in a fixed order. */
const SNAP_OFFSETS: ReadonlyArray<readonly [number, number]> = (() => {
  const out: Array<[number, number]> = [];
  const r = 8;
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) out.push([dx, dy]);
  return out.sort(
    (a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]) || a[1] - b[1] || a[0] - b[0],
  );
})();

function ownCount(img: PartImage): number {
  let n = 0;
  for (let i = 0; i < img.codes.length; i++) {
    if (img.codes[i] !== EMPTY && !img.overlap[i]) n++;
  }
  return n;
}

/** How many own pixels must touch the parent for a part to count as attached. */
export function contactNeeded(ownPixels: number): number {
  return Math.max(2, Math.min(6, Math.round(ownPixels / 12)));
}

/**
 * Moves a part the shortest way until it touches its parent (ADR-0039).
 * Returns the offset, or null when nothing within 8 px attaches it.
 */
function snapToParent(p: PlacedPart, parent: Mask, floor = WORK): [number, number] | null {
  const need = contactNeeded(ownCount(p.img));
  for (const [ox, oy] of SNAP_OFFSETS) {
    if (contact(p, parent, ox, oy, floor) >= need) {
      p.dx += ox;
      p.dy += oy;
      return [ox, oy];
    }
  }
  return null;
}

/**
 * Drops pieces of a part (8-connected groups of its own pixels) that touch
 * neither the parent nor another kept piece: the second ear of a crest cut
 * from a head of another shape, a leg whose hip was hidden under the donor's
 * tail. Returns how many own pixels remain.
 */
function pruneFloating(p: PlacedPart, parent: Mask, floor = WORK): number {
  const { w, h, codes, overlap } = p.img;
  const label = new Int32Array(w * h).fill(-1);
  const groups: number[][] = [];
  for (let s0 = 0; s0 < w * h; s0++) {
    if (codes[s0] === EMPTY || overlap[s0] || label[s0] !== -1) continue;
    const id = groups.length;
    const members: number[] = [];
    const stack = [s0];
    label[s0] = id;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      members.push(i);
      const x = i % w;
      const y = Math.floor(i / w);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (codes[j] !== EMPTY && !overlap[j] && label[j] === -1) {
            label[j] = id;
            stack.push(j);
          }
        }
      }
    }
    groups.push(members);
  }
  if (groups.length === 0) return 0;
  const touches = groups.map((members) =>
    members.some((i) => {
      const tx = p.dx + (i % w);
      const ty = p.dy + Math.floor(i / w);
      if (ty > floor) return false;
      return NEAR.some(
        ([dx, dy]) => inWork(tx + dx, ty + dy) && parent[at(tx + dx, ty + dy)] === 1,
      );
    }),
  );
  let kept = 0;
  const next = Int16Array.from(codes);
  groups.forEach((members, g) => {
    if (touches[g]) {
      kept += members.length;
      return;
    }
    for (const i of members) next[i] = EMPTY;
  });
  p.img = { ...p.img, codes: next };
  return kept;
}

/** Lowest row of `mask` in columns [x0, x1), or -1. */
function underside(mask: Mask, x0: number, x1: number): number {
  for (let y = WORK - 1; y >= 0; y--) {
    for (let x = Math.max(0, x0); x < Math.min(WORK, x1); x++) {
      if (mask[at(x, y)]) return y;
    }
  }
  return -1;
}

/** For the columns of a limb's own top two rows, the lowest body row above them. */
function hipUnderside(p: PlacedPart, top: number, body: Mask): number {
  let u = -1;
  for (let y = top; y < Math.min(p.img.h, top + 2); y++) {
    for (let x = 0; x < p.img.w; x++) {
      const i = y * p.img.w + x;
      if (p.img.codes[i] === EMPTY || p.img.overlap[i]) continue;
      u = Math.max(u, underside(body, p.dx + x, p.dx + x + 1));
    }
  }
  return u;
}

function cropTop(p: PlacedPart, rows: number): void {
  if (rows <= 0) return;
  const r = Math.min(rows, p.img.h);
  p.img = {
    w: p.img.w,
    h: p.img.h - r,
    codes: p.img.codes.slice(r * p.img.w),
    overlap: p.img.overlap.slice(r * p.img.w),
  };
  p.dy += r;
}

function cropBelow(p: PlacedPart, ground: number): void {
  const keep = ground - p.dy + 1;
  if (keep >= p.img.h) return;
  const h = Math.max(0, keep);
  p.img = {
    w: p.img.w,
    h,
    codes: p.img.codes.slice(0, h * p.img.w),
    overlap: p.img.overlap.slice(0, h * p.img.w),
  };
}

/**
 * Domed bodies (shells, rock piles, spines) whose head comes out of the front
 * low under the dome (ADR-0039). A foreign head on one of these goes on a
 * front-low neck socket instead of the donor's own socket, and is pushed
 * forward until it no longer sits on top of the dome.
 */
export const SHELL_BODIES: ReadonlySet<string> = new Set([
  "mossback-turtle",
  "geode-tortoise",
  "tide-turtle",
  "thistle-hedgehog",
  "shell-hermit",
  "pebble-golem",
  "curl-ram",
]);

/** Share of a head's own pixels allowed over the dome of a shell body (layout and QA). */
export const SHELL_HEAD_MAX_ON_TOP = 0.3;

/**
 * Share of `head`'s own pixels with `body` pixels below them in the same
 * column: how much of the head rides on top of the body.
 */
export function headOnTop(head: PlacedPart, body: PlacedPart, ox = 0, oy = 0): number {
  const bodyMask = ownMask(body);
  // Lowest-first scan: for each column, the topmost body row.
  const topRow = new Int16Array(WORK).fill(WORK);
  for (let y = WORK - 1; y >= 0; y--) {
    for (let x = 0; x < WORK; x++) if (bodyMask[at(x, y)]) topRow[x] = y;
  }
  let n = 0;
  let over = 0;
  for (let y = 0; y < head.img.h; y++) {
    for (let x = 0; x < head.img.w; x++) {
      const i = y * head.img.w + x;
      if (head.img.codes[i] === EMPTY || head.img.overlap[i]) continue;
      n++;
      const tx = head.dx + x + ox;
      const ty = head.dy + y + oy;
      if (tx >= 0 && tx < WORK && (topRow[tx] as number) > ty + 1) over++;
    }
  }
  return n === 0 ? 0 : over / n;
}

/** Share of a foreign crest allowed outside the columns of the head it sits on (layout and QA). */
export const CREST_MAX_OFF_HEAD = 0.5;

/**
 * Share of `crest`'s own pixels in columns the head does not cover (1 px of
 * slack each side): a mane or frill cut from a long-necked base that drapes
 * over the back instead of sitting on the head (ADR-0039).
 */
export function crestOffHead(crest: PlacedPart, head: PlacedPart): number {
  let hx0 = WORK;
  let hx1 = -1;
  for (let y = 0; y < head.img.h; y++) {
    for (let x = 0; x < head.img.w; x++) {
      const i = y * head.img.w + x;
      if (head.img.codes[i] === EMPTY || head.img.overlap[i]) continue;
      hx0 = Math.min(hx0, head.dx + x);
      hx1 = Math.max(hx1, head.dx + x);
    }
  }
  let n = 0;
  let off = 0;
  for (let y = 0; y < crest.img.h; y++) {
    for (let x = 0; x < crest.img.w; x++) {
      const i = y * crest.img.w + x;
      if (crest.img.codes[i] === EMPTY || crest.img.overlap[i]) continue;
      n++;
      const tx = crest.dx + x;
      if (tx < hx0 - 1 || tx > hx1 + 1) off++;
    }
  }
  return n === 0 ? 0 : off / n;
}

/**
 * An upright legless body (a seahorse): taller than wide, no limbs. It stands
 * on the curl of its own tail and its head sits on a tilted neck, so its
 * silhouette is kept as drawn (ADR-0039).
 */
export function isUprightBody(baseId: string): boolean {
  const base = getBase(baseId);
  const body = base.parts.body;
  return !base.parts.frontLimbs && !base.parts.backLimbs && body.h > body.w * 1.2;
}

/** Leg parts at least this much wider than tall are stubby and never stretch (ADR-0042). */
export const STUBBY_LEG_RATIO = 1.5;

/** Bodies flatter than this (height / width) are slabs (ADR-0042). */
export const FLAT_BODY_RATIO = 0.65;

/** A legged body much wider than tall (a crab, a camel's trunk, a lizard's barrel). */
export function isFlatBody(baseId: string): boolean {
  const base = getBase(baseId);
  const body = base.parts.body;
  return (
    (base.parts.frontLimbs !== undefined || base.parts.backLimbs !== undefined) &&
    body.h < body.w * FLAT_BODY_RATIO
  );
}

/** Rows of a limb allowed inside the body above its underside (front legs may cover the shoulder). */
const LIMB_TUCK = 2;
const FRONT_LIMB_REACH = 4;

/**
 * Reshapes and places the recipe's parts (ADR-0039):
 * 1. Shape genes stretch or squash parts by whole rows/columns: body length
 *    and girth, leg length, neck (head raised with its throat extended), tail
 *    length and crest height. Sockets and anchors move with the pixels.
 * 2. Limbs hang straight down from their socket's column; every foot lands on
 *    one ground line, set by the shortest leg reaching from the body's
 *    underside, and longer legs are cropped from the top (never dangling).
 * 3. Head, wings and tail snap the shortest way onto the body if their anchor
 *    left them floating; the crest (and the eye) move with the head and snap
 *    onto it. A part that cannot attach is reported in `detached`.
 * 4. Nothing but feet goes below the ground line.
 */
export function layoutCreature(recipe: RenderRecipe, atlas: RgbaImage): CreatureLayout {
  const shape = effectiveShape(recipe.morph);
  const src = new Map(recipe.layers.map((l) => [l.slot, l] as const));
  const bodyLayer = src.get("body");
  // On an upright body the neck gene shapes the snout instead (ADR-0042).
  const upright = bodyLayer !== undefined && isUprightBody(bodyLayer.base);
  const snout = upright ? shape.neck : 0;
  if (bodyLayer && isUprightBody(bodyLayer.base)) {
    // A seahorse keeps its S: no raised head, shortened curl or mane, squashed or lengthened trunk.
    shape.neck = Math.min(0, shape.neck);
    shape.tail = Math.max(0, shape.tail);
    shape.girth = Math.max(0, shape.girth);
    shape.crest = Math.max(0, shape.crest);
    shape.length = 0;
    shape.curl = 0;
  }
  if (bodyLayer && isFlatBody(bodyLayer.base)) {
    // A slab-like body on legs never gets thinner, and a flat bug never gets
    // stilts: squashed flat on long straight legs it reads as a table (ADR-0042).
    shape.girth = Math.max(0, shape.girth);
    if (getBase(bodyLayer.base).type === "insectoid") shape.legs = Math.min(0, shape.legs);
  }
  // Squat, wide feet (perching talons, stubby paws) are cut tight: stretched,
  // their toe rows repeat into a box under the body. A long-legs gene makes
  // such a creature deeper-bodied instead, so the gene still shows (ADR-0042).
  const stubby = (["frontLimbs", "backLimbs"] as const).some((slot) => {
    const l = src.get(slot);
    const part = l ? getBase(l.base).parts[slot] : undefined;
    return part !== undefined && part.w >= part.h * STUBBY_LEG_RATIO;
  });
  if (stubby && shape.legs > 0) {
    shape.girth = Math.min(2, shape.girth + 1);
    shape.legs = 0;
  }
  const detached: PartSlot[] = [];
  if (!bodyLayer) {
    return { parts: [], ground: WORK - 1, legged: false, eye: recipe.eye, detached };
  }
  // Body: length and girth, with every child's socket point carried along.
  let bodyImg = extract(atlas, bodyLayer);
  const sockets = new Map<PartSlot, Pt>();
  for (const l of recipe.layers) {
    if (l.slot === "body" || l.slot === "crest") continue;
    // The socket is where the child's anchor sat: recover it from the nominal placement.
    const part = getBase(l.base).parts[l.slot];
    if (!part?.anchor) continue;
    sockets.set(l.slot, [
      l.dx + part.anchor[0] - bodyLayer.dx,
      l.dy + part.anchor[1] - bodyLayer.dy,
    ]);
  }
  const socketPts = [...sockets.values()];
  if (shape.length !== 0) {
    const prefer = Math.round(bodyImg.w * 0.45);
    if (morphLengthGene(recipe.morph) === 0) {
      // The long posture alone (before ADR-0048) keeps its old column.
      bodyImg = reshapeCols(bodyImg, prefer, shape.length, socketPts);
    } else {
      // ADR-0048: through the quietest column between the tail's and the
      // head's sockets (so the head and tail ride with their own end of the
      // trunk and no inner contour is repeated). No room: the gene is moot.
      const head = sockets.get("head");
      const tail = sockets.get("tail");
      const lo = Math.max(Math.round(bodyImg.w * 0.25), tail ? tail[0] + 2 : 0);
      const hi = Math.min(Math.round(bodyImg.w * 0.65), head ? head[0] - 4 : bodyImg.w - 1);
      // A body that is mostly its wings or its tail (a bat, a moth, a ray)
      // tears where the trunk under them is stretched: span and curl vary it.
      const carried = keepsOwnPart(bodyLayer.base, "wings") || keepsOwnPart(bodyLayer.base, "tail");
      if (hi >= lo && !carried) {
        const at = quietLine(bodyImg, "x", lo, hi, Math.max(lo, Math.min(hi, prefer)));
        bodyImg = reshapeCols(bodyImg, at, shape.length, socketPts);
      }
    }
  }
  if (shape.girth !== 0) {
    bodyImg = reshapeRows(bodyImg, Math.round(bodyImg.h * 0.45), shape.girth, socketPts);
  }
  const body: PlacedPart = {
    slot: "body",
    base: bodyLayer.base,
    img: bodyImg,
    dx: bodyLayer.dx,
    dy: bodyLayer.dy,
  };
  const parts = new Map<PartSlot, PlacedPart>([["body", body]]);
  const placeChild = (slot: PartSlot, img: PartImage, anchor: Pt) => {
    const socket = sockets.get(slot);
    if (!socket) return;
    const l = src.get(slot) as RenderLayer;
    parts.set(slot, {
      slot,
      base: l.base,
      img,
      dx: body.dx + socket[0] - anchor[0],
      dy: body.dy + socket[1] - anchor[1],
    });
  };
  let eye = recipe.eye ? { ...recipe.eye } : null;
  // Head: a longer neck raises the head and extends its throat rows downwards.
  let crestSocketHead: Pt | null = null;
  const headLayer = src.get("head");
  if (headLayer) {
    const part = getBase(headLayer.base).parts.head;
    const anchor: Pt = [...(part.anchor ?? [0, 0])] as Pt;
    const eyeLocal: Pt = eye ? [eye.x - headLayer.dx, eye.y - headLayer.dy] : [0, 0];
    const crestSocket: Pt = [...(part.sockets?.crest ?? [0, 0])] as Pt;
    let img = extract(atlas, headLayer);
    if (snout !== 0 && eye && headLayer.base === bodyLayer.base) {
      // A longer or shorter snout: columns in front of the eye are repeated or
      // dropped, so the eye, the crest and the neck stay where they were.
      img = reshapeCols(img, Math.min(img.w - 2, eyeLocal[0] + 3), snout * 2, [
        anchor,
        crestSocket,
      ]);
    }
    const neck = shape.neck * 2;
    if (neck > 0) {
      // The head (with its eye and crest) rises by `neck`; its throat rows are
      // repeated so the bottom still reaches the body.
      img = stretchNeck(img, neck);
      anchor[1] += neck;
    } else if (neck < 0) {
      anchor[1] += neck / 2; // a shorter neck: the head sits lower
    }
    if (SHELL_BODIES.has(body.base) && headLayer.base !== body.base) {
      // Front-low neck socket: the front edge of the dome at 62% of its height.
      const row = Math.round(body.img.h * 0.62);
      let front = -1;
      for (let x = 0; x < body.img.w; x++) {
        const i = row * body.img.w + x;
        if (body.img.codes[i] !== EMPTY && !body.img.overlap[i]) front = x;
      }
      if (front >= 0) sockets.set("head", [front - 1, row]);
    }
    placeChild("head", img, anchor);
    const head = parts.get("head");
    if (head && SHELL_BODIES.has(body.base) && head.base !== body.base) {
      // Head-fit: the nearest forward/downward offset where the head still
      // touches the dome but no longer rides on top of it.
      const mask = ownMask(body);
      const need = contactNeeded(ownCount(head.img));
      let best: [number, number] | null = null;
      for (let d = 0; d <= 16 && !best; d++) {
        for (let oy = 0; oy <= Math.min(d, 8) && !best; oy++) {
          const ox = d - oy;
          if (ox > 10) continue;
          if (
            headOnTop(head, body, ox, oy) <= SHELL_HEAD_MAX_ON_TOP &&
            contact(head, mask, ox, oy, WORK) >= need
          ) {
            best = [ox, oy];
          }
        }
      }
      if (best) {
        head.dx += best[0];
        head.dy += best[1];
      }
    }
    if (head) {
      crestSocketHead = crestSocket;
      if (eye) eye = { ...eye, x: head.dx + eyeLocal[0], y: head.dy + eyeLocal[1] };
    }
  }
  // Wings: as cut. Tail: longer or shorter by columns next to its root.
  const wingsLayer = src.get("wings");
  if (wingsLayer) {
    const part = getBase(wingsLayer.base).parts.wings;
    const anchor: Pt = [...(part?.anchor ?? [0, 0])] as Pt;
    let img = extract(atlas, wingsLayer);
    if (shape.span !== 0) img = spanWings(img, anchor, shape.span);
    placeChild("wings", img, anchor);
  }
  const tailLayer = src.get("tail");
  if (tailLayer) {
    const part = getBase(tailLayer.base).parts.tail;
    const anchor: Pt = [...(part?.anchor ?? [0, 0])] as Pt;
    let img = extract(atlas, tailLayer);
    const k = shape.tail * 2;
    if (k !== 0) {
      // Repeat (or drop) columns a little way out from the root, toward the tip.
      const col =
        anchor[0] > img.w / 2 ? Math.max(0, anchor[0] - 3) : Math.min(img.w - 1, anchor[0] + 3);
      const keep = Math.max(k, -Math.floor(img.w / 3));
      img = reshapeCols(img, col, keep, [anchor]);
    }
    // The lagoon ray's whip ends in a hook: lifted two steps, the hook tears
    // from the shaft at 48 px, so it curls up one step at most (ADR-0048).
    const curl = tailLayer.base === "lagoon-ray" ? Math.min(1, shape.curl) : shape.curl;
    if (curl !== 0) img = curlTail(img, anchor, curl);
    placeChild("tail", img, anchor);
  }
  // Limbs: longer or shorter by rows in the middle of the leg.
  for (const slot of ["backLimbs", "frontLimbs"] as const) {
    const l = src.get(slot);
    if (!l) continue;
    const part = getBase(l.base).parts[slot];
    const anchor: Pt = [...(part?.anchor ?? [0, 0])] as Pt;
    let img = extract(atlas, l);
    const k = shape.legs * 2;
    if (k !== 0) {
      const [top, bottom] = ownExtent(img, "y");
      const len = bottom - top + 1;
      const kk = Math.max(k, -(len - 4));
      img = reshapeRows(img, top + Math.floor(len / 2), kk, [anchor]);
    }
    placeChild(slot, img, anchor);
  }
  const bodyMask = ownMask(body);
  // Ground the limbs.
  const limbs = (["backLimbs", "frontLimbs"] as const)
    .map((slot) => parts.get(slot))
    .filter((p): p is PlacedPart => p !== undefined);
  let ground = -1;
  if (limbs.length > 0) {
    const info = limbs.map((p) => {
      const [top, bottom] = ownExtent(p.img, "y");
      let u = hipUnderside(p, top, bodyMask);
      if (u < 0) u = underside(bodyMask, p.dx, p.dx + p.img.w);
      return { p, top, bottom, u: u < 0 ? p.dy + top + LIMB_TUCK : u };
    });
    ground = Math.min(...info.map((i) => i.u - LIMB_TUCK + (i.bottom - i.top)));
    for (const { p, top, bottom, u } of info) {
      p.dy = ground - bottom;
      const reach = p.slot === "frontLimbs" ? FRONT_LIMB_REACH : LIMB_TUCK;
      const cut = u - reach - (p.dy + top);
      if (cut > 0) cropTop(p, top + cut);
    }
  }
  // Every leg must meet the body: slide the pair sideways if needed, then drop
  // any single leg that still hangs free.
  for (const p of limbs) {
    const need = contactNeeded(ownCount(p.img));
    if (contact(p, bodyMask, 0, 0, WORK) < need) {
      for (let d = 1; d <= 8; d++) {
        const dir = p.dx + p.img.w / 2 < body.dx + body.img.w / 2 ? 1 : -1;
        if (contact(p, bodyMask, d * dir, 0, WORK) >= need) {
          p.dx += d * dir;
          break;
        }
      }
    }
    if (pruneFloating(p, bodyMask) === 0) detached.push(p.slot);
  }
  const legged = limbs.length > 0;
  const floor = legged ? ground : WORK;
  // Head, crest, wings and tail snap onto their parents.
  const head = parts.get("head");
  if (head) {
    const moved = snapToParent(head, bodyMask, floor);
    if (!moved) detached.push("head");
    if (eye && moved) eye = { ...eye, x: eye.x + moved[0], y: eye.y + moved[1] };
  }
  const crestLayer = src.get("crest");
  if (crestLayer && head && crestSocketHead) {
    const part = getBase(crestLayer.base).parts.crest;
    const anchor: Pt = [...(part?.anchor ?? [0, 0])] as Pt;
    let img = extract(atlas, crestLayer);
    const k = shape.crest * 2;
    if (k !== 0) {
      const [top, bottom] = ownExtent(img, "y");
      const len = bottom - top + 1;
      const kk = Math.max(k, -(len - 3));
      img = reshapeRows(img, top + Math.floor(len / 2), kk, [anchor]);
    }
    // The crest socket is part-local to the head image before neck reshaping;
    // the head's top rows did not move, so it is still valid.
    const crest: PlacedPart = {
      slot: "crest",
      base: crestLayer.base,
      img,
      dx: head.dx + crestSocketHead[0] - anchor[0],
      dy: head.dy + crestSocketHead[1] - anchor[1],
    };
    parts.set("crest", crest);
    const headMask = ownMask(head);
    if (!snapToParent(crest, headMask, floor) || pruneFloating(crest, headMask, floor) === 0) {
      detached.push("crest");
    }
  }
  for (const slot of ["wings", "tail"] as const) {
    const p = parts.get(slot);
    if (p && (!snapToParent(p, bodyMask, floor) || pruneFloating(p, bodyMask, floor) === 0)) {
      detached.push(slot);
    }
  }
  if (!legged) {
    // A legless body rests on the lowest row of its body, tail or head.
    ground = Math.max(
      ...(["body", "tail", "head"] as const).map((slot) => {
        const p = parts.get(slot);
        return p ? underside(ownMask(p), 0, WORK) : -1;
      }),
    );
  }
  const ordered = PART_SLOTS.map((slot) => parts.get(slot)).filter(
    (p): p is PlacedPart => p !== undefined,
  );
  for (const p of ordered) {
    if (p.slot !== "frontLimbs" && p.slot !== "backLimbs") cropBelow(p, ground);
  }
  return { parts: ordered.filter((p) => p.img.h > 0), ground, legged, eye, detached };
}

// --- procedural appendages ---------------------------------------------------------------

type Grid = { codes: Int16Array; slots: Int8Array };

function setIfEmpty(g: Grid, x: number, y: number, c: number): void {
  if (!inWork(x, y) || g.codes[at(x, y)] !== EMPTY) return;
  g.codes[at(x, y)] = c;
  g.slots[at(x, y)] = EXTRA_SLOT_INDEX;
}

/** Topmost row of `slot` pixels in column x, or -1. */
function topOf(g: Grid, slot: number, x: number): number {
  for (let y = 0; y < WORK; y++) if (g.slots[at(x, y)] === slot) return y;
  return -1;
}

function slotBox(g: Grid, slot: number): Box | null {
  let b: Box | null = null;
  for (let i = 0; i < WORK * WORK; i++) {
    if (g.slots[i] !== slot) continue;
    const x = i % WORK;
    const y = Math.floor(i / WORK);
    if (!b) b = { x0: x, y0: y, x1: x, y1: y };
    else {
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
    }
  }
  return b;
}

/** A thick stroke (3 px, tapering to 1 only at the tip) from (x, y) along `path` offsets. */
function stroke(g: Grid, x: number, y: number, path: Pt[], light: number): void {
  path.forEach(([px, py], i) => {
    // Thick for most of its length (ADR-0042: thin tips read as noise at 48 px).
    const w = i < path.length * 0.85 ? 1 : 0;
    for (let dx = -w; dx <= w; dx++) {
      for (let dy = -w; dy <= w; dy++) setIfEmpty(g, x + px + dx, y + py + dy, code(3, light));
    }
  });
}

/** Leftmost column in row y held by one of `wanted` slots, or -1. */
function leftOf(g: Grid, wanted: ReadonlySet<number>, y: number): number {
  for (let x = 0; x < WORK; x++) if (wanted.has(g.slots[at(x, y)] as number)) return x;
  return -1;
}

/**
 * An upright body's back is its left edge (a seahorse faces right, standing
 * up): a dorsal fin or a row of spines grows out of the trunk there instead
 * of from the top, which is the head (ADR-0042). Like every appendage it
 * grows from the body's own edge, so it is always attached.
 */
function drawUprightBack(g: Grid, extra: "fin" | "spikes", size: number): void {
  const bodyIdx = SLOT_INDEX.body;
  const body = slotBox(g, bodyIdx);
  if (!body) return;
  // The trunk's back, above the tail curl: the upper part of the body slot,
  // whose left edge may be the mane running down the neck.
  const back = new Set([bodyIdx, SLOT_INDEX.crest, SLOT_INDEX.head]);
  const y0 = body.y0 - 2;
  const y1 = body.y0 + Math.round((body.y1 - body.y0) * 0.45);
  if (extra === "fin") {
    const depth = 7 + size * 2;
    const span = Math.max(1, y1 - y0);
    for (let y = y0; y <= y1; y++) {
      const lx = leftOf(g, back, y);
      if (lx < 0) continue;
      const t = (y - y0) / span;
      // A sail that rises quickly and trails off downwards, with ray lines.
      const reach = Math.round(depth * (t < 0.3 ? 0.4 + (0.6 * t) / 0.3 : (1 - t) / 0.7));
      for (let k = 1; k <= reach; k++) {
        const ray = (y - y0) % 3 === 0;
        setIfEmpty(g, lx - k, y + Math.round(k * 0.3), code(3, ray ? 3 : k >= reach ? 6 : 5));
      }
    }
    return;
  }
  const h = 3 + size;
  for (let y = y0; y <= y1 + 2; y += 4) {
    const lx = leftOf(g, back, y + 1);
    if (lx < 0) continue;
    for (let k = 0; k <= h; k++) {
      const half = Math.max(0, Math.round((h - k) / 2));
      for (let d = -half; d <= half; d++) setIfEmpty(g, lx - 1 - k, y + 1 + d, code(3, 5));
    }
  }
}

/**
 * Appendages drawn in code (ADR-0039): horns, antlers and frills on a bare
 * head, spikes or a fin along a bare back, a tuft on the tail tip or crown.
 * They grow out of the parent's own top edge, so they are always attached.
 */
function drawAppendage(g: Grid, extra: Morph["extra"], size: number, upright = false): void {
  if (!extra) return;
  if (upright && (extra === "fin" || extra === "spikes")) {
    drawUprightBack(g, extra, size);
    return;
  }
  const headIdx = SLOT_INDEX.head;
  const bodyIdx = SLOT_INDEX.body;
  const tailIdx = SLOT_INDEX.tail;
  const head = slotBox(g, headIdx);
  const body = slotBox(g, bodyIdx);
  switch (extra) {
    case "horns":
    case "antlers": {
      if (!head) return;
      const len = 4 + size * 2;
      const roots = [
        head.x0 + Math.round((head.x1 - head.x0) * 0.35),
        head.x0 + Math.round((head.x1 - head.x0) * 0.6),
      ];
      for (const [n, rx] of roots.entries()) {
        const ty = topOf(g, headIdx, rx);
        if (ty < 0) continue;
        const path: Pt[] = [];
        for (let t = 0; t <= len; t++) {
          path.push([-Math.round(t * 0.45 + (t * t) / 28) - n, -t]);
        }
        stroke(g, rx, ty, path, 6 - n);
        if (extra === "antlers") {
          for (const at2 of [Math.floor(len * 0.45), Math.floor(len * 0.8)]) {
            const [bx, by] = path[at2] as Pt;
            for (let t = 1; t <= 2 + size; t++) {
              setIfEmpty(g, rx + bx + t, ty + by - t, code(3, 6 - n));
              setIfEmpty(g, rx + bx + t, ty + by - t + 1, code(3, 5 - n));
            }
          }
        }
      }
      return;
    }
    case "frill": {
      if (!head) return;
      const cx = head.x0 + 1;
      const cy = Math.round((head.y0 + head.y1) / 2) - 1;
      const r = 4 + size;
      for (let y = -r; y <= r; y++) {
        for (let x = -r; x <= 1; x++) {
          const d = Math.hypot(x, y);
          const ridge = (Math.atan2(y, x) * 6) / Math.PI;
          const edge = r - (Math.abs(ridge - Math.round(ridge)) < 0.25 ? 0 : 1);
          if (d <= edge) setIfEmpty(g, cx + x, cy + y, code(3, d > edge - 1.5 ? 6 : 4));
        }
      }
      return;
    }
    case "spikes":
    case "fin": {
      if (!body) return;
      const x0 = body.x0 + Math.round((body.x1 - body.x0) * 0.2);
      const x1 = body.x0 + Math.round((body.x1 - body.x0) * 0.75);
      if (extra === "fin") {
        const h = 4 + size * 2;
        const w = x1 - x0;
        for (let x = x0; x <= x1; x++) {
          const ty = topOf(g, bodyIdx, x);
          if (ty < 0) continue;
          const t = (x - x0) / Math.max(1, w);
          const height = Math.round(h * (t < 0.7 ? t / 0.7 : (1 - t) / 0.3));
          for (let k = 1; k <= height; k++)
            setIfEmpty(g, x - Math.round(k * 0.4), ty - k, code(3, k > height - 1 ? 6 : 4));
        }
        return;
      }
      const h = 2 + size;
      for (let sx = x0; sx <= x1; sx += 4) {
        const ty = topOf(g, bodyIdx, sx + 1);
        if (ty < 0) continue;
        for (let k = 0; k <= h; k++) {
          const half = Math.max(0, Math.round((h - k) / 2));
          for (let d = -half; d <= half; d++) setIfEmpty(g, sx + 1 + d, ty - 1 - k, code(3, 5));
        }
      }
      return;
    }
    case "tuft": {
      const tail = slotBox(g, tailIdx);
      let tx: number;
      let ty: number;
      if (tail) {
        tx = tail.x0;
        ty = -1;
        for (let y = tail.y0; y <= tail.y1 && ty < 0; y++)
          if (g.slots[at(tx, y)] === tailIdx) ty = y;
      } else if (head) {
        tx = Math.round((head.x0 + head.x1) / 2);
        ty = topOf(g, headIdx, tx);
      } else return;
      if (ty < 0) return;
      const r = 2 + size;
      for (let y = -r; y <= r; y++) {
        for (let x = -r; x <= r; x++) {
          if (
            Math.hypot(x, y) > r + 0.3 ||
            (hash(x + 9, y + 9) % 4 === 0 && Math.hypot(x, y) > r - 1)
          )
            continue;
          setIfEmpty(g, tx + x, ty + y, code(2, 6 - Math.max(0, y)));
        }
      }
      return;
    }
  }
}

// --- variant overlays -----------------------------------------------------------------------

/** Overlays recolour pixels inside the silhouette only (never add pixels), so QA still holds. */
function drawOverlay(g: Grid, overlay: VariantOverlay, box: Box): void {
  const { codes, slots } = g;
  const interior = (i: number) => (codes[i] as number) > 0 && (codes[i] as number) < EYE_WHITE;
  const fx = (shade: number) => code(FX_CHANNEL, shade);
  const coat = (i: number) => {
    const s = slots[i] as number;
    return (
      s === SLOT_INDEX.body ||
      s === SLOT_INDEX.tail ||
      s === SLOT_INDEX.head ||
      s === SLOT_INDEX.wings
    );
  };
  switch (overlay) {
    case "snowcap":
    case "moss": {
      for (let x = box.x0; x <= box.x1; x++) {
        let depth = 0;
        for (let y = box.y0; y <= box.y1; y++) {
          const i = at(x, y);
          if (codes[i] === EMPTY) {
            depth = 0;
            continue;
          }
          if (!interior(i) || !coat(i)) continue;
          const limit = overlay === "snowcap" ? 2 : 1 + (hash(x, 3) % 3);
          if (depth < limit)
            codes[i] = fx(overlay === "snowcap" ? 7 - depth : 3 + (hash(x, y) % 3));
          depth++;
        }
      }
      return;
    }
    case "cracks":
      for (let i = 0; i < codes.length; i++) {
        if (!interior(i) || !coat(i)) continue;
        const x = i % WORK;
        const y = Math.floor(i / WORK);
        if ((x * 3 + y * 5 + (hash(x >> 2, y >> 2) % 6)) % 13 === 0) codes[i] = fx(6);
      }
      return;
    case "biolum":
      for (let i = 0; i < codes.length; i++) {
        if (!interior(i) || !coat(i)) continue;
        const x = i % WORK;
        const y = Math.floor(i / WORK);
        if (hash(x, y) % 19 === 0) codes[i] = fx(7);
      }
      return;
    case "facets":
      // Drawn on the 48 px sprite instead (gildedFacets, ADR-0062): a lattice
      // drawn here broke into noise when downscaled to a small creature.
      return;
    case "sparks":
    case "moonspots":
    case "ghost":
      // Drawn on the 48 px sprite instead (finishSprite), so they keep their weight.
      return;
    case "veins":
    case "runes":
      // Drawn on the 48 px sprite instead (creature-marks.ts, ADR-0045).
      return;
    case "tiger":
      // Bold near-black bands (3 of every 7 work pixels, about two output
      // pixels) slanting down the coat, so they read on any palette.
      for (let i = 0; i < codes.length; i++) {
        const ch = channelOf(codes[i] as number);
        const s = slots[i] as number;
        if (!interior(i) || ch < 1 || ch > 3) continue;
        if (s !== SLOT_INDEX.body && s !== SLOT_INDEX.tail) continue;
        const x = i % WORK;
        const y = Math.floor(i / WORK);
        if ((x + Math.floor(y / 3) + (hash(Math.floor(x / 7), 0) % 2)) % 7 < 3) codes[i] = OUTLINE;
      }
      return;
    case "rosettes":
      for (let i = 0; i < codes.length; i++) {
        if (!interior(i) || !coat(i)) continue;
        const x = i % WORK;
        const y = Math.floor(i / WORK);
        // Bold dark rings with a light centre, big enough to survive the downscale.
        const cx = Math.floor(x / 8);
        const cy = Math.floor(y / 8);
        if (hash(cx, cy + 5) % 4 === 0) continue;
        const d2 = (x - cx * 8 - 4) ** 2 + (y - cy * 8 - 4) ** 2;
        if (d2 >= 3 && d2 <= 8) codes[i] = OUTLINE;
        else if (d2 < 3) codes[i] = code(3, 6);
      }
      return;
    default:
      return;
  }
}

// --- finishing on the 48 px sprite (ADR-0042) -------------------------------------------------

const oi = (x: number, y: number) => y * OUT + x;
const inOut = (x: number, y: number) => x >= 0 && y >= 0 && x < OUT && y < OUT;
/** Highest column/row a finishing step may add a pixel in (the frame margin and the ground line). */
const OUT_MAX_X = OUT - 2; // OUT - 1 - FRAME_MARGIN

function outBox(slots: Int8Array, codes: Int16Array, wanted: ReadonlySet<number>): Box | null {
  let b: Box | null = null;
  for (let i = 0; i < OUT * OUT; i++) {
    if (codes[i] === EMPTY || !wanted.has(slots[i] as number)) continue;
    const x = i % OUT;
    const y = Math.floor(i / OUT);
    if (!b) b = { x0: x, y0: y, x1: x, y1: y };
    else {
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
    }
  }
  return b;
}

/** A coloured (not outline, not eye, not glow) pixel. */
const coatCode = (c: number) => c > 0 && c < EYE_WHITE && channelOf(c) >= 1 && channelOf(c) <= 3;

/**
 * Hair-thin stalks (antennae, crest posts, whip tails) are one pixel wide at
 * 48 px and read as noise. Every pixel of such a stalk (no neighbour on
 * either side across it, with a thin neighbour along it) gains a second
 * pixel beside it: outline on the new side and an accent highlight on the
 * old one, a 2 px stalk with a rounded read. Only adds pixels that touch
 * the stalk, inside the frame margin and above the ground line.
 */
export function thickenStalks(codes: Int16Array, slots: Int8Array, maxX = OUT_MAX_X): number {
  const stalky = new Set([
    SLOT_INDEX.crest,
    SLOT_INDEX.tail,
    EXTRA_SLOT_INDEX,
    ...[...FEATURE_INDICES].filter((i) => i !== FEATURE_SLOT_INDEX.face),
  ]);
  const filled = (x: number, y: number) => inOut(x, y) && codes[oi(x, y)] !== EMPTY;
  const isOutline = (x: number, y: number) => inOut(x, y) && codes[oi(x, y)] === OUTLINE;
  // 1: a one-pixel line running up/down; 2: running sideways; 3: a one-pixel
  // fill between two outline pixels running up/down; 4: the same sideways.
  // Only the silhouette and the outline decide (never colours), so variant
  // overlays cannot change which stalks widen.
  const thin = new Uint8Array(OUT * OUT);
  for (let i = 0; i < OUT * OUT; i++) {
    if (codes[i] === EMPTY || !stalky.has(slots[i] as number)) continue;
    const x = i % OUT;
    const y = Math.floor(i / OUT);
    if (!filled(x - 1, y) && !filled(x + 1, y)) thin[i] = 1;
    else if (!filled(x, y - 1) && !filled(x, y + 1)) thin[i] = 2;
    else if (isOutline(x - 1, y) && isOutline(x + 1, y) && !filled(x - 2, y) && !filled(x + 2, y)) {
      thin[i] = 3;
    } else if (
      isOutline(x, y - 1) &&
      isOutline(x, y + 1) &&
      !filled(x, y - 2) &&
      !filled(x, y + 2)
    ) {
      thin[i] = 4;
    }
  }
  const run = (x: number, y: number) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx || dy) && inOut(x + dx, y + dy) && thin[oi(x + dx, y + dy)]) return true;
      }
    }
    return false;
  };
  const free = (x: number, y: number) =>
    x <= Math.min(OUT_MAX_X, maxX) &&
    y <= GROUND_ROW &&
    y >= FRAME_MARGIN &&
    inOut(x, y) &&
    !filled(x, y);
  // Planned writes: [index, code, slot]; applied after the scan so nothing cascades.
  const writes: Array<[number, number, number]> = [];
  let widened = 0;
  for (let i = 0; i < OUT * OUT; i++) {
    const t = thin[i] as number;
    if (t === 0) continue;
    const x = i % OUT;
    const y = Math.floor(i / OUT);
    if (!run(x, y)) continue;
    const slot = slots[i] as number;
    // Vertical stalks widen towards the face side (right), horizontal ones downwards.
    const [dx, dy] = t === 1 || t === 3 ? [1, 0] : [0, 1];
    if (t <= 2) {
      if (!free(x + dx, y + dy)) continue;
      writes.push([oi(x + dx, y + dy), OUTLINE, slot], [i, code(3, 6), slot]);
    } else {
      // The outline beside the fill becomes fill, and a new outline closes it.
      if (!free(x + 2 * dx, y + 2 * dy)) continue;
      writes.push([oi(x + dx, y + dy), codes[i] as number, slot]);
      writes.push([oi(x + 2 * dx, y + 2 * dy), OUTLINE, slot]);
    }
    widened++;
  }
  for (const [j, c, slot] of writes) {
    // Never overwrite a pixel another write already filled with fill.
    if (codes[j] !== EMPTY && c === OUTLINE && codes[j] !== OUTLINE) continue;
    codes[j] = c;
    slots[j] = slot;
  }
  return widened;
}

/**
 * The Chimera (ADR-0042): two animals fused down the middle. The back half
 * of the coat (body, tail, back legs, wings behind the split; main and
 * marking colours, the accent stays) and every
 * foreign Chimera part wear the second coat, and a stitched seam of outline
 * dashes runs down the split.
 */
function chimeraSplit(
  codes: Int16Array,
  slots: Int8Array,
  chimeraSlots: readonly PartSlot[],
): void {
  const body = outBox(slots, codes, new Set([SLOT_INDEX.body]));
  if (!body) return;
  const split = Math.round((body.x0 + body.x1) / 2);
  const back = new Set([SLOT_INDEX.body, SLOT_INDEX.tail, SLOT_INDEX.backLimbs, SLOT_INDEX.wings]);
  const foreign = new Set(chimeraSlots.map((s) => SLOT_INDEX[s]));
  for (let i = 0; i < OUT * OUT; i++) {
    const c = codes[i] as number;
    if (!coatCode(c)) continue;
    const s = slots[i] as number;
    const x = i % OUT;
    const ch = channelOf(c);
    if (foreign.has(s) && ch !== 3) codes[i] = code(ALT_CHANNEL, shadeOf(c));
    else if (back.has(s) && x < split && ch !== 3) codes[i] = code(ALT_CHANNEL, shadeOf(c));
  }
  // The seam: outline stitches every other row down the split, body pixels only.
  for (let y = body.y0 + 1; y < body.y1; y++) {
    const i = oi(split, y);
    if (slots[i] === SLOT_INDEX.body && coatCode(codes[i] as number) && y % 2 === 0) {
      codes[i] = OUTLINE;
    }
  }
}

/** A lightning bolt glyph, 2 px thick: `#` bright core, drawn with a dark rim around it. */
const BOLT: readonly string[] = ["...##", "..##.", ".##..", "#####", "..##.", ".##..", "##..."];

/** Charged (ADR-0042): two thick bright lightning bolts on the flank, each with a dark rim. */
function chargedBolts(codes: Int16Array, slots: Int8Array): void {
  const coat = new Set([SLOT_INDEX.body, SLOT_INDEX.tail]);
  const body = outBox(slots, codes, new Set([SLOT_INDEX.body]));
  if (!body) return;
  const paintable = (x: number, y: number) =>
    inOut(x, y) && coat.has(slots[oi(x, y)] as number) && coatCode(codes[oi(x, y)] as number);
  const bh = BOLT.length;
  const bw = (BOLT[0] as string).length;
  const cy = Math.round((body.y0 + body.y1) / 2) - Math.floor(bh / 2);
  const w = body.x1 - body.x0;
  for (const frac of [0.3, 0.68]) {
    const ox = body.x0 + Math.round(w * frac) - Math.floor(bw / 2);
    const core = new Set<number>();
    BOLT.forEach((row, y) => {
      [...row].forEach((ch, x) => {
        if (ch === "#" && paintable(ox + x, cy + y)) core.add(oi(ox + x, cy + y));
      });
    });
    const rim = new Set<number>();
    for (const i of core) {
      const x = i % OUT;
      const y = Math.floor(i / OUT);
      for (const [nx, ny] of [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ] as const) {
        if (paintable(nx, ny) && !core.has(oi(nx, ny))) rim.add(oi(nx, ny));
      }
    }
    for (const i of rim) codes[i] = code(FX_CHANNEL, 0);
    for (const i of core) {
      const y = Math.floor(i / OUT);
      codes[i] = code(FX_CHANNEL, y - cy < 3 ? 7 : 6);
    }
  }
}

/** Nocturnal (ADR-0042): a row of glowing spots along the back and tail, like a night lantern fish. */
function moonspots(codes: Int16Array, slots: Int8Array): void {
  const coat = new Set([SLOT_INDEX.body, SLOT_INDEX.tail]);
  const box = outBox(slots, codes, coat);
  if (!box) return;
  let n = 0;
  for (let x = box.x0 + 1; x <= box.x1 - 1; x++) {
    let top = -1;
    for (let y = box.y0; y <= box.y1; y++) {
      const i = oi(x, y);
      if (coat.has(slots[i] as number) && coatCode(codes[i] as number)) {
        top = y;
        break;
      }
    }
    if (top < 0) continue;
    if (n++ % 4 !== 0) continue;
    // A 2x2 spot one pixel in from the top edge, bright core, softer bottom.
    for (const [dx, dy, shade] of [
      [0, 0, 7],
      [1, 0, 7],
      [0, 1, 5],
      [1, 1, 5],
    ] as const) {
      const i = oi(x + dx, top + dy);
      if (inOut(x + dx, top + dy) && coat.has(slots[i] as number) && coatCode(codes[i] as number)) {
        codes[i] = code(FX_CHANNEL, shade);
      }
    }
  }
}

/** Lattice pitch of Gilded facets on the 48 px sprite, in pixels (ADR-0062). */
export const GILDED_PITCH = 6;

/**
 * Gilded (ADR-0062): a diamond lattice of one-pixel gold lines at a fixed
 * pitch on the finished sprite, so it reads the same at every size. Lines
 * keep one pixel clear of the outline and skip the face, and their crossings
 * are brightest, so the coat reads as cut facets rather than a net.
 */
function gildedFacets(codes: Int16Array, slots: Int8Array): void {
  const coat = new Set([SLOT_INDEX.body, SLOT_INDEX.tail, SLOT_INDEX.wings]);
  const box = outBox(slots, codes, coat);
  if (!box) return;
  const inside = (x: number, y: number) => {
    if (!inOut(x, y)) return false;
    const i = oi(x, y);
    return coat.has(slots[i] as number) && coatCode(codes[i] as number);
  };
  const ox = box.x0 + 2;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (!inside(x, y)) continue;
      // One pixel clear of the edge: every 4-neighbour is coat too.
      if (!inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) {
        continue;
      }
      const a = (((x - ox + y) % GILDED_PITCH) + GILDED_PITCH) % GILDED_PITCH;
      const b = (((x - ox - y) % GILDED_PITCH) + GILDED_PITCH) % GILDED_PITCH;
      if (a === 0 && b === 0) codes[oi(x, y)] = code(FX_CHANNEL, 7);
      else if (a === 0 || b === 0) codes[oi(x, y)] = code(FX_CHANNEL, 6);
      // The facet below each crossing sits in shadow, so the cut reads.
      else if (a === 1 && b === GILDED_PITCH - 1) codes[oi(x, y)] = code(FX_CHANNEL, 2);
    }
  }
}

/** Spectral (ADR-0042): a glowing inner rim one pixel inside the (glowing) outline. */
function ghostRim(codes: Int16Array): void {
  const rim: number[] = [];
  for (let i = 0; i < OUT * OUT; i++) {
    if (!coatCode(codes[i] as number)) continue;
    const x = i % OUT;
    const y = Math.floor(i / OUT);
    const edge = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ].some(
      ([nx, ny]) =>
        !inOut(nx as number, ny as number) || codes[oi(nx as number, ny as number)] === OUTLINE,
    );
    if (edge) rim.push(i);
  }
  for (const i of rim) codes[i] = code(FX_CHANNEL, 4);
}

/** Head and tail slots drawn from a base other than the body's, or moved by a shape gene (ADR-0047). */
export function foreignSeamSlots(recipe: RenderRecipe): number[] {
  const body = recipe.layers.find((l) => l.slot === "body")?.base;
  const shape = effectiveShape(recipe.morph);
  return recipe.layers
    .filter(
      (l) =>
        (l.slot === "head" && (l.base !== body || shape.neck !== 0)) ||
        (l.slot === "tail" && (l.base !== body || shape.tail !== 0)),
    )
    .map((l) => SLOT_INDEX[l.slot]);
}

/**
 * A foreign head or tail whose own outline lies against the body's outline
 * shows a two-pixel dark bar down the joint (ADR-0047). Where a fill pixel of
 * the part, two outline pixels and a body fill pixel line up (across a row or
 * down a column), the outline pixel on the part's side takes the part's fill,
 * leaving one outline line as on a drawn creature. The silhouette is unchanged.
 */
export function mergeDoubleSeams(
  codes: Int16Array,
  slots: Int8Array,
  parts: readonly number[],
): void {
  if (parts.length === 0) return;
  const body = SLOT_INDEX.body;
  const fill = (i: number) => (codes[i] as number) > 0 && (codes[i] as number) < EYE_WHITE;
  const changes: Array<[number, number, number]> = [];
  for (const [step, inRange] of [
    [1, (i: number) => i % OUT <= OUT - 4],
    [OUT, (i: number) => i < OUT * (OUT - 3)],
  ] as const) {
    for (let i = 0; i < OUT * OUT; i++) {
      if (!inRange(i)) continue;
      const a = i;
      const b = i + 3 * step;
      if (!fill(a) || !fill(b)) continue;
      if (codes[i + step] !== OUTLINE || codes[i + 2 * step] !== OUTLINE) continue;
      const sa = slots[a] as number;
      const sb = slots[b] as number;
      if (parts.includes(sa) && sb === body) changes.push([i + step, codes[a] as number, sa]);
      else if (parts.includes(sb) && sa === body)
        changes.push([i + 2 * step, codes[b] as number, sb]);
    }
  }
  // Never open the silhouette: a pixel next to empty space stays outline.
  const enclosed = (i: number) =>
    [i - 1, i + 1, i - OUT, i + OUT].every(
      (j) => j >= 0 && j < OUT * OUT && Math.abs((j % OUT) - (i % OUT)) <= 1 && codes[j] !== EMPTY,
    );
  for (const [i, c, s] of changes.filter(([i]) => enclosed(i))) {
    codes[i] = c;
    slots[i] = s;
  }
}

/** The colour a coat, horn or fx code is drawn in (outline and eyes are not coat). */
function paletteRgb(palette: CreaturePalette, c: number): Rgb {
  const ch = channelOf(c);
  const s = shadeOf(c);
  if (ch === FX_CHANNEL) return palette.fx[s] as Rgb;
  if (ch === ALT_CHANNEL) return (palette.alt ?? palette.ramps[0])[s] as Rgb;
  if (ch === HORN_CHANNEL) return (palette.horn ?? hornRamp(palette.ramps[0]))[s] as Rgb;
  return ((palette.ramps[ch - 1] ?? palette.ramps[0]) as Ramp)[s] as Rgb;
}

/**
 * Finishing on the 48 px sprite, after scaling (ADR-0042): stalks are
 * thickened, then variant marks that must keep a fixed pixel weight are
 * drawn (Chimera split, Charged bolts, Nocturnal spots, Spectral rim). Only
 * stalk thickening adds pixels; the variant marks recolour the silhouette.
 */
export function finishSprite(codes: Int16Array, slots: Int8Array, recipe: RenderRecipe): void {
  // Nothing drawn here may widen the creature past its fit box (ADR-0045).
  let minX = OUT;
  for (let i = 0; i < OUT * OUT; i++) if (codes[i] !== EMPTY) minX = Math.min(minX, i % OUT);
  const fitW = Math.min(OUT - 2 * FRAME_MARGIN, recipe.fit?.[0] ?? OUT);
  const maxX = minX + fitW - 1;
  mergeDoubleSeams(codes, slots, foreignSeamSlots(recipe));
  thickenStalks(codes, slots, maxX);
  if (recipe.chimeraSlots && recipe.chimeraSlots.length > 0) {
    chimeraSplit(codes, slots, recipe.chimeraSlots);
  }
  const marks: MarkCanvas = {
    codes,
    slots,
    size: OUT,
    empty: EMPTY,
    outline: OUTLINE,
    fx: (shade) => code(FX_CHANNEL, shade),
    isCoat: (c) => coatCode(c) || (c > 0 && c < EYE_WHITE && channelOf(c) === ALT_CHANNEL),
    shade: shadeOf,
    lightness: (c) => rgbToOklch(paletteRgb(recipe.palette, c)).l,
    body: SLOT_INDEX.body,
    tail: SLOT_INDEX.tail,
    head: SLOT_INDEX.head,
    crest: SLOT_INDEX.crest,
    wings: SLOT_INDEX.wings,
    tops: new Set([FEATURE_SLOT_INDEX.top]),
    markIndex: MARK_SLOT_INDEX,
    ground: GROUND_ROW,
    margin: FRAME_MARGIN,
    maxX,
  };
  if (recipe.palette.dark) {
    rimLight(marks, (c) => code(channelOf(c), Math.min(7, shadeOf(c) + 2)));
  }
  for (const look of recipe.looks) {
    if (look.overlay === "sparks") chargedBolts(codes, slots);
    if (look.overlay === "moonspots") moonspots(codes, slots);
    if (look.overlay === "facets") gildedFacets(codes, slots);
    if (look.overlay === "ghost") ghostRim(codes);
    if (look.overlay === "runes") runeGlyphs(marks);
    if (look.overlay === "veins") blightVeins(marks);
    if (look.overlay === "aura") titanPlating(marks);
    if (look.overlay === "snowcap") frostCrystals(marks);
    if (look.overlay === "cracks") emberMarks(marks);
    if (look.overlay === "biolum") abyssalLights(marks);
    if (look.overlay === "moss") verdantSprouts(marks);
  }
  const face = recipe.features?.face;
  if (face?.kind.startsWith("whiskers")) {
    drawWhiskers(
      {
        codes,
        slots,
        size: OUT,
        empty: EMPTY,
        outline: OUTLINE,
        shades: SHADES,
        head: SLOT_INDEX.head,
        index: FEATURE_SLOT_INDEX.face,
        ground: GROUND_ROW,
        maxX,
      },
      face.kind,
    );
  }
}

// --- raster ---------------------------------------------------------------------------

/** Labels 8-connected islands of non-empty pixels; returns labels and sizes. */
export function islands(
  codes: ArrayLike<number>,
  width: number,
  height: number,
): { label: Int32Array; sizes: number[] } {
  const label = new Int32Array(width * height).fill(-1);
  const sizes: number[] = [];
  for (let start = 0; start < width * height; start++) {
    if (codes[start] === EMPTY || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [start];
    label[start] = id;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      size++;
      const x = i % width;
      const y = Math.floor(i / width);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (codes[j] !== EMPTY && label[j] === -1) {
            label[j] = id;
            stack.push(j);
          }
        }
      }
    }
    sizes.push(size);
  }
  return { label, sizes };
}

/** Islands up to this size, cut off from the main silhouette, are removed as specks. */
export const MAX_SPECK = 5;

type SpeckReport = { removed: number[]; kept: number[]; keptSlots: number[] };

/** Keeps the largest island and removes the other islands up to MAX_SPECK pixels. */
function dropSpecks(
  codes: Int16Array,
  slots: Int8Array,
  width: number,
  height: number,
): SpeckReport {
  const { label, sizes } = islands(codes, width, height);
  const report: SpeckReport = { removed: [], kept: [], keptSlots: [] };
  if (sizes.length <= 1) return report;
  let main = 0;
  sizes.forEach((s, i) => {
    if (s > (sizes[main] as number)) main = i;
  });
  const votes = new Map<number, Map<number, number>>();
  for (let i = 0; i < width * height; i++) {
    const id = label[i] as number;
    if (id < 0 || id === main) continue;
    if ((sizes[id] as number) <= MAX_SPECK) {
      codes[i] = EMPTY;
      slots[i] = -1;
    } else {
      const v = votes.get(id) ?? new Map<number, number>();
      v.set(slots[i] as number, (v.get(slots[i] as number) ?? 0) + 1);
      votes.set(id, v);
    }
  }
  sizes.forEach((s, i) => {
    if (i === main) return;
    if (s <= MAX_SPECK) report.removed.push(s);
    else {
      report.kept.push(s);
      const v = [...(votes.get(i) ?? new Map()).entries()].sort((a, b) => b[1] - a[1])[0];
      report.keptSlots.push(v ? v[0] : -1);
    }
  });
  return report;
}

/** Turns every non-outline pixel on the silhouette's edge into outline. */
function seal(codes: Int16Array, width: number, height: number): Int16Array {
  const sealed = Int16Array.from(codes);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = codes[y * width + x] as number;
      if (c <= 0 || c === EYE_WHITE || c === EYE_SHINE) continue;
      const open =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        codes[y * width + x - 1] === EMPTY ||
        codes[y * width + x + 1] === EMPTY ||
        codes[(y - 1) * width + x] === EMPTY ||
        codes[(y + 1) * width + x] === EMPTY;
      if (open) sealed[y * width + x] = OUTLINE;
    }
  }
  return sealed;
}

/** Everything the composer knows about a finished sprite (used by QA, scoring and debug sheets). */
export type CreatureRender = {
  /** Water pixels drawn under an aquatic creature (ADR-0045), outside the silhouette. */
  puddle?: number;
  /** 48x48 RGBA, row-major. */
  pixels: Uint8ClampedArray;
  /** 48x48 palette codes (-1 empty, 0 outline, channel*8+shade, eye codes). */
  codes: Int16Array;
  /** 48x48 slot index per pixel (PART_SLOTS order, EXTRA_SLOT_INDEX for appendages), -1 empty. */
  slots: Int8Array;
  /** Output row the creature stands on. */
  ground: number;
  legged: boolean;
  /** Bounding box of the creature in the output: [x0, y0, x1, y1] inclusive. */
  bounds: [number, number, number, number];
  layout: CreatureLayout;
  /** Islands removed as specks, and islands too big to remove (a broken creature), before and after scaling. */
  specks: SpeckReport;
  /** Pixels of the sparkle frame (not part of the creature). */
  frame: number;
  /** Work-canvas own-pixel overlap between parts that are not parent and child, as a fraction of the smaller. */
  overlap: number;
  /** The smaller part of that most-overlapping pair. */
  overlapSlot: PartSlot | null;
};

/** Free pixels kept around the creature on every side of the 48 px frame. */
export const FRAME_MARGIN = 1;
const FIT = OUT - 2 * FRAME_MARGIN;

const PARENT_OF: Readonly<Partial<Record<PartSlot, PartSlot>>> = {
  head: "body",
  crest: "head",
  wings: "body",
  tail: "body",
  frontLimbs: "body",
  backLimbs: "body",
};

/** Pairs that legitimately layer in the three-quarter view. */
const LAYERED_PAIRS: ReadonlySet<string> = new Set([
  "frontLimbs+backLimbs",
  "wings+tail",
  "crest+body",
  "crest+wings",
]);

/**
 * Largest own-pixel overlap between two parts that should not stack (as a
 * fraction of the smaller), and the smaller part of that pair.
 */
function partOverlap(layout: CreatureLayout): { value: number; slot: PartSlot | null } {
  const masks = layout.parts.map((p) => ({ slot: p.slot, m: ownMask(p), n: ownCount(p.img) }));
  let worst = { value: 0, slot: null as PartSlot | null };
  for (let i = 0; i < masks.length; i++) {
    for (let j = i + 1; j < masks.length; j++) {
      const a = masks[i] as (typeof masks)[number];
      const b = masks[j] as (typeof masks)[number];
      if (PARENT_OF[a.slot] === b.slot || PARENT_OF[b.slot] === a.slot) continue;
      if (LAYERED_PAIRS.has(`${a.slot}+${b.slot}`) || LAYERED_PAIRS.has(`${b.slot}+${a.slot}`)) {
        continue;
      }
      let shared = 0;
      for (let k = 0; k < a.m.length; k++) if (a.m[k] && b.m[k]) shared++;
      const value = shared / Math.max(1, Math.min(a.n, b.n));
      if (value > worst.value) worst = { value, slot: a.n <= b.n ? a.slot : b.slot };
    }
  }
  return worst;
}

/** Composes a recipe into a 48x48 sprite and everything known about it. */
export function renderCreature(recipe: RenderRecipe, atlas: RgbaImage): CreatureRender {
  const layout = layoutCreature(recipe, atlas);
  const codes = new Int16Array(WORK * WORK).fill(EMPTY);
  const slots = new Int8Array(WORK * WORK).fill(-1);
  const masks = new Map<PartSlot, Mask>();
  for (const p of layout.parts) masks.set(p.slot, ownMask(p));
  let body: Box = { x0: 0, y0: 0, x1: WORK, y1: WORK };
  for (const p of layout.parts) {
    if (p.slot === "body") {
      body = { x0: p.dx, y0: p.dy, x1: p.dx + p.img.w, y1: p.dy + p.img.h };
    }
    const parent = masks.get(p.slot === "crest" ? "head" : "body");
    for (let y = 0; y < p.img.h; y++) {
      const ty = p.dy + y;
      for (let x = 0; x < p.img.w; x++) {
        const tx = p.dx + x;
        if (!inWork(tx, ty)) continue;
        const i = y * p.img.w + x;
        const c = p.img.codes[i] as number;
        if (c === EMPTY) continue;
        // Overlap pixels only fill in inside the new parent's silhouette.
        if (p.img.overlap[i] && !parent?.[at(tx, ty)]) continue;
        codes[at(tx, ty)] = c;
        slots[at(tx, ty)] = SLOT_INDEX[p.slot];
      }
    }
  }
  const grid: Grid = { codes, slots };
  const bodyBase = layout.parts.find((p) => p.slot === "body")?.base;
  drawAppendage(
    grid,
    recipe.morph.extra,
    recipe.morph.extraSize,
    bodyBase !== undefined && isUprightBody(bodyBase),
  );
  if (recipe.features) {
    drawFeatures(
      {
        width: WORK,
        codes,
        slots,
        empty: EMPTY,
        outline: OUTLINE,
        shades: SHADES,
        ground: layout.ground,
        head: SLOT_INDEX.head,
        body: SLOT_INDEX.body,
        tail: SLOT_INDEX.tail,
        crest: SLOT_INDEX.crest,
        wings: SLOT_INDEX.wings,
        frontLimbs: SLOT_INDEX.frontLimbs,
        backLimbs: SLOT_INDEX.backLimbs,
        featureIndex: (slot) => FEATURE_SLOT_INDEX[slot],
        eye: layout.eye,
      },
      recipe.features,
    );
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
  const box = { ...body, x1: body.x1 - 1, y1: body.y1 - 1 };
  for (const look of recipe.looks) {
    if (look.overlay && look.overlay !== "sparkle-frame" && look.overlay !== "aura") {
      drawOverlay(grid, look.overlay, {
        x0: Math.max(0, box.x0 - 16),
        y0: Math.max(0, box.y0 - 16),
        x1: Math.min(WORK - 1, box.x1 + 16),
        y1: Math.min(layout.ground, WORK - 1),
      });
    }
  }
  // Seal the silhouette: an edge pixel that is not outline becomes outline, so
  // joints between parts from different bases never show an open edge.
  const sealed = seal(codes, WORK, WORK);
  if (layout.eye) {
    const glow = recipe.looks.some((l) => l.eyes === "glow");
    const stamp = EYE_STAMPS[glow ? "glow" : layout.eye.style];
    const h = stamp.length;
    const w = (stamp[0] as string).length;
    const ox = layout.eye.x - Math.floor((w - 1) / 2);
    const oy = layout.eye.y - Math.floor((h - 1) / 2);
    stamp.forEach((row, sy) => {
      [...row].forEach((ch, sx) => {
        const value = stampCode(ch, glow);
        const tx = ox + sx;
        const ty = oy + sy;
        if (value === null || !inWork(tx, ty)) return;
        if (sealed[at(tx, ty)] === EMPTY) return;
        // Never punch through the outline: eyes stay inside the head.
        if (sealed[at(tx, ty)] === OUTLINE && value !== OUTLINE) return;
        sealed[at(tx, ty)] = value;
      });
    });
  }
  const before = dropSpecks(sealed, slots, WORK, WORK);
  // Fit: scale (nearest) and centre in the frame by the real bounds.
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
  const outCodes = new Int16Array(OUT * OUT).fill(EMPTY);
  const outSlots = new Int8Array(OUT * OUT).fill(-1);
  const { value: overlap, slot: overlapSlot } = partOverlap(layout);
  if (x1 < 0) {
    return {
      pixels: new Uint8ClampedArray(OUT * OUT * 4),
      codes: outCodes,
      slots: outSlots,
      ground: GROUND_ROW,
      legged: layout.legged,
      bounds: [0, 0, -1, -1],
      layout,
      specks: before,
      frame: 0,
      overlap,
      overlapSlot,
    };
  }
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const fitW = Math.min(FIT, recipe.fit?.[0] ?? FIT);
  const fitH = Math.min(GROUND_ROW - FRAME_MARGIN + 1, recipe.fit?.[1] ?? FIT);
  const scale = Math.min(recipe.scale, fitW / bw, fitH / bh);
  const ow = Math.max(1, Math.min(fitW, Math.round(bw * scale)));
  const oh = Math.max(1, Math.min(fitH, Math.round(bh * scale)));
  const left = Math.floor((OUT - ow) / 2);
  // Every creature stands on the same ground line, whatever its size.
  const top = GROUND_ROW - oh + 1;
  const scaled = new Int16Array(OUT * OUT).fill(EMPTY);
  for (let y = 0; y < oh; y++) {
    // Rows are sampled from the bottom up so the feet always land on the ground line.
    const sy = y1 - Math.min(bh - 1, Math.floor((oh - 1 - y + 0.5) / scale));
    for (let x = 0; x < ow; x++) {
      const sx = x0 + Math.min(bw - 1, Math.floor((x + 0.5) / scale));
      const c = sealed[at(sx, sy)] as number;
      if (c === EMPTY) continue;
      const o = (top + y) * OUT + left + x;
      scaled[o] = c;
      outSlots[o] = slots[at(sx, sy)] as number;
    }
  }
  // Scaling can break thin lines; drop the crumbs and close the outline again.
  const after = dropSpecks(scaled, outSlots, OUT, OUT);
  // A toe crumb dropped above may lift the lowest row: settle the creature
  // back onto the ground line.
  let lowest = -1;
  for (let i = 0; i < OUT * OUT; i++) if (scaled[i] !== EMPTY) lowest = Math.floor(i / OUT);
  const drop = lowest >= 0 ? GROUND_ROW - lowest : 0;
  if (drop > 0) {
    scaled.copyWithin(drop * OUT, 0, (OUT - drop) * OUT);
    scaled.fill(EMPTY, 0, drop * OUT);
    outSlots.copyWithin(drop * OUT, 0, (OUT - drop) * OUT);
    outSlots.fill(-1, 0, drop * OUT);
  }
  outCodes.set(scale < 1 ? seal(scaled, OUT, OUT) : scaled);
  finishSprite(outCodes, outSlots, recipe);
  const pixels = new Uint8ClampedArray(OUT * OUT * 4);
  const { outline, ramps, fx } = recipe.palette;
  const alt = recipe.palette.alt ?? ramps[0];
  const horn = recipe.palette.horn ?? hornRamp(ramps[0]);
  const white: Rgb = [244, 240, 230];
  const shine: Rgb = [255, 255, 255];
  const alpha = recipe.looks.find((l) => l.alpha !== undefined)?.alpha ?? 255;
  const ghost = recipe.looks.some((l) => l.overlay === "ghost");
  // Translucent variants fade towards the ground (a ghost's trailing hem);
  // outline and glow stay brighter than the fill (ADR-0042).
  let gy0 = OUT;
  for (let i = 0; i < OUT * OUT; i++) {
    if (outCodes[i] !== EMPTY) {
      gy0 = Math.floor(i / OUT);
      break;
    }
  }
  const fade = (y: number) =>
    ghost ? 1 - 0.55 * Math.max(0, Math.min(1, (y - gy0) / Math.max(1, GROUND_ROW - gy0))) : 1;
  const alphaAt = (c: number, y: number): number => {
    if (c === EYE_WHITE || c === EYE_SHINE) return 255;
    const glow = c === OUTLINE || channelOf(c) === FX_CHANNEL;
    if (!ghost) return glow ? 255 : alpha;
    return Math.round((glow ? 255 : alpha) * (glow ? 0.35 + 0.65 * fade(y) : fade(y)));
  };
  let bx0 = OUT;
  let by0 = OUT;
  let bx1 = -1;
  let by1 = -1;
  for (let i = 0; i < OUT * OUT; i++) {
    const c = outCodes[i] as number;
    if (c === EMPTY) continue;
    const x = i % OUT;
    const y = Math.floor(i / OUT);
    bx0 = Math.min(bx0, x);
    by0 = Math.min(by0, y);
    bx1 = Math.max(bx1, x);
    by1 = Math.max(by1, y);
    const ch = channelOf(c);
    const rgb =
      c === OUTLINE
        ? outline
        : c === EYE_WHITE
          ? white
          : c === EYE_SHINE
            ? shine
            : ch === FX_CHANNEL
              ? (fx[shadeOf(c)] as Rgb)
              : ch === ALT_CHANNEL
                ? (alt[shadeOf(c)] as Rgb)
                : ch === HORN_CHANNEL
                  ? (horn[shadeOf(c)] as Rgb)
                  : ((ramps[ch - 1] as Ramp)[shadeOf(c)] as Rgb);
    pixels[i * 4] = rgb[0];
    pixels[i * 4 + 1] = rgb[1];
    pixels[i * 4 + 2] = rgb[2];
    pixels[i * 4 + 3] = alphaAt(c, y);
  }
  const shiny = recipe.looks.some((l) => l.overlay === "sparkle-frame");
  if (shiny) drawShinyHalo(pixels, outCodes);
  const frame = shiny ? drawSparkleFrame(pixels, outCodes) : 0;
  const puddle =
    bodyBase !== undefined && getBase(bodyBase).type === "aquatic"
      ? drawPuddle(pixels, outCodes, ghost ? 0.6 : 1)
      : 0;
  return {
    puddle,
    pixels,
    codes: outCodes,
    slots: outSlots,
    ground: GROUND_ROW,
    legged: layout.legged,
    bounds: [bx0, by0, bx1, by1],
    layout,
    specks: {
      removed: [...before.removed, ...after.removed],
      kept: [...before.kept, ...after.kept],
      keptSlots: [...before.keptSlots, ...after.keptSlots],
    },
    frame,
    overlap,
    overlapSlot,
  };
}

/** Water under an aquatic creature (ADR-0045): pixels only, never part of the silhouette. */
const WATER_DEEP: Rgb = [38, 104, 168];
const WATER_MID: Rgb = [58, 150, 214];
const WATER_FOAM: Rgb = [170, 232, 255];

/**
 * An aquatic creature (a fish, a ray, a seal) rests in a small pool of water
 * instead of lying stranded on the ground line (ADR-0045): a shallow oval of
 * water on the ground row and the row below it, wider than the creature,
 * with a foam rim and two ripple arcs beside it. It is drawn into the pixels
 * only, behind the creature (empty pixels), so the silhouette, its bounds and
 * the ground line are unchanged. Returns the pixels drawn.
 */
function drawPuddle(pixels: Uint8ClampedArray, codes: Int16Array, alphaK: number): number {
  let x0 = OUT;
  let x1 = -1;
  for (let y = GROUND_ROW - 2; y <= GROUND_ROW; y++) {
    for (let x = 0; x < OUT; x++) {
      if (codes[oi(x, y)] === EMPTY) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
    }
  }
  if (x1 < 0) return 0;
  let n = 0;
  const put = (x: number, y: number, rgb: Rgb, a: number) => {
    if (x < 1 || x > OUT - 2 || y < 1 || y > OUT - 1) return;
    if (codes[oi(x, y)] !== EMPTY) return;
    const i = oi(x, y) * 4;
    pixels[i] = rgb[0];
    pixels[i + 1] = rgb[1];
    pixels[i + 2] = rgb[2];
    pixels[i + 3] = Math.round(a * alphaK);
    n++;
  };
  const a = x0 - 4;
  const b = x1 + 4;
  for (let x = a; x <= b; x++) {
    const edge = x <= a + 1 || x >= b - 1;
    // Ground row: water around the body, foam at the rim.
    put(x, GROUND_ROW, edge ? WATER_FOAM : WATER_MID, edge ? 210 : 170);
    // The row below: a narrower, deeper band.
    if (x > a + 1 && x < b - 1) put(x, GROUND_ROW + 1, WATER_DEEP, 190);
  }
  // Ripple arcs beside the creature, one row above the water.
  for (const x of [a - 1, a, b, b + 1]) put(x, GROUND_ROW - 1, WATER_FOAM, 150);
  return n;
}

/**
 * Shiny glints (ADR-0050): up to three small sparkles set into the coat just
 * under the upper contour, at about a quarter, half and three quarters of the
 * creature's width. Every glint pixel sits on a coat pixel of the creature,
 * so none is ever detached from it (the old corner frame floated in empty
 * space). Drawn into the pixels only; codes and the silhouette are unchanged.
 */
/** Warm pale glow of a Shiny's halo, and its opacity (ADR-0060). */
export const SHINY_HALO: readonly [number, number, number, number] = [255, 250, 228, 96];

/**
 * A Shiny's halo (ADR-0060): a soft one-pixel glow on the empty pixels that
 * touch the creature's outline, above the ground row, so a Shiny stands out at
 * a glance even in a grid and never sinks into a dark panel. Pixels only;
 * codes and the silhouette are unchanged.
 */
function drawShinyHalo(pixels: Uint8ClampedArray, codes: Int16Array): void {
  const [r, g, b, a] = SHINY_HALO;
  const solid = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < OUT && y < OUT && codes[y * OUT + x] !== EMPTY;
  const halo: number[] = [];
  for (let y = 0; y < GROUND_ROW; y++) {
    for (let x = 0; x < OUT; x++) {
      if (solid(x, y)) continue;
      if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) {
        halo.push(y * OUT + x);
      }
    }
  }
  for (const i of halo) {
    if ((pixels[i * 4 + 3] as number) !== 0) continue;
    pixels.set([r, g, b, a], i * 4);
  }
  // A fainter second ring softens the edge into a glow.
  const ring = new Set(halo);
  for (const i of halo) {
    const x = i % OUT;
    const y = Math.floor(i / OUT);
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ] as const) {
      if (nx < 0 || ny < 0 || nx >= OUT || ny >= GROUND_ROW) continue;
      const j = ny * OUT + nx;
      if (ring.has(j) || solid(nx, ny) || (pixels[j * 4 + 3] as number) !== 0) continue;
      pixels.set([r, g, b, Math.round(a * 0.3)], j * 4);
    }
  }
}

function drawSparkleFrame(pixels: Uint8ClampedArray, codes: Int16Array): number {
  let x0 = OUT;
  let x1 = -1;
  for (let i = 0; i < OUT * OUT; i++) {
    if (codes[i] === EMPTY) continue;
    x0 = Math.min(x0, i % OUT);
    x1 = Math.max(x1, i % OUT);
  }
  if (x1 < 0) return 0;
  const coatAt = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < OUT && y < OUT && coatCode(codes[y * OUT + x] as number);
  /** The first coat row under the column's top outline, or -1. */
  const spot = (x: number): number => {
    for (let y = 0; y < OUT - 1; y++) {
      if (codes[y * OUT + x] === EMPTY) continue;
      return coatAt(x, y + 1) && coatAt(x, y + 2) ? y + 1 : -1;
    }
    return -1;
  };
  const put = (x: number, y: number, rgb: Rgb, a: number) => {
    const i = (y * OUT + x) * 4;
    pixels[i] = rgb[0];
    pixels[i + 1] = rgb[1];
    pixels[i + 2] = rgb[2];
    pixels[i + 3] = Math.max(pixels[i + 3] as number, a);
  };
  let n = 0;
  const used: number[] = [];
  for (const f of [0.3, 0.55, 0.8]) {
    const want = Math.round(x0 + (x1 - x0) * f);
    let best = -1;
    for (let d = 0; d <= 4 && best < 0; d++) {
      for (const x of [want - d, want + d]) {
        if (best < 0 && x > x0 && x < x1 && spot(x) >= 0 && used.every((u) => Math.abs(u - x) > 3))
          best = x;
      }
    }
    if (best < 0) continue;
    used.push(best);
    const y = spot(best);
    put(best, y, [255, 255, 255], 255);
    n++;
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, 1],
    ] as const) {
      if (!coatAt(best + dx, y + dy)) continue;
      put(best + dx, y + dy, [255, 236, 160], 255);
      n++;
    }
  }
  return n;
}

/** Composes a recipe into a 48x48 RGBA sprite (row-major, 4 bytes per pixel). */
export function rasterizeCreature(recipe: RenderRecipe, atlas: RgbaImage): Uint8ClampedArray {
  return renderCreature(recipe, atlas).pixels;
}
