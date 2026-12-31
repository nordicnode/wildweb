// A small sprite builder for painted map art (ADR-0044). Parts are drawn as
// masks, cel-shaded from the top left with a 4-tone ramp, tagged with a part
// id, then outlined: an outer outline in a dark, hue-tinted colour around the
// whole sprite and an inner contour where two parts meet. This is the same
// look as the bundled creature sprites (docs/ART.md, "Map art style").
import { valueNoise } from "../noise";
import type { RGB } from "../pix";
import { innerLineOf, outlineOf, type Ramp } from "../style";

export type MaskFn = (x: number, y: number) => boolean;

export interface Mask {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  has(x: number, y: number): boolean;
  count: number;
}

export class Sketch {
  readonly col: Uint8ClampedArray;
  /** Part id per pixel, -1 = empty. Parts with id >= SKIRT are ground and are not outlined. */
  readonly part: Int16Array;
  /** Base colour of the part per pixel (index into `bases`), for outline tints. */
  private readonly baseIdx: Int16Array;
  private readonly bases: RGB[] = [];
  private nextPart = 0;
  readonly dropped: string[] = [];
  readonly kept: string[] = [];

  constructor(
    readonly w: number,
    readonly h: number,
    /** Ground line: the row a lair stands on. */
    readonly groundY: number,
  ) {
    this.col = new Uint8ClampedArray(w * h * 4);
    this.part = new Int16Array(w * h).fill(-1);
    this.baseIdx = new Int16Array(w * h).fill(-1);
  }

  mask(x0: number, y0: number, x1: number, y1: number, fn: MaskFn): Mask {
    const ax0 = Math.max(0, Math.floor(x0));
    const ay0 = Math.max(0, Math.floor(y0));
    const ax1 = Math.min(this.w - 1, Math.ceil(x1));
    const ay1 = Math.min(this.h - 1, Math.ceil(y1));
    const W = ax1 - ax0 + 1;
    const H = ay1 - ay0 + 1;
    const bits = new Uint8Array(Math.max(0, W * H));
    let count = 0;
    for (let y = ay0; y <= ay1; y++)
      for (let x = ax0; x <= ax1; x++)
        if (fn(x, y)) {
          bits[(y - ay0) * W + (x - ax0)] = 1;
          count++;
        }
    return {
      x0: ax0,
      y0: ay0,
      x1: ax1,
      y1: ay1,
      count,
      has: (x, y) =>
        x >= ax0 && y >= ay0 && x <= ax1 && y <= ay1 && bits[(y - ay0) * W + (x - ax0)] === 1,
    };
  }

  filled(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w && y < this.h && this.part[y * this.w + x]! >= 0;
  }

  /** True when the mask overlaps or touches what is already drawn, or stands on the ground line. */
  attaches(m: Mask, ground = true): boolean {
    for (let y = m.y0; y <= m.y1; y++)
      for (let x = m.x0; x <= m.x1; x++) {
        if (!m.has(x, y)) continue;
        if (ground && y >= this.groundY - 1) return true;
        if (
          this.filled(x, y) ||
          this.filled(x + 1, y) ||
          this.filled(x - 1, y) ||
          this.filled(x, y + 1) ||
          this.filled(x, y - 1)
        )
          return true;
      }
    return false;
  }

  /** Topmost drawn pixel in a column at or above the ground line (or -1). */
  topAt(x: number): number {
    for (let y = 0; y < this.h; y++)
      if (this.filled(x, y) && this.part[y * this.w + x]! < SKIRT) return y;
    return -1;
  }

  /** Outermost drawn pixel on a row: side = -1 left edge, +1 right edge (or -1). */
  sideAt(y: number, side: -1 | 1): number {
    if (side < 0) {
      for (let x = 0; x < this.w; x++)
        if (this.filled(x, y) && this.part[y * this.w + x]! < SKIRT) return x;
    } else {
      for (let x = this.w - 1; x >= 0; x--)
        if (this.filled(x, y) && this.part[y * this.w + x]! < SKIRT) return x;
    }
    return -1;
  }

