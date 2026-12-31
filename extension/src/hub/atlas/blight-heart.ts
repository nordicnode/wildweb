// Blight Heart map art (ADR-0079). A Blight Heart is a corrupted spore-heart:
// a lumpy two-lobed root mass that grows out of the ground, dark purple with a
// glowing magenta core, dripping goo and sending tendrils into the soil. A
// broken (cleansed) heart is the same mass gone grey, cracked and withered.
//
// Hearts are live data (their HP changes every pulse), so they are not painted
// into the cached terrain chunks: each look is baked once into a small RGBA
// sprite and shown as a marker over the map. One routine draws every size, in
// the map's sprite style (docs/ART.md): a 1 px dark tinted outline, four-tone
// ramps, light from the top left, flat fills with hard breaks.
import { hex, mix, PixBuf, type RGB } from "./pix";
import { outlineOf } from "./style";

export interface HeartArt {
  w: number;
  h: number;
  data: Uint8ClampedArray;
  /** The point on the ground the heart grows from, in sprite pixels. */
  anchorX: number;
  anchorY: number;
}

/** Sprite size of each look: Close is drawn at 40 art px per tile, so 44 px tall is 1.1 tiles. */
export const HEART_SIZE = {
  close: { w: 44, h: 46 },
  region: { w: 16, h: 17 },
  world: { w: 11, h: 11 },
} as const;
export type HeartLook = keyof typeof HEART_SIZE;

// The Blight mark's palette (pixel-icons, ADR-0057) extended to a four-tone ramp.
const LIVE = {
  ramp: [hex("#c58cff"), hex("#8a4fd6"), hex("#4e2a8a"), hex("#2c1252")] as const,
  core: [hex("#ffd2f6"), hex("#ff5ad8"), hex("#c0208e")] as const,
  goo: [hex("#b070f0"), hex("#6a2aa8"), hex("#3a145e")] as const,
  root: [hex("#7a3fb8"), hex("#4a2080")] as const,
};
const DEAD = {
  ramp: [hex("#c2bec8"), hex("#8e8a96"), hex("#625e6c"), hex("#403c4a")] as const,
  core: [hex("#a6a2ac"), hex("#7a7682"), hex("#55515e")] as const,
  goo: [hex("#9a96a2"), hex("#6e6a76"), hex("#4a4654")] as const,
  root: [hex("#7e7a86"), hex("#57535f")] as const,
};
const CRACK = hex("#221e2a");
const SOIL = hex("#1a0c24");

