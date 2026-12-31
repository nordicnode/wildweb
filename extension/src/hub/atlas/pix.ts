// A tiny RGBA pixel buffer (ADR-0044). Every atlas layer is painted pixel by
// pixel at "art" resolution and shown with nearest-neighbour scaling. A buffer
// has an origin (ox, oy) in art pixels so a chunk can be painted with the same
// world-anchored coordinates as its neighbours: sprites that cross a chunk edge
// are drawn by both chunks and meet without a seam.

export type RGB = readonly [number, number, number];

export const hex = (h: string): RGB => [
  Number.parseInt(h.slice(1, 3), 16),
  Number.parseInt(h.slice(3, 5), 16),
  Number.parseInt(h.slice(5, 7), 16),
];
export const pal = (...hs: string[]): RGB[] => hs.map(hex);
export const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const shade = (c: RGB, k: number): RGB => [
  Math.min(255, c[0] * k),
  Math.min(255, c[1] * k),
  Math.min(255, c[2] * k),
];

export class PixBuf {
  readonly data: Uint8ClampedArray;
  constructor(
    readonly w: number,
    readonly h: number,
    readonly ox = 0,
    readonly oy = 0,
  ) {
    this.data = new Uint8ClampedArray(w * h * 4);
  }

  inside(x: number, y: number): boolean {
    const bx = Math.floor(x) - this.ox;
    const by = Math.floor(y) - this.oy;
    return bx >= 0 && by >= 0 && bx < this.w && by < this.h;
  }

  set(x: number, y: number, c: RGB, a = 1): void {
    const bx = Math.floor(x) - this.ox;
    const by = Math.floor(y) - this.oy;
    if (bx < 0 || by < 0 || bx >= this.w || by >= this.h) return;
    const i = (by * this.w + bx) * 4;
    const d = this.data;
    if (a >= 1 || d[i + 3] === 0) {
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
      d[i + 3] = a >= 1 ? 255 : Math.max(d[i + 3]!, Math.round(a * 255));
      return;
    }
    d[i] = d[i]! + (c[0] - d[i]!) * a;
    d[i + 1] = d[i + 1]! + (c[1] - d[i + 1]!) * a;
    d[i + 2] = d[i + 2]! + (c[2] - d[i + 2]!) * a;
    d[i + 3] = 255;
  }

  get(x: number, y: number): RGB {
    const bx = Math.max(0, Math.min(this.w - 1, Math.floor(x) - this.ox));
    const by = Math.max(0, Math.min(this.h - 1, Math.floor(y) - this.oy));
    const i = (by * this.w + bx) * 4;
    return [this.data[i]!, this.data[i + 1]!, this.data[i + 2]!];
  }

  alpha(x: number, y: number): number {
    const bx = Math.floor(x) - this.ox;
    const by = Math.floor(y) - this.oy;
    if (bx < 0 || by < 0 || bx >= this.w || by >= this.h) return 0;
    return this.data[(by * this.w + bx) * 4 + 3]!;
  }

  rect(x: number, y: number, w: number, h: number, c: RGB, a = 1): void {
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    const ww = Math.round(w);
    const hh = Math.round(h);
    for (let j = 0; j < hh; j++) for (let i = 0; i < ww; i++) this.set(x0 + i, y0 + j, c, a);
  }

  hline(x0: number, x1: number, y: number, c: RGB, a = 1): void {
    for (let x = Math.round(x0); x <= Math.round(x1); x++) this.set(x, y, c, a);
  }

  disc(cx: number, cy: number, r: number, c: RGB, a = 1): void {
    const R = Math.ceil(r);
    const x0 = Math.round(cx);
    const y0 = Math.round(cy);
    for (let j = -R; j <= R; j++)
      for (let i = -R; i <= R; i++)
        if (i * i + j * j <= r * r + 0.3) this.set(x0 + i, y0 + j, c, a);
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1): void {
    const X = Math.ceil(rx);
    const Y = Math.ceil(ry);
    const x0 = Math.round(cx);
    const y0 = Math.round(cy);
    for (let j = -Y; j <= Y; j++)
      for (let i = -X; i <= X; i++)
        if ((i * i) / (rx * rx + 0.01) + (j * j) / (ry * ry + 0.01) <= 1.02)
          this.set(x0 + i, y0 + j, c, a);
  }

  line(xa: number, ya: number, xb: number, yb: number, c: RGB, a = 1): void {
    let x0 = Math.round(xa);
    let y0 = Math.round(ya);
    const x1 = Math.round(xb);
    const y1 = Math.round(yb);
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(x0, y0, c, a);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  /** Copies another buffer's opaque pixels at (x, y) in this buffer's coordinates. */
  blit(
    src: { w: number; h: number; data: Uint8ClampedArray },
    x: number,
    y: number,
    flip = false,
  ): void {
    for (let j = 0; j < src.h; j++)
      for (let i = 0; i < src.w; i++) {
        const k = (j * src.w + (flip ? src.w - 1 - i : i)) * 4;
        const a = src.data[k + 3]!;
        if (a > 127) this.set(x + i, y + j, [src.data[k]!, src.data[k + 1]!, src.data[k + 2]!]);
      }
  }
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
export const bayer = (x: number, y: number): number => BAYER4[(y & 3) * 4 + (x & 3)]!;

/** Picks a ramp entry for v in [0, 1] with a 4x4 ordered dither (ground textures only). */
export function ramp(p: readonly RGB[], v: number, x: number, y: number): RGB {
  const t = Math.max(0, Math.min(0.9999, v)) * (p.length - 1) + bayer(x, y) - 0.5;
  return p[Math.max(0, Math.min(p.length - 1, Math.round(t)))]!;
}
