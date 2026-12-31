// Pixel QA for landmark art (ADR-0078): finds 1 px stray lines (a thin run of
// a colour unlike the pixels above and below it, which match each other) and
// large flat untextured fills. Pure functions over an RGBA sprite, used by tests.

export interface RgbaArt {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

/** Hue (degrees) and chroma (0..1) of the pixel at byte offset i. */
function hc(d: Uint8ClampedArray, i: number): [number, number] {
  const r = d[i]! / 255;
  const g = d[i + 1]! / 255;
  const b = d[i + 2]! / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const c = mx - mn;
  if (c === 0) return [0, 0];
  const h = mx === r ? ((g - b) / c) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return [(h * 60 + 360) % 360, c];
}

/** Whether pixel i is a foreign colour on surface j: another hue, or colour on grey (not a darker or lighter tone of the same ramp). */
function foreign(d: Uint8ClampedArray, i: number, j: number): boolean {
  const [hi, ci] = hc(d, i);
  const [hj, cj] = hc(d, j);
  if (cj < 0.08 && ci > 0.2) return true;
  if (ci < 0.08 || cj < 0.08) return false;
  const dh = Math.abs(hi - hj);
  return Math.min(dh, 360 - dh) > 35;
}

const dist = (d: Uint8ClampedArray, i: number, j: number): number =>
  Math.abs(d[i]! - d[j]!) + Math.abs(d[i + 1]! - d[j + 1]!) + Math.abs(d[i + 2]! - d[j + 2]!);

/**
 * Stray 1 px lines: same-colour pixels in one row (gaps of up to 2 px, so a
 * dashed line counts as one) spanning at least `minLen` px, where each pixel
 * cuts across a surface: the pixels above and below it match each other but
 * not it, in a foreign colour (another hue, or colour on grey). Outlines and
 * contours between parts never qualify (their sides differ), nor do texture
 * lines drawn in the surface's own ramp (brick courses, door planks).
 */
export function strayLines(
  a: RgbaArt,
  minLen = 8,
): { y: number; x0: number; x1: number; n: number }[] {
  const { w, h, data } = a;
  const out: { y: number; x0: number; x1: number; n: number }[] = [];
  const opaque = (i: number) => data[i + 3]! > 200;
  for (let y = 1; y < h - 1; y++) {
    // Open runs keyed by colour.
    const runs = new Map<number, { x0: number; last: number; n: number }>();
    const close = (key: number) => {
      const r = runs.get(key)!;
      if (r.last - r.x0 + 1 >= minLen && r.n >= Math.ceil(minLen * 0.6))
        out.push({ y, x0: r.x0, x1: r.last, n: r.n });
      runs.delete(key);
    };
    for (let x = 0; x < w; x++) {
      for (const [key, r] of runs) if (x - r.last > 3) close(key);
      const i = (y * w + x) * 4;
      const up = i - w * 4;
      const dn = i + w * 4;
      if (!opaque(i) || !opaque(up) || !opaque(dn)) continue;
      if (dist(data, up, dn) > 30 || dist(data, i, up) < 70 || dist(data, i, dn) < 70) continue;
      if (!foreign(data, i, up)) continue;
      const key = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
      const r = runs.get(key);
      if (r) {
        r.last = x;
        r.n++;
      } else runs.set(key, { x0: x, last: x, n: 1 });
    }
    for (const key of [...runs.keys()]) close(key);
  }
  return out;
}

/**
 * Largest flat fill: the most interior pixels (all four neighbours the same
 * exact colour) in one 4-connected single-colour region, rows above `maxY`
 * only (callers pass the ground line, so the flat ground skirt is left out).
 * Outlines and 1 px contours have no interior, so only real fills count.
 */
export function largestFlat(a: RgbaArt, maxY = a.h): number {
  const { w, data } = a;
  const h = Math.min(a.h, maxY);
  const same = (p: number, q: number) => data[q * 4 + 3]! >= 200 && dist(data, p * 4, q * 4) === 0;
  const seen = new Uint8Array(w * h);
  let best = 0;
  const stack: number[] = [];
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || data[s * 4 + 3]! < 200) continue;
    seen[s] = 1;
    stack.push(s);
    let n = 0;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w;
      const y = (p / w) | 0;
      const nb = [
        x > 0 ? p - 1 : -1,
        x < w - 1 ? p + 1 : -1,
        y > 0 ? p - w : -1,
        y < h - 1 ? p + w : -1,
      ];
      let inner = true;
      for (const q of nb) {
        if (q < 0 || !same(p, q)) {
          inner = false;
          continue;
        }
        if (seen[q]) continue;
        seen[q] = 1;
        stack.push(q);
      }
      if (inner) n++;
    }
    best = Math.max(best, n);
  }
  return best;
}
