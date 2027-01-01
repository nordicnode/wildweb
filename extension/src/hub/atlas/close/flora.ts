// Close-view scenery sprites (ADR-0049): trees, palms, pines, willows, bushes,
// rocks, crags, crystals, cacti, mushrooms, reeds and ferns, drawn at the
// creature sprites' density (one art pixel = one creature pixel), outlined
// and shaded like them. Each kind has a few seeded variants per biome, built
// once per worker and blitted by the chunk painter.
import type { BiomeId } from "@wildweb/shared";
import { hashString, mulberry, valueNoise } from "../noise";
import { hex, type RGB } from "../pix";
import type { Ramp } from "../style";
import { inPoly, Spr, type SprArt, segDist, toneOf } from "./spr";

const R = (a: string, b: string, c: string, d: string): Ramp => [hex(a), hex(b), hex(c), hex(d)];

export const LEAF = {
  jungle: R("#9ad45a", "#5fae3c", "#3a8034", "#23562b"),
  jungleDark: R("#74b64a", "#3f8e38", "#2a6631", "#17432a"),
  jungleLime: R("#c4e46c", "#8cc446", "#549c38", "#2f6a30"),
  swamp: R("#a6b466", "#728c4a", "#4c663e", "#2e4232"),
  highlands: R("#a8ca62", "#70a046", "#4a7838", "#2c4c2e"),
  autumn: R("#f0c060", "#d08a3a", "#a05a2c", "#6a3424"),
  pine: R("#78ac66", "#45804c", "#2c5c40", "#193a2e"),
  reef: R("#b8e272", "#78be4a", "#4a923a", "#2c6430"),
  palm: R("#b6dc6a", "#74b444", "#4a8a36", "#2c5e2c"),
  dry: R("#d0cc70", "#a4a24a", "#787a38", "#4c5028"),
  cave: R("#86c8aa", "#4e927e", "#30665c", "#1c403e"),
  heather: R("#d6a0d6", "#a670b0", "#7a4c8a", "#4c2e5e"),
} as const;

export const BARK = {
  brown: R("#a87a4e", "#7c5434", "#583a24", "#3a2418"),
  grey: R("#a09a90", "#78726a", "#56524e", "#383636"),
  palm: R("#c8a26a", "#9c7848", "#745634", "#4c3622"),
  dark: R("#7a6a64", "#56484a", "#3c3238", "#262026"),
} as const;

export const STONE = {
  grey: R("#c4c2ba", "#96948e", "#6c6b70", "#4a4954"),
  warm: R("#e0a070", "#bc7a4c", "#8e5636", "#623826"),
  dark: R("#8a82a4", "#625c7c", "#454060", "#2c2a42"),
  slate: R("#a8acb4", "#7e828e", "#5a5e6c", "#3c3e4c"),
} as const;

const SNOW: Ramp = R("#ffffff", "#e4ecf6", "#bccbe0", "#8e9fbc");
const MOSS: Ramp = R("#a6c862", "#76a046", "#507838", "#30502a");

type Rng = () => number;

const hash01 = (x: number, y: number): number => {
  let h = Math.imul(x * 374761393 + y * 668265263, 1274126177);
  h ^= h >>> 13;
  return ((Math.imul(h, 1103515245) >>> 0) % 1000) / 1000;
};

/** Light value for a pixel inside a round part: positive toward the top-left. */
function lit(x: number, y: number, cx: number, cy: number, r: number): number {
  return (-(x + 0.5 - cx) * 0.55 - (y + 0.5 - cy) * 0.85) / Math.max(1, r);
}

/** A lobed round mask: leafy scallops around the rim. */
function lobed(cx: number, cy: number, r: number, lobes: number, phase: number, ry = 1) {
  return (x: number, y: number): boolean => {
    const dx = x + 0.5 - cx;
    const dy = (y + 0.5 - cy) / ry;
    const d = Math.hypot(dx, dy);
    const a = Math.atan2(dy, dx);
    return d <= r * (1 + 0.09 * Math.cos(a * lobes + phase));
  };
}

/** Leaf texture: small chevrons, lit on the light side, deep on the shadow side. */
function leafMarks(s: Spr, id: number, cx: number, cy: number, r: number, rng: Rng, step = 4) {
  const ramp = s.ramp(id);
  const ox = Math.floor(rng() * step);
  for (let y = Math.floor(cy - r); y <= cy + r; y += step)
    for (let x = Math.floor(cx - r) + ox + ((y / step) % 2 ? 2 : 0); x <= cx + r; x += step) {
      const jx = x + Math.floor(rng() * 2);
      const jy = y + Math.floor(rng() * 2);
      if (s.partAt(jx, jy) !== id || s.partAt(jx + 2, jy + 1) !== id) continue;
      const v = lit(jx, jy, cx, cy, r);
      if (v > 0.25) {
        s.put(jx, jy + 1, ramp[0]);
        s.put(jx + 1, jy, ramp[0]);
        if (v > 0.55) s.put(jx + 2, jy + 1, ramp[0]);
      } else if (v < -0.2) {
        s.put(jx, jy, ramp[3]);
        s.put(jx + 1, jy + 1, ramp[3]);
      } else if (rng() < 0.5) {
        s.put(jx, jy + 1, ramp[2]);
        s.put(jx + 1, jy, ramp[2]);
      }
    }
}

interface Cluster {
  x: number;
  y: number;
  r: number;
}

/** A canopy of leaf clusters around (cx, cy), back (top) to front (bottom). */
export function canopy(
  s: Spr,
  rng: Rng,
  leaf: Ramp,
  cx: number,
  cy: number,
  hw: number,
  hh: number,
  n: number,
) {
  // Interior mass in the shadow tones so gaps between clusters never show sky.
  s.part_(
    leaf,
    cx - hw,
    cy - hh,
    cx + hw,
    cy + hh,
    (x, y) => ((x + 0.5 - cx) / (hw * 0.86)) ** 2 + ((y + 0.5 - cy) / (hh * 0.8)) ** 2 <= 1,
    (x, y) => (lit(x, y, cx, cy, hw) > 0.3 ? 1 : 2),
  );
  const cl: Cluster[] = [];
  const rows = n >= 7 ? 3 : 2;
  let left = n;
  for (let row = 0; row < rows; row++) {
    const k = row === rows - 1 ? left : Math.max(1, Math.round(n / rows) - (row === 0 ? 1 : 0));
    left -= k;
    const t = row / (rows - 1);
    const y = cy - hh * 0.42 + t * hh * 0.78;
    const span = hw * (row === 0 ? 0.55 : row === rows - 1 ? 0.62 : 0.78);
    for (let i = 0; i < k; i++) {
      const u = k === 1 ? 0 : (i / (k - 1)) * 2 - 1;
      cl.push({
        x: cx + u * span + (rng() - 0.5) * 3,
        y: y + (rng() - 0.5) * 3 + Math.abs(u) * hh * 0.08,
        r: Math.min(hw, hh) * (0.5 + rng() * 0.14) * (row === 0 ? 0.9 : 1),
      });
    }
  }
  cl.sort((a, b) => a.y - b.y);
  const ids: number[] = [];
  for (const c of cl) {
    const lobes = 6 + Math.floor(rng() * 3);
    const ph = rng() * 6;
    const m = lobed(c.x, c.y, c.r, lobes, ph, 0.9);
    const id = s.part_(
      leaf,
      c.x - c.r - 2,
      c.y - c.r - 2,
      c.x + c.r + 2,
      c.y + c.r + 2,
      m,
      (x, y) => {
        const L = lit(x, y, c.x, c.y, c.r);
        const G = lit(x, y, cx, cy, Math.max(hw, hh));
        const n2 = (valueNoise(x / 3, y / 3, 77) - 0.5) * 0.25;
        return toneOf(0.62 * L + 0.42 * G - 0.12 + n2);
      },
    );
    ids.push(id);
  }
  cl.forEach((c, i) => {
    leafMarks(s, ids[i]!, c.x, c.y, c.r, rng);
  });
  return cl;
}

function trunk(
  s: Spr,
  bark: Ramp,
  ax: number,
  ay: number,
  top: number,
  tw: number,
  flare: number,
  lean = 0,
): void {
  const H = ay - top;
  s.part_(
    bark,
    ax - tw - flare - 2,
    top,
    ax + tw + flare + 2,
    ay,
    (x, y) => {
      const t = (ay - y) / Math.max(1, H); // 0 at the base
      const c = ax + lean * t;
      const half = tw / 2 + (t < 0.25 ? (1 - t / 0.25) ** 2 * flare : 0);
      return y >= top && y <= ay && Math.abs(x + 0.5 - c) <= half;
    },
    (x, y) => {
      const t = (ay - y) / Math.max(1, H);
      const c = ax + lean * t;
      const u = (x + 0.5 - c) / Math.max(1, tw / 2);
      // Bark: vertical grain lines, light on the left.
      const grain = (x * 7 + Math.floor(y / 5) * 3) % 5 === 0 && y % 4 !== 0;
      const base = u < -0.45 ? 0 : u < 0.15 ? 1 : u < 0.7 ? 2 : 3;
      return grain ? Math.min(3, base + 1) : base;
    },
  );
}

/** The canopy shades the trunk just below it. */
function shadeTrunkTop(s: Spr, trunkId: number, bark: Ramp, ax: number, tw: number): void {
  for (let x = Math.floor(ax - tw); x <= ax + tw; x++) {
    let y = 0;
    while (y < s.h && s.partAt(x, y) !== trunkId) y++;
    if (y >= s.h || y === 0 || s.partAt(x, y - 1) < 0) continue;
    s.put(x, y, bark[3]);
    s.put(x, y + 1, bark[2]);
    if ((x & 1) === 0) s.put(x, y + 2, bark[2]);
  }
}

