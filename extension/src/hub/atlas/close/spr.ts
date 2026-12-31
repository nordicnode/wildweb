// A small sprite builder for Close-view scenery (ADR-0049). Parts are masks
// filled with a 4-tone ramp by a shading function, drawn back to front; then
// every part gets a 1 px contour where it meets a part in front of it, and
// the whole sprite gets a dark, hue-tinted outline (docs/ART.md, "Map art
// style"). Templates are built once per worker and blitted, so a chunk costs
// a copy per tree, not a redraw.
import type { RGB } from "../pix";
import { outlineOf, type Ramp } from "../style";

export interface SprArt {
  w: number;
  h: number;
  data: Uint8ClampedArray;
  /** Ground point (trunk base) inside the sprite. */
  ax: number;
  ay: number;
  /** Footprint half-width on the ground (for spacing and shadows). */
  foot: number;
}

export type Shade = (x: number, y: number) => number; // tone 0..3

export class Spr {
  /** Storage at the drawn resolution (w·k by h·k). */
  readonly col: Uint8ClampedArray;
  readonly part: Int16Array;
  private readonly ramps: Ramp[] = [];
  private readonly noOutline = new Set<number>();
  private readonly W: number;
  private readonly H: number;
  /**
   * `w`, `h` and every coordinate passed in are in design pixels; `k` draws
   * the sprite at k times that size. Shapes are re-rasterised at the new size
   * (each output pixel asks the part's own inside/shade at its design point)
   * and contours and outlines are added afterwards at 1 px, so a smaller
   * landmark is redrawn, not shrunk.
   */
  constructor(
    readonly w: number,
    readonly h: number,
    readonly k = 1,
  ) {
    this.W = Math.ceil(w * k);
    this.H = Math.ceil(h * k);
    this.col = new Uint8ClampedArray(this.W * this.H * 4);
    this.part = new Int16Array(this.W * this.H).fill(-1);
  }

  private rawPart(x: number, y: number): number {
    return x >= 0 && y >= 0 && x < this.W && y < this.H ? this.part[y * this.W + x]! : -1;
  }

  private rawPut(x: number, y: number, c: RGB): void {
    if (x < 0 || y < 0 || x >= this.W || y >= this.H) return;
    const i = (y * this.W + x) * 4;
    this.col[i] = c[0];
    this.col[i + 1] = c[1];
    this.col[i + 2] = c[2];
    this.col[i + 3] = 255;
  }

  has(x: number, y: number): boolean {
    return this.partAt(x, y) >= 0;
  }

  partAt(x: number, y: number): number {
    return this.rawPart(Math.floor(x * this.k), Math.floor(y * this.k));
  }

  put(x: number, y: number, c: RGB): void {
    this.rawPut(Math.floor(x * this.k), Math.floor(y * this.k), c);
  }

  /** Paints a detail pixel over an existing part only. */
  mark(x: number, y: number, c: RGB): void {
    if (this.has(x, y)) this.put(x, y, c);
  }

  /** Adds a part: every pixel inside `inside` gets ramp[shade(x, y)]. Returns its id. */
  part_(
    r: Ramp,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    inside: (x: number, y: number) => boolean,
    shade: Shade,
    opts: { outline?: boolean } = {},
  ): number {
    const id = this.ramps.length;
    this.ramps.push(r);
    if (opts.outline === false) this.noOutline.add(id);
    const k = this.k;
    for (
      let ty = Math.max(0, Math.floor(y0 * k));
      ty <= Math.min(this.H - 1, Math.ceil(y1 * k));
      ty++
    )
      for (
        let tx = Math.max(0, Math.floor(x0 * k));
        tx <= Math.min(this.W - 1, Math.ceil(x1 * k));
        tx++
      ) {
        const x = k === 1 ? tx : Math.round((tx + 0.5) / k - 0.5);
        const y = k === 1 ? ty : Math.round((ty + 0.5) / k - 0.5);
        if (!inside(x, y)) continue;
        const t = Math.max(0, Math.min(3, Math.round(shade(x, y))));
        this.rawPut(tx, ty, r[t]!);
        this.part[ty * this.W + tx] = id;
      }
    return id;
  }

