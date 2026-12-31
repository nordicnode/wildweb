// Art style rules shared by every painted atlas sprite (ADR-0044, docs/ART.md
// "Map art style"). Derived from the bundled creature sprites so lairs, trees
// and props read as the same artist's work:
// - outlines are a very dark, hue-tinted version of the material (never pure black);
// - each material is a 4-tone ramp: warm-shifted highlight, base, cool-shifted
//   shadow, deep shadow; light comes from the top left;
// - flat fills with hard tone breaks; dithering only on large ground areas.
import type { RGB } from "./pix";

function rgbToHsl(c: RGB): [number, number, number] {
  const r = c[0] / 255;
  const g = c[1] / 255;
  const b = c[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = Math.max(0, Math.min(1, s));
  const ll = Math.max(0, Math.min(1, l));
  if (ss === 0) return [ll * 255, ll * 255, ll * 255];
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;
  const f = (t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(f(hh + 1 / 3) * 255),
    Math.round(f(hh) * 255),
    Math.round(f(hh - 1 / 3) * 255),
  ];
}

/** Moves a hue toward a target hue by up to `amount` degrees along the short way. */
function hueToward(h: number, target: number, amount: number): number {
  let d = target - h;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return h + Math.sign(d) * Math.min(Math.abs(d), amount);
}

/** A material ramp: [highlight, base, shadow, deep]. Shadows shift cool, highlights warm. */
export type Ramp = readonly [RGB, RGB, RGB, RGB];

export function ramp4(base: RGB, contrast = 1): Ramp {
  const [h, s, l] = rgbToHsl(base);
  return [
    hslToRgb(hueToward(h, 50, 10 * contrast), s * 0.95, l + 0.13 * contrast),
    base,
    hslToRgb(hueToward(h, 245, 14 * contrast), Math.min(1, s * 1.05 + 0.04), l - 0.12 * contrast),
    hslToRgb(hueToward(h, 260, 24 * contrast), Math.min(1, s * 0.95 + 0.06), l - 0.22 * contrast),
  ];
}

/** Outline colour for a material: very dark, tinted by its hue, never pure black. */
export function outlineOf(base: RGB): RGB {
  const [h, s] = rgbToHsl(base);
  return hslToRgb(hueToward(h, 230, 25), Math.min(0.45, s * 0.6 + 0.1), 0.085);
}

/** Inner contour (selective outline between parts of one object). */
export function innerLineOf(base: RGB): RGB {
  const [h, s, l] = rgbToHsl(base);
  return hslToRgb(hueToward(h, 240, 20), Math.min(1, s * 0.9 + 0.05), Math.max(0.1, l * 0.45));
}

export function lighten(c: RGB, dl: number): RGB {
  const [h, s, l] = rgbToHsl(c);
  return hslToRgb(h, s, l + dl);
}

/** Small deterministic material variation: hue by dh degrees, lightness by dl. */
export function jitter(c: RGB, dh: number, dl: number): RGB {
  const [h, s, l] = rgbToHsl(c);
  return hslToRgb(h + dh, s, l + dl);
}