// ---------- kinds ----------

export function broadleaf(
  rng: Rng,
  leaf: Ramp,
  bark: Ramp,
  size: number,
  opts: { bloom?: RGB; fruit?: RGB; buttress?: boolean } = {},
): SprArt {
  const hw = Math.round(16 + size * 10 + rng() * 4);
  const hh = Math.round(hw * (0.72 + rng() * 0.12));
  const trunkH = Math.round(10 + size * 6 + rng() * 4);
  const w = hw * 2 + 20;
  const h = hh * 2 + trunkH + 14;
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 4;
  const cy = ay - trunkH - hh * 0.8;
  const tw = Math.round(5 + size * 2);
  trunk(s, bark, ax, ay, Math.round(cy), tw, opts.buttress ? 5 : 2.5, (rng() - 0.5) * 3);
  // Roots: two short flares at the base.
  for (const side of [-1, 1]) {
    const rx = ax + side * (tw / 2 + 1);
    s.part_(
      bark,
      rx - 5,
      ay - 4,
      rx + 5,
      ay,
      (x, y) =>
        segDist(x + 0.5, y + 0.5, rx, ay - 3, rx + side * (opts.buttress ? 6 : 4), ay) <= 1.3,
      () => (side < 0 ? 1 : 2),
    );
  }
  const cl = canopy(s, rng, leaf, ax, cy, hw, hh, hw > 26 ? 8 : 6);
  shadeTrunkTop(s, 0, bark, ax, tw);
  const dots = opts.bloom ?? opts.fruit;
  if (dots) {
    const lite: RGB = [
      Math.min(255, dots[0] + 70),
      Math.min(255, dots[1] + 70),
      Math.min(255, dots[2] + 70),
    ];
    for (const c of cl)
      for (let i = 0; i < (opts.bloom ? 3 : 1); i++) {
        const x = Math.round(c.x - c.r * 0.5 + rng() * c.r);
        const y = Math.round(c.y - c.r * 0.5 + rng() * c.r * 0.9);
        if (!s.has(x, y) || !s.has(x + 1, y + 1)) continue;
        s.put(x, y, lite);
        s.put(x + 1, y, dots);
        s.put(x, y + 1, dots);
        s.put(x + 1, y + 1, [dots[0] * 0.6, dots[1] * 0.6, dots[2] * 0.6]);
      }
  }
  return s.finish(ax, ay, Math.round(tw / 2 + 4));
}

export function bush(rng: Rng, leaf: Ramp, size: number, bloom?: RGB): SprArt {
  const hw = Math.round(8 + size * 5 + rng() * 3);
  const hh = Math.round(hw * (0.62 + rng() * 0.1));
  const w = hw * 2 + 8;
  const h = hh * 2 + 8;
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 3;
  const cy = ay - hh;
  const n = hw > 12 ? 4 : 3;
  const cl: Cluster[] = [];
  for (let i = 0; i < n; i++) {
    const u = (i / (n - 1)) * 2 - 1;
    cl.push({
      x: ax + u * hw * 0.5,
      y: cy + (i % 2 ? -hh * 0.25 : hh * 0.15),
      r: hh * (0.7 + rng() * 0.2),
    });
  }
  cl.sort((a, b) => a.y - b.y);
  for (const c of cl) {
    const id = s.part_(
      leaf,
      c.x - c.r - 2,
      c.y - c.r - 2,
      c.x + c.r + 2,
      Math.min(ay, c.y + c.r + 2),
      (x, y) => y <= ay && lobed(c.x, c.y, c.r, 6, rng() * 6)(x, y),
      (x, y) => toneOf(0.6 * lit(x, y, c.x, c.y, c.r) + 0.4 * lit(x, y, ax, cy, hw) - 0.1),
    );
    leafMarks(s, id, c.x, c.y, c.r, rng, 4);
  }
  if (bloom)
    for (const c of cl) {
      const x = Math.round(c.x - c.r * 0.3 + rng() * c.r * 0.5);
      const y = Math.round(c.y - c.r * 0.4 + rng() * c.r * 0.5);
      if (s.has(x, y) && s.has(x + 1, y)) {
        s.put(x, y, bloom);
        s.put(x + 1, y, [bloom[0] * 0.75, bloom[1] * 0.75, bloom[2] * 0.75]);
        s.put(x, y - 1, [
          Math.min(255, bloom[0] + 60),
          Math.min(255, bloom[1] + 60),
          Math.min(255, bloom[2] + 60),
        ]);
      }
    }
  return s.finish(ax, ay, hw - 2);
}

export function palm(rng: Rng, leaf: Ramp, bark: Ramp, size: number): SprArt {
  const H = Math.round(34 + size * 12 + rng() * 6);
  const lean = (rng() < 0.5 ? -1 : 1) * (5 + rng() * 7);
  const w = 80;
  const h = H + 30;
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 3;
  const crown = { x: ax + lean, y: ay - H };
  // Curved, ringed trunk.
  const tx = (t: number) => ax + lean * t * t;
  s.part_(
    bark,
    ax - 12,
    crown.y,
    ax + 22,
    ay,
    (x, y) => {
      const t = (ay - y) / H;
      if (t < 0 || t > 1) return false;
      const half = 2.6 - t * 0.9 + (t < 0.08 ? (0.08 - t) * 20 : 0);
      return Math.abs(x + 0.5 - tx(t)) <= half;
    },
    (x, y) => {
      const t = (ay - y) / H;
      const u = x + 0.5 - tx(t);
      const ring = (ay - y) % 4 === 0;
      return ring ? 2 + (u > 0 ? 1 : 0) : u < -0.8 ? 0 : u < 0.8 ? 1 : 2;
    },
  );
  // Fronds: back ones first (pointing up), front ones last (drooping).
  const n = 8 + Math.floor(rng() * 2);
  const fr: { a: number; L: number }[] = [];
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    fr.push({
      a: -Math.PI * 1.08 + u * Math.PI * 1.16 + (rng() - 0.5) * 0.2,
      L: 17 + size * 6 + rng() * 5,
    });
  }
  fr.sort((p, q) => Math.abs(p.a + Math.PI / 2) - Math.abs(q.a + Math.PI / 2));
  fr.reverse();
  fr.sort((p, q) => Math.sin(p.a) - Math.sin(q.a));
  for (const f of fr) {
    const pts: [number, number][] = [];
    for (let k = 0; k <= 12; k++) {
      const t = k / 12;
      pts.push([
        crown.x + Math.cos(f.a) * f.L * t,
        crown.y + Math.sin(f.a) * f.L * t * 0.75 + t * t * f.L * 0.6,
      ]);
    }
    const near = (x: number, y: number) => {
      let best = 1e9;
      let side = 0;
      let tt = 0;
      for (let k = 0; k < 12; k++) {
        const [x0, y0] = pts[k]!;
        const [x1, y1] = pts[k + 1]!;
        const d = segDist(x + 0.5, y + 0.5, x0, y0, x1, y1);
        if (d < best) {
          best = d;
          side = (x1 - x0) * (y + 0.5 - y0) - (y1 - y0) * (x + 0.5 - x0);
          tt = (k + 0.5) / 12;
        }
      }
      // "lower" is the side facing the ground.
      const lower = Math.cos(f.a) >= 0 ? side > 0 : side < 0;
      return { best, lower, tt };
    };
    s.part_(
      leaf,
      crown.x - f.L - 4,
      crown.y - f.L,
      crown.x + f.L + 4,
      crown.y + f.L,
      (x, y) => {
        const { best, lower, tt } = near(x, y);
        const wdt = 0.7 + 3.4 * Math.sin(Math.PI * Math.min(1, tt * 1.1));
        // Leaflets: the lower edge is notched.
        const notch = lower && Math.floor(tt * 16) % 2 === 1 ? 0.5 : 1;
        return best <= wdt * 0.62 * notch;
      },
      (x, y) => {
        const { best, lower, tt } = near(x, y);
        if (best < 0.55) return 2;
        if (!lower) return tt < 0.5 || Math.sin(f.a) < 0 ? 0 : 1;
        return tt > 0.7 ? 3 : 2;
      },
    );
  }
  // Coconuts under the crown.
  const nut: Ramp = R("#b08a52", "#7a5630", "#583c22", "#3a2614");
  for (let i = 0; i < 2 + Math.floor(rng() * 2); i++) {
    const nx = crown.x - 2 + i * 2.5;
    const ny = crown.y + 3;
    s.part_(
      nut,
      nx - 2,
      ny - 2,
      nx + 2,
      ny + 2,
      (x, y) => Math.hypot(x + 0.5 - nx, y + 0.5 - ny) <= 1.6,
      (x, y) => (x < nx - 0.5 && y < ny ? 0 : 2),
    );
  }
  return s.finish(ax, ay, 4);
}

