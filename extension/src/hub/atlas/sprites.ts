import { hex, mix, type PixBuf, type RGB, shade } from "./pix";
import { outlineOf } from "./style";

export type Pal4 = readonly [RGB, RGB, RGB, RGB];

// Procedural scenery sprites for the painted atlas (ADR-0044): trees, palms,
// pines, rocks, crystals and mountains. Each is drawn straight into the art
// buffer at the size the zoom level asks for, so one routine covers all three
// levels. Style rules match the creature art (docs/ART.md): a dark outline
// tinted by the material, 4-tone ramps, light from the top left.

export function shadowBlob(b: PixBuf, x: number, y: number, rx: number, ry: number, a = 0.35) {
  for (let j = -Math.ceil(ry); j <= ry; j++)
    for (let i = -Math.ceil(rx); i <= rx; i++)
      if ((i * i) / (rx * rx) + (j * j) / (ry * ry) <= 1) b.set(x + i, y + j, [8, 14, 10], a);
}

/** Round broadleaf canopy (jungle / generic). p = [dark, mid, light, highlight] */
export function roundTree(b: PixBuf, x: number, y: number, r: number, p: Pal4, trunk = true) {
  if (r < 1.2) {
    // tiny: 2-3 px blob
    b.set(x, y, p[1]);
    b.set(x + 1, y, p[0]);
    b.set(x, y - 1, p[2]);
    b.set(x + 1, y - 1, p[1]);
    b.set(x, y + 1, p[0]);
    return;
  }
  shadowBlob(b, x + r * 0.35, y + r * 0.9, r * 0.95, r * 0.45);
  if (trunk && r >= 3) {
    const tw = Math.max(1, Math.round(r / 4));
    b.rect(x - tw / 2, y + r * 0.4, tw, r * 0.7, hex("#4a2f1c"));
  }
  b.disc(x, y, r + 0.6, outlineOf(p[1]));
  b.disc(x, y, r, p[0]);
  b.disc(x - r * 0.18, y - r * 0.18, r * 0.78, p[1]);
  b.disc(x - r * 0.35, y - r * 0.38, r * 0.45, p[2]);
  if (r >= 4) b.disc(x - r * 0.45, y - r * 0.5, r * 0.18, p[3]);
  if (r >= 6) {
    // leafy lumps on the rim
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + r;
      const lx = x + Math.cos(a) * r * 0.75,
        ly = y + Math.sin(a) * r * 0.7;
      b.disc(lx, ly, r * 0.32, a > Math.PI * 0.2 && a < Math.PI * 1.2 ? p[0] : p[1]);
    }
    b.disc(x - r * 0.4, y - r * 0.45, r * 0.3, p[2]);
  }
}

export function pine(b: PixBuf, x: number, y: number, h: number, p: Pal4) {
  if (h < 4) {
    b.set(x, y - 2, p[1]);
    b.set(x, y - 1, p[1]);
    b.set(x - 1, y, p[0]);
    b.set(x, y, p[0]);
    b.set(x + 1, y, p[0]);
    return;
  }
  shadowBlob(b, x + h * 0.25, y + 1, h * 0.35, h * 0.12);
  b.rect(x, y - 1, 1, 2, hex("#3d2818"));
  const tiers = h > 10 ? 3 : 2;
  for (let t = 0; t < tiers; t++) {
    const top = y - h + (t * h) / (tiers + 0.6),
      bot = top + h / tiers + 1;
    for (let yy = Math.round(top); yy <= bot; yy++) {
      const half = ((yy - top) / (bot - top)) * (h * 0.32 + t * 0.6);
      b.hline(x - half - 1, x + half + 1, yy, outlineOf(p[1]));
    }
    for (let yy = Math.round(top) + 1; yy <= bot - 1; yy++) {
      const half = ((yy - top) / (bot - top)) * (h * 0.32 + t * 0.6);
      b.hline(x - half, x, yy, p[1]);
      b.hline(x + 1, x + half, yy, p[0]);
      if (yy % 3 === 0) b.set(x - half * 0.5, yy, p[2]);
    }
  }
}

export function palm(b: PixBuf, x: number, y: number, h: number, flip: boolean, p: Pal4) {
  const s = flip ? -1 : 1;
  if (h < 5) {
    b.set(x, y, hex("#7a5a34"));
    b.set(x, y - 1, hex("#7a5a34"));
    b.set(x - 1, y - 2, p[1]);
    b.set(x + 1, y - 2, p[1]);
    b.set(x, y - 3, p[2]);
    return;
  }
  shadowBlob(b, x + s * h * 0.3, y + 1, h * 0.3, h * 0.1);
  let tx = x,
    ty = y;
  for (let k = 0; k < h; k++) {
    tx = x + s * Math.round((k * k) / (h * 2.2));
    ty = y - k;
    b.set(tx, ty, k % 2 ? hex("#8a6a3e") : hex("#6b4c2a"));
    b.set(tx + 1, ty, hex("#4a321c"));
  }
  const fr = h * 0.6;
  for (const ang of [-2.6, -2.0, -1.3, -0.6, 0, 0.5]) {
    for (let t = 0; t < fr; t++) {
      const fx = tx + Math.cos(ang) * t,
        fy = ty + Math.sin(ang) * t * 0.7 + (t * t) / (fr * 2.2);
      b.set(fx, fy + 1, outlineOf(p[1]));
      b.set(fx, fy, t < fr * 0.5 ? p[2] : p[1]);
    }
  }
  b.set(tx, ty + 1, hex("#5a3a1a"));
  b.set(tx + 1, ty + 1, hex("#5a3a1a"));
}

