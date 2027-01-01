// Procedural den lairs (ADR-0044): a snap-together kit like the creature
// composer (ADR-0033/0039). Every den gets a lair built from its biome's parts
// (ground skirt, base structure, entrance, top, side growths and props), a
// material palette with small hue shifts, a size tier from its strength, the
// owning tribe's trims and banner. All choices come from the den key, so each
// den looks unique and the same for every player. Parts snap to what is
// already drawn or to the ground line; a part that would float is dropped
// (attach-or-drop), so no lair has loose pieces.
import { type BiomeId, TRIBES, type TribeId } from "@wildweb/shared";
import { hashString, mulberry } from "../noise";
import { hex, mix, type RGB } from "../pix";
import { jitter, lighten, outlineOf, type Ramp, ramp4 } from "../style";
import { ellipseFn, type Mask, OUTLINE, SKIRT, Sketch } from "./sketch";

export type LairTier = 0 | 1 | 2;

export interface LairArt {
  w: number;
  h: number;
  data: Uint8ClampedArray;
  /** The den's map point inside the sprite: bottom centre on the ground line. */
  anchorX: number;
  anchorY: number;
  /** Part names actually drawn, in order (for QA and variety tests). */
  parts: string[];
  /** Parts dropped because they would have floated. */
  dropped: string[];
  /** Bounding box of the structure (not the banner), for hit tests and label space. */
  body: { x0: number; y0: number; x1: number; y1: number };
  /** Entrance centre inside the sprite (the unclaimed lair's sparkle sits here, ADR-0077). */
  door?: { x: number; y: number };
}

/** Den lair canvas: lairs are 64-112 px wide next to 48 px creatures (ADR-0049). */
const LAIR_W = 260;
const LAIR_H = 240;
const LAIR_GROUND = 214;
export const LAIR_KIT_VERSION = 3;
let W = LAIR_W;
let H = LAIR_H;
let GROUND = LAIR_GROUND;
let CX = LAIR_W / 2;

interface Materials {
  main: Ramp;
  alt: Ramp;
  accent: Ramp;
  ground: Ramp;
  plant: Ramp;
  dark: RGB;
}

const BIOME_BASE: Record<
  BiomeId,
  { main: string; alt: string; accent: string; ground: string; plant: string }
> = {
  swamp: {
    main: "#6e5c3c",
    alt: "#a89a58",
    accent: "#5c7a3e",
    ground: "#4f4a30",
    plant: "#5d7f3c",
  },
  bazaar: {
    main: "#d4985a",
    alt: "#b9643a",
    accent: "#c8482a",
    ground: "#e2c08a",
    plant: "#6e9a3c",
  },
  caverns: {
    main: "#5c5672",
    alt: "#46415a",
    accent: "#45d0dc",
    ground: "#3e3a4c",
    plant: "#4f8a78",
  },
  reef: { main: "#f0c4a4", alt: "#e86a5a", accent: "#b45ad0", ground: "#e8d6a6", plant: "#4a9a5e" },
  jungle: {
    main: "#6c4a2e",
    alt: "#8a6038",
    accent: "#e86a9a",
    ground: "#6a5434",
    plant: "#3f9a40",
  },
  highlands: {
    main: "#8a8c92",
    alt: "#77706a",
    accent: "#9a6aa8",
    ground: "#76884e",
    plant: "#6f9a48",
  },
};

export function materials(biome: BiomeId, rng: () => number): Materials {
  const b = BIOME_BASE[biome];
  const dh = (rng() - 0.5) * 18;
  const dl = (rng() - 0.5) * 0.08;
  return {
    main: ramp4(jitter(hex(b.main), dh, dl)),
    alt: ramp4(jitter(hex(b.alt), dh * 0.6, dl)),
    accent: ramp4(jitter(hex(b.accent), (rng() - 0.5) * 30, 0)),
    ground: ramp4(hex(b.ground), 0.6),
    plant: ramp4(jitter(hex(b.plant), (rng() - 0.5) * 16, 0)),
    dark: hex("#140d12"),
  };
}

export interface Ctx {
  sk: Sketch;
  rng: () => number;
  S: number;
  m: Materials;
  biome: BiomeId;
  /** Structure extents, set by the base. */
  bx0: number;
  bx1: number;
  btop: number;
  /** Where the entrance goes. */
  ex: number;
  ey: number;
  ew: number;
  eh: number;
  entrance: "round" | "arch" | "slit" | "own";
}

const pick = <T>(rng: () => number, list: readonly T[]): T =>
  list[Math.floor(rng() * list.length)]!;

/** Lumpy dome rising from the ground line. */
export function lumpyDome(c: Ctx, rx: number, ry: number, lump: number, seed: number) {
  const r = mulberry(seed);
  const k = [r(), r(), r(), r()];
  return c.sk.mask(CX - rx - 3, GROUND - ry - 4, CX + rx + 3, GROUND - 1, (x, y) => {
    const dx = (x + 0.5 - CX) / rx;
    const dy = (y + 0.5 - GROUND) / ry;
    const a = Math.atan2(dy, dx);
    const wob = 1 + lump * (Math.sin(a * 3 + k[0]! * 6) * 0.5 + Math.sin(a * 5 + k[1]! * 6) * 0.3);
    return y < GROUND && dx * dx + dy * dy <= wob * wob;
  });
}

function _roundedBlock(c: Ctx, x0: number, x1: number, top: number, rad: number) {
  return c.sk.mask(x0, top, x1, GROUND - 1, (x, y) => {
    if (y < top || y >= GROUND || x < x0 || x > x1) return false;
    const cx = x < x0 + rad ? x0 + rad : Math.min(x, x1 - rad);
    const cy = Math.max(y, top + rad);
    return (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad + 0.5;
  });
}

// ----- ground skirt -----

export function skirt(c: Ctx, halfW: number): void {
  const { sk, rng, m } = c;
  const rx = halfW * 1.3 + 4;
  const ry = Math.max(3, 4.5 * c.S);
  const k = rng() * 6;
  const mask = sk.mask(CX - rx - 2, GROUND - ry, CX + rx + 2, GROUND + ry, (x, y) => {
    const dx = (x + 0.5 - CX) / rx;
    const dy = (y + 0.5 - GROUND) / ry;
    const wob = 1 + 0.12 * Math.sin(Math.atan2(dy, dx) * 5 + k);
    return dx * dx + dy * dy <= wob;
  });
  const id = sk.newPart("skirt", m.ground[1], SKIRT);
  for (let y = mask.y0; y <= mask.y1; y++)
    for (let x = mask.x0; x <= mask.x1; x++) {
      if (!mask.has(x, y)) continue;
      // Contact shadow under the structure's right side; lit rim on the top left.
      const right = x > CX - halfW * 0.2 && y <= GROUND + 1 && x < CX + halfW + 4;
      const rim = !mask.has(x, y - 1) || !mask.has(x - 1, y);
      const tone = right ? 2 : rim && x < CX ? 0 : 1;
      sk.put(x, y, m.ground[tone]!, id.id, id.base);
    }
  // Pebbles and tufts scattered on the skirt edge.
  const n = 3 + Math.floor(rng() * 4);
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI;
    const px = Math.round(CX + Math.cos(a) * rx * (0.75 + rng() * 0.2) * (rng() < 0.5 ? -1 : 1));
    const py = Math.round(GROUND + Math.sin(a) * ry * 0.6);
    if (rng() < 0.5) {
      sk.dot(px, py, m.ground[3]!);
      sk.dot(px + 1, py, m.ground[2]!);
      sk.dot(px, py - 1, m.ground[0]!);
    } else {
      sk.dot(px, py, m.plant[2]!);
      sk.dot(px - 1, py - 1, m.plant[1]!);
      sk.dot(px + 1, py - 1, m.plant[0]!);
      sk.dot(px, py - 2, m.plant[0]!);
    }
  }
}

// ----- base structures -----

export type Base = (c: Ctx) => void;

function setExtents(c: Ctx, mask: Mask): void {
  c.bx0 = mask.x0;
  c.bx1 = mask.x1;
  c.btop = mask.y0;
}

function strokes(c: Ctx, mask: Mask, r: Ramp, every: number, vertical: boolean): void {
  for (let y = mask.y0; y <= mask.y1; y++)
    for (let x = mask.x0; x <= mask.x1; x++) {
      if (!mask.has(x, y)) continue;
      const k = vertical ? x * 7 + Math.floor(y / 3) * 3 : y * 7 + Math.floor(x / 4) * 3;
      if (k % every === 0) c.sk.dot(x, y, r[2]!);
      else if (k % every === 1 && (vertical ? y : x) % 2 === 0) c.sk.dot(x, y, r[0]!);
    }
}

function speckle(c: Ctx, mask: Mask, r: Ramp, density: number, seed: number): void {
  const rr = mulberry(seed);
  for (let y = mask.y0 + 2; y <= mask.y1 - 2; y++)
    for (let x = mask.x0 + 2; x <= mask.x1 - 2; x++) {
      if (!mask.has(x, y) || !mask.has(x + 1, y) || !mask.has(x, y + 1)) continue;
      if (rr() < density) {
        c.sk.dot(x, y, r[3]!);
        c.sk.dot(x - 1, y - 1, r[0]!);
      }
    }
}