export function pine(rng: Rng, leaf: Ramp, bark: Ramp, size: number, snow: boolean): SprArt {
  const H = Math.round(40 + size * 14 + rng() * 8);
  const hw = Math.round(H * (0.3 + rng() * 0.05));
  const w = hw * 2 + 10;
  const h = H + 12;
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 3;
  const trunkH = 7;
  trunk(s, bark, ax, ay, ay - trunkH - 4, 4, 1.5);
  const tiers = 4;
  const bottom = ay - trunkH;
  const top = ay - H;
  for (let k = 0; k < tiers; k++) {
    // k = 0 is the lowest (drawn first, so upper tiers overlap it).
    const t0 = k / tiers;
    const yb = Math.round(bottom - (bottom - top) * t0 * 0.82);
    const yt = Math.round(top + (bottom - top) * (k === tiers - 1 ? 0 : 0.08 * (tiers - 1 - k)));
    const half = hw * (1 - t0 * 0.62);
    const teeth = 3 + (tiers - k);
    const id = s.part_(
      leaf,
      ax - half - 2,
      yt,
      ax + half + 2,
      yb + 2,
      (x, y) => {
        const u = (x + 0.5 - ax) / half; // -1..1
        const tt = (y + 0.5 - yt) / Math.max(1, yb - yt); // 0 top .. 1 bottom
        if (tt < 0 || Math.abs(u) > tt * 1.02) return false;
        // Saw-toothed bottom edge.
        const saw = Math.abs((((u + 1) * teeth) % 2) - 1);
        return y <= yb - saw * 2 + 1;
      },
      (x, y) => {
        const u = (x + 0.5 - ax) / half;
        const tt = (y + 0.5 - yt) / Math.max(1, yb - yt);
        const v = -u * 0.9 - (tt - 0.5) * 0.7 + (valueNoise(x / 2.5, y / 2.5, 5) - 0.5) * 0.3;
        return toneOf(v);
      },
    );
    // Needle marks: short diagonal strokes.
    const ramp = s.ramp(id);
    for (let y = yt + 3; y < yb - 1; y += 3)
      for (let x = Math.round(ax - half); x < ax + half; x += 4) {
        const xx = x + ((y / 3) % 2 ? 2 : 0);
        if (s.partAt(xx, y) !== id || s.partAt(xx + 1, y + 1) !== id) continue;
        const left = xx < ax;
        s.put(xx, y, left ? ramp[0] : ramp[3]);
        s.put(xx + (left ? -1 : 1), y + 1, left ? ramp[0] : ramp[3]);
      }
    if (snow)
      for (let x = Math.round(ax - half); x <= ax + half; x++) {
        let y = yt;
        while (y < yb && s.partAt(x, y) !== id) y++;
        if (y >= yb) continue;
        const depth = 1 + ((x * 13) % 3 === 0 ? 1 : 0);
        for (let d = 0; d < depth; d++) s.mark(x, y + d, x < ax ? SNOW[0] : SNOW[2]);
      }
  }
  return s.finish(ax, ay, 4);
}

export function willow(rng: Rng, leaf: Ramp, bark: Ramp, size: number): SprArt {
  const hw = Math.round(18 + size * 8 + rng() * 4);
  const hh = Math.round(hw * 0.6);
  const trunkH = 16 + Math.round(size * 4);
  const w = hw * 2 + 14;
  const h = hh * 2 + trunkH + 12;
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 3;
  const cy = ay - trunkH - hh * 0.6;
  trunk(s, bark, ax, ay, Math.round(cy), 6, 3, (rng() - 0.5) * 4);
  canopy(s, rng, leaf, ax, cy, hw, hh, 6);
  // Hanging curtain: strands from under the canopy.
  for (let x = Math.round(ax - hw * 0.9); x <= ax + hw * 0.9; x += 3) {
    let y = Math.round(cy);
    while (y < h - 1 && s.has(x, y + 1)) y++;
    const len = Math.round(6 + rng() * (trunkH - 4) * 0.8 + (1 - Math.abs(x - ax) / hw) * 4);
    const x0 = x;
    s.part_(
      leaf,
      x0 - 1,
      y - 2,
      x0 + 2,
      y + len,
      (xx, yy) =>
        yy >= y - 2 && yy <= y + len && (xx === x0 || (xx === x0 + 1 && yy < y + len - 2)),
      (xx, yy) => (xx === x0 ? (yy < y + 2 ? 1 : 2) : 1),
    );
  }
  return s.finish(ax, ay, 5);
}

export function deadTree(rng: Rng, bark: Ramp, size: number): SprArt {
  const H = Math.round(34 + size * 10 + rng() * 6);
  const w = 60;
  const h = H + 8;
  const s = new Spr(w, h, SK);
  const ax = 30;
  const ay = h - 3;
  trunk(s, bark, ax, ay, ay - H + 6, 5, 3, (rng() - 0.5) * 4);
  const branches: [number, number, number, number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const y0 = ay - H * (0.45 + i * 0.13);
    const side = i % 2 ? 1 : -1;
    const len = 8 + rng() * 8;
    branches.push([ax, y0, ax + side * len, y0 - len * (0.5 + rng() * 0.5), i < 2 ? 1.6 : 1.1]);
  }
  for (const [x0, y0, x1, y1, r] of branches)
    s.part_(
      bark,
      Math.min(x0, x1) - 3,
      Math.min(y0, y1) - 3,
      Math.max(x0, x1) + 3,
      Math.max(y0, y1) + 3,
      (x, y) => segDist(x + 0.5, y + 0.5, x0, y0, x1, y1) <= r,
      (x) => (x < x1 && x1 < x0 ? 1 : 2),
    );
  return s.finish(ax, ay, 4);
}

export function rock(rng: Rng, stone: Ramp, size: number, moss: boolean): SprArt {
  const n = size > 0.6 ? 3 : size > 0.2 ? 2 : 1;
  const base = 5 + size * 7;
  const w = Math.round(base * 5 + 8);
  const h = Math.round(base * 2.6 + 8);
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 3;
  const lumps: Cluster[] = [];
  for (let i = 0; i < n; i++) {
    const r = base * (i === 0 ? 1 : 0.6 + rng() * 0.2);
    lumps.push({
      x: ax + (i === 0 ? 0 : (i === 1 ? -1 : 1) * base * (0.9 + rng() * 0.3)),
      y: ay - r * 0.62,
      r,
    });
  }
  lumps.sort((a, b) => b.r - a.r);
  // The biggest lump at the back, smaller ones in front.
  for (const L of lumps) {
    const id = s.part_(
      stone,
      L.x - L.r - 2,
      L.y - L.r,
      L.x + L.r + 2,
      ay,
      (x, y) => y <= ay && lobed(L.x, L.y, L.r, 5, L.x, 0.78)(x, y),
      (x, y) => toneOf(lit(x, y, L.x, L.y - L.r * 0.2, L.r) * 1.1 - 0.05),
    );
    const ramp = s.ramp(id);
    // A crack and a couple of pits.
    const cx = Math.round(L.x + L.r * 0.15);
    for (let k = 0; k < Math.round(L.r * 0.6); k++)
      s.mark(cx + (k % 3 === 2 ? 1 : 0), Math.round(L.y - L.r * 0.3 + k), ramp[3]);
    s.mark(Math.round(L.x - L.r * 0.4), Math.round(L.y), ramp[2]);
    if (moss)
      for (let x = Math.round(L.x - L.r); x <= L.x + L.r * 0.4; x++) {
        let y = Math.round(L.y - L.r);
        while (y < ay && s.partAt(x, y) !== id) y++;
        if (y >= ay) continue;
        s.mark(x, y, MOSS[x % 3 === 0 ? 0 : 1]);
        if (x % 2 === 0) s.mark(x, y + 1, MOSS[2]);
      }
  }
  return s.finish(ax, ay, Math.round(base));
}

/**
 * A rock formation (replaces the Region view's mountain glyph up close): a
 * cluster of faceted peaks, back ones taller, each with a lit left face and a
 * shadowed right face split at its ridge, strata, and optional snow caps;
 * mesas have flat banded tops, spires are single tall needles.
 */