export function willow(b: PixBuf, x: number, y: number, r: number, p: Pal4) {
  roundTree(b, x, y, r, p, true);
  if (r >= 3)
    for (let k = -r; k <= r; k += 2) {
      const len = r * 0.6 + ((k * 7) & 3);
      for (let t = 0; t < len; t++) b.set(x + k, y + r * 0.3 + t, t % 2 ? p[0] : p[1]);
    }
}

export function deadTree(b: PixBuf, x: number, y: number, h: number) {
  const c = hex("#3b3226"),
    l = hex("#5a4c38");
  b.line(x, y, x, y - h, c);
  b.line(x + 1, y, x + 1, y - h + 1, l);
  b.line(x, y - h * 0.6, x - h * 0.35, y - h * 0.95, c);
  b.line(x + 1, y - h * 0.45, x + h * 0.4, y - h * 0.8, c);
}

export function crystal(b: PixBuf, x: number, y: number, h: number) {
  const glow = hex("#5fe6e8"),
    mid = hex("#2fb3c8"),
    dk = hex("#1a5e78"),
    hi = hex("#d6ffff");
  if (h >= 6) b.disc(x, y - h * 0.4, h * 0.75, glow, 0.12);
  const shards: [number, number][] = [
    [0, 1],
    [-0.45, 0.65],
    [0.45, 0.72],
  ];
  for (const [ox, hs] of shards) {
    const sx = x + ox * h * 0.6,
      sh = h * hs,
      w = Math.max(1, h * 0.18);
    for (let yy = 0; yy < sh; yy++) {
      const half = yy < sh * 0.25 ? (yy / (sh * 0.25)) * w : w;
      b.hline(sx - half - 0.5, sx + half + 0.5, y - sh + yy, dk);
      b.hline(sx - half + 0.5, sx, y - sh + yy, glow);
      b.hline(sx + 0.5, sx + half - 0.5, y - sh + yy, mid);
    }
    b.set(sx - 0.5, y - sh + 1, hi);
  }
}

export function spire(b: PixBuf, x: number, y: number, h: number) {
  const _dk = hex("#1d1a26"),
    md = hex("#3a3448"),
    lt = hex("#5b5370");
  for (let yy = 0; yy < h; yy++) {
    const half = (yy / h) * h * 0.28 + 0.5;
    b.hline(x - half - 1, x + half + 1, y - h + yy, outlineOf(md));
    b.hline(x - half, x, y - h + yy, lt);
    b.hline(x + 1, x + half, y - h + yy, md);
  }
}

export function cactus(b: PixBuf, x: number, y: number, h: number) {
  const g = hex("#4d7a3a"),
    d = hex("#2f5228");
  b.rect(x, y - h, 2, h, g);
  b.rect(x + 1, y - h, 1, h, d);
  b.rect(x - 2, y - h * 0.6, 2, 1, g);
  b.rect(x - 2, y - h * 0.85, 1, h * 0.3, g);
  b.rect(x + 2, y - h * 0.45, 2, 1, d);
  b.rect(x + 3, y - h * 0.7, 1, h * 0.3, d);
}

export function rock(b: PixBuf, x: number, y: number, r: number, c: RGB) {
  b.disc(x, y, r + 0.5, outlineOf(c));
  b.disc(x, y, r, shade(c, 0.75));
  b.disc(x - r * 0.3, y - r * 0.3, r * 0.6, c);
  b.set(x - r * 0.5, y - r * 0.5, mix(c, [255, 255, 255], 0.4));
}

/** Painted mountain: lit west face, shadowed east face, optional snow cap. */
export function mountain(
  b: PixBuf,
  x: number,
  y: number,
  w: number,
  hgt: number,
  p: { lit: RGB; mid: RGB; dark: RGB; snow?: RGB; snowLine?: number; flat?: boolean },
) {
  const peakX = x + Math.round(w * 0.06);
  shadowBlob(b, x + w * 0.12, y, w * 0.55, Math.max(1, w * 0.12), 0.3);
  for (let yy = 0; yy <= hgt; yy++) {
    const t = yy / hgt;
    let half = t * w * 0.5;
    if (p.flat) half = Math.max(w * 0.2, half);
    const ly = y - hgt + yy;
    b.hline(peakX - half - 1, peakX + half + 1, ly, outlineOf(p.mid));
  }
  for (let yy = 1; yy <= hgt; yy++) {
    const t = yy / hgt;
    let half = t * w * 0.5;
    if (p.flat) half = Math.max(w * 0.2, half);
    const ly = y - hgt + yy;
    // west face lit, east face dark; a crease line runs from the peak down-right
    const crease = peakX + t * w * 0.12 + Math.sin(yy * 1.7) * 0.6;
    for (let xx = Math.round(peakX - half); xx <= Math.round(peakX + half); xx++) {
      let c = xx < crease ? p.lit : xx < crease + 1 ? p.mid : p.dark;
      if (xx < crease && (xx + yy) % 5 === 0 && t > 0.3) c = p.mid;
      if (p.snow && t < (p.snowLine ?? 0.3) + Math.sin(xx * 1.3) * 0.06)
        c = xx < crease ? p.snow : mix(p.snow, p.dark, 0.45);
      b.set(xx, ly, c);
    }
  }
}