const swampMud: Base = (c) => {
  const rx = 17 * c.S;
  const ry = 14 * c.S;
  const mask = lumpyDome(c, rx, ry, 0.08, Math.floor(c.rng() * 1e9));
  c.sk.fill("mud-dome", mask, c.m.main);
  speckle(c, mask, c.m.main, 0.025, Math.floor(c.rng() * 1e9));
  setExtents(c, mask);
  // Reed thatch cap over the top third.
  const cap = c.sk.mask(
    CX - rx,
    GROUND - ry - 3,
    CX + rx,
    GROUND - ry * 0.45,
    (x, y) => mask.has(x, y + 2) && y < GROUND - ry * 0.5 + Math.sin(x * 0.9) * 1.5,
  );
  if (c.sk.fill("reed-thatch", cap, c.m.alt, { attach: true })) strokes(c, cap, c.m.alt, 3, true);
  c.btop = Math.min(c.btop, cap.y0);
  c.ex = CX + (c.rng() - 0.5) * rx * 0.5;
  c.ey = GROUND - 1;
  c.ew = 5.5 * c.S;
  c.eh = 7 * c.S;
  c.entrance = pick(c.rng, ["round", "arch"] as const);
};

/**
 * Swamp nest (ADR-0067): a low mud mound heaped with reed bundles that lean in
 * toward the crown, a few stalks with seed heads poking out of the top, and a
 * tunnel mouth at the front shaded in receding rings of wet mud (dark, never a
 * black hole; the deepest ring is an olive brown).
 */
const swampNest: Base = (c) => {
  const S = c.S;
  const rx = 18 * S;
  const ry = 8 * S;
  const mud = lumpyDome(c, rx, ry, 0.1, Math.floor(c.rng() * 1e9));
  c.sk.fill("mud-mound", mud, c.m.main);
  speckle(c, mud, c.m.main, 0.03, Math.floor(c.rng() * 1e9));
  // Reed heap: a taller, narrower dome over the mud with a ragged crown of tips.
  const hx = rx * 0.82;
  const hy = 17 * S;
  const k = c.rng() * 10;
  const heapBottom = GROUND - ry * 0.45;
  const heap = c.sk.mask(CX - hx - 2, GROUND - hy - 4, CX + hx + 2, heapBottom, (x, y) => {
    const dx = (x + 0.5 - CX) / hx;
    if (Math.abs(dx) > 1) return false;
    const crown = GROUND - hy * Math.sqrt(1 - dx * dx) - Math.abs(Math.sin(x * 1.7 + k)) * 2.5;
    return y >= crown && y <= heapBottom - Math.abs(dx) ** 3 * ry * 0.4;
  });
  if (c.sk.fill("reed-heap", heap, c.m.alt, { attach: true })) {
    // Reed strokes leaning in toward the crown: one dark stroke every 3 px.
    for (let y = heap.y0; y <= heap.y1; y++)
      for (let x = heap.x0; x <= heap.x1; x++) {
        if (!heap.has(x, y)) continue;
        const lean = Math.round(((x - CX) / hx) * (heap.y1 - y) * 0.35);
        const col = x - lean + 60;
        if (col % 3 === 0) c.sk.dot(x, y, c.m.alt[2]!);
        else if (col % 3 === 1 && x < CX && y % 2 === 0) c.sk.dot(x, y, c.m.alt[0]!);
      }
    // Mud daubed into the reeds along the seam, and two lashing bands.
    const seamR = mulberry(Math.floor(c.rng() * 1e9));
    for (let x = heap.x0; x <= heap.x1; x++) {
      let y = heap.y1;
      while (y > heap.y0 && !heap.has(x, y)) y--;
      const n = 1 + Math.floor(seamR() * 3);
      for (let d = 0; d < n; d++) if (heap.has(x, y - d)) c.sk.dot(x, y - d, c.m.main[d ? 1 : 2]!);
    }
    for (const t of [0.42, 0.66]) {
      const by = Math.round(GROUND - hy * t);
      for (let x = heap.x0; x <= heap.x1; x++) {
        const yy = by + Math.round(((x - CX) / hx) ** 2 * 2);
        if (heap.has(x, yy) && heap.has(x, yy - 1)) {
          c.sk.dot(x, yy, c.m.plant[2]!);
          if (x < CX) c.sk.dot(x, yy - 1, c.m.plant[1]!);
        }
      }
    }
    // Stalks poking out of the crown, each with a cattail seed head.
    const nStalk = 2 + Math.floor(c.rng() * 3);
    for (let i = 0; i < nStalk; i++) {
      const sx = Math.round(CX + (c.rng() - 0.5) * hx * 1.1);
      const sy = c.sk.topAt(sx);
      if (sy < 0) continue;
      const len = Math.round((4 + c.rng() * 4) * S);
      const stalk = c.sk.mask(sx, sy - len, sx, sy + 1, () => true);
      if (!c.sk.fill(`nest-stalk-${i}`, stalk, c.m.alt, { attach: true, flat: 0 })) continue;
      const head = c.sk.mask(sx, sy - len - 1, sx + 1, sy - len + Math.round(2 * S), () => true);
      c.sk.fill(`nest-seed-${i}`, head, ramp4(hex("#6a4428")), { attach: true });
    }
  }
  setExtents(c, mud);
  c.btop = Math.min(c.btop, heap.y0);
  // Tunnel mouth, drawn here (entrance "own") so it can show depth.
  const ex = Math.round(CX + (c.rng() - 0.5) * rx * 0.5);
  nestTunnel(c, ex, 4.6 * S, 6.4 * S);
  c.ex = ex;
  c.ey = GROUND - 1;
  c.ew = 4.6 * S;
  c.eh = 6.4 * S;
  c.entrance = "own";
};

/** Receding mud tones for the nest tunnel: dark, but the deepest is an olive brown. */
const TUNNEL: Ramp = [hex("#4e3f2b"), hex("#3d3224"), hex("#31291f"), hex("#2a251d")];

/**
 * A tunnel mouth with depth: a lit mud lip, then rings that shrink and rise
 * toward the back (the tunnel climbs into the mound), the deepest tone at the
 * back top, a trodden floor that catches light and a reed fringe on the lintel.
 */
function nestTunnel(c: Ctx, ex: number, ew: number, eh: number): void {
  const bottom = GROUND - 1;
  const cy = bottom - eh * 0.45;
  const mouth = c.sk.mask(ex - ew - 2, bottom - eh - 2, ex + ew + 2, bottom, (x, y) =>
    ellipseFn(ex, cy, ew + 1.5, eh * 0.62 + 1.5)(x, y),
  );
  if (!c.sk.attaches(mouth, false)) {
    c.sk.dropped.push("nest-tunnel");
    return;
  }
  c.sk.fill("nest-tunnel", mouth, TUNNEL, { flat: 1 });
  // Ring t in [0,1): 0 the lip, 1 the back. Each ring is a smaller ellipse shifted up and right.
  const ring = (x: number, y: number): number => {
    let t = 0;
    for (let i = 1; i <= 4; i++) {
      const f = 1 - i * 0.2;
      const rcx = ex + i * 0.35;
      const rcy = cy - i * eh * 0.06;
      if (ellipseFn(rcx, rcy, (ew + 1.5) * f, (eh * 0.62 + 1.5) * f)(x, y)) t = i;
    }
    return t;
  };
  const lip = c.m.main;
  for (let y = mouth.y0; y <= mouth.y1; y++)
    for (let x = mouth.x0; x <= mouth.x1; x++) {
      if (!mouth.has(x, y)) continue;
      const t = ring(x, y);
      if (t === 0) {
        // The lip: wet mud, lit on its top-left, shaded on its right.
        const lit = x < ex && y < cy;
        c.sk.dot(x, y, lit ? lip[1]! : x > ex + ew * 0.4 || y > cy ? lip[3]! : lip[2]!);
        continue;
      }
      // Floor: the bottom rows of the opening catch the light and recede.
      if (y >= bottom - Math.max(1, Math.round(eh * 0.14)) && t <= 3) {
        c.sk.dot(x, y, t === 1 ? c.m.ground[1]! : t === 2 ? c.m.ground[2]! : TUNNEL[1]!);
        continue;
      }
      c.sk.dot(x, y, TUNNEL[Math.min(3, t - 1)]!);
    }
  // Reed fringe hanging over the lintel.
  for (let x = Math.round(ex - ew); x <= ex + ew; x += 2) {
    let y = mouth.y0;
    while (y <= mouth.y1 && !mouth.has(x, y)) y++;
    if (y > mouth.y1) continue;
    const len = 1 + ((x * 7) & 1) + (Math.abs(x - ex) < ew * 0.5 ? 1 : 0);
    for (let d = 0; d < len; d++)
      if (mouth.has(x, y + 1 + d)) c.sk.dot(x, y + 1 + d, c.m.alt[d ? 2 : 1]!);
  }
}

const swampStump: Base = (c) => {
  const hw = 9 * c.S;
  const top = GROUND - 22 * c.S;
  const k = c.rng() * 10;
  const mask = c.sk.mask(CX - hw - 6, top - 3, CX + hw + 6, GROUND - 1, (x, y) => {
    const t = (y - top) / (GROUND - top);
    const flare = t > 0.7 ? (t - 0.7) * 18 * c.S : 0;
    const ragged = top + Math.abs(Math.sin(x * 1.3 + k)) * 3;
    return y >= ragged && Math.abs(x + 0.5 - CX) <= hw + flare;
  });
  c.sk.fill("dead-stump", mask, ramp4(hex("#5e4a38")));
  strokes(c, mask, ramp4(hex("#5e4a38")), 4, true);
  setExtents(c, mask);
  c.ex = CX;
  c.ey = GROUND - 1;
  c.ew = 5 * c.S;
  c.eh = 9 * c.S;
  c.entrance = "arch";
};