export function crag(
  rng: Rng,
  stone: Ramp,
  size: number,
  opts: { snow?: boolean; mesa?: boolean; spire?: boolean } = {},
): SprArt {
  const W = Math.round((opts.spire ? 16 : 44) + size * (opts.spire ? 8 : 34) + rng() * 8);
  const H = Math.round(
    opts.spire ? W * (2 + rng() * 0.6) : opts.mesa ? W * 0.46 : W * (0.7 + rng() * 0.2),
  );
  const w = W + 16;
  const h = H + 12;
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 3;
  const n = opts.spire ? 1 : opts.mesa ? (rng() < 0.45 ? 2 : 1) : 3 + Math.floor(rng() * 2);
  const peaks: { x: number; top: number; hw: number }[] = [];
  for (let i = 0; i < n; i++) {
    const u = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
    const tall = 1 - Math.abs(u) * 0.38 + (rng() - 0.5) * 0.12;
    peaks.push({
      x: ax + u * W * (opts.mesa ? 0.22 : 0.3) + (rng() - 0.5) * 4,
      top: ay - H * (opts.mesa && i > 0 ? tall * 0.8 : tall),
      hw: (W / 2) * (n === 1 ? 1 : opts.mesa ? 0.7 : 0.55 + rng() * 0.12),
    });
  }
  // Back (tallest) first; nearer, lower peaks overlap them.
  peaks.sort((p, q) => p.top - q.top);
  const snowLine = (p: { top: number }) => p.top + (ay - p.top) * (0.3 + rng() * 0.08);
  for (const p of peaks) {
    const ridgeX = p.x + (rng() - 0.5) * p.hw * 0.3;
    const poly: [number, number][] = opts.mesa
      ? [
          [p.x - p.hw, ay],
          [p.x - p.hw * 0.8, p.top + 3],
          [p.x - p.hw * 0.6, p.top],
          [p.x + p.hw * 0.6, p.top],
          [p.x + p.hw * 0.85, p.top + 4],
          [p.x + p.hw, ay],
        ]
      : [
          [p.x - p.hw, ay],
          [p.x - p.hw * 0.55, p.top + (ay - p.top) * (0.45 + rng() * 0.1)],
          [p.x - p.hw * 0.25, p.top + (ay - p.top) * 0.18],
          [ridgeX, p.top],
          [p.x + p.hw * 0.3, p.top + (ay - p.top) * (0.25 + rng() * 0.1)],
          [p.x + p.hw * 0.6, p.top + (ay - p.top) * 0.5],
          [p.x + p.hw, ay],
        ];
    const sl = snowLine(p);
    const id = s.part_(
      stone,
      p.x - p.hw - 1,
      p.top - 1,
      p.x + p.hw + 1,
      ay,
      // Rough edges: the silhouette is jittered so faces read as broken rock.
      (x, y) => inPoly(x + 0.5 + (valueNoise(x / 2, y / 3, 13) - 0.5) * 3, y + 0.5, poly),
      (x, y) => {
        const t = (ay - y) / Math.max(1, ay - p.top); // 0 base .. 1 top
        // The ridge runs from the peak down to the right of the centre.
        const rx = ridgeX + (1 - t) * p.hw * 0.25;
        const lit = opts.mesa ? x < p.x - p.hw * 0.35 : x < rx;
        let tone = lit ? (x < rx - p.hw * 0.45 ? 1 : 0) : x > rx + p.hw * 0.4 ? 3 : 2;
        if (opts.mesa && y < p.top + 3) tone = 0;
        if (t < 0.12 && tone < 2) tone += 1;
        return tone;
      },
    );
    const ramp = s.ramp(id);
    // Chips: small lit and dark flakes across the faces.
    for (let y = Math.round(p.top) + 3; y < ay - 2; y += 3)
      for (let x = Math.round(p.x - p.hw) + ((y / 3) % 2 ? 1 : 3); x < p.x + p.hw; x += 5) {
        if (s.partAt(x, y) !== id || s.partAt(x + 1, y + 1) !== id || hash01(x, y) > 0.55) continue;
        const litSide = x < ridgeX;
        s.put(x, y, litSide ? ramp[0] : ramp[3]);
        s.put(x + 1, y + 1, litSide ? ramp[1] : ramp[3]);
      }
    // Strata (mesas) or cracks running down the faces.
    if (opts.mesa) {
      for (let y = Math.round(p.top) + 5; y < ay - 1; y += 4)
        for (let x = Math.round(p.x - p.hw); x <= p.x + p.hw; x++)
          if (s.partAt(x, y) === id && valueNoise(x / 6, y / 2, 31) > 0.35)
            s.put(x, y, x < p.x - p.hw * 0.35 ? ramp[1] : ramp[3]);
    } else
      for (let k = 0; k < 3; k++) {
        let x = Math.round(ridgeX + (k - 1) * p.hw * 0.4);
        for (let y = Math.round(p.top + (ay - p.top) * (0.3 + k * 0.1)); y < ay - 2; y += 1) {
          if (s.partAt(x, y) === id) s.put(x, y, ramp[3]);
          if (y % 3 === 0) x += k === 0 ? -1 : 1;
          if (valueNoise(x, y, 77) > 0.8) break;
        }
      }
    if (opts.snow && !opts.mesa)
      for (let y = Math.round(p.top); y < sl + 3; y++)
        for (let x = Math.round(p.x - p.hw); x <= p.x + p.hw; x++) {
          if (s.partAt(x, y) !== id) continue;
          const edge = sl + (valueNoise(x / 2.5, 3, 11) - 0.5) * 7 + (x % 4 === 0 ? 2 : 0);
          if (y > edge) continue;
          const rx = ridgeX + (1 - (ay - y) / (ay - p.top)) * p.hw * 0.25;
          s.put(x, y, SNOW[x < rx ? (x < rx - p.hw * 0.4 ? 1 : 0) : 2]);
        }
  }
  return s.finish(ax, ay, Math.round(W / 2));
}

export function crystals(rng: Rng, glass: Ramp, size: number): SprArt {
  const n = 3 + Math.floor(rng() * 3);
  const H = 14 + size * 14;
  const w = Math.round(H * 1.8 + 10);
  const h = Math.round(H + 10);
  const s = new Spr(w, h, SK);
  const ax = Math.round(w / 2);
  const ay = h - 3;
  const shards: { x: number; h: number; lean: number; wd: number }[] = [];
  for (let i = 0; i < n; i++) {
    const u = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
    shards.push({
      x: ax + u * H * 0.42,
      h: H * (1 - Math.abs(u) * 0.45) * (0.8 + rng() * 0.25),
      lean: u * 0.35 + (rng() - 0.5) * 0.15,
      wd: 2.4 + rng() * 1.6 + size,
    });
  }
  // Tallest at the back.
  shards.sort((a, b) => b.h - a.h);
  for (const sh of shards) {
    const tipX = sh.x + sh.lean * sh.h;
    const tipY = ay - sh.h;
    const poly: [number, number][] = [
      [sh.x - sh.wd, ay],
      [sh.x - sh.wd + sh.lean * sh.h * 0.8, ay - sh.h * 0.78],
      [tipX, tipY],
      [sh.x + sh.wd + sh.lean * sh.h * 0.8, ay - sh.h * 0.78],
      [sh.x + sh.wd, ay],
    ];
    s.part_(
      glass,
      sh.x - sh.wd - 2 + Math.min(0, sh.lean * sh.h),
      tipY - 1,
      sh.x + sh.wd + 2 + Math.max(0, sh.lean * sh.h),
      ay,
      (x, y) => inPoly(x + 0.5, y + 0.5, poly),
      (x, y) => {
        const t = (ay - y) / sh.h;
        const c = sh.x + sh.lean * sh.h * t;
        const u = x + 0.5 - c;
        return u < -sh.wd * 0.35 ? 0 : u < 0.6 ? 1 : u < sh.wd * 0.6 ? 2 : 3;
      },
    );
    // Bright glint along the lit facet.
    for (let k = 2; k < sh.h * 0.6; k += 1) {
      const y = Math.round(ay - k);
      const x = Math.round(sh.x - sh.wd * 0.3 + sh.lean * k);
      if (k % 5 !== 0) s.mark(x, y, [240, 255, 255]);
    }
  }
  return s.finish(ax, ay, Math.round(H * 0.6));
}

export function cactus(rng: Rng, size: number): SprArt {
  const g = R("#9ccc6a", "#5e9a48", "#3e7238", "#264a2a");
  const H = Math.round(18 + size * 10 + rng() * 4);
  const w = 34;
  const h = H + 8;
  const s = new Spr(w, h, SK);
  const ax = 17;
  const ay = h - 3;
  const col = (x0: number, y0: number, y1: number, r: number) =>
    s.part_(
      g,
      x0 - r - 1,
      y0 - r,
      x0 + r + 1,
      y1,
      (x, y) =>
        y <= y1 &&
        (y >= y0 ? Math.abs(x + 0.5 - x0) <= r : Math.hypot(x + 0.5 - x0, y + 0.5 - y0) <= r),
      (x) => {
        const u = (x + 0.5 - x0) / r;
        const rib = Math.round(u * 2) === 0 && Math.abs(u) > 0.2;
        return u < -0.4 ? 0 : rib ? 2 : u < 0.4 ? 1 : 2;
      },
    );
  // Arms first (behind the stem), then the stem.
  for (const side of [-1, 1]) {
    if (rng() < 0.25) continue;
    const ay0 = ay - H * (0.35 + rng() * 0.2);
    const axx = ax + side * 6;
    s.part_(
      g,
      Math.min(ax, axx) - 1,
      ay0 - 2,
      Math.max(ax, axx) + 1,
      ay0 + 2,
      (x, y) =>
        Math.abs(y + 0.5 - ay0) <= 2 && (side < 0 ? x >= axx && x <= ax : x <= axx && x >= ax),
      () => 2,
    );
    col(axx, ay0 - 7 - rng() * 4, ay0 + 1, 2.2);
  }
  col(ax, ay - H + 3, ay, 3.4);
  if (rng() < 0.4) {
    s.put(ax, ay - H, hex("#ff9ab8"));
    s.put(ax - 1, ay - H + 1, hex("#e2607e"));
    s.put(ax + 1, ay - H + 1, hex("#e2607e"));
  }
  return s.finish(ax, ay, 4);
}

export function mushrooms(rng: Rng, cap: Ramp, size: number): SprArt {
  const n = 2 + Math.floor(rng() * 2);
  const w = 40;
  const h = 30 + Math.round(size * 10);
  const s = new Spr(w, h, SK);
  const ax = 20;
  const ay = h - 3;
  const stem: Ramp = R("#f4ecd8", "#d8ccb0", "#a89a86", "#6e665e");
  const list: Cluster[] = [];
  for (let i = 0; i < n; i++)
    list.push({
      x: ax + (i - (n - 1) / 2) * 8 + (rng() - 0.5) * 3,
      y: ay - (8 + rng() * 6 + size * 8) * (i === 1 ? 1.3 : 1),
      r: 4 + rng() * 2 + size * 3,
    });
  list.sort((a, b) => a.y - b.y);
  for (const m of list) {
    s.part_(
      stem,
      m.x - 2,
      m.y,
      m.x + 2,
      ay,
      (x, y) => y >= m.y && Math.abs(x + 0.5 - m.x) <= 1.6,
      (x) => (x + 0.5 < m.x ? 1 : 2),
    );
    const id = s.part_(
      cap,
      m.x - m.r - 1,
      m.y - m.r,
      m.x + m.r + 1,
      m.y + 2,
      (x, y) =>
        y <= m.y + 1 &&
        ((x + 0.5 - m.x) / m.r) ** 2 + ((y + 0.5 - m.y - 1) / (m.r * 0.8)) ** 2 <= 1,
      (x, y) => toneOf(lit(x, y, m.x, m.y - m.r * 0.3, m.r) * 1.2 + 0.1),
    );
    const ramp = s.ramp(id);
    s.mark(Math.round(m.x - m.r * 0.4), Math.round(m.y - m.r * 0.4), [255, 250, 230]);
    s.mark(Math.round(m.x + m.r * 0.3), Math.round(m.y - m.r * 0.2), ramp[0]);
  }
  return s.finish(ax, ay, 6);
}