  put(x: number, y: number, c: RGB, part: number, base: number): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = y * this.w + x;
    this.col[i * 4] = c[0];
    this.col[i * 4 + 1] = c[1];
    this.col[i * 4 + 2] = c[2];
    this.col[i * 4 + 3] = 255;
    this.part[i] = part;
    this.baseIdx[i] = base;
  }

  newPart(name: string, base: RGB, id?: number): { id: number; base: number } {
    this.kept.push(name);
    this.bases.push(base);
    return { id: id ?? this.nextPart++, base: this.bases.length - 1 };
  }

  /**
   * Fills a mask, cel-shaded with a 4-tone ramp: light from the top left, a
   * shadow rim on the bottom right and darker tones toward the ground. Returns
   * false (and draws nothing) when `attach` is set and the mask would float.
   */
  fill(
    name: string,
    m: Mask,
    r: Ramp,
    opts: {
      attach?: boolean;
      flat?: number;
      light?: number;
      partId?: number;
      texture?: number;
    } = {},
  ): boolean {
    if (m.count === 0) return false;
    if (opts.attach && !this.attaches(m)) {
      this.dropped.push(name);
      return false;
    }
    const { id, base } = this.newPart(name, r[1], opts.partId);
    const H = Math.max(1, m.y1 - m.y0);
    const size = Math.max(m.x1 - m.x0, m.y1 - m.y0);
    // Clustered tone breaks on big parts: painted clumps, not dithering.
    const tex = opts.texture ?? (size > 14 ? Math.min(0.11, 0.05 + size / 500) : 0);
    const salt = (this.nextPart * 7919 + m.x0 * 31 + m.y0) | 0;
    const clump = Math.max(2.5, Math.min(4.5, size / 8));
    const run = (x: number, y: number, dx: number, dy: number): number => {
      let n = 0;
      let cx = x;
      let cy = y;
      while (n < 6 && m.has(cx + dx, cy + dy)) {
        cx += dx;
        cy += dy;
        n++;
      }
      return n;
    };
    for (let y = m.y0; y <= m.y1; y++)
      for (let x = m.x0; x <= m.x1; x++) {
        if (!m.has(x, y)) continue;
        let tone: number;
        if (opts.flat !== undefined) tone = opts.flat;
        else {
          const tl = Math.min(run(x, y, -1, -1), run(x, y, 0, -1) + 1);
          const br = Math.min(run(x, y, 1, 1), run(x, y, 1, 0) + 1);
          const yRel = (y - m.y0) / H;
          // Form light: a broad top-left gradient over the whole part plus a rim term.
          const nx = ((x - m.x0) / Math.max(1, m.x1 - m.x0)) * 2 - 1;
          const ny = yRel * 2 - 1;
          const L =
            0.55 -
            0.2 * nx -
            0.26 * ny +
            0.05 * (Math.min(br, 4) - Math.min(tl, 4)) +
            (opts.light ?? 0) +
            (tex ? (valueNoise(x / clump, y / clump, salt) - 0.5) * tex * 2 : 0);
          tone = L > 0.78 || tl === 0 ? 0 : L > 0.47 ? 1 : L > 0.24 ? 2 : 3;
          if (tl === 0 && yRel > 0.7) tone = 1;
          if (br === 0 && tone < 2) tone = 2;
        }
        this.put(x, y, r[tone]!, id, base);
      }
    return true;
  }

  /**
   * Stamps a finished, already outlined sprite (close/flora.ts art) as one
   * part. Its own outline pixels are kept as outline, so outline() does not
   * draw a second ring around it.
   */
  stamp(
    name: string,
    art: { w: number; h: number; data: Uint8ClampedArray; ax: number; ay: number },
    x: number,
    y: number,
    base: RGB,
  ): void {
    const { id, base: b } = this.newPart(name, base);
    const x0 = Math.round(x - art.ax);
    const y0 = Math.round(y - art.ay);
    const opaque = (i: number, j: number): boolean =>
      i >= 0 && j >= 0 && i < art.w && j < art.h && art.data[(j * art.w + i) * 4 + 3]! > 127;
    for (let j = 0; j < art.h; j++)
      for (let i = 0; i < art.w; i++) {
        if (!opaque(i, j)) continue;
        const k = (j * art.w + i) * 4;
        const edge =
          !opaque(i + 1, j) || !opaque(i - 1, j) || !opaque(i, j + 1) || !opaque(i, j - 1);
        this.put(
          x0 + i,
          y0 + j,
          [art.data[k]!, art.data[k + 1]!, art.data[k + 2]!],
          edge ? OUTLINE : id,
          b,
        );
      }
  }

  /** Paints single pixels into an existing part (texture marks, details). */
  dot(x: number, y: number, c: RGB, onlyOver = true): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = y * this.w + x;
    if (onlyOver && this.part[i]! < 0) return;
    this.col[i * 4] = c[0];
    this.col[i * 4 + 1] = c[1];
    this.col[i * 4 + 2] = c[2];
    this.col[i * 4 + 3] = 255;
  }

  /** Outer outline + inner contours between parts. Ground (skirt) parts are not outlined. */
  outline(): void {
    const w = this.w;
    const h = this.h;
    const add: [number, RGB][] = [];
    const inner: [number, RGB][] = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const p = this.part[i]!;
        if (p >= SKIRT) continue;
        if (p < 0 || this.part[i]! >= SKIRT) {
          // Empty (or ground): outline if a structure pixel is a 4-neighbour.
          for (const [dx, dy] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ] as const) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const q = this.part[ny * w + nx]!;
            if (q >= 0 && q < SKIRT && q !== OUTLINE) {
              add.push([i, outlineOf(this.bases[this.baseIdx[ny * w + nx]!]!)]);
              break;
            }
          }
          continue;
        }
        // Inner contour: where this part sits above/left of another part, darken this edge.
        for (const [dx, dy] of [
          [0, 1],
          [1, 0],
        ] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= w || ny >= h) continue;
          const q = this.part[ny * w + nx]!;
          if (q >= 0 && q < SKIRT && q !== p && q > p) {
            inner.push([ny * w + nx, innerLineOf(this.bases[this.baseIdx[i]!]!)]);
          }
        }
      }
    // Pixels over the skirt get the outline too (the structure stands on the ground).
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (this.part[i]! < SKIRT) continue;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, -1],
        ] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = this.part[ny * w + nx]!;
          if (q >= 0 && q < SKIRT && q !== OUTLINE) {
            add.push([i, outlineOf(this.bases[this.baseIdx[ny * w + nx]!]!)]);
            break;
          }
        }
      }
    for (const [i, c] of inner) this.paintIdx(i, c, -2);
    for (const [i, c] of add) this.paintIdx(i, c, OUTLINE);
  }

  private paintIdx(i: number, c: RGB, part: number): void {
    this.col[i * 4] = c[0];
    this.col[i * 4 + 1] = c[1];
    this.col[i * 4 + 2] = c[2];
    this.col[i * 4 + 3] = 255;
    if (part === OUTLINE) this.part[i] = OUTLINE;
  }
}

/** Part ids at or above SKIRT are ground decoration (not outlined, may be shared). */
export const SKIRT = 1000;
/** Part id for outline pixels. */
export const OUTLINE = 999;

export function ellipseFn(cx: number, cy: number, rx: number, ry: number): MaskFn {
  return (x, y) => ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1;
}