/** A tiny deterministic hash, so every heart of one look is drawn the same. */
function rnd(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** The body's lobes: [cx, cy, r] relative to the ground point, scaled by s. */
function lobes(s: number, broken: boolean): [number, number, number][] {
  const l: [number, number, number][] = [
    [0, -15 * s, 12.5 * s], // main bulb
    [-6.5 * s, -24 * s, 8 * s], // left lobe
    [6.5 * s, -24.5 * s, 7.5 * s], // right lobe
    [0, -6 * s, 9 * s], // base where it leaves the ground
  ];
  // A broken heart has lost its right lobe and sagged.
  if (broken) {
    l[2] = [7 * s, -21 * s, 5 * s];
    l[0] = [0, -14 * s, 12 * s];
  }
  return l;
}

function inLobes(L: [number, number, number][], x: number, y: number, grow = 0): boolean {
  for (const [cx, cy, r] of L) {
    const dx = x - cx;
    const dy = y - cy;
    if (dx * dx + dy * dy <= (r + grow) * (r + grow) + 0.3) return true;
  }
  return false;
}

/** The Close and Region looks: drawn at any scale s (1 = Close). */
function drawHeart(w: number, h: number, s: number, broken: boolean): HeartArt {
  const b = new PixBuf(w, h);
  const P = broken ? DEAD : LIVE;
  const gx = Math.floor(w / 2);
  const gy = h - Math.max(2, Math.round(3 * s));
  const outline = outlineOf(P.ramp[1]);
  const big = s >= 0.6;

  // Goo pool and shadow on the ground.
  b.ellipse(gx + 1, gy, 15 * s + 1, 3 * s + 0.5, SOIL, 0.45);
  if (!broken) b.ellipse(gx, gy, 11 * s, 2.2 * s, P.goo[2]);
  if (!broken && big) b.hline(gx - 7 * s, gx + 3 * s, gy - 1, P.goo[1]);

  // Tendrils: thick roots that arch out of the base and dive into the soil,
  // tapering as they go (outline pass, then fill pass).
  const roots = big ? 6 : 4;
  const rootPath = (k: number): [number, number, number][] => {
    const side = k % 2 === 0 ? -1 : 1;
    const tier = (k >> 1) / Math.max(1, (roots >> 1) - 1); // 0 near, 1 far
    const reach = ((4 + 12 * tier + 2 * rnd(k + 3)) * s + 1) * (broken ? 0.7 : 1);
    const rise = (1 + 3 * tier) * s;
    const x0 = gx + side * (6 + 1.5 * tier) * s;
    const y0 = gy - (1.5 + 4.5 * tier) * s;
    const n = Math.max(4, Math.round(reach * 1.4));
    const pts: [number, number, number][] = [];
    for (let t = 0; t <= n; t++) {
      const u = t / n;
      pts.push([
        x0 + side * reach * u,
        y0 - Math.sin(u * Math.PI * 0.7) * rise + u * u * (gy - y0 + rise + 1),
        (big ? 1.7 : 1.1) * (1 - u * 0.7) * (broken ? 0.8 : 1),
      ]);
    }
    return pts;
  };
  const paths = Array.from({ length: roots }, (_, k) => rootPath(k));
  for (const pts of paths) for (const [x, y, r] of pts) b.disc(x, y, r + 0.7, outline);
  for (const pts of paths)
    pts.forEach(([x, y, r], i) => {
      if (r < 0.9 || i > pts.length - 2) return;
      b.disc(x, y, r - 0.3, i < pts.length * 0.4 ? P.root[0] : P.root[1]);
    });

  // Body: outline, then four-tone shading lit from the top left.
  const L = lobes(s, broken);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const rx = x - gx;
      const ry = y - gy;
      if (ry > 0) continue;
      if (inLobes(L, rx, ry)) {
        // Light: distance from a light point up and to the left of each lobe.
        let best = 9;
        for (const [cx, cy, r] of L) {
          const d = Math.hypot(rx - (cx - r * 0.35), ry - (cy - r * 0.4)) / (r * 1.25);
          if (Math.hypot(rx - cx, ry - cy) <= r + 0.5) best = Math.min(best, d);
        }
        const tone = best < 0.38 ? 0 : best < 0.7 ? 1 : best < 0.95 ? 2 : 3;
        b.set(x, y, P.ramp[tone]!);
      } else if (inLobes(L, rx, ry, 1)) {
        b.set(x, y, outline);
      }
    }
  // Inner contour between the two upper lobes (the heart's cleft).
  if (big) {
    const cx = gx + L[1]![0] + L[1]![2] * 0.85;
    b.line(cx, gy + L[1]![1] - L[1]![2] * 0.7, cx + 1, gy + L[1]![1] + 1, P.ramp[3]);
  }

  // Veins: lines out from the core, glowing on a live heart, dark on a dead one.
  if (big) {
    const veins: [number, number, number, number][] = [
      [-3, -16, -10, -12],
      [-10, -12, -12, -7],
      [-2, -18, -6, -25],
      [-6, -25, -9, -29],
      [3, -17, 7, -23],
      [3, -14, 9, -10],
      [0, -11, -1, -5],
    ];
    for (const [ax, ay, bx, by] of veins) {
      const p0 = [gx + ax * s, gy + ay * s];
      const p1 = [gx + bx * s, gy + by * s];
      if (inLobes(L, ax * s, ay * s) && inLobes(L, bx * s, by * s))
        b.line(p0[0]!, p0[1]!, p1[0]!, p1[1]!, broken ? P.ramp[3] : P.core[2]);
    }
  }

  // Core: a glowing magenta seed (live) or a dull dead one (broken).
  const cx = gx;
  const cy = gy - 15 * s;
  if (!broken) {
    b.ellipse(cx, cy, 6 * s + 0.5, 6.5 * s + 0.5, P.core[2], 0.55);
    b.ellipse(cx, cy, 4.5 * s, 5 * s, P.core[2]);
    b.ellipse(cx, cy, 3.2 * s, 3.6 * s, P.core[1]);
    b.ellipse(cx - 0.8 * s, cy - 0.9 * s, 1.4 * s, 1.6 * s, P.core[0]);
  } else {
    b.ellipse(cx, cy, 4 * s, 4.5 * s, P.core[2]);
    b.ellipse(cx - 0.5 * s, cy - 0.5 * s, 2.4 * s, 2.8 * s, P.core[1]);
  }

  // Spore nodules on top of the lobes.
  if (big && !broken) {
    const nods: [number, number][] = [
      [-10, -24],
      [-4, -29],
      [6, -28],
      [11, -21],
    ];
    for (const [nx, ny] of nods) {
      // Raised bumps lit from the top left: a light cap over a shaded underside.
      b.set(gx + nx * s, gy + ny * s + 1, P.ramp[2]);
      b.set(gx + nx * s + 1, gy + ny * s + 1, P.ramp[2]);
      b.set(gx + nx * s, gy + ny * s, P.ramp[0]);
      b.set(gx + nx * s + 1, gy + ny * s, P.ramp[0]);
    }
  }

  // Goo drips down the sides of the bulb, each ending in a drop.
  if (!broken) {
    const drips: [number, number, number][] = big
      ? [
          [-11, -16, 7],
          [-7, -26, 5],
          [10, -14, 6],
          [5, -27, 4],
        ]
      : [
          [-4, -6, 3],
          [4, -5, 3],
        ];
    for (const [dx, dy, len] of drips) {
      const x = Math.round(gx + dx * s);
      let y = Math.round(gy + dy * s);
      // Start on the body's surface: walk out from the lobe until just inside its edge.
      while (y < gy && inLobes(L, x - gx, y - gy - 1, 0)) y--;
      const n = Math.max(2, Math.round(len * s));
      for (let k = 0; k < n; k++) b.set(x, y + k, k < n / 2 ? P.goo[0] : P.goo[1]);
      if (big) {
        b.set(x + 1, y + n - 1, P.goo[1]);
        b.set(x, y + n, P.goo[2]);
        b.set(x + 1, y + n, P.goo[2]);
      }
    }
  }

  // Broken: cracks through the body and shards on the ground.
  if (broken) {
    const crack: [number, number][] = [
      [1, -31],
      [-1, -26],
      [2, -21],
      [-1, -16],
      [2, -11],
      [0, -5],
    ];
    for (let k = 1; k < crack.length; k++) {
      const [ax, ay] = crack[k - 1]!;
      const [bx, by] = crack[k]!;
      if (inLobes(L, ax * s, ay * s) || k > 1)
        b.line(gx + ax * s, gy + ay * s, gx + bx * s, gy + by * s, CRACK);
    }
    if (big) {
      b.line(gx - 1 * s, gy - 18 * s, gx - 7 * s, gy - 14 * s, CRACK);
      b.line(gx + 2 * s, gy - 22 * s, gx + 7 * s, gy - 19 * s, CRACK);
      for (const [sx, sy] of [
        [-12, -1],
        [11, 0],
        [14, -2],
      ] as const) {
        b.rect(gx + sx * s, gy + sy * s, 2, 1, DEAD.ramp[1]);
        b.set(gx + sx * s, gy + sy * s - 1, DEAD.ramp[0]);
        b.set(gx + sx * s + 2, gy + sy * s, outline);
      }
    }
  }

  return { w, h, data: b.data, anchorX: gx + 0.5, anchorY: gy + 0.5 };
}