export function reeds(rng: Rng, leaf: Ramp): SprArt {
  const w = 30;
  const h = 34;
  const s = new Spr(w, h, SK);
  const ax = 15;
  const ay = h - 3;
  const n = 5 + Math.floor(rng() * 3);
  const head: Ramp = R("#b8875a", "#8a5c36", "#643e24", "#40261a");
  for (let i = 0; i < n; i++) {
    const x0 = ax + (i - (n - 1) / 2) * 2.4 + (rng() - 0.5);
    const H = 14 + rng() * 14;
    const bend = (rng() - 0.5) * 6;
    s.part_(
      leaf,
      x0 - 4,
      ay - H,
      x0 + 4,
      ay,
      (x, y) => {
        const t = (ay - y) / H;
        return t >= 0 && t <= 1 && Math.abs(x + 0.5 - (x0 + bend * t * t)) <= 0.7;
      },
      (x, y) => ((x + y) % 5 === 0 ? 0 : i % 2 ? 1 : 2),
    );
    if (rng() < 0.5) {
      const hx = x0 + bend;
      s.part_(
        head,
        hx - 2,
        ay - H - 1,
        hx + 2,
        ay - H + 5,
        (x, y) => Math.abs(x + 0.5 - hx) <= 1.2 && y >= ay - H && y <= ay - H + 4,
        (x) => (x + 0.5 < hx ? 0 : 2),
      );
    }
  }
  return s.finish(ax, ay, 5);
}

export function fern(rng: Rng, leaf: Ramp): SprArt {
  const w = 34;
  const h = 22;
  const s = new Spr(w, h, SK);
  const ax = 17;
  const ay = h - 3;
  const n = 5;
  for (let i = 0; i < n; i++) {
    const a = -Math.PI + ((i + 0.5) / n) * Math.PI;
    const L = 9 + rng() * 5 - Math.abs(Math.sin(a)) * 1;
    const pts: [number, number][] = [];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      pts.push([ax + Math.cos(a) * L * t, ay - 1 + Math.sin(a) * L * t * 0.9 + t * t * 5]);
    }
    s.part_(
      leaf,
      ax - L - 2,
      ay - L - 2,
      ax + L + 2,
      ay + 2,
      (x, y) => {
        for (let k = 0; k < 6; k++) {
          const t = (k + 0.5) / 6;
          if (
            segDist(x + 0.5, y + 0.5, pts[k]![0], pts[k]![1], pts[k + 1]![0], pts[k + 1]![1]) <=
            1.8 * (1 - t) + 0.6
          )
            return true;
        }
        return false;
      },
      (x, y) => (y < ay - 6 && x < ax + 2 ? 0 : (x + y) % 3 === 0 ? 2 : 1),
    );
  }
  return s.finish(ax, ay, 6);
}

// ---------- per-biome sets ----------

export type FloraKind =
  | "tree"
  | "treeAlt"
  | "bloomTree"
  | "palm"
  | "pine"
  | "pineSnow"
  | "willow"
  | "dead"
  | "bush"
  | "bloomBush"
  | "rock"
  | "boulder"
  | "crag"
  | "cragSnow"
  | "spire"
  | "crystal"
  | "cactus"
  | "mushroom"
  | "reeds"
  | "fern";

const VARIANTS = 6;
/** Seeded variants per kind and biome. */
export const FLORA_VARIANTS = VARIANTS;
/** Every scenery kind (for reach measurements and QA). */
export const FLORA_KINDS: readonly FloraKind[] = [
  "tree",
  "treeAlt",
  "bloomTree",
  "palm",
  "pine",
  "pineSnow",
  "willow",
  "dead",
  "bush",
  "bloomBush",
  "rock",
  "boulder",
  "crag",
  "cragSnow",
  "spire",
  "crystal",
  "cactus",
  "mushroom",
  "reeds",
  "fern",
];
const cache = new Map<string, SprArt[]>();

/**
 * Drawing scale for scenery that would otherwise come out too big next to the
 * trees (Mikey 2026-12-30: "things drawn at a decent scale"): every small
 * prop is redrawn at this share of its design size (close/spr.ts re-rasterises).
 */
const KIND_SCALE: Partial<Record<FloraKind, number>> = {
  mushroom: 0.4,
  crystal: 0.6,
  reeds: 0.7,
  cactus: 0.8,
};
let SK = 1;

function build(biome: BiomeId, kind: FloraKind, i: number): SprArt {
  SK = KIND_SCALE[kind] ?? 1;
  try {
    return buildAt(biome, kind, i);
  } finally {
    SK = 1;
  }
}

function buildAt(biome: BiomeId, kind: FloraKind, i: number): SprArt {
  const rng = mulberry(hashString(`flora:v1:${biome}:${kind}:${i}`));
  const size = (i % 3) / 2; // 0, 0.5, 1
  switch (kind) {
    case "tree": {
      const leaf =
        biome === "jungle"
          ? [LEAF.jungle, LEAF.jungleDark, LEAF.jungle][i % 3]!
          : biome === "swamp"
            ? LEAF.swamp
            : biome === "reef"
              ? LEAF.reef
              : biome === "caverns"
                ? LEAF.cave
                : biome === "bazaar"
                  ? LEAF.dry
                  : LEAF.highlands;
      const bark = biome === "caverns" ? BARK.dark : biome === "swamp" ? BARK.grey : BARK.brown;
      return broadleaf(rng, leaf, bark, size, { buttress: biome === "jungle" && i % 2 === 0 });
    }
    case "treeAlt":
      return broadleaf(
        rng,
        biome === "jungle"
          ? LEAF.jungleLime
          : biome === "highlands"
            ? LEAF.autumn
            : LEAF.jungleDark,
        BARK.brown,
        size * 0.7,
      );
    case "bloomTree":
      return broadleaf(rng, biome === "jungle" ? LEAF.jungleDark : LEAF.reef, BARK.brown, size, {
        bloom: hex(["#ff7aa8", "#ffd2e0", "#ffb84a"][i % 3]!),
      });
    case "palm":
      return palm(rng, biome === "bazaar" ? LEAF.dry : LEAF.palm, BARK.palm, size);
    // Snow lies only on pines chosen for the snowy heights (Mikey 2026-12-31:
    // a snowed variant mixed into green forests read as a white outline).
    case "pine":
      return pine(rng, LEAF.pine, BARK.brown, size, false);
    case "pineSnow":
      return pine(rng, LEAF.pine, BARK.brown, size, true);
    case "willow":
      return willow(rng, LEAF.swamp, BARK.grey, size);
    case "dead":
      return deadTree(rng, BARK.grey, size);
    case "bush": {
      const leaf =
        biome === "swamp"
          ? LEAF.swamp
          : biome === "highlands"
            ? i % 2
              ? LEAF.heather
              : LEAF.highlands
            : biome === "bazaar"
              ? LEAF.dry
              : biome === "caverns"
                ? LEAF.cave
                : biome === "reef"
                  ? LEAF.reef
                  : [LEAF.jungle, LEAF.jungleLime][i % 2]!;
      return bush(rng, leaf, size * 0.8);
    }
    case "bloomBush":
      return bush(
        rng,
        biome === "reef" ? LEAF.reef : LEAF.jungleDark,
        size * 0.8,
        hex(["#ff6f9a", "#fff0a0", "#c08aff"][i % 3]!),
      );
    case "rock":
      return rock(
        rng,
        biome === "bazaar" ? STONE.warm : biome === "caverns" ? STONE.dark : STONE.grey,
        size * 0.4,
        biome === "jungle" || biome === "swamp" || biome === "highlands",
      );
    case "boulder":
      return rock(
        rng,
        biome === "bazaar" ? STONE.warm : biome === "caverns" ? STONE.dark : STONE.slate,
        0.6 + size * 0.4,
        biome === "highlands",
      );
    case "crag":
      return crag(
        rng,
        biome === "bazaar" ? STONE.warm : biome === "caverns" ? STONE.dark : STONE.slate,
        size,
        {
          snow: biome === "highlands" && i % 3 === 0,
          mesa: biome === "bazaar",
        },
      );
    case "cragSnow":
      return crag(rng, STONE.slate, 0.4 + size * 0.6, { snow: true });
    case "spire":
      return crag(rng, STONE.dark, size, { spire: true });
    case "crystal":
      return crystals(
        rng,
        i % 3 === 2
          ? R("#f0d0ff", "#b87aee", "#7c48c0", "#4a2a80")
          : R("#d8ffff", "#6fe6ee", "#2aa6c6", "#1c6488"),
        size,
      );
    case "cactus":
      return cactus(rng, size);
    case "mushroom":
      return mushrooms(
        rng,
        biome === "caverns"
          ? i % 2
            ? R("#c8f8ff", "#5ad8e8", "#2a98b8", "#1a5a78")
            : R("#f0c8ff", "#c070e8", "#8040b0", "#4a2470")
          : R("#ffb0a0", "#e0503c", "#a83028", "#6a1c1c"),
        size,
      );
    case "reeds":
      return reeds(rng, biome === "swamp" ? LEAF.swamp : LEAF.reef);
    case "fern":
      return fern(
        rng,
        biome === "jungle" ? LEAF.jungleDark : biome === "caverns" ? LEAF.cave : LEAF.reef,
      );
  }
}