  ramp(id: number): Ramp {
    return this.ramps[id]!;
  }

  /**
   * Contours: a part pixel touching a part drawn later (in front) takes the
   * back part's deep tone; then the outer outline around everything.
   */
  finish(dax: number, day: number, dfoot: number): SprArt {
    const w = this.W;
    const h = this.H;
    const ax = Math.round(dax * this.k);
    const ay = Math.round(day * this.k);
    const foot = Math.max(1, Math.round(dfoot * this.k));
    // Attach-or-drop (as the lair kit and creatures): pixels not joined to the
    // part standing on the ground are dropped, so no crumbs float.
    const seen = new Uint8Array(w * h);
    const stack: number[] = [];
    for (let y = Math.max(0, ay - 3); y < h; y++)
      for (let x = 0; x < w; x++)
        if (this.part[y * w + x]! >= 0) {
          seen[y * w + x] = 1;
          stack.push(y * w + x);
        }
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i / w) | 0;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!seen[j] && this.part[j]! >= 0) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    for (let i = 0; i < w * h; i++)
      if (this.part[i]! >= 0 && !seen[i]) {
        this.part[i] = -1;
        this.col[i * 4 + 3] = 0;
      }
    const inner: [number, number, RGB][] = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = this.part[y * w + x]!;
        if (p < 0 || this.noOutline.has(p)) continue;
        // A back part's pixel just above or left of a part in front of it
        // takes a shadow tone: the front part reads as sitting over it.
        for (const [dx, dy] of [
          [0, 1],
          [1, 0],
        ] as const) {
          const q = this.rawPart(x + dx, y + dy);
          if (q > p && !this.noOutline.has(q)) {
            const r = this.ramps[p]!;
            const i = (y * w + x) * 4;
            const isLight =
              (this.col[i] === r[0][0] && this.col[i + 1] === r[0][1]) ||
              (this.col[i] === r[1][0] && this.col[i + 1] === r[1][1]);
            inner.push([x, y, isLight ? r[2] : r[3]]);
            break;
          }
        }
      }
    for (const [x, y, c] of inner) this.rawPut(x, y, c);
    const outer: [number, number, RGB][] = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (this.part[y * w + x]! >= 0) continue;
        let best = -1;
        for (const [dx, dy] of [
          [0, 1],
          [1, 0],
          [-1, 0],
          [0, -1],
        ] as const) {
          const q = this.rawPart(x + dx, y + dy);
          if (q >= 0 && !this.noOutline.has(q)) best = Math.max(best, q);
        }
        if (best >= 0) outer.push([x, y, outlineOf(this.ramps[best]![1])]);
      }
    for (const [x, y, c] of outer) this.rawPut(x, y, c);
    // Trim to the opaque box.
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (this.col[(y * w + x) * 4 + 3]! > 0) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    if (x1 < 0) return { w: 1, h: 1, data: new Uint8ClampedArray(4), ax: 0, ay: 0, foot };
    const tw = x1 - x0 + 1;
    const th = y1 - y0 + 1;
    const data = new Uint8ClampedArray(tw * th * 4);
    for (let y = 0; y < th; y++)
      data.set(
        this.col.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x0 + tw) * 4),
        y * tw * 4,
      );
    return { w: tw, h: th, data, ax: ax - x0, ay: ay - y0, foot };
  }
}

/** Distance from a point to a segment. */
export function segDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}

/** Even-odd point-in-polygon. */
export function inPoly(
  px: number,
  py: number,
  poly: readonly (readonly [number, number])[],
): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Tone from a light value in roughly [-1, 1] (positive = lit). */
export function toneOf(v: number): number {
  return v > 0.42 ? 0 : v > -0.08 ? 1 : v > -0.55 ? 2 : 3;
}