// The World look: a hand-set grid in the Blight mark's palette, readable at 2x.
const WORLD_ROWS = [
  "..k.....k..",
  ".kvk.k.kuk.",
  "kvuuktkuutk",
  "kvucccuuutk",
  "kuucmmcuttk",
  ".kucmmcutk.",
  ".kuuccuttk.",
  "..kuuuttk..",
  ".k.kuutk.k.",
  "kgk.kgk.kgk",
  ".kggggggk..",
];
function worldIcon(broken: boolean): HeartArt {
  const P = broken ? DEAD : LIVE;
  const colours: Record<string, RGB> = {
    k: outlineOf(P.ramp[1]),
    v: P.ramp[0],
    u: P.ramp[1],
    t: P.ramp[2],
    c: broken ? P.core[2] : P.core[1],
    m: broken ? P.core[1] : P.core[0],
    g: P.goo[1],
  };
  const { w, h } = HEART_SIZE.world;
  const b = new PixBuf(w, h);
  WORLD_ROWS.forEach((row, y) => {
    for (let x = 0; x < w; x++) {
      const c = colours[row[x] ?? "."];
      if (c) b.set(x, y, broken && row[x] === "g" ? mix(c, P.ramp[2], 0.5) : c);
    }
  });
  if (broken) {
    b.set(5, 3, CRACK);
    b.set(6, 4, CRACK);
    b.set(5, 5, CRACK);
    b.set(6, 6, CRACK);
  }
  return { w, h, data: b.data, anchorX: w / 2, anchorY: h - 1 };
}

/** The glow over a live heart's core, pulsed by the map: only its own pixels. */
export function heartGlow(look: Exclude<HeartLook, "world">): HeartArt {
  const { w, h } = HEART_SIZE[look];
  const s = look === "close" ? 1 : 0.36;
  const b = new PixBuf(w, h);
  const gx = Math.floor(w / 2);
  const gy = h - Math.max(2, Math.round(3 * s));
  const cy = gy - 15 * s;
  b.ellipse(gx, cy, 3.2 * s + 0.3, 3.6 * s + 0.3, LIVE.core[1]);
  b.ellipse(gx - 0.8 * s, cy - 0.9 * s, 1.6 * s + 0.2, 1.8 * s + 0.2, LIVE.core[0]);
  return { w, h, data: b.data, anchorX: gx + 0.5, anchorY: gy + 0.5 };
}

/** The baked sprite for one look of a heart. */
export function heartArt(look: HeartLook, broken: boolean): HeartArt {
  if (look === "world") return worldIcon(broken);
  const { w, h } = HEART_SIZE[look];
  return drawHeart(w, h, look === "close" ? 1 : 0.36, broken);
}

/** First row with an opaque pixel: where the HP bar sits above. */
export function heartTop(art: HeartArt): number {
  for (let y = 0; y < art.h; y++)
    for (let x = 0; x < art.w; x++) if (art.data[(y * art.w + x) * 4 + 3]! > 0) return y;
  return art.h;
}

/** Text for the map's hover line: what the heart is and its HP. */
export function heartHoverText(heart: { broken: boolean; label: string }): string {
  return heart.broken ? "Blight Heart (broken)" : `Blight Heart · ${heart.label} HP`;
}

/** HP bar geometry in screen pixels: constant size whatever the zoom. */
export const HEART_BAR = { w: 28, h: 5 } as const;