/** One of a kind's seeded variants for a biome (built on first use). */
export function flora(biome: BiomeId, kind: FloraKind, roll: number): SprArt {
  const key = `${biome}:${kind}`;
  let list = cache.get(key);
  if (!list) {
    list = [];
    for (let i = 0; i < VARIANTS; i++) list.push(build(biome, kind, i));
    cache.set(key, list);
  }
  return list[Math.floor(roll * VARIANTS) % VARIANTS]!;
}

/**
 * The jungle's grand landmark: an ancient canopy tree, buttress roots and a
 * lair hollow in its foot (ADR-0049). Drawn like the scenery trees, larger.
 * Returns the art and the hollow's place (for trims and the banner).
 */
export function grandTree(
  seed: string,
  k = 1,
): SprArt & { door: { x: number; w: number; h: number } } {
  const rng = mulberry(hashString(`grand-tree:v1:${seed}`));
  const w = 300;
  const h = 290;
  const s = new Spr(w, h, k);
  const ax = 150;
  const ay = h - 6;
  const bark = R("#b4885a", "#86603c", "#5e4128", "#3c281a");
  const hw = 112;
  const hh = 66;
  const cy = ay - 150;
  // Trunk with a wide flaring base.
  const tw = 52;
  trunk(s, bark, ax, ay, Math.round(cy + 10), tw, 22, 0);
  // Buttress roots snaking out on the ground.
  for (const [dir, len, lift] of [
    [-1, 46, 10],
    [1, 50, 12],
    [-1, 30, 4],
    [1, 34, 5],
  ] as const) {
    const x0 = ax + dir * 16;
    const y0 = ay - lift - 8;
    const x1 = ax + dir * len;
    const y1 = ay - 1;
    const mx = (x0 + x1) / 2;
    const my = y0 + 2;
    s.part_(
      bark,
      Math.min(x0, x1) - 6,
      y0 - 6,
      Math.max(x0, x1) + 6,
      ay,
      (x, y) => {
        const px = x + 0.5;
        const py = y + 0.5;
        const d = Math.min(segDist(px, py, x0, y0, mx, my), segDist(px, py, mx, my, x1, y1));
        const t = Math.max(0, Math.min(1, (px - x0) / (x1 - x0)));
        return y <= ay && d <= 4.2 - t * 2.4;
      },
      (x, y) => {
        const top = y < my + (x - mx) * 0.2 - 1;
        return top ? (dir < 0 ? 0 : 1) : 2;
      },
    );
  }
  // Moss collar on the roots and trunk foot.
  for (let x = ax - 60; x <= ax + 60; x++) {
    let y = 0;
    while (y < ay && !s.has(x, y)) y++;
    if (y >= ay - 30 || y < ay - 60) continue;
    if ((x * 5) % 7 < 4) s.put(x, y, MOSS[x < ax ? 0 : 1]);
    if ((x * 3) % 5 === 0) s.put(x, y + 1, MOSS[2]);
  }
  // Canopy: two layers of clusters for a huge, full crown.
  canopy(s, rng, LEAF.jungleDark, ax - 6, cy - 6, hw, hh, 12);
  const cl = canopy(s, rng, LEAF.jungle, ax + 4, cy - 22, hw * 0.72, hh * 0.62, 8);
  // Hanging vines with leaves.
  for (let k = 0; k < 8; k++) {
    const x = Math.round(ax - hw * 0.8 + (k / 7) * hw * 1.6 + (rng() - 0.5) * 14);
    if (Math.abs(x - ax) < tw * 0.7) continue;
    let y = Math.round(cy);
    while (y < ay - 30 && s.has(x, y + 1)) y++;
    const len = Math.round(8 + rng() * 30);
    s.part_(
      LEAF.jungleDark,
      x - 2,
      y - 2,
      x + 3,
      y + len,
      (xx, yy) =>
        yy >= y - 2 &&
        yy <= y + len &&
        (xx === x || (yy % 5 === 0 && xx === x + 1) || (yy % 5 === 2 && xx === x - 1)),
      (xx) => (xx === x ? 2 : 1),
    );
  }
  // Glowfruit on the lit side of the top clusters.
  for (const c of cl)
    for (let i = 0; i < 2; i++) {
      const x = Math.round(c.x - c.r * 0.5 + rng() * c.r * 0.7);
      const y = Math.round(c.y - c.r * 0.3 + rng() * c.r * 0.7);
      if (!s.has(x, y) || !s.has(x + 1, y + 2)) continue;
      s.put(x, y, hex("#fff2a8"));
      s.put(x + 1, y, hex("#ffd04a"));
      s.put(x, y + 1, hex("#ffb83a"));
      s.put(x + 1, y + 1, hex("#d07a2a"));
    }
  // Knots and bark scars on the trunk.
  for (const [kx, ky] of [
    [-8, -70],
    [9, -96],
  ] as const) {
    const x = ax + kx;
    const y = ay + ky;
    s.mark(x, y, bark[3]);
    s.mark(x + 1, y, bark[3]);
    s.mark(x, y - 1, bark[2]);
    s.mark(x - 1, y + 1, bark[0]);
  }
  const art = s.finish(ax, ay, 40);
  return Object.assign(art, { door: { x: art.ax, w: Math.round(16 * k), h: Math.round(38 * k) } });
}

// ---------- grand landmarks (ADR-0049) ----------
// The other five biomes' landmarks, drawn like the jungle's ancient tree: at
// the creature sprites' density, four tones, light from the top left, real
// structure instead of a den lair blown up.

type Door = { door: { x: number; w: number; h: number } };