const bazaarMesa: Base = (c) => {
  const hw = 18 * c.S;
  const top = GROUND - 17 * c.S;
  const k = c.rng() * 6;
  const mask = c.sk.mask(CX - hw - 5, top - 4 * c.S, CX + hw + 5, GROUND - 1, (x, y) => {
    const t = (y - top) / (GROUND - top);
    const half = hw * (0.78 + 0.22 * t) + Math.sin(y * 0.7 + k) * 0.8;
    const dx = Math.abs(x + 0.5 - CX);
    // Wind-worn top: a soft hump with one shoulder.
    const crown =
      top -
      3.5 * c.S * Math.max(0, 1 - (dx / half) ** 2) -
      (x > CX ? 1.5 * c.S : 0) * Math.max(0, 1 - Math.abs(x - CX - hw * 0.45) / (hw * 0.35));
    return y >= crown && dx <= half;
  });
  c.sk.fill("sandstone-mesa", mask, c.m.main);
  // Strata: wavy bands of a darker and a lighter sandstone.
  for (let y = mask.y0 + 3; y <= mask.y1; y++)
    for (let x = mask.x0; x <= mask.x1; x++) {
      if (!mask.has(x, y)) continue;
      const band = Math.round(y + Math.sin(x * 0.25 + k) * 1.2);
      if (band % 6 === 0 && (x + y) % 7 !== 0) c.sk.dot(x, y, c.m.main[2]!);
      else if (band % 6 === 1 && x < CX && (x + y) % 3 === 0) c.sk.dot(x, y, c.m.main[0]!);
    }
  setExtents(c, mask);
  c.ex = CX + (c.rng() - 0.5) * hw;
  c.ey = GROUND - 1;
  c.ew = 6 * c.S;
  c.eh = 9 * c.S;
  c.entrance = "arch";
};

const bazaarAwning: Base = (c) => {
  const rx = 18 * c.S;
  const ry = 11 * c.S;
  const mask = lumpyDome(c, rx, ry, 0.05, Math.floor(c.rng() * 1e9));
  c.sk.fill("dune-mound", mask, c.m.main);
  speckle(c, mask, c.m.main, 0.02, Math.floor(c.rng() * 1e9));
  setExtents(c, mask);
  c.ex = CX - rx * 0.15;
  c.ey = GROUND - 1;
  c.ew = 6 * c.S;
  c.eh = 7 * c.S;
  c.entrance = "round";
};

/** Striped cloth awning on two poles in front of a bazaar burrow. */
function awning(c: Ctx): void {
  const S = c.S;
  const x0 = Math.round(c.ex - 10 * S);
  const x1 = Math.round(c.ex + 10 * S);
  const y0 = Math.round(GROUND - 14 * S);
  const pole = ramp4(hex("#7a5232"));
  for (const px of [x0 + 1, x1 - 1]) {
    const pm = c.sk.mask(px, y0, px + 1, GROUND - 1, () => true);
    c.sk.fill("awning-pole", pm, pole, { attach: true });
  }
  const stripeA = c.m.accent;
  const stripeB = ramp4(hex("#efe1b8"));
  const cloth = c.sk.mask(x0 - 2, y0 - 4 * S, x1 + 2, y0 + 3, (x, y) => {
    const t = (x - x0 + 2) / (x1 - x0 + 4);
    const sag = Math.sin(t * Math.PI) * 1.5;
    return y >= y0 - 4 * S + t * 2 && y <= y0 + 1 + sag;
  });
  if (!c.sk.attaches(cloth)) return;
  const id = c.sk.newPart("awning", stripeA[1]);
  for (let y = cloth.y0; y <= cloth.y1; y++)
    for (let x = cloth.x0; x <= cloth.x1; x++) {
      if (!cloth.has(x, y)) continue;
      const stripe = Math.floor((x - x0) / Math.max(2, 3 * S)) % 2 === 0 ? stripeA : stripeB;
      const tone = !cloth.has(x, y - 1) ? 0 : !cloth.has(x, y + 1) ? 2 : 1;
      c.sk.put(x, y, stripe[tone]!, id.id, id.base);
    }
  // Scalloped hem.
  for (let x = cloth.x0; x <= cloth.x1; x += 3) {
    let y = cloth.y1;
    while (y > cloth.y0 && !cloth.has(x, y)) y--;
    if (cloth.has(x, y)) c.sk.dot(x, y + 1, stripeA[2]!, false);
  }
}

