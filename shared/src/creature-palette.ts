import type { BiomeId } from "./types";

// Palettes for procedural creatures (ADR-0033). Every part is stored as
// (channel, shade) pairs rather than colours, so a creature built from five
// different bases is painted from one palette and reads as one animal.
//
// A palette is three 8-shade ramps (primary, secondary, accent) plus an outline
// colour derived from the primary hue. Ramps are hue-shifted the way pixel
// artists shade by hand: shadows lean toward blue-violet, highlights toward
// warm yellow. All maths is OKLab, pure and deterministic.

export const SHADES = 8;
export type Rgb = readonly [number, number, number];
/** Eight colours from darkest to lightest. */
export type Ramp = readonly Rgb[];

export type PaletteChannel = "outline" | "primary" | "secondary" | "accent";
/** Index of each channel in the parts atlas encoding. */
export const CHANNEL_INDEX: Readonly<Record<PaletteChannel, number>> = {
  outline: 0,
  primary: 1,
  secondary: 2,
  accent: 3,
};

// --- colour maths ---------------------------------------------------------

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(v: number): number {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
}

export type Oklch = { l: number; c: number; h: number };

export function rgbToOklab([r, g, b]: Rgb): [number, number, number] {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function rgbToOklch(rgb: Rgb): Oklch {
  const [l, a, b] = rgbToOklab(rgb);
  const h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return { l, c: Math.hypot(a, b), h };
}

/** OKLCh to sRGB, reducing chroma until the colour is inside the gamut. */
export function oklchToRgb({ l, c, h }: Oklch): Rgb {
  const rad = (h * Math.PI) / 180;
  let chroma = c;
  for (let i = 0; i < 24; i++) {
    const lin = oklabToLinear(l, chroma * Math.cos(rad), chroma * Math.sin(rad));
    if (lin.every((v) => v >= -0.0005 && v <= 1.0005) || chroma < 0.002) {
      return [linearToSrgb(lin[0]), linearToSrgb(lin[1]), linearToSrgb(lin[2])];
    }
    chroma *= 0.85;
  }
  const lin = oklabToLinear(l, 0, 0);
  return [linearToSrgb(lin[0]), linearToSrgb(lin[1]), linearToSrgb(lin[2])];
}

export function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

/** Target OKLab lightness of each shade, shared by every ramp. */
export const SHADE_LIGHTNESS: readonly number[] = [0.24, 0.34, 0.44, 0.54, 0.64, 0.74, 0.84, 0.94];

/**
 * Builds a hand-shaded 8-step ramp around a key colour: lightness steps are
 * fixed (so shading from any base carries over), chroma peaks in the mid
 * tones, and hue drifts toward violet in the shadows and warm in the lights.
 */
export function makeRamp(key: Rgb | string): Ramp {
  const base = rgbToOklch(typeof key === "string" ? hexToRgb(key) : key);
  return SHADE_LIGHTNESS.map((l, i) => {
    const t = (i - 3.5) / 3.5; // -1 dark .. +1 light
    const chroma = base.c * (1 - 0.35 * t * t) * (t > 0 ? 1 - 0.25 * t : 1);
    // Shadows drift toward 280deg, highlights toward 85deg, by the shortest way.
    const target = t < 0 ? 280 : 85;
    const delta = ((target - base.h + 540) % 360) - 180;
    const shift = Math.abs(t) * (t < 0 ? 0.16 : 0.1);
    return oklchToRgb({ l, c: chroma, h: (base.h + delta * shift + 360) % 360 });
  });
}

/** Rotates every colour of a ramp by `degrees` of OKLCh hue. */
export function shiftRamp(ramp: Ramp, degrees: number): Ramp {
  if (degrees % 360 === 0) {
    return ramp;
  }
  return ramp.map((rgb) => {
    const lch = rgbToOklch(rgb);
    return oklchToRgb({ ...lch, h: (lch.h + degrees + 360) % 360 });
  });
}

/** A dark, faintly tinted outline that matches the primary colour. */
export function outlineFor(primary: Ramp): Rgb {
  const mid = rgbToOklch(primary[3] as Rgb);
  return oklchToRgb({ l: 0.2, c: Math.min(0.045, mid.c * 0.35), h: (mid.h + 20) % 360 });
}

// --- swatches --------------------------------------------------------------

export type Swatch = {
  id: string;
  /** The biome whose palette it belongs to; `null` for shiny swatches. */
  biome: BiomeId | null;
  key: string;
  shiny?: true;
};

/**
 * Biome swatches, kept near the palette anchors in docs/ART.md. Each one is a
 * key colour that `makeRamp` turns into an eight-shade ramp.
 */
export const BIOME_SWATCHES: readonly Swatch[] = [
  { id: "swamp-moss", biome: "swamp", key: "#4f8a3c" },
  { id: "swamp-murk", biome: "swamp", key: "#3d6b5a" },
  { id: "swamp-teal", biome: "swamp", key: "#2f8a86" },
  { id: "swamp-reed", biome: "swamp", key: "#a39a52" },
  { id: "swamp-mud", biome: "swamp", key: "#7a5a3c" },
  { id: "swamp-lily", biome: "swamp", key: "#d9d38a" },
  { id: "bazaar-amber", biome: "bazaar", key: "#e09a3a" },
  { id: "bazaar-terracotta", biome: "bazaar", key: "#c0603a" },
  { id: "bazaar-brass", biome: "bazaar", key: "#c9a23c" },
  { id: "bazaar-saffron", biome: "bazaar", key: "#f0c24a" },
  { id: "bazaar-silk", biome: "bazaar", key: "#b0405a" },
  { id: "bazaar-sand", biome: "bazaar", key: "#e6cf9c" },
  { id: "caverns-slate", biome: "caverns", key: "#6a7385" },
  { id: "caverns-crystal", biome: "caverns", key: "#4fe3ff" },
  { id: "caverns-amethyst", biome: "caverns", key: "#8a64c8" },
  { id: "caverns-shale", biome: "caverns", key: "#4a5262" },
  { id: "caverns-pale", biome: "caverns", key: "#c9cbe0" },
  { id: "caverns-glow", biome: "caverns", key: "#7de0c0" },
  { id: "reef-turquoise", biome: "reef", key: "#2fc0c0" },
  { id: "reef-coral", biome: "reef", key: "#f07a70" },
  { id: "reef-pink", biome: "reef", key: "#f0a0c0" },
  { id: "reef-deep", biome: "reef", key: "#3a6ad0" },
  { id: "reef-pearl", biome: "reef", key: "#eae2d6" },
  { id: "reef-clown", biome: "reef", key: "#f08030" },
  { id: "jungle-leaf", biome: "jungle", key: "#3fa35c" },
  { id: "jungle-lime", biome: "jungle", key: "#8cd03c" },
  { id: "jungle-bark", biome: "jungle", key: "#7a4a2c" },
  { id: "jungle-ruby", biome: "jungle", key: "#d03a3a" },
  { id: "jungle-orange", biome: "jungle", key: "#e0702a" },
  { id: "jungle-gold", biome: "jungle", key: "#e8c040" },
  { id: "highlands-sage", biome: "highlands", key: "#8aa878" },
  { id: "highlands-crag", biome: "highlands", key: "#8a8a8a" },
  { id: "highlands-sky", biome: "highlands", key: "#a8c8e8" },
  { id: "highlands-heather", biome: "highlands", key: "#a07ab0" },
  { id: "highlands-wool", biome: "highlands", key: "#ece4d4" },
  { id: "highlands-umber", biome: "highlands", key: "#8a5a3a" },
  // Wider families (ADR-0039): two more per biome.
  { id: "swamp-ochre", biome: "swamp", key: "#b07a2a" },
  { id: "swamp-plum", biome: "swamp", key: "#6a4a6a" },
  { id: "bazaar-indigo", biome: "bazaar", key: "#3a4a9a" },
  { id: "bazaar-ivory", biome: "bazaar", key: "#f2e8d0" },
  { id: "caverns-rust", biome: "caverns", key: "#9a4a32" },
  { id: "caverns-onyx", biome: "caverns", key: "#2e2a3a" },
  { id: "reef-kelp", biome: "reef", key: "#5a8a3a" },
  { id: "reef-violet", biome: "reef", key: "#8a5ad0" },
  { id: "jungle-teal", biome: "jungle", key: "#2a9a8a" },
  { id: "jungle-magenta", biome: "jungle", key: "#c03a8a" },
  { id: "highlands-slate", biome: "highlands", key: "#5a6a8a" },
  { id: "highlands-rose", biome: "highlands", key: "#d08a8a" },
  // Wider families (ADR-0048): two more per biome, picked to sit away from
  // the swatches already there (bodies with few parts lean on coat variety).
  { id: "swamp-bog-blue", biome: "swamp", key: "#3a5a8a" },
  { id: "swamp-rust", biome: "swamp", key: "#a8502e" },
  { id: "bazaar-turquoise", biome: "bazaar", key: "#3aa8a0" },
  { id: "bazaar-plum", biome: "bazaar", key: "#7a3a7a" },
  { id: "caverns-ember", biome: "caverns", key: "#d0702a" },
  { id: "caverns-moss", biome: "caverns", key: "#5a9a6a" },
  { id: "reef-sun", biome: "reef", key: "#f0d040" },
  { id: "reef-ink", biome: "reef", key: "#2a2a5a" },
  { id: "jungle-blue", biome: "jungle", key: "#3a7ad0" },
  { id: "jungle-cream", biome: "jungle", key: "#e8dcb0" },
  { id: "highlands-pine", biome: "highlands", key: "#3a6a4a" },
  { id: "highlands-copper", biome: "highlands", key: "#c07a3a" },
];

/** Bright accent swatches (eyes, markings, frills), usable in the accent channel of any creature. */
export const ACCENT_SWATCHES: readonly Swatch[] = [
  { id: "accent-scarlet", biome: null, key: "#ff4a3a" },
  { id: "accent-tangerine", biome: null, key: "#ff9a2a" },
  { id: "accent-lemon", biome: null, key: "#ffe04a" },
  { id: "accent-mint", biome: null, key: "#5affb0" },
  { id: "accent-cyan", biome: null, key: "#4ae0ff" },
  { id: "accent-cobalt", biome: null, key: "#4a6aff" },
  { id: "accent-orchid", biome: null, key: "#d05aff" },
  { id: "accent-snow", biome: null, key: "#f4f4ff" },
];

/** Rare "shiny" swatches (1 in 256 eggs). */
export const SHINY_SWATCHES: readonly Swatch[] = [
  { id: "shiny-gold", biome: null, key: "#ffcc33", shiny: true },
  { id: "shiny-aurora", biome: null, key: "#66ffd9", shiny: true },
  { id: "shiny-rose", biome: null, key: "#ff5fa8", shiny: true },
  { id: "shiny-frost", biome: null, key: "#bfe8ff", shiny: true },
];

export const ALL_SWATCHES: readonly Swatch[] = [
  ...BIOME_SWATCHES,
  ...SHINY_SWATCHES,
  ...ACCENT_SWATCHES,
];

const RAMP_CACHE = new Map<string, Ramp>();

export function swatchRamp(swatch: Swatch): Ramp {
  let ramp = RAMP_CACHE.get(swatch.id);
  if (!ramp) {
    ramp = makeRamp(swatch.key);
    RAMP_CACHE.set(swatch.id, ramp);
  }
  return ramp;
}