/** The swamp's landmark: a drowned mangrove on arching stilt roots, moss curtains, a hollow in its foot. */
export function grandMangrove(seed: string, k = 1): SprArt & Door {
  const rng = mulberry(hashString(`grand-mangrove:v2:${seed}`));
  const w = 300;
  const h = 276;
  const s = new Spr(w, h, k);
  const ax = 150;
  const ay = h - 10;
  // Swamp bark: olive grey-brown, four tones with a real step between each,
  // so the trunk reads as a lit cylinder (light from the top left, as lairs).
  const bark = R("#a49a6e", "#77724f", "#4f5038", "#2f3326");
  const hollowR = R("#4a3e2c", "#3a3024", "#2c251e", "#221d19");
  const mud = R("#7a6a48", "#5a4c34", "#3e3426", "#2a241c");
  const cy = ay - 146;
  const tw = 36;
  const flare = 22;
  /** A tapering, curved root from the trunk into the mud, shaded across its width. */
  const root = (x0: number, y0: number, mx: number, my: number, x1: number, back: boolean) => {
    const y1 = ay + 3;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      pts.push([
        (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * mx + t * t * x1,
        (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * my + t * t * y1,
      ]);
    }
    const near = (px: number, py: number) => {
      let best = 1e9;
      let bt = 0;
      let side = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax0, ay0] = pts[i]!;
        const [bx0, by0] = pts[i + 1]!;
        const d = segDist(px, py, ax0, ay0, bx0, by0);
        if (d < best) {
          best = d;
          bt = i / (pts.length - 1);
          // Signed side: positive below/right of the root's direction.
          const dx = bx0 - ax0;
          const dy = by0 - ay0;
          const cr = (dx * (py - ay0) - dy * (px - ax0)) * Math.sign(dx || 1);
          side = cr >= 0 ? 1 : -1;
        }
      }
      return { d: best, t: bt, side };
    };
    const thick = (t: number) => 6.5 - t * 3.6;
    s.part_(
      bark,
      Math.min(x0, x1) - 8,
      Math.min(y0, my) - 8,
      Math.max(x0, x1) + 8,
      ay + 1,
      (x, y) => {
        if (y > ay + 1) return false;
        const n = near(x + 0.5, y + 0.5);
        return n.d <= thick(n.t);
      },
      (x, y) => {
        const n = near(x + 0.5, y + 0.5);
        const v = (n.side * n.d) / thick(n.t); // -1 top/lit .. 1 underside
        let tone = v < -0.45 ? 0 : v < 0.15 ? 1 : v < 0.62 ? 2 : 3;
        // Bark rings along the root, and the wet dark foot where it meets the mud.
        if (tone < 3 && Math.round(n.t * 60) % 9 === 0) tone++;
        if (y >= ay - 3) tone = Math.max(tone, 2);
        return back ? Math.min(3, tone + 1) : tone;
      },
    );
    // Mud heaped round the root's foot, with a lit ripple.
    const fx = x1;
    s.part_(
      mud,
      fx - 9,
      ay - 3,
      fx + 9,
      ay + 2,
      (x, y) => ((x + 0.5 - fx) / 8.5) ** 2 + ((y + 0.5 - ay) / 2.6) ** 2 <= 1,
      (x, y) => (y < ay - 1 ? ((x + y) % 5 === 0 ? 0 : 1) : y < ay + 1 ? 2 : 3),
    );
  };
  // Back roots first (they pass behind the trunk, one tone darker).
  root(ax - 6, ay - 52, ax - 40, ay - 66, ax - 66, true);
  root(ax + 8, ay - 56, ax + 46, ay - 70, ax + 74, true);
  root(ax - 2, ay - 40, ax - 20, ay - 46, ax - 30, true);
  // Trunk down to the mud with a wide buttressed foot.
  const trunkId = s.part_(
    bark,
    ax - tw - flare - 2,
    cy + 6,
    ax + tw + flare + 2,
    ay,
    (x, y) => {
      const t = (ay - y) / (ay - cy - 6);
      const half = tw / 2 + (t < 0.32 ? (1 - t / 0.32) ** 2 * flare : 0);
      return y >= cy + 6 && y <= ay && Math.abs(x + 0.5 - ax) <= half;
    },
    (x, y) => {
      const t = (ay - y) / (ay - cy - 6);
      const half = tw / 2 + (t < 0.32 ? (1 - t / 0.32) ** 2 * flare : 0);
      const u = (x + 0.5 - ax) / half;
      let tone = u < -0.55 ? 0 : u < 0.05 ? 1 : u < 0.6 ? 2 : 3;
      // Deep vertical fissures with a lit lip on their left, broken at
      // seeded lengths, so the bark has grain instead of a flat fill.
      const band = Math.floor((x + 300) / 6);
      const col = (x + 300) % 6;
      const seg = Math.floor((y + ((band * 13) % 17)) / 13);
      const open = (seg + band) % 3 !== 0;
      if (open && col === 0) tone = Math.min(3, tone + (u > -0.2 ? 2 : 1));
      else if (open && col === 1 && tone > 0) tone--;
      return tone;
    },
  );
  shadeTrunkTop(s, trunkId, bark, ax, tw);
  // The hollow in the trunk's foot where the door sits: receding rings, never black.
  const hw = 13;
  const hh = 36;
  const htop = ay - hh;
  s.part_(
    hollowR,
    ax - hw - 1,
    htop - 1,
    ax + hw + 1,
    ay,
    (x, y) => {
      const dx = (x + 0.5 - ax) / hw;
      const yc = htop + hw;
      return y <= ay && (y >= yc ? Math.abs(dx) <= 1 : dx * dx + ((y + 0.5 - yc) / hw) ** 2 <= 1);
    },
    (x, y) => {
      const dx = Math.abs(x + 0.5 - ax) / hw;
      const yc = htop + hw;
      const dy = y < yc ? (yc - y - 0.5) / hw : 0;
      const r = Math.max(dx, Math.hypot(dx, dy));
      return r > 0.86 ? 0 : r > 0.66 ? 1 : r > 0.4 ? 2 : 3;
    },
  );
  // Front roots, over the trunk's foot and clear of the hollow.
  root(ax - 20, ay - 62, ax - 58, ay - 74, ax - 92, false);
  root(ax + 22, ay - 66, ax + 62, ay - 78, ax + 96, false);
  root(ax - 24, ay - 34, ax - 44, ay - 40, ax - 54, false);
  root(ax + 24, ay - 36, ax + 46, ay - 42, ax + 56, false);
  // Plank landing at the door: two boards on the mud, lit on top.
  const plank = R("#c09a64", "#94703f", "#6a4e2c", "#45321e");
  s.part_(
    plank,
    ax - 12,
    ay - 1,
    ax + 12,
    ay + 5,
    (x, y) =>
      (y >= ay - 1 && y <= ay + 1 && Math.abs(x + 0.5 - ax) <= 11) ||
      (y >= ay + 3 && y <= ay + 5 && Math.abs(x + 0.5 - ax) <= 9),
    (x, y) =>
      y === ay - 1 || y === ay + 3 ? 0 : x % 7 === 0 ? 3 : y === ay + 1 || y === ay + 5 ? 2 : 1,
  );
  // A broad, low crown in two layers of swamp foliage.
  canopy(s, rng, LEAF.swamp, ax - 4, cy - 4, 118, 56, 12);
  const cl = canopy(
    s,
    rng,
    R("#bcc47a", "#8a9c56", "#5e7444", "#3a4c34"),
    ax + 6,
    cy - 22,
    84,
    36,
    8,
  );
  // Moss curtains hanging from the crown's underside.
  const mossR = R("#c4caa0", "#9aa47a", "#707a5a", "#4a503e");
  for (let x = ax - 104; x <= ax + 104; x += 3 + Math.floor(rng() * 5)) {
    if (Math.abs(x - ax) < tw * 0.7 || rng() < 0.3) continue;
    let y = Math.round(cy);
    while (y < ay - 40 && s.has(x, y + 1)) y++;
    if (!s.has(x, y)) continue;
    const len = Math.round(10 + rng() * 30 * (1 - Math.abs(x - ax) / 130));
    const x0 = x;
    s.part_(
      mossR,
      x0 - 1,
      y - 2,
      x0 + 2,
      y + len,
      (xx, yy) =>
        yy >= y - 2 &&
        yy <= y + len &&
        (xx === x0 || (xx === x0 + 1 && yy % 4 !== 0 && yy < y + len - 3)),
      (xx, yy) => (yy > y + len - 3 ? 2 : xx === x0 ? 1 : 0),
    );
  }
  // Pale lichen on the lit tops of the crown clusters.
  for (const c of cl)
    for (let i = 0; i < 3; i++) {
      const x = Math.round(c.x - c.r * 0.6 + rng() * c.r * 0.6);
      const y = Math.round(c.y - c.r * 0.4 + rng() * c.r * 0.4);
      s.mark(x, y, hex("#e6e4b8"));
      s.mark(x + 1, y, hex("#c8c890"));
    }
  // Moss tufts in clumps on the trunk's lit side and the root tops (2x2, never a line).
  for (const [mx0, my0] of [
    [-12, -112],
    [-15, -84],
    [-9, -100],
    [-30, -50],
    [-40, -58],
    [36, -60],
  ] as const) {
    const x = ax + mx0;
    const y = ay + my0;
    if (s.partAt(x, y) < 0 || s.partAt(x + 1, y + 1) < 0) continue;
    s.put(x, y, MOSS[0]);
    s.put(x + 1, y, MOSS[1]);
    s.put(x, y + 1, MOSS[1]);
    s.put(x + 1, y + 1, MOSS[2]);
  }
  // A knot on the trunk.
  for (const [kx, ky] of [[8, -92]] as const) {
    const x = ax + kx;
    const y = ay + ky;
    s.mark(x, y, bark[3]);
    s.mark(x + 1, y, bark[3]);
    s.mark(x, y - 1, bark[2]);
    s.mark(x - 1, y + 1, bark[0]);
  }
  const art = s.finish(ax, ay, 60);
  return Object.assign(art, { door: { x: art.ax, w: Math.round(16 * k), h: Math.round(30 * k) } });
}

/** The reef's landmark: a giant conch with whorled ridges and spikes, mouth to the front. */
export function grandConch(seed: string, k = 1): SprArt & Door {
  const rng = mulberry(hashString(`grand-conch:v1:${seed}`));
  const w = 300;
  const h = 210;
  const s = new Spr(w, h, k);
  const ax = 140;
  const ay = h - 6;
  const shell = R("#fff0dc", "#f6c4a6", "#dc8e7c", "#a65a62");
  const lip = R("#ffe0e4", "#f6a0b2", "#d0688a", "#8a3a5c");
  // Body: a big rounded mass; spire: a cone rising to the upper right.
  const bx = ax - 6;
  const by = ay - 62;
  const brx = 92;
  const bry = 58;
  const tip: [number, number] = [ax + 132, ay - 150];
  const base1: [number, number] = [ax + 28, ay - 112];
  const base2: [number, number] = [ax + 80, ay - 40];
  const inBody = (x: number, y: number) =>
    ((x - bx) / brx) ** 2 + ((y - by) / bry) ** 2 <= 1 && y <= ay;
  const inSpire = (x: number, y: number) => inPoly(x, y, [base1, tip, base2]);
  // Axis of the spire for the whorl bands.
  const axDx = tip[0] - (base1[0] + base2[0]) / 2;
  const axDy = tip[1] - (base1[1] + base2[1]) / 2;
  const axLen = Math.hypot(axDx, axDy);
  const along = (x: number, y: number) =>
    ((x - (base1[0] + base2[0]) / 2) * axDx + (y - (base1[1] + base2[1]) / 2) * axDy) / axLen;
  s.part_(
    shell,
    bx - brx - 2,
    tip[1] - 2,
    tip[0] + 2,
    ay,
    (x, y) => inBody(x + 0.5, y + 0.5) || inSpire(x + 0.5, y + 0.5),
    (x, y) => {
      const px = x + 0.5;
      const py = y + 0.5;
      if (!inBody(px, py) || along(px, py) > 6) {
        // Spire: whorl bands across its axis, a lit upper edge.
        const a = along(px, py);
        // Whorls get tighter toward the tip.
        const per = 16 - Math.max(0, a) * 0.07;
        const band = ((a % per) + per) % per;
        const mx0 = (base1[0] + base2[0]) / 2;
        const my0 = (base1[1] + base2[1]) / 2;
        const perp = ((px - mx0) * -axDy + (py - my0) * axDx) / axLen;
        const upper = perp < 0;
        if (band < 1.5) return 3;
        if (band < 2.6) return upper ? 0 : 1;
        return upper ? (band > per - 4 ? 2 : 1) : band > per - 4 ? 3 : 2;
      }
      // Body: round light from the top left, ridges sweeping around it.
      const u = (px - bx) / brx;
      const v = (py - by) / bry;
      const l = -u * 0.55 - v * 0.8 + (1 - u * u - v * v) * 0.6;
      // Growth ridges spiral round the body toward the spire.
      const r = Math.hypot(u, v);
      const ridge = ((Math.atan2(v, u) * 180) / Math.PI + r * 70 + 720) % 34 < 1.6 && r > 0.35;
      const t = l > 0.75 ? 0 : l > 0.2 ? 1 : l > -0.35 ? 2 : 3;
      return ridge ? Math.min(3, t + 1) : t;
    },
  );
  // Spikes along the shoulder: small lit-left cones.
  for (let k = 0; k < 7; k++) {
    const t = 0.12 + k * 0.12;
    const ang = Math.PI * (1.08 + t * 0.62);
    const sx = bx + Math.cos(ang) * brx * 0.98;
    const sy = by + Math.sin(ang) * bry * 0.98;
    const len = 9 + rng() * 4;
    const nx = Math.cos(ang);
    const ny = Math.sin(ang);
    const px = sx + nx * len;
    const py = sy + ny * len - 2;
    const poly: [number, number][] = [
      [sx - ny * 4, sy + nx * 4],
      [px, py],
      [sx + ny * 4, sy - nx * 4],
    ];
    s.part_(
      shell,
      Math.min(sx, px) - 6,
      Math.min(sy, py) - 6,
      Math.max(sx, px) + 6,
      Math.max(sy, py) + 6,
      (x, y) => inPoly(x + 0.5, y + 0.5, poly),
      (x) => (x < (sx + px) / 2 ? 0 : 2),
    );
  }
  // The flared lip around the mouth (the den's door sits inside it).
  const mx = ax - 22;
  const my = ay - 34;
  s.part_(
    lip,
    mx - 34,
    my - 34,
    mx + 34,
    ay,
    (x, y) => {
      const d = ((x + 0.5 - mx) / 32) ** 2 + ((y + 0.5 - my) / 34) ** 2;
      return d <= 1 && y <= ay;
    },
    (x, y) => {
      const d = Math.hypot((x + 0.5 - mx) / 32, (y + 0.5 - my) / 34);
      // A thick lit rolled lip, then the glossy pink throat.
      return d > 0.8 ? (x < mx - 6 ? 0 : 1) : d > 0.7 ? 3 : y < my ? 1 : 2;
    },
  );
  // Sheen: a few bright glints on the body's lit shoulder.
  for (const [gx, gy] of [
    [bx - 50, by - 30],
    [bx - 36, by - 40],
    [bx - 58, by - 16],
  ] as const) {
    s.mark(gx, gy, hex("#ffffff"));
    s.mark(gx + 1, gy, hex("#fff6ea"));
  }
  const art = s.finish(ax, ay, 80);
  return Object.assign(art, {
    door: { x: art.ax + Math.round((mx - ax) * k), w: Math.round(22 * k), h: Math.round(34 * k) },
  });
}