const bazaarJar: Base = (c) => {
  const rx = 16 * c.S;
  const ry = 11 * c.S;
  const cy = GROUND - ry;
  const mask = c.sk.mask(CX - rx - 6, cy - ry, CX + rx, GROUND - 1, (x, y) => {
    const body = ((x + 0.5 - CX) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1;
    const neck = x < CX - rx * 0.7 && x >= CX - rx - 5 && Math.abs(y + 0.5 - cy) <= ry * 0.45;
    return y < GROUND && (body || neck);
  });
  c.sk.fill("clay-jar", mask, c.m.alt);
  // Painted band.
  for (let x = mask.x0; x <= mask.x1; x++)
    for (const y of [Math.round(cy - ry * 0.35), Math.round(cy - ry * 0.35) + 1])
      if (mask.has(x, y) && x > CX - rx * 0.6)
        c.sk.dot(x, y, (x >> 1) % 2 ? c.m.accent[1]! : c.m.alt[0]!);
  setExtents(c, mask);
  c.ex = CX - rx - 3;
  c.ey = Math.round(cy + ry * 0.35);
  c.ew = 3.5 * c.S;
  c.eh = ry * 0.65;
  c.entrance = "own";
  ownHole(c, CX - rx - 3, cy, 2.6 * c.S, ry * 0.4);
};

const cavernBoulders: Base = (c) => {
  const S = c.S;
  const stones: [number, number, number, number][] = [
    [CX - 12 * S, GROUND - 8 * S, 9 * S, 8 * S],
    [CX + 11 * S, GROUND - 8 * S, 9 * S, 8 * S],
    [CX - 1 * S, GROUND - 19 * S, 14 * S, 9 * S],
  ];
  if (c.rng() < 0.6) stones.push([CX + 14 * S, GROUND - 18 * S, 6 * S, 5 * S]);
  let x0 = 999;
  let x1 = 0;
  let top = 999;
  stones.forEach(([sx, sy, rx, ry], i) => {
    const m = c.sk.mask(
      sx - rx,
      sy - ry,
      sx + rx,
      Math.min(GROUND - 1, sy + ry),
      (x, y) => y < GROUND && ellipseFn(sx, sy, rx, ry)(x, y),
    );
    c.sk.fill(`boulder-${i}`, m, i % 2 ? c.m.alt : c.m.main, { attach: i > 0 });
    speckle(c, m, i % 2 ? c.m.alt : c.m.main, 0.03, i * 77 + Math.floor(c.rng() * 1e6));
    x0 = Math.min(x0, m.x0);
    x1 = Math.max(x1, m.x1);
    top = Math.min(top, m.y0);
  });
  c.bx0 = x0;
  c.bx1 = x1;
  c.btop = top;
  c.ex = CX;
  c.ey = GROUND - 1;
  c.ew = 6 * S;
  c.eh = 10 * S;
  c.entrance = "arch";
};

const cavernCrystalRock: Base = (c) => {
  const rx = 17 * c.S;
  const ry = 15 * c.S;
  const mask = lumpyDome(c, rx, ry, 0.14, Math.floor(c.rng() * 1e9));
  c.sk.fill("cave-rock", mask, c.m.main);
  // Facets: a few hard light planes.
  for (let y = mask.y0; y <= mask.y1; y++)
    for (let x = mask.x0; x <= mask.x1; x++)
      if (mask.has(x, y) && (x - y * 0.6 + 200) % 11 < 1) c.sk.dot(x, y, c.m.main[2]!);
  setExtents(c, mask);
  c.ex = CX + (c.rng() - 0.5) * rx * 0.6;
  c.ey = GROUND - 1;
  c.ew = 6.5 * c.S;
  c.eh = 10 * c.S;
  c.entrance = pick(c.rng, ["arch", "slit"] as const);
};

const cavernGeode: Base = (c) => {
  const rx = 16 * c.S;
  const ry = 13 * c.S;
  const mask = c.sk.mask(
    CX - rx,
    GROUND - ry * 2,
    CX + rx,
    GROUND - 1,
    (x, y) => y < GROUND && ellipseFn(CX, GROUND - ry + 2, rx, ry)(x, y),
  );
  c.sk.fill("geode-shell", mask, c.m.alt);
  const inner = c.sk.mask(
    CX - rx * 0.62,
    GROUND - ry * 1.5,
    CX + rx * 0.62,
    GROUND - 2,
    ellipseFn(CX, GROUND - ry + 3, rx * 0.6, ry * 0.62),
  );
  c.sk.fill("geode-crystals", inner, c.m.accent, { light: 0.15 });
  // Crystal facets inside.
  for (let y = inner.y0; y <= inner.y1; y++)
    for (let x = inner.x0; x <= inner.x1; x++)
      if (inner.has(x, y) && (x * 3 + y * 5) % 7 === 0) c.sk.dot(x, y, c.m.accent[0]!);
  const hole = c.sk.mask(
    CX - rx * 0.3,
    GROUND - ry * 0.9,
    CX + rx * 0.3,
    GROUND - 2,
    ellipseFn(CX, GROUND - 2, rx * 0.28, ry * 0.55),
  );
  c.sk.fill("geode-hollow", hole, ramp4(hex("#1a1426")), { flat: 1 });
  setExtents(c, mask);
  c.ex = CX;
  c.ey = GROUND - 1;
  c.ew = 0;
  c.eh = 0;
  c.entrance = "own";
};

const reefConch: Base = (c) => {
  const S = c.S;
  const rx = 18 * S;
  const ry = 12 * S;
  const cy = GROUND - ry;
  const mask = c.sk.mask(CX - rx, cy - ry - 2, CX + rx + 6 * S, GROUND - 1, (x, y) => {
    const body = ellipseFn(CX, cy, rx, ry)(x, y);
    const tip =
      x > CX + rx * 0.5 &&
      x <= CX + rx + 6 * S &&
      Math.abs(y + 0.5 - (cy - 2)) <= (CX + rx + 6 * S - x) * 0.5;
    return y < GROUND && (body || tip);
  });
  c.sk.fill("conch-shell", mask, c.m.main);
  // Spiral ridges.
  for (let i = 0; i < 4; i++) {
    const sx = CX + rx * (0.15 + i * 0.22);
    for (let y = mask.y0; y <= mask.y1; y++)
      for (let x = Math.round(sx - 1); x <= Math.round(sx); x++)
        if (mask.has(x, y) && Math.abs(y - cy) < ry * (1 - i * 0.18)) c.sk.dot(x, y, c.m.main[2]!);
  }
  // Pink inner lip and opening.
  const lip = c.sk.mask(
    CX - rx,
    cy - ry * 0.8,
    CX - rx * 0.2,
    GROUND - 1,
    ellipseFn(CX - rx * 0.55, cy + 1, rx * 0.42, ry * 0.85),
  );
  c.sk.fill("conch-lip", lip, ramp4(hex("#f28c8c")), { light: 0.1 });
  setExtents(c, mask);
  c.ex = CX - rx * 0.55;
  c.ey = GROUND - 1;
  c.entrance = "own";
  ownHole(c, CX - rx * 0.55, cy + 2, rx * 0.24, ry * 0.55);
};

const reefCoral: Base = (c) => {
  const rx = 16 * c.S;
  const ry = 11 * c.S;
  const mask = lumpyDome(c, rx, ry, 0.1, Math.floor(c.rng() * 1e9));
  c.sk.fill("reef-rock", mask, ramp4(hex("#8e8678")));
  speckle(c, mask, ramp4(hex("#8e8678")), 0.05, Math.floor(c.rng() * 1e9));
  setExtents(c, mask);
  c.ex = CX + (c.rng() - 0.5) * rx * 0.5;
  c.ey = GROUND - 1;
  c.ew = 5.5 * c.S;
  c.eh = 7 * c.S;
  c.entrance = "round";
};

const reefClam: Base = (c) => {
  const S = c.S;
  const rx = 18 * S;
  const ry = 8 * S;
  const lower = c.sk.mask(
    CX - rx,
    GROUND - ry,
    CX + rx,
    GROUND - 1,
    (x, y) => y < GROUND && ellipseFn(CX, GROUND - ry * 0.4, rx, ry)(x, y),
  );
  c.sk.fill("clam-lower", lower, c.m.main);
  const upper = c.sk.mask(CX - rx, GROUND - ry * 3.2, CX + rx, GROUND - ry * 0.9, (x, y) => {
    const dx = (x + 0.5 - CX) / rx;
    const top = GROUND - ry * 3.1 + ry * 1.6 * dx * dx;
    return y >= top && y <= GROUND - ry * 0.9 - Math.abs(dx) * 2;
  });
  c.sk.fill("clam-upper", upper, c.m.main, { attach: true });
  for (let x = upper.x0; x <= upper.x1; x += Math.max(3, Math.round(4 * S)))
    for (let y = upper.y0; y <= upper.y1; y++) if (upper.has(x, y)) c.sk.dot(x, y, c.m.main[2]!);
  const gap = c.sk.mask(
    CX - rx * 0.8,
    GROUND - ry * 1.3,
    CX + rx * 0.8,
    GROUND - ry * 0.4,
    (x, y) => !upper.has(x, y) && ellipseFn(CX, GROUND - ry * 0.85, rx * 0.8, ry * 0.45)(x, y),
  );
  c.sk.fill("clam-mouth", gap, ramp4(hex("#2a1830")), { flat: 1 });
  // A pearl glinting inside.
  c.sk.dot(Math.round(CX + rx * 0.2), Math.round(GROUND - ry * 0.85), hex("#fff4e6"));
  c.sk.dot(Math.round(CX + rx * 0.2) + 1, Math.round(GROUND - ry * 0.85), hex("#d8c8e8"));
  c.bx0 = upper.x0;
  c.bx1 = upper.x1;
  c.btop = upper.y0;
  c.ex = CX;
  c.ey = GROUND - 1;
  c.entrance = "own";
};

const jungleLog: Base = (c) => {
  const S = c.S;
  const hw = 18 * S;
  const r = 8 * S;
  const cy = GROUND - r;
  const bark = c.m.main;
  const mask = c.sk.mask(
    CX - hw - r,
    cy - r,
    CX + hw,
    GROUND - 1,
    (x, y) =>
      y < GROUND &&
      ((x >= CX - hw && x <= CX + hw - r * 0.3 && Math.abs(y + 0.5 - cy) <= r) ||
        ellipseFn(CX + hw - r * 0.3, cy, r * 0.55, r)(x, y)),
  );
  c.sk.fill("hollow-log", mask, bark);
  strokes(c, mask, bark, 5, false);
  // Open end: ring of light wood with a dark hollow.
  const ring = c.sk.mask(
    CX - hw - r * 0.6,
    cy - r,
    CX - hw + r * 0.6,
    GROUND - 1,
    ellipseFn(CX - hw, cy, r * 0.6, r),
  );
  c.sk.fill("log-end", ring, c.m.alt, { light: 0.2 });
  setExtents(c, mask);
  c.bx0 = Math.min(c.bx0, ring.x0);
  c.ex = CX - hw;
  c.ey = GROUND - 1;
  c.entrance = "own";
  ownHole(c, CX - hw, cy + 0.5, r * 0.42, r * 0.75);
};

const jungleRoots: Base = (c) => {
  const S = c.S;
  const hw = 8 * S;
  const top = GROUND - 26 * S;
  const mask = c.sk.mask(CX - hw - 14 * S, top - 2, CX + hw + 14 * S, GROUND - 1, (x, y) => {
    const t = (y - top) / (GROUND - top);
    const flare = t > 0.55 ? ((t - 0.55) / 0.45) ** 1.6 * 14 * S : 0;
    const root = t > 0.75 && Math.abs(Math.sin((x - CX) * 0.35)) > 0.25 ? 2 * S : 0;
    return (
      y >= top + Math.abs(Math.sin(x * 0.8)) * 2 && Math.abs(x + 0.5 - CX) <= hw + flare + root
    );
  });
  c.sk.fill("root-trunk", mask, c.m.main);
  strokes(c, mask, c.m.main, 5, true);
  setExtents(c, mask);
  // Cut top ring.
  const ringTop = c.sk.mask(CX - hw, top - 2, CX + hw, top + 3, ellipseFn(CX, top + 1, hw, 2.2));
  c.sk.fill("trunk-ring", ringTop, c.m.alt, { attach: true, light: 0.25 });
  c.ex = CX;
  c.ey = GROUND - 1;
  c.ew = 6 * S;
  c.eh = 11 * S;
  c.entrance = "arch";
};

const jungleLeafMound: Base = (c) => {
  const rx = 17 * c.S;
  const ry = 13 * c.S;
  const mask = lumpyDome(c, rx, ry, 0.06, Math.floor(c.rng() * 1e9));
  c.sk.fill("earth-mound", mask, ramp4(hex("#6a5232")));
  setExtents(c, mask);
  // Big overlapping leaves shingled over the mound.
  const rows = 3;
  for (let row = 0; row < rows; row++) {
    const y = Math.round(mask.y0 + 2 + row * ry * 0.33);
    for (let lx = mask.x0 + 3 + (row % 2) * 4; lx < mask.x1 - 2; lx += Math.round(8 * c.S)) {
      const leaf = c.sk.mask(
        lx - 5 * c.S,
        y - 2,
        lx + 5 * c.S,
        y + 4 * c.S,
        (x, yy) => mask.has(x, yy) && ellipseFn(lx, y + 1.5 * c.S, 5 * c.S, 3 * c.S)(x, yy),
      );
      c.sk.fill(`leaf-${row}-${lx}`, leaf, c.m.plant, { attach: true });
    }
  }
  c.ex = CX + (c.rng() - 0.5) * rx * 0.5;
  c.ey = GROUND - 1;
  c.ew = 5.5 * c.S;
  c.eh = 7 * c.S;
  c.entrance = "round";
};

const highCairn: Base = (c) => {
  const S = c.S;
  const rows = 3 + (c.S > 1.1 ? 1 : 0);
  let top = 999;
  let x0 = 999;
  let x1 = 0;
  for (let row = 0; row < rows; row++) {
    const halfW = (18 - row * 4.2) * S;
    const y = GROUND - 3.5 * S - row * 6.2 * S;
    const n = Math.max(1, Math.round((halfW * 2) / (8 * S)));
    for (let i = 0; i < n; i++) {
      const sx = CX - halfW + ((i + 0.5) * (halfW * 2)) / n + (c.rng() - 0.5) * 2;
      const rx = (halfW / n) * 1.05 + 0.5;
      const ry = 3.6 * S;
      const m = c.sk.mask(
        sx - rx,
        y - ry,
        sx + rx,
        Math.min(GROUND - 1, y + ry),
        (x, yy) => yy < GROUND && ellipseFn(sx, y, rx, ry)(x, yy),
      );
      const r = (i + row) % 3 === 0 ? c.m.alt : c.m.main;
      if (c.sk.fill(`cairn-stone-${row}-${i}`, m, r, { attach: row > 0 })) {
        top = Math.min(top, m.y0);
        x0 = Math.min(x0, m.x0);
        x1 = Math.max(x1, m.x1);
      }
    }
  }
  c.bx0 = x0;
  c.bx1 = x1;
  c.btop = top;
  c.ex = CX + (c.rng() - 0.5) * 8 * S;
  c.ey = GROUND - 1;
  c.ew = 5.5 * S;
  c.eh = 8 * S;
  c.entrance = "arch";
};

const highTurf: Base = (c) => {
  const rx = 18 * c.S;
  const ry = 12 * c.S;
  const mask = lumpyDome(c, rx, ry, 0.05, Math.floor(c.rng() * 1e9));
  c.sk.fill("turf-earth", mask, ramp4(hex("#7a6448")));
  setExtents(c, mask);
  const grass = c.sk.mask(
    mask.x0,
    mask.y0 - 1,
    mask.x1,
    mask.y0 + ry * 0.55,
    (x, y) => mask.has(x, y) && y < mask.y0 + ry * 0.45 + Math.sin(x * 1.1) * 1.5,
  );
  c.sk.fill("turf-grass", grass, c.m.plant, { attach: true });
  // Stone door frame.
  c.ex = CX + (c.rng() - 0.5) * rx * 0.4;
  c.ey = GROUND - 1;
  c.ew = 5.5 * c.S;
  c.eh = 8 * c.S;
  c.entrance = "arch";
  const fx0 = Math.round(c.ex - c.ew - 2);
  const fx1 = Math.round(c.ex + c.ew + 2);
  const fy = Math.round(GROUND - c.eh - 3);
  const frame = c.sk.mask(fx0, fy, fx1, GROUND - 1, (x, y) => {
    const dx = (x + 0.5 - c.ex) / (c.ew + 2.5);
    const dy = (y + 0.5 - (GROUND - c.eh * 0.45)) / (c.eh * 0.55 + 2.5);
    return y >= GROUND - c.eh * 0.45 ? Math.abs(dx) <= 1 : dx * dx + dy * dy <= 1;
  });
  c.sk.fill("door-frame", frame, c.m.main, { attach: true });
};

const highCrag: Base = (c) => {
  const S = c.S;
  const hw = 20 * S;
  const lean = c.rng() < 0.5 ? -1 : 1;
  const k = c.rng() * 6;
  // A tilted slab of bedrock: angular steps, an overhang over the burrow.
  const mask = c.sk.mask(CX - hw - 4, GROUND - 24 * S, CX + hw + 4, GROUND - 1, (x, y) => {
    const u = (x + 0.5 - CX) / hw;
    if (Math.abs(u) > 1) return false;
    const ridge = GROUND - (10 + 9 * (1 - Math.abs(u + lean * 0.35))) * S;
    const step = Math.floor((u * lean + 1) * 2.2) * 2.2 * S;
    return y >= ridge + step * 0.6 + Math.sin(x * 0.9 + k);
  });
  c.sk.fill("crag-rock", mask, c.m.main);
  for (let y = mask.y0; y <= mask.y1; y++)
    for (let x = mask.x0; x <= mask.x1; x++)
      if (mask.has(x, y) && mask.has(x - 2, y + 1) && (x * 2 + y * 5) % 17 === 0) {
        c.sk.dot(x, y, c.m.main[3]!);
        c.sk.dot(x - 1, y + 1, c.m.main[2]!);
      }
  setExtents(c, mask);
  // Heather and turf along the top edge.
  const turf = c.sk.mask(
    mask.x0,
    mask.y0 - 1,
    mask.x1,
    mask.y1,
    (x, y) => mask.has(x, y) && !mask.has(x, y - 2),
  );
  c.sk.fill("crag-turf", turf, c.m.plant, { attach: true });
  c.ex = CX - lean * hw * 0.3;
  c.ey = GROUND - 1;
  c.ew = 6 * S;
  c.eh = 8 * S;
  c.entrance = pick(c.rng, ["arch", "slit"] as const);
};

export const BASES: Record<BiomeId, readonly [string, Base][]> = {
  swamp: [
    ["mud-dome", swampMud],
    ["reed-nest", swampNest],
    ["dead-stump", swampStump],
  ],
  bazaar: [
    ["sandstone-burrow", bazaarMesa],
    ["awning-den", bazaarAwning],
    ["clay-jar", bazaarJar],
  ],
  caverns: [
    ["boulder-cave", cavernBoulders],
    ["crystal-rock", cavernCrystalRock],
    ["geode", cavernGeode],
  ],
  reef: [
    ["conch-grotto", reefConch],
    ["coral-mound", reefCoral],
    ["giant-clam", reefClam],
  ],
  jungle: [
    ["hollow-log", jungleLog],
    ["root-hollow", jungleRoots],
    ["leaf-mound", jungleLeafMound],
  ],
  highlands: [
    ["cairn-burrow", highCairn],
    ["turf-mound", highTurf],
    ["crag-overhang", highCrag],
  ],
};

export const LAIR_BASES: Readonly<Record<BiomeId, readonly string[]>> = Object.fromEntries(
  Object.entries(BASES).map(([b, list]) => [b, list.map(([n]) => n)]),
) as Record<BiomeId, string[]>;

// ----- entrance -----

const HOLE: Ramp = [hex("#6a4a46"), hex("#47303a"), hex("#2a1c26"), hex("#120c12")];

export function ownHole(c: Ctx, x: number, y: number, rx: number, ry: number): void {
  // A hollow's mouth (log end, jar neck): a shaded rim, then the same door
  // the biome's other lairs use, never a black hole.
  const m = c.sk.mask(x - rx, y - ry, x + rx, y + ry, ellipseFn(x, y, rx, ry));
  c.sk.fill("entrance-rim", m, HOLE, { flat: 1 });
  const irx = Math.max(1.5, rx - 1.5);
  const iry = Math.max(2, ry - 1.5);
  const inner = c.sk.mask(x - irx, y - iry, x + irx, y + iry, ellipseFn(x, y + 0.5, irx, iry));
  if (inner.count > 4) paintDoor(c, inner, "entrance-hole", x, irx, y - iry, y + iry);
}

/**
 * A lair's doorway (ADR-0049, Mikey 2026-12-30: no black holes): a framed
 * opening a little smaller than the old hole, closed by a door that fits the
 * biome (plank doors, woven kelp, striped cloth, a crystal-lit hide), standing
 * ajar so a sliver of warm light shows inside.
 */
const DOOR: Record<BiomeId, { r: Ramp; kind: "planks" | "curtain"; glow: RGB }> = {
  jungle: { r: ramp4(hex("#a06a3a")), kind: "planks", glow: hex("#ffd27a") },
  swamp: { r: ramp4(hex("#7c6a44")), kind: "planks", glow: hex("#e8e07a") },
  highlands: { r: ramp4(hex("#8e5c36")), kind: "planks", glow: hex("#ffcf80") },
  reef: { r: ramp4(hex("#3e9a8e")), kind: "curtain", glow: hex("#bff4ff") },
  bazaar: { r: ramp4(hex("#c4503c")), kind: "curtain", glow: hex("#ffd890") },
  caverns: { r: ramp4(hex("#5c4c78")), kind: "curtain", glow: hex("#7ff0f0") },
};

/** Fills an opening with the biome's door, ajar on its right with warm light behind. */
function paintDoor(
  c: Ctx,
  m: Mask,
  name: string,
  ex: number,
  ew: number,
  top: number,
  bottom: number,
): void {
  const d = DOOR[c.biome];
  const eh = bottom - top;
  c.sk.fill(name, m, d.r, { flat: 1 });
  const gapX = ex + ew - Math.max(2, ew * 0.35);
  for (let y = m.y0; y <= m.y1; y++)
    for (let x = m.x0; x <= m.x1; x++) {
      if (!m.has(x, y)) continue;
      // The door stands ajar: warm light in the gap on the hinge-free side.
      if (x > gapX && y > m.y0 + 1) {
        c.sk.dot(x, y, x > gapX + 1 ? d.glow : mix(d.glow, d.r[2]!, 0.45));
        continue;
      }
      let tone = x < ex - ew * 0.3 ? 0 : 1;
      if (d.kind === "planks") {
        // Plank seams every 3 px, a cross brace, a ring handle.
        if (Math.round(x - ex + 30) % 3 === 0) tone = 3;
        else if (Math.abs(y - (bottom - eh * 0.4)) < 0.6) tone = 2;
      } else {
        // Hanging folds and a fringe at the hem.
        tone = (Math.round(x - ex + 30) % 3 === 0 ? 2 : tone) as number;
        if (y >= bottom - 1 && (x & 1) === 0) tone = 3;
        if (c.biome === "bazaar" && Math.abs(y - (top + eh * 0.35)) < 1) {
          c.sk.dot(x, y, c.m.accent[1]!);
          continue;
        }
      }
      // Top of the opening in shadow under the lintel.
      if (!m.has(x, y - 1)) tone = 3;
      c.sk.dot(x, y, d.r[tone]!);
    }
  if (d.kind === "planks") {
    const hx = Math.round(ex + ew * 0.25);
    const hy = Math.round(bottom - eh * 0.45);
    if (m.has(hx, hy)) c.sk.dot(hx, hy, hex("#e8c860"));
  }
}

export function entrance(c: Ctx): void {
  if (c.entrance === "own" || c.ew <= 0) return;
  const ex = c.ex;
  const ew = Math.max(3, c.ew * 0.72);
  const eh = Math.max(5, c.eh * 0.82);
  const bottom = GROUND - 1;
  const top = bottom - eh;
  const m = c.sk.mask(ex - ew, top, ex + ew, bottom, (x, y) => {
    const dx = (x + 0.5 - ex) / ew;
    if (c.entrance === "slit") return Math.abs(dx) <= 0.5 + ((y - top) / eh) * 0.4 && y > top;
    if (c.entrance === "round")
      return ellipseFn(ex, bottom - eh * 0.45, ew, eh * 0.62)(x, y) && y <= bottom;
    const cy = top + ew;
    return (y >= cy && Math.abs(dx) <= 1) || ellipseFn(ex, cy, ew, ew)(x, y);
  });
  // The doorway must sit on the structure (inside or touching it).
  if (!c.sk.attaches(m, false)) {
    c.sk.dropped.push("entrance");
    return;
  }
  paintDoor(c, m, "entrance", ex, ew, top, bottom);
  // Frame: the structure's pixels hugging the opening become a lintel and
  // posts (lit on the left, shaded on the right), two pixels deep.
  const frame = c.m.alt;
  for (let y = m.y0 - 2; y <= m.y1; y++)
    for (let x = m.x0 - 2; x <= m.x1 + 2; x++) {
      if (m.has(x, y) || !c.sk.filled(x, y)) continue;
      let near = 0;
      for (let r = 1; r <= 2 && !near; r++)
        if (m.has(x + r, y) || m.has(x - r, y) || m.has(x, y + r)) near = r;
      if (!near) continue;
      c.sk.dot(x, y, near === 1 ? frame[3]! : x < ex ? frame[1]! : frame[2]!);
    }
  // A step of trodden ground at the threshold.
  for (let x = Math.round(ex - ew); x <= ex + ew; x++)
    if (m.has(x, bottom)) c.sk.dot(x, bottom, c.m.ground[1]!);
}

function eyes(c: Ctx, tribe: TribeId | null): void {
  if (c.rng() > (tribe ? 0.5 : 0.25)) return;
  const x = Math.round(c.ex);
  const y = Math.round(GROUND - Math.max(4, c.eh * 0.5));
  const glow =
    tribe === "emberclaw"
      ? hex("#ffb04a")
      : tribe === "tidewalkers"
        ? hex("#9ae8ff")
        : hex("#f6e27a");
  for (const dx of [-2, 1]) {
    const i = (y * W + x + dx) * 4;
    if (i >= 0 && c.sk.part[y * W + x + dx]! >= 0 && c.sk.col[i]! < 80) c.sk.dot(x + dx, y, glow);
  }
}

// ----- tops and side props -----

export type Prop = (c: Ctx, x: number, y: number, side: -1 | 1) => void;

const reedTuft: Prop = (c, x, y) => {
  const r = ramp4(hex("#8aa04a"));
  for (let i = -2; i <= 2; i++) {
    const h = Math.round((6 + (2 - Math.abs(i)) * 2) * c.S);
    const m = c.sk.mask(x + i * 2, y - h, x + i * 2, y, () => true);
    c.sk.fill(`reed-${i}`, m, r, { attach: true, flat: i < 0 ? 0 : 1 });
  }
  const cat = c.sk.mask(x - 1, y - 12 * c.S, x, y - 9 * c.S, () => true);
  c.sk.fill("cattail", cat, ramp4(hex("#6a4428")), { attach: true });
};

const tuft: Prop = (c, x, y) => {
  const r = c.m.plant;
  const m = c.sk.mask(
    x - 3,
    y - 4,
    x + 3,
    y,
    (xx, yy) => yy >= y - 4 + Math.abs(xx - x) * 0.9 - ((xx + yy) % 2),
  );
  c.sk.fill("grass-tuft", m, r, { attach: true });
};

const mushroom: Prop = (c, x, y) => {
  const cap = ramp4(c.biome === "caverns" ? hex("#58c8b8") : hex("#d0583a"));
  const stem = c.sk.mask(x, y - 4, x + 1, y, () => true);
  if (!c.sk.fill("mushroom-stem", stem, ramp4(hex("#e8dcc0")), { attach: true })) return;
  const top = c.sk.mask(
    x - 3,
    y - 7,
    x + 4,
    y - 4,
    (xx, yy) => ellipseFn(x + 1, y - 4, 3.6, 3)(xx, yy) && yy <= y - 4,
  );
  c.sk.fill("mushroom-cap", top, cap, { attach: true });
  c.sk.dot(x - 1, y - 6, hex("#fff2dc"));
};

const crystal: Prop = (c, x, y) => {
  const r = c.biome === "caverns" ? c.m.accent : ramp4(hex("#7fe0e8"));
  const h = Math.round((7 + c.rng() * 5) * c.S);
  for (const [dx, hh, w] of [
    [0, h, 2],
    [-3, h * 0.6, 1.5],
    [3, h * 0.7, 1.5],
  ] as const) {
    const m = c.sk.mask(
      x + dx - w,
      y - hh,
      x + dx + w,
      y,
      (xx, yy) => Math.abs(xx + 0.5 - (x + dx)) <= w * Math.min(1, (yy - (y - hh)) / 2.5),
    );
    c.sk.fill(`crystal-${dx}`, m, r, { attach: true, light: 0.15 });
  }
};

const coralBranch: Prop = (c, x, y) => {
  const r = c.rng() < 0.5 ? c.m.alt : c.m.accent;
  const h = Math.round(9 * c.S);
  const parts: [number, number, number, number][] = [
    [x, y, x, y - h],
    [x, y - h * 0.5, x - 3, y - h * 0.85],
    [x, y - h * 0.4, x + 3, y - h * 0.75],
  ];
  parts.forEach(([ax, ay, bx, by], i) => {
    const m = c.sk.mask(Math.min(ax, bx) - 1, by - 1, Math.max(ax, bx) + 1, ay, (xx, yy) => {
      const t = (yy - ay) / (by - ay || 1);
      return t >= 0 && t <= 1 && Math.abs(xx + 0.5 - (ax + (bx - ax) * t)) <= 1.1;
    });
    c.sk.fill(`coral-${i}`, m, r, { attach: true });
    c.sk.dot(Math.round(bx), Math.round(by) - 1, r[0]!);
  });
};

const shell: Prop = (c, x, y) => {
  const r = ramp4(pick(c.rng, [hex("#f4d6b8"), hex("#f2a0a0"), hex("#e8c070")]));
  const m = c.sk.mask(
    x - 3,
    y - 4,
    x + 3,
    y,
    (xx, yy) => ellipseFn(x, y - 1, 3, 3)(xx, yy) && yy <= y,
  );
  if (c.sk.fill("shell", m, r, { attach: true })) {
    for (let i = -2; i <= 2; i += 2) c.sk.dot(x + i, y - 2, r[2]!);
  }
};

const fern: Prop = (c, x, y, side) => {
  const r = c.m.plant;
  for (let k = 0; k < 3; k++) {
    const len = (6 + k * 2) * c.S;
    const ang = -Math.PI / 2 + side * (0.4 + k * 0.35);
    const m = c.sk.mask(x - len, y - len, x + len, y, (xx, yy) => {
      const t = ((xx + 0.5 - x) * Math.cos(ang) + (yy + 0.5 - y) * Math.sin(ang)) / len;
      const d = Math.abs(-(xx + 0.5 - x) * Math.sin(ang) + (yy + 0.5 - y) * Math.cos(ang));
      return t >= 0 && t <= 1 && d <= 1.6 * (1 - t) + 0.4;
    });
    c.sk.fill(`fern-${k}`, m, r, { attach: true });
  }
};

const rock: Prop = (c, x, y) => {
  const r = c.biome === "bazaar" ? ramp4(hex("#c0804a")) : ramp4(hex("#8c8a90"));
  const rx = (3 + c.rng() * 2) * c.S;
  const m = c.sk.mask(
    x - rx,
    y - rx,
    x + rx,
    y,
    (xx, yy) => ellipseFn(x, y - rx * 0.4, rx, rx * 0.75)(xx, yy) && yy <= y,
  );
  c.sk.fill("rock", m, r, { attach: true });
};

const pot: Prop = (c, x, y) => {
  const r = c.m.alt;
  const m = c.sk.mask(
    x - 4,
    y - 8,
    x + 4,
    y,
    (xx, yy) =>
      (ellipseFn(x, y - 3.5, 3.8, 3.6)(xx, yy) ||
        (Math.abs(xx + 0.5 - x) <= 1.6 && yy >= y - 8 && yy < y - 5)) &&
      yy <= y,
  );
  if (c.sk.fill("clay-pot", m, r, { attach: true })) c.sk.dot(x - 1, y - 7, r[3]!);
};

const bones: Prop = (c, x, y) => {
  const r = ramp4(hex("#e8e0c8"));
  const m = c.sk.mask(
    x - 4,
    y - 3,
    x + 4,
    y,
    (xx, yy) =>
      (yy === y - 1 && Math.abs(xx - x) <= 3) ||
      ((Math.abs(xx - x) === 4 || Math.abs(xx - x) === 3) && yy >= y - 2 && yy <= y),
  );
  c.sk.fill("bones", m, r, { attach: true });
};

const flower: Prop = (c, x, y) => {
  const stem = c.sk.mask(x, y - 5, x, y, () => true);
  if (!c.sk.fill("flower-stem", stem, c.m.plant, { attach: true })) return;
  const petal = c.biome === "highlands" ? c.m.accent : ramp4(hex("#e86a9a"));
  const m = c.sk.mask(
    x - 2,
    y - 8,
    x + 2,
    y - 4,
    (xx, yy) => Math.abs(xx - x) + Math.abs(yy - (y - 6)) <= 2,
  );
  c.sk.fill("flower", m, petal, { attach: true });
  c.sk.dot(x, y - 6, hex("#f6e07a"));
};

const stalagmite: Prop = (c, x, y) => {
  const h = Math.round((8 + c.rng() * 6) * c.S);
  const m = c.sk.mask(
    x - 3,
    y - h,
    x + 3,
    y,
    (xx, yy) => Math.abs(xx + 0.5 - x) <= 3 * ((yy - (y - h)) / h) + 0.4,
  );
  c.sk.fill("stalagmite", m, c.m.alt, { attach: true });
};

const lily: Prop = (c, x, y) => {
  const water = ramp4(hex("#3f6f62"));
  const m = c.sk.mask(x - 6, y - 1, x + 6, y + 2, ellipseFn(x, y + 0.5, 6, 2));
  c.sk.fill("puddle", m, water, { attach: true, flat: 1 });
  c.sk.dot(x - 2, y, hex("#6a9a4a"));
  c.sk.dot(x - 1, y, hex("#7fb35a"));
  c.sk.dot(x + 3, y + 1, hex("#9cc8b8"));
};

export const TOPS: Record<BiomeId, readonly Prop[]> = {
  swamp: [reedTuft, mushroom, tuft],
  bazaar: [tuft, pot, rock],
  caverns: [crystal, crystal, stalagmite],
  reef: [coralBranch, coralBranch, shell],
  jungle: [fern, flower, tuft, mushroom],
  highlands: [tuft, flower, rock],
};
export const SIDES: Record<BiomeId, readonly Prop[]> = {
  swamp: [reedTuft, lily, bones, mushroom],
  bazaar: [pot, rock, bones, tuft],
  caverns: [crystal, mushroom, stalagmite, rock],
  reef: [shell, coralBranch, rock, shell],
  jungle: [fern, mushroom, flower, rock],
  highlands: [rock, tuft, flower, bones],
};

// ----- tribe trims and banner -----

/** `grand`: a landmark, where the 1 px garland would read as a stray dotted line (ADR-0078). */
export function mossTrim(c: Ctx, grand = false): void {
  const moss = ramp4(hex("#4f9a3a"));
  for (let x = c.bx0 + 2; x <= c.bx1 - 2; x++) {
    const top = c.sk.topAt(x);
    if (top < 0 || (x * 5) % 7 > 3) continue;
    const len = 1 + ((x * 13) % 3);
    for (let k = 0; k <= len; k++)
      c.sk.dot(x, top + k, k === 0 ? moss[0]! : moss[k === len ? 2 : 1]!);
  }
  // A leaf garland over the entrance.
  if (c.ew > 0 && !grand)
    for (let i = -2; i <= 2; i++) {
      const lx = Math.round(c.ex + i * c.ew * 0.45);
      const ly = Math.round(GROUND - 1 - c.eh - 1 + Math.abs(i) * 0.6);
      c.sk.dot(lx, ly, moss[1]!);
      c.sk.dot(lx + 1, ly, moss[0]!);
    }
}

export function emberTrim(c: Ctx, grand = false): void {
  // A ring-stone brazier with embers beside the entrance.
  const side = c.ex < CX ? 1 : -1;
  const x = Math.round(c.ex + side * (c.ew + 6 * c.S));
  const stone = ramp4(hex("#6a5c58"));
  const m = c.sk.mask(x - 3, GROUND - 4, x + 3, GROUND - 1, (xx, yy) =>
    ellipseFn(x, GROUND - 2, 3.5, 2.4)(xx, yy),
  );
  if (!c.sk.fill("ember-brazier", m, stone, { attach: true })) return;
  const fire = [hex("#fff0a0"), hex("#ffb040"), hex("#e0552b"), hex("#8a2a1a")];
  const flame: [number, number, number][] = [
    [0, -4, 0],
    [-1, -4, 1],
    [1, -4, 1],
    [0, -5, 1],
    [0, -6, 2],
    [-1, -5, 2],
    [1, -6, 3],
  ];
  for (const [dx, dy, t] of flame) c.sk.dot(x + dx, GROUND + dy, fire[t]!, false);
  // Ember-coloured stones set into the structure's base.
  if (!grand)
    for (let x2 = c.bx0 + 3; x2 < c.bx1 - 3; x2 += 6) {
      if (c.sk.part[(GROUND - 2) * W + x2]! >= 0 && c.sk.part[(GROUND - 2) * W + x2]! < SKIRT) {
        c.sk.dot(x2, GROUND - 2, hex("#c85a2a"));
        c.sk.dot(x2 + 1, GROUND - 2, hex("#8a3a1e"));
      }
    }
}

export function tideTrim(c: Ctx, grand = false): void {
  // A string of shells over the entrance and a tide pool on the skirt.
  const shellC = [hex("#f6e6d0"), hex("#9ad8e8")];
  if (c.ew > 0 && !grand)
    for (let i = -3; i <= 3; i++) {
      const sx = Math.round(c.ex + i * c.ew * 0.35);
      const sy = Math.round(GROUND - 1 - c.eh - 1 + i * i * 0.12);
      c.sk.dot(sx, sy, shellC[i % 2 === 0 ? 0 : 1]!);
    }
  const side = c.ex < CX ? 1 : -1;
  const px = Math.round(CX + side * (c.bx1 - c.bx0) * 0.45);
  const pool = c.sk.mask(px - 5, GROUND, px + 5, GROUND + 3, ellipseFn(px, GROUND + 1, 5, 1.8));
  const water = ramp4(hex("#2f8fd8"));
  const id = c.sk.newPart("tide-pool", water[1], SKIRT + 1);
  for (let y = pool.y0; y <= pool.y1; y++)
    for (let x = pool.x0; x <= pool.x1; x++)
      if (pool.has(x, y)) c.sk.put(x, y, water[pool.has(x, y - 1) ? 1 : 0]!, id.id, id.base);
}

const EMBLEM: Record<TribeId, readonly string[]> = {
  // 5x5 glyphs: leaf, flame, wave.
  mossborn: ["..#..", ".###.", "#.#.#", ".###.", "..#.."],
  emberclaw: ["..#..", ".##..", ".###.", "#####", ".###."],
  tidewalkers: [".....", ".##..", "#..#.", "...##", "....."],
};

export function banner(c: Ctx, tribe: TribeId): void {
  // Planted on the highest point of the structure, slightly right of centre.
  let best = -1;
  let bx = CX;
  for (let x = Math.round(CX - 4); x <= Math.round(CX + 8); x++) {
    const t = c.sk.topAt(x);
    if (t >= 0 && (best < 0 || t < best)) {
      best = t;
      bx = x;
    }
  }
  if (best < 0) return;
  const poleH = Math.round(16 + 6 * c.S);
  const poleTop = best - poleH;
  const wood = ramp4(hex("#6e4a2a"));
  const pole = c.sk.mask(bx, poleTop, bx, best + 1, () => true);
  if (!c.sk.fill("banner-pole", pole, wood, { attach: true, flat: 1 })) return;
  c.sk.dot(bx, poleTop - 1, hex("#f0c860"), false);
  const cloth = ramp4(hex(TRIBES[tribe].colour));
  const fw = 10;
  const fh = 9;
  const flag = c.sk.mask(bx + 1, poleTop + 1, bx + fw + 1, poleTop + fh + 2, (x, y) => {
    const t = (x - bx - 1) / fw;
    const wave = Math.round(Math.sin(t * Math.PI * 1.5) * 0.8);
    const yy = y - wave;
    const tail = t > 0.7 ? Math.abs(yy - (poleTop + 1 + fh / 2)) < (t - 0.7) * 10 : false;
    return yy >= poleTop + 1 && yy <= poleTop + fh && x <= bx + fw && !tail;
  });
  if (!c.sk.fill("banner-cloth", flag, cloth, { attach: true, light: 0.05 })) return;
  const glyph = EMBLEM[tribe];
  const light = mix(cloth[0], [255, 246, 222], 0.6);
  glyph.forEach((row, gy) => {
    for (let gx = 0; gx < row.length; gx++)
      if (row[gx] === "#") c.sk.dot(bx + 3 + gx, poleTop + 3 + gy, light);
  });
}

// ----- compose -----

/** Lair size by tier: about tree height (Mikey 2026-12-30: lairs dwarfed the trees). */
function tierScale(tier: LairTier): number {
  return [1.25, 1.55, 1.9][tier]!;
}

/** Size tier from den strength (0-100) or, without it, from a stable weight in [0, 1). */
export function tierFor(strengthOrWeight: number, isWeight = false): LairTier {
  const v = isWeight ? strengthOrWeight * 100 : strengthOrWeight;
  return v >= 66 ? 2 : v >= 30 ? 1 : 0;
}

/**
 * Lair size for a den (ADR-0058). With a real strength tier from the den
 * snapshot (ADR-0104): a fresh den (tier 0) is small, an established one
 * (tiers 1-2) medium, a fortress (tier 3) large. Without one (offline, an older
 * snapshot) the stable per-key weight keeps the map varied.
 */
export function lairTierOf(den: {
  weight: number;
  tier: 0 | 1 | 2 | 3;
  hasTier?: boolean;
}): LairTier {
  if (!den.hasTier) return tierFor(den.weight, true);
  return den.tier === 0 ? 0 : den.tier === 3 ? 2 : 1;
}

/** Builds the lair for a den key. Deterministic: same inputs, same pixels. */
export function composeLair(
  denKey: string,
  biome: BiomeId,
  tier: LairTier,
  tribe: TribeId | null,
  unclaimed = false,
): LairArt {
  useCanvas(LAIR_W, LAIR_H, LAIR_GROUND);
  const rng = mulberry(hashString(`lair:v${LAIR_KIT_VERSION}:${biome}:${denKey}`));
  const sk = new Sketch(W, H, GROUND);
  const S = tierScale(tier) * (0.94 + rng() * 0.12);
  const c: Ctx = {
    sk,
    rng,
    S,
    m: materials(biome, rng),
    biome,
    bx0: CX - 10,
    bx1: CX + 10,
    btop: GROUND - 10,
    ex: CX,
    ey: GROUND - 1,
    ew: 5,
    eh: 7,
    entrance: "round",
  };
  const bases = BASES[biome];
  const [baseName, base] = bases[Math.floor(rng() * bases.length)]!;
  // Skirt first (ground), sized from a dry run of the base's footprint.
  skirt(c, 18 * S);
  base(c);
  if (baseName === "awning-den") awning(c);
  entrance(c);
  eyes(c, tribe);
  // Top growth on the structure's top silhouette.
  const tops = TOPS[biome];
  const nTop = rng() < 0.35 ? 2 : 1;
  for (let i = 0; i < nTop; i++) {
    const tx = Math.round(c.bx0 + 4 + rng() * Math.max(1, c.bx1 - c.bx0 - 8));
    const ty = sk.topAt(tx);
    if (ty >= 0) pick(rng, tops)(c, tx, ty + 1, rng() < 0.5 ? -1 : 1);
  }
  // Side props standing on the ground line at either side.
  const sides = SIDES[biome];
  for (const side of [-1, 1] as const) {
    if (rng() < 0.35) continue;
    const edge = sk.sideAt(GROUND - 2, side);
    if (edge < 0) continue;
    const px = Math.round(edge + side * (3 + rng() * 5));
    pick(rng, sides)(c, px, GROUND - 1, side);
  }
  if (tribe === "mossborn") mossTrim(c);
  else if (tribe === "emberclaw") emberTrim(c);
  else if (tribe === "tidewalkers") tideTrim(c);
  if (tribe) banner(c, tribe);
  // An unclaimed lair (ADR-0077) is this site's future lair: the same structure,
  // overgrown and dimmed, with a signpost. Its own RNG leaves the lair's choices alone.
  const waiting = unclaimed && !tribe;
  if (waiting) {
    const r2 = mulberry(hashString(`unclaimed:v1:${biome}:${denKey}`));
    overgrow(c, r2);
    signpost(c, r2);
  }
  sk.outline();
  if (waiting) dimStructure(sk);
  return finish(sk, [baseName, ...sk.kept.filter((k) => k !== baseName)], c);
}

// ----- unclaimed lair (ADR-0077) -----

/** Part id of the signpost, so dimming leaves it bright and readable. */
const SIGN_PART = 900;

/** Vines and moss creep up the walls; grass tufts at the foot. */
function overgrow(c: Ctx, rng: () => number): void {
  const vine = ramp4(mix(c.m.plant[1], hex("#3f6a32"), 0.4));
  const W0 = c.sk.w;
  const isWall = (x: number, y: number): boolean => {
    const p = c.sk.part[y * W0 + x]!;
    return p >= 0 && p < SKIRT;
  };
  for (let x = c.bx0; x <= c.bx1; x++) {
    if (!isWall(x, GROUND - 2) || rng() > 0.42) continue;
    const top = c.sk.topAt(x);
    const reach = Math.min(GROUND - 2 - top, Math.round(3 + rng() * 5 * c.S));
    for (let k = 0; k < reach; k++) {
      const y = GROUND - 2 - k;
      if (!isWall(x, y)) break;
      c.sk.dot(x, y, vine[k === reach - 1 ? 1 : k % 3 === 0 ? 2 : 3]!);
      if (k > 1 && k % 3 === 1 && isWall(x + 1, y)) c.sk.dot(x + 1, y, vine[1]!);
    }
  }
  // Moss settling on the roofline.
  for (let x = c.bx0 + 1; x < c.bx1; x++) {
    const top = c.sk.topAt(x);
    if (top < 0 || rng() > 0.3) continue;
    c.sk.dot(x, top, vine[0]!);
    if (rng() < 0.5) c.sk.dot(x, top + 1, vine[1]!);
  }
  const left = c.sk.sideAt(GROUND - 2, -1);
  const right = c.sk.sideAt(GROUND - 2, 1);
  if (left >= 0) tuft(c, left + 1, GROUND - 1, -1);
  if (right >= 0 && rng() < 0.7) tuft(c, right - 1, GROUND - 1, 1);
}

/** A small wooden signpost beside the lair, its board pointing at the door. */
function signpost(c: Ctx, rng: () => number): void {
  const side: -1 | 1 = c.ex < CX ? 1 : -1;
  const edge = c.sk.sideAt(GROUND - 2, side);
  if (edge < 0) return;
  let px = Math.round(edge + side * (6 + rng() * 2));
  for (let k = 0; k < 6 && (c.sk.filled(px, GROUND - 3) || c.sk.filled(px + 1, GROUND - 3)); k++)
    px += side * 2;
  const postH = Math.round(14 + c.S * 2);
  const top = GROUND - postH;
  const wood = ramp4(hex("#7a522e"));
  const plank = ramp4(hex("#b88a52"));
  const post = c.sk.mask(px, top, px + 1, GROUND - 1, () => true);
  if (!c.sk.fill("sign-post", post, wood, { attach: true, flat: 2, partId: SIGN_PART })) return;
  // Board: 13 x 6 with a pointed end toward the lair (-side).
  const bw = 13;
  const bh = 6;
  const bx0 = px + 1 - Math.floor(bw / 2);
  const by0 = top + 1;
  const tip = -side;
  const board = c.sk.mask(bx0 - 2, by0, bx0 + bw + 1, by0 + bh - 1, (x, y) => {
    const u = x - bx0;
    const v = y - by0;
    const mid = Math.abs(v - (bh - 1) / 2);
    if (tip < 0 && u < 0) return u >= -2 && mid <= 2.5 + u;
    if (tip > 0 && u >= bw) return u <= bw + 1 && mid <= 2.5 - (u - bw + 1);
    return u >= 0 && u < bw;
  });
  if (!c.sk.fill("sign-board", board, plank, { attach: true, light: 0.08, partId: SIGN_PART }))
    return;
  // Two carved lines of "writing".
  const ink = hex("#4a2e1a");
  for (const row of [by0 + 2, by0 + 4]) {
    let x = bx0 + 2;
    while (x < bx0 + bw - 2) {
      const len = 1 + Math.floor(rng() * 3);
      for (let i = 0; i < len && x + i < bx0 + bw - 2; i++) c.sk.dot(x + i, row - 1, ink);
      x += len + 1;
    }
  }
}

/** Dims and cools the structure (not the signpost or the ground) so the lair reads as empty. */
function dimStructure(sk: Sketch): void {
  for (let i = 0; i < sk.part.length; i++) {
    const p = sk.part[i]!;
    if (p < 0 || p === SIGN_PART || (p >= SKIRT && p !== OUTLINE)) continue;
    const k = i * 4;
    const r = sk.col[k]!;
    const g = sk.col[k + 1]!;
    const b = sk.col[k + 2]!;
    const l = r * 0.3 + g * 0.59 + b * 0.11;
    sk.col[k] = Math.round((r * 0.62 + l * 0.38) * 0.84);
    sk.col[k + 1] = Math.round((g * 0.62 + l * 0.38) * 0.86);
    sk.col[k + 2] = Math.round((b * 0.62 + l * 0.38) * 0.92 + 4);
  }
}

export function finish(sk: Sketch, parts: string[], c: Ctx): LairArt {
  // A soft-edged contact shadow on the ground, offset away from the light.
  const srx = (c.bx1 - c.bx0) / 2 + 6;
  const sry = 3 + c.S * 1.6;
  const scx = (c.bx0 + c.bx1) / 2 + 4;
  for (let y = Math.floor(GROUND - sry); y <= GROUND + sry; y++)
    for (let x = Math.floor(scx - srx); x <= scx + srx; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * 4;
      if (sk.col[i + 3]! > 0) continue;
      if (((x + 0.5 - scx) / srx) ** 2 + ((y + 0.5 - GROUND) / sry) ** 2 > 1) continue;
      sk.col[i] = 14;
      sk.col[i + 1] = 18;
      sk.col[i + 2] = 26;
      sk.col[i + 3] = 72;
    }
  // Trim to the opaque bounding box.
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (sk.col[(y * W + x) * 4 + 3]! > 0) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    data.set(sk.col.subarray(((y + y0) * W + x0) * 4, ((y + y0) * W + x0 + w) * 4), y * w * 4);
  return {
    w,
    h,
    data,
    anchorX: CX - x0,
    anchorY: GROUND - y0,
    parts,
    dropped: [...sk.dropped],
    body: { x0: c.bx0 - x0, y0: c.btop - y0, x1: c.bx1 - x0, y1: GROUND - y0 },
    door: { x: Math.round(c.ex - x0), y: Math.round(GROUND - 1 - c.eh / 2 - y0) },
  };
}

/** Outline colour used around lair art (exported for the map's own markers). */
export const LAIR_OUTLINE = outlineOf(hex("#6e5c3c"));
export { lighten };

/** Back to the den lair canvas. */
export function resetCanvas(): void {
  useCanvas(LAIR_W, LAIR_H, LAIR_GROUND);
}

/** Sets the canvas used by the next compose (landmarks use a bigger one). */
export function useCanvas(w: number, h: number, ground: number): { cx: number; ground: number } {
  W = w;
  H = h;
  GROUND = ground;
  CX = Math.round(w / 2);
  return { cx: CX, ground: GROUND };
}

export function newCtx(key: string, biome: BiomeId, S: number): Ctx {
  const rng = mulberry(hashString(key));
  return {
    sk: new Sketch(W, H, GROUND),
    rng,
    S,
    m: materials(biome, rng),
    biome,
    bx0: CX - 10,
    bx1: CX + 10,
    btop: GROUND - 10,
    ex: CX,
    ey: GROUND - 1,
    ew: 5,
    eh: 7,
    entrance: "round",
  };
}