/** A carved stone gate (the highlands' hall door): pillars of fitted blocks, a lintel with runes, steps. */
export function grandGate(seed: string, stone: Ramp, k = 1): SprArt & Door {
  const rng = mulberry(hashString(`grand-gate:v1:${seed}`));
  const w = 120;
  const h = 110;
  const s = new Spr(w, h, k);
  const ax = 60;
  const ay = h - 4;
  const pw = 14;
  const gap = 30;
  const top = ay - 58;
  // Steps.
  for (let k = 0; k < 3; k++) {
    const y0 = ay - (k + 1) * 4;
    const half = 38 - k * 6;
    s.part_(
      stone,
      ax - half,
      y0,
      ax + half,
      y0 + 4,
      (x, y) => y > y0 && y <= y0 + 4 && Math.abs(x + 0.5 - ax) <= half,
      (x, y) => (y === y0 + 1 ? 0 : y === y0 + 4 ? 3 : x < ax - half + 3 ? 1 : 2),
    );
  }
  // Pillars of fitted blocks.
  for (const dir of [-1, 1]) {
    const cx = ax + dir * (gap / 2 + pw / 2);
    s.part_(
      stone,
      cx - pw / 2,
      top,
      cx + pw / 2,
      ay - 12,
      (x, y) => y >= top && y <= ay - 12 && Math.abs(x + 0.5 - cx) <= pw / 2,
      (x, y) => {
        const course = Math.floor((y - top) / 8);
        const seam = (y - top) % 8 === 0 || (x - (cx - pw / 2) + (course % 2) * 5) % 10 === 0;
        if (seam) return 3;
        const u = (x + 0.5 - cx) / (pw / 2);
        return u < -0.4 ? 0 : u < 0.4 ? 1 : 2;
      },
    );
  }
  // Lintel slab with a pediment.
  const lt = top - 12;
  s.part_(
    stone,
    ax - gap / 2 - pw - 6,
    lt - 14,
    ax + gap / 2 + pw + 6,
    top,
    (x, y) => {
      const half = gap / 2 + pw + 5;
      if (y >= lt && y <= top) return Math.abs(x + 0.5 - ax) <= half;
      // Pediment: a low triangle on top.
      return (
        y < lt && y >= lt - 13 && Math.abs(x + 0.5 - ax) <= (half - 6) * ((y - (lt - 13)) / 13)
      );
    },
    (x, y) => {
      if (y === top || y === lt) return 3;
      if (y === lt + 1) return 0;
      if (y < lt) return x < ax ? 0 : 2;
      return x < ax - 10 ? 1 : 2;
    },
  );
  // Runes cut into the lintel.
  const glyphs = [
    [0, 0, 0, 1, 0, 2, 1, 1],
    [0, 0, 1, 1, 2, 2, 0, 2],
    [1, 0, 0, 1, 1, 1, 2, 1, 1, 2],
  ];
  for (let k = -2; k <= 2; k++) {
    const g = glyphs[Math.floor(rng() * glyphs.length)]!;
    const gx = ax + k * 8 - 1;
    const gy = lt + 3;
    for (let i = 0; i < g.length; i += 2) s.mark(gx + g[i]!, gy + g[i + 1]!, hex("#8ad8e6"));
  }
  // Moss on the lintel's top and the steps' corners.
  for (let x = ax - gap / 2 - pw - 5; x <= ax + gap / 2 + pw + 5; x++)
    if ((x * 7) % 9 < 4) {
      let y = 0;
      while (y < h && !s.has(x, y)) y++;
      if (y < lt + 2) s.mark(x, y, MOSS[x < ax ? 0 : 1]);
    }
  const art = s.finish(ax, ay, 40);
  return Object.assign(art, {
    door: { x: art.ax, w: Math.round((gap - 4) * k), h: Math.round(44 * k) },
  });
}

/**
 * Carved windows with striped awnings for the bazaar's mesa warren, as
 * pixels around (0, 0) at the mesa's foot (the caller paints them on rock).
 */
export function warrenFacade(seed: string, sc = 1): [number, number, RGB][] {
  const rng = mulberry(hashString(`warren:v1:${seed}`));
  const out: [number, number, RGB][] = [];
  const hole = [hex("#3a2230"), hex("#2a1824"), hex("#1e1018")] as const;
  const cloths = [
    R("#f06a4a", "#c8482a", "#963222", "#62201a"),
    R("#5aa8d8", "#3a7fb0", "#285c84", "#1a3c58"),
    R("#f0c050", "#d09a2c", "#a07020", "#684818"),
  ];
  const stripe = R("#fff4d8", "#efe1b8", "#cdbb90", "#9a8a66");
  const wins: [number, number][] = [
    [-52, -52],
    [-18, -64],
    [22, -58],
    [52, -46],
    [-36, -30],
    [40, -24],
  ];
  for (const [k, [px, py]] of wins.entries()) {
    const ww0 = 4 + Math.floor(rng() * 2);
    const wh0 = 9 + Math.floor(rng() * 3);
    if (sc < 0.8 && k >= 4) continue;
    const wx = Math.round(px * sc);
    const wy = Math.round(py * sc);
    const ww = Math.max(2, Math.round(ww0 * Math.max(0.7, sc)));
    const wh = Math.max(6, Math.round(wh0 * Math.max(0.75, sc)));
    // The arched opening: a dark lintel shadow inside, lit sill below.
    for (let y = wy - wh; y <= wy; y++)
      for (let x = wx - ww; x <= wx + ww; x++) {
        const dx = x + 0.5 - wx;
        const r = ww;
        const inArch =
          y >= wy - wh + r ? Math.abs(dx) <= ww : dx * dx + (y + 0.5 - (wy - wh + r)) ** 2 <= r * r;
        if (!inArch) continue;
        out.push([x, y, hole[y < wy - wh + 3 ? 2 : x > wx ? 1 : 0]]);
      }
    for (let x = wx - ww - 1; x <= wx + ww + 1; x++) out.push([x, wy + 1, stripe[2]]);
    if (k % 2 === 0) {
      out.push([wx - 1, wy - 3, hex("#ffcf6a")]);
      out.push([wx, wy - 3, hex("#f0a040")]);
    }
    // Awning over the arch: stripes, a scalloped hem, lit on top.
    const cl = cloths[k % cloths.length]!;
    const aw = ww + 3;
    const at = wy - wh - 2;
    for (let x = wx - aw; x <= wx + aw; x++) {
      const st = Math.floor((x - wx + aw) / 2) % 2 === 1;
      const ramp = st ? stripe : cl;
      const hem = (x - wx + aw) % 3 === 1 ? 1 : 0;
      for (let y = at - 3; y <= at + 1 + hem; y++)
        out.push([x, y, ramp[y === at - 3 ? 0 : y > at ? 2 : 1]!]);
      out.push([x, at + 2 + hem, cl[3]!]);
    }
  }
  return out;
}
