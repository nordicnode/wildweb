// Procedural village buildings (art kit trial B): the first settlement pieces —
// house (three sizes), market stall, tavern, shrine, dock and a wall with a
// gate. Same rules as the den lairs (docs/ART.md "Map art style"): four-tone
// ramps lit from the top left, flat fills with hard breaks, a one-pixel
// hue-tinted outline, every part attached (nothing floats), a hard contact
// shadow offset away from the light, and everything from the seed so the same
// seed always gives the same pixels.
import type { BiomeId } from "@wildweb/shared";
import { type Mask, Sketch } from "../lairs/sketch";
import { hashString, mulberry } from "../noise";
import { hex, type RGB } from "../pix";
import { jitter, type Ramp, ramp4 } from "../style";

export const BUILDING_KIT_VERSION = 1;

export type BuildingKind =
  | "house-small"
  | "house-medium"
  | "house-large"
  | "market-stall"
  | "tavern"
  | "shrine"
  | "dock"
  | "wall-gate";

export const BUILDING_KINDS: readonly BuildingKind[] = [
  "house-small",
  "house-medium",
  "house-large",
  "market-stall",
  "tavern",
  "shrine",
  "dock",
  "wall-gate",
];

export interface BuildingArt {
  w: number;
  h: number;
  data: Uint8ClampedArray;
  /** Bottom centre on the ground line: where the building stands. */
  anchorX: number;
  anchorY: number;
  /** Part names drawn, in order (for QA and variety tests). */
  parts: string[];
  /** Parts dropped because they would have floated. */
  dropped: string[];
  /** Extents of the structure itself (no shadow), relative to the sprite. */
  body: { x0: number; y0: number; x1: number; y1: number };
}

const W = 168;
const H = 168;
const GROUND = 132;
const CX = Math.round(W / 2);

interface Palette {
  wall: string;
  roof: string;
  trim: string;
  wood: string;
  cloth: string;
  cloth2: string;
  glow: string;
}

/** Biome anchors near the palette anchors in docs/ART.md (complementing the lair kit). */
const PALETTE: Record<BiomeId, Palette> = {
  swamp: {
    wall: "#8f7f52",
    roof: "#5c7a3e",
    trim: "#3d5a38",
    wood: "#6a5334",
    cloth: "#c8a24a",
    cloth2: "#5c7a3e",
    glow: "#ffe08a",
  },
  bazaar: {
    wall: "#e0b078",
    roof: "#c8502e",
    trim: "#8a3c22",
    wood: "#96633a",
    cloth: "#e06a3a",
    cloth2: "#f2d08a",
    glow: "#ffe6a0",
  },
  caverns: {
    wall: "#6b6480",
    roof: "#454056",
    trim: "#3a9aa8",
    wood: "#57495a",
    cloth: "#4a8a9a",
    cloth2: "#8a6ad0",
    glow: "#8ff2ff",
  },
  reef: {
    wall: "#f0dbc0",
    roof: "#dd6a58",
    trim: "#a85ac8",
    wood: "#96725e",
    cloth: "#e86a8a",
    cloth2: "#4aa8c8",
    glow: "#ffe6a0",
  },
  jungle: {
    wall: "#c8a468",
    roof: "#3f9440",
    trim: "#d95e8c",
    wood: "#77522f",
    cloth: "#e86a9a",
    cloth2: "#3f9440",
    glow: "#ffe08a",
  },
  highlands: {
    wall: "#a8aaae",
    roof: "#63687a",
    trim: "#8e64a0",
    wood: "#87755f",
    cloth: "#68789a",
    cloth2: "#c8b06a",
    glow: "#ffe6a0",
  },
};

/** Roof character by biome: steepness and how the eave and slopes read. */
const ROOF_STYLE: Record<BiomeId, { steep: number; ragged: boolean; courses: boolean }> = {
  swamp: { steep: 0.85, ragged: true, courses: false },
  bazaar: { steep: 0.78, ragged: false, courses: true },
  caverns: { steep: 1.25, ragged: false, courses: true },
  reef: { steep: 1.3, ragged: true, courses: false },
  jungle: { steep: 0.9, ragged: true, courses: false },
  highlands: { steep: 1.1, ragged: false, courses: true },
};

interface Bld {
  sk: Sketch;
  rng: () => number;
  biome: BiomeId;
  wall: Ramp;
  roof: Ramp;
  trim: Ramp;
  wood: Ramp;
  cloth: Ramp;
  cloth2: Ramp;
  /** Door interior: a lit, shaded warm ramp (never a black hole). */
  inside: Ramp;
  glow: RGB;
  glowLo: RGB;
  cx: number;
  ground: number;
  body: { x0: number; y0: number; x1: number; y1: number };
}

function makeBld(rng: () => number, biome: BiomeId, sk: Sketch): Bld {
  const p = PALETTE[biome];
  const dh = (rng() - 0.5) * 14;
  const dl = (rng() - 0.5) * 0.05;
  const ramp = (h: string, extra = 0): Ramp => ramp4(jitter(hex(h), dh, dl + extra));
  const glow = hex(p.glow);
  return {
    sk,
    rng,
    biome,
    wall: ramp(p.wall),
    roof: ramp(p.roof),
    trim: ramp(p.trim),
    wood: ramp(p.wood),
    cloth: ramp(p.cloth),
    cloth2: ramp(p.cloth2),
    inside: ramp("#8a5a38", 0.05),
    glow,
    glowLo: ramp4(glow, 0.6)[2]!,
    cx: CX,
    ground: GROUND,
    body: { x0: CX, y0: GROUND, x1: CX, y1: GROUND },
  };
}

function grow(b: Bld, x0: number, y0: number, x1: number, y1: number): void {
  b.body.x0 = Math.min(b.body.x0, x0);
  b.body.y0 = Math.min(b.body.y0, y0);
  b.body.x1 = Math.max(b.body.x1, x1);
  b.body.y1 = Math.max(b.body.y1, y1);
}

// ----- shared parts -----

/**
 * Draws a shaped part as its own outlined piece, optionally in one fixed tone.
 * Used for anything that stands outside the main wall (reeds, crates, awnings).
 */
function blob(
  b: Bld,
  name: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  fn: (x: number, y: number) => boolean,
  r: Ramp,
  tone?: number,
): Mask | null {
  const m = b.sk.mask(x0, y0, x1, y1, fn);
  if (m.count === 0) return null;
  const ok = b.sk.fill(
    name,
    m,
    r,
    tone === undefined ? { attach: false } : { attach: false, flat: tone },
  );
  if (!ok) return null;
  grow(b, x0, y0, x1, y1);
  return m;
}

function rect(
  b: Bld,
  name: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: Ramp,
  tone?: number,
): Mask | null {
  return blob(b, name, x0, y0, x1, y1, (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1, r, tone);
}

function beam(b: Bld, name: string, x0: number, y0: number, x1: number, y1: number, r: Ramp): Mask {
  const m = rect(b, name, x0, y0, x1, y1, r);
  if (!m) return b.sk.mask(x0, y0, x1, y1, () => false);
  // Lit top-left edge, dark foot on the right/bottom.
  for (let x = x0; x <= x1; x++) b.sk.dot(x, y0, r[0]!);
  for (let y = y0; y <= y1; y++) b.sk.dot(x1, y, r[2]!);
  if (y1 > y0 + 1) for (let x = x0; x <= x1; x++) b.sk.dot(x, y1, r[2]!);
  return m;
}

/** Wall block with a shadow band under the eaves, a lit left edge and a shaded right edge. */
function wallBlock(b: Bld, name: string, x0: number, x1: number, yTop: number, yBot: number): Mask {
  const sk = b.sk;
  const r = b.wall;
  const m = sk.mask(x0, yTop, x1, yBot, (x, y) => x >= x0 && x <= x1 && y >= yTop && y <= yBot);
  sk.fill(name, m, r, { attach: false });
  for (let x = x0; x <= x1; x++) {
    sk.dot(x, yBot, r[3]!);
    sk.dot(x, yTop, r[2]!);
    if (yTop + 1 < yBot) sk.dot(x, yTop + 1, r[2]!);
  }
  for (let y = yTop; y <= yBot; y++) {
    sk.dot(x0, y, r[0]!);
    sk.dot(x1, y, r[2]!);
    if (x1 - 1 > x0) sk.dot(x1 - 1, y, r[2]!);
  }
  grow(b, x0, yTop, x1, yBot);
  return m;
}

interface RoofOpts {
  x0: number;
  x1: number;
  eaveY: number;
  peakY: number;
}

function gableRoof(b: Bld, o: RoofOpts): void {
  const sk = b.sk;
  const r = b.roof;
  const style = ROOF_STYLE[b.biome];
  const cx = (o.x0 + o.x1) / 2;
  const topAt = (x: number): number => {
    const d = x <= cx ? (cx - x) / Math.max(1, cx - o.x0) : (x - cx) / Math.max(1, o.x1 - cx);
    return Math.round(o.peakY + (o.eaveY - o.peakY) * Math.min(1, Math.max(0, d)));
  };
  const botAt = (x: number): number =>
    style.ragged && (hashString(`eave:${b.biome}:${x}`) & 1) === 1 ? o.eaveY + 1 : o.eaveY;
  const m = sk.mask(o.x0, o.peakY, o.x1, o.eaveY + 1, (x, y) => y >= topAt(x) && y <= botAt(x));
  if (!sk.fill("roof", m, r, { attach: false })) return;
  for (let x = o.x0; x <= o.x1; x++) {
    const ty = topAt(x);
    const by = botAt(x);
    sk.dot(x, ty, x < cx - 0.5 ? r[0]! : r[2]!);
    if (x < cx - 1 && ty + 1 <= by) sk.dot(x, ty + 1, r[0]!);
    if (by - 2 >= ty) sk.dot(x, by - 1, r[2]!);
    sk.dot(x, by, r[3]!);
  }
  if (style.courses) {
    // Shingle courses following both slopes.
    for (const off of [4, 8]) {
      for (let x = o.x0 + 2; x <= o.x1 - 2; x++) {
        const y = topAt(x) + off;
        if (y > botAt(x) - 2) continue;
        if ((x + off) % 2 === 0) sk.dot(x, y, x < cx ? r[2]! : r[3]!);
      }
    }
  } else {
    // Straw strokes standing up from the eave on the shaded side.
    for (let x = o.x0 + 1; x <= o.x1 - 1; x += 2) {
      const by = botAt(x);
      if (by - 3 >= topAt(x)) sk.dot(x, by - 2, r[2]!);
    }
  }
  grow(b, o.x0, o.peakY, o.x1, o.eaveY + 1);
}

/** A lit doorway with a real frame: arched head, warm interior, stone step. */
function doorAt(b: Bld, x: number, w: number, h: number): void {
  const sk = b.sk;
  const yBot = b.ground - 1;
  const x0 = x - Math.floor(w / 2);
  const x1 = x0 + w - 1;
  const y0 = yBot - h + 1;
  const arch = Math.max(2, Math.floor(w / 2));
  const m = sk.mask(x0, y0, x1, yBot, (px, py) => {
    if (px < x0 || px > x1 || py < y0 || py > yBot) return false;
    if (py >= y0 + arch) return true;
    const dx = (px + 0.5 - (x0 + x1 + 1) / 2) / (w / 2);
    const dy = (y0 + arch - py) / arch;
    return dx * dx + dy * dy <= 1;
  });
  if (!sk.fill("door", m, b.inside, { attach: false })) return;
  // Frame ring (top and sides) in the trim colour, lit on the left.
  for (let px = x0 - 1; px <= x1 + 1; px++) {
    for (let py = y0 - 1; py <= yBot; py++) {
      const inside = m.has(px, py);
      const near = m.has(px + 1, py) || m.has(px - 1, py) || m.has(px, py + 1);
      if (inside || !near) continue;
      sk.dot(px, py, px < (x0 + x1) / 2 + 0.5 ? b.trim[1]! : b.trim[2]!);
    }
  }
  // Warm light pooling at the top of the opening (never a black hole).
  for (let px = x0 + 1; px <= x1 - 1; px++) {
    const py = m.has(px, y0 + 1) ? y0 + 1 : y0 + 2;
    if (px % 2 === 0) sk.dot(px, py, b.inside[0]!);
  }
  // Stone step under the door.
  for (let px = x0 - 2; px <= x1 + 2; px++) sk.dot(px, b.ground, b.wood[2]!);
  grow(b, x0 - 1, y0 - 1, x1 + 1, b.ground);
}

/** A lit window: 1 px frame, warm panes, a cross mullion and a sill shadow. */
function windowAt(b: Bld, x: number, y: number, w = 5, h = 5): void {
  const sk = b.sk;
  const frame = b.trim[2]!;
  for (let j = 0; j < h + 2; j++) for (let i = 0; i < w + 2; i++) sk.dot(x + i, y + j, frame);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const lit = (i + j) / Math.max(1, w + h - 2);
      sk.dot(x + 1 + i, y + 1 + j, lit < 0.42 ? b.glow : b.glowLo);
    }
  const mx = x + 1 + Math.floor(w / 2);
  const my = y + 1 + Math.floor(h / 2);
  for (let j = 0; j < h; j++) sk.dot(mx, y + 1 + j, frame);
  for (let i = 0; i < w; i++) sk.dot(x + 1 + i, my, frame);
  sk.dot(x, y, b.trim[1]!);
  for (let i = -1; i <= w; i++) sk.dot(x + 1 + i, y + h + 1, b.wall[3]!);
  grow(b, x, y, x + w + 1, y + h + 1);
}

function chimney(b: Bld, x: number, yTop: number, yBot: number): void {
  const w = 5;
  const x1 = Math.min(x + w - 1, b.cx + 34);
  for (let y = yTop; y <= yBot; y++)
    for (let i = 0; i < w; i++) {
      const c = i === 0 ? b.wall[1]! : i >= w - 2 ? b.wall[3]! : b.wall[2]!;
      b.sk.dot(x + i, y, c);
    }
  for (let i = -1; i <= w; i++) b.sk.dot(x + i, yTop, i <= w - 3 ? b.wall[0]! : b.wall[2]!);
  for (let i = -1; i <= w; i++) b.sk.dot(x + i, yTop + 1, i <= 1 ? b.wall[1]! : b.wall[3]!);
  grow(b, x - 1, yTop, Math.max(x1, x + w), yBot);
}

/** A small reed tuft growing from the ground line. */
function reed(b: Bld, x: number, tall: number): void {
  blob(
    b,
    "reed",
    x,
    b.ground - tall,
    x + 3,
    b.ground - 1,
    (px, py) => {
      const h = b.ground - py;
      const stem = Math.round(h / tall);
      if (px === x + stem) return true;
      if (h === tall && px === x + 1) return true;
      return false;
    },
    b.cloth2,
    undefined,
  );
  b.sk.dot(x + 1, b.ground - tall, b.cloth2[0]!);
}

/** Biome paraphernalia fastened to the base of the building (never floating). */
function biomeDetail(b: Bld, x0: number, x1: number): void {
  const sk = b.sk;
  switch (b.biome) {
    case "swamp": {
      reed(b, x0 - 4, 6 + Math.floor(b.rng() * 3));
      if (b.rng() < 0.7) reed(b, x0 - 8, 4 + Math.floor(b.rng() * 2));
      if (b.rng() < 0.6) reed(b, x1 + 2, 5 + Math.floor(b.rng() * 2));
      // A moss clump on the wall foot.
      blob(
        b,
        "moss",
        x0 + 3,
        b.ground - 3,
        x0 + 9,
        b.ground - 1,
        (px, py) => py >= b.ground - 2 - ((px + 1) % 2),
        b.cloth2,
      );
      break;
    }
    case "bazaar": {
      // A striped awning strip over the wall foot with a support post.
      const ax0 = x0 - 3;
      const ax1 = ax0 + 11;
      const ay = b.ground - 9;
      const m = blob(
        b,
        "awning-strip",
        ax0,
        ay,
        ax1,
        ay + 2,
        (px, py) => py <= ay + 2 - ((px - ax0) % 4 === 3 ? 1 : 0),
        b.cloth,
      );
      if (m) {
        for (let px = ax0; px <= ax1; px++) {
          const band = Math.floor((px - ax0) / 2) % 2 === 1;
          for (let py = ay; py <= ay + 2; py++)
            if (m.has(px, py))
              sk.dot(px, py, (band ? b.cloth2 : b.cloth)[py === ay ? 0 : py === ay + 1 ? 1 : 2]!);
        }
        for (let py = ay + 2; py < b.ground; py++) sk.dot(ax0 + 1, py, b.wood[2]!);
        sk.dot(ax0 + 1, ay, b.wood[0]!);
      }
      // A lantern hooked onto the wall edge at knee height.
      const edge = sk.sideAt(b.ground - 9, 1);
      if (edge > 0) {
        blob(
          b,
          "lantern",
          edge,
          b.ground - 13,
          edge + 2,
          b.ground - 9,
          (px, py) =>
            px <= edge + 2 &&
            py >= b.ground - 12 &&
            px - edge + (b.ground - 12 - py > 0 ? 1 : 0) <= 2,
          b.wood,
          2,
        );
        sk.dot(edge + 1, b.ground - 11, b.glow);
        sk.dot(edge + 1, b.ground - 10, b.glowLo);
        sk.dot(edge, b.ground - 12, b.wood[0]!);
      }
      break;
    }
    case "caverns": {
      // A glowing crystal cluster at the base.
      const cxp = x1 + 3;
      const hgt = 6 + Math.floor(b.rng() * 3);
      blob(
        b,
        "crystal",
        cxp - 2,
        b.ground - hgt,
        cxp + 2,
        b.ground - 1,
        (px, py) => {
          const h = b.ground - py;
          const mid = hgt - Math.max(0, Math.abs(px - cxp) * 2);
          return h <= mid;
        },
        b.trim,
        1,
      );
      for (let i = 0; i < hgt - 1; i++)
        sk.dot(cxp, b.ground - 1 - i, i > hgt - 3 ? hex("#e6fdff") : b.glow);
      sk.dot(cxp - 1, b.ground - 2, b.glowLo);
      sk.dot(cxp + 1, b.ground - 2, b.glowLo);
      break;
    }
    case "reef": {
      // A shell and a bead of coral at the base.
      blob(
        b,
        "shell",
        x0 - 5,
        b.ground - 3,
        x0 - 1,
        b.ground - 1,
        (px, py) => py >= b.ground - 2 && Math.abs(px - (x0 - 3)) + (b.ground - py) <= 2,
        b.trim,
      );
      sk.dot(x0 - 3, b.ground - 3, b.cloth[0]!);
      sk.dot(x0 - 4, b.ground - 2, b.trim[0]!);
      sk.dot(x0 - 2, b.ground - 2, b.cloth[1]!);
      const cxr = x1 + 2;
      blob(
        b,
        "coral",
        cxr,
        b.ground - 5,
        cxr + 2,
        b.ground - 1,
        (px, py) => py >= b.ground - 4 + Math.abs(px - cxr),
        b.cloth,
        1,
      );
      sk.dot(cxr, b.ground - 5, b.cloth[0]!);
      sk.dot(cxr + 2, b.ground - 4, b.cloth[0]!);
      break;
    }
    case "jungle": {
      // Fern leaves and a flower growing up the base corner.
      const lx = x1 + 1;
      blob(
        b,
        "fern",
        lx,
        b.ground - 8,
        lx + 4,
        b.ground - 1,
        (px, py) => {
          const h = b.ground - 1 - py;
          return px <= lx + Math.min(3, Math.floor(h / 2) + 1) && px >= lx + Math.floor(h / 3);
        },
        b.cloth2,
      );
      sk.dot(lx + 1, b.ground - 8, b.cloth2[0]!);
      sk.dot(lx, b.ground - 2, b.cloth2[2]!);
      blob(
        b,
        "flower",
        x0 - 4,
        b.ground - 5,
        x0 - 2,
        b.ground - 1,
        (px, py) => px >= x0 - 4 && py >= b.ground - 4 + (px === x0 - 4 ? 1 : 0),
        b.cloth,
        1,
      );
      sk.dot(x0 - 3, b.ground - 6, b.cloth[0]!);
      sk.dot(x0 - 4, b.ground - 5, b.cloth[1]!);
      break;
    }
    case "highlands": {
      // Ivy climbing the base corner and one loose stone.
      blob(
        b,
        "ivy",
        x0 - 1,
        b.ground - 9,
        x0 + 2,
        b.ground - 1,
        (px, py) => {
          const h = b.ground - 1 - py;
          return px === x0 + ((h >> 1) % 2) || (h % 3 === 0 && px === x0 - 1);
        },
        b.cloth2,
      );
      if (b.rng() < 0.6) {
        blob(
          b,
          "stone",
          x1 + 2,
          b.ground - 3,
          x1 + 5,
          b.ground - 1,
          (px, py) => py >= b.ground - 2 && px <= x1 + 4 - (py === b.ground - 2 ? 1 : 0),
          b.wall,
        );
      }
      break;
    }
  }
}

/** Trim along the ridge: moss, tile, glow, coral, leaf or ivy by biome. */
function ridgeTrim(b: Bld, x0: number, x1: number, peakY: number): void {
  const sk = b.sk;
  for (let x = x0; x <= x1; x++) {
    const d = x - x0;
    if (b.biome === "caverns") {
      if (d % 7 === 3) {
        sk.dot(x, peakY, b.glow);
        sk.dot(x, peakY + 1, b.glowLo);
      }
    } else if (b.biome === "jungle" || b.biome === "swamp") {
      if (d % 5 < 3) {
        sk.dot(x, peakY + 1, b.cloth2[0]!);
        if (d % 5 === 1) sk.dot(x, peakY + 2, b.cloth2[1]!);
      }
    } else if (b.biome === "reef") {
      if (d % 4 === 0) {
        sk.dot(x, peakY + 1, b.cloth[0]!);
        sk.dot(x, peakY + 2, b.cloth[1]!);
      }
    } else if (b.biome === "bazaar") {
      if (d % 4 === 1) {
        sk.dot(x, peakY + 1, b.trim[0]!);
        sk.dot(x, peakY + 2, b.trim[1]!);
      }
    } else {
      if (d % 6 === 2) {
        sk.dot(x, peakY + 1, b.cloth2[0]!);
        sk.dot(x, peakY + 2, b.cloth2[1]!);
      }
    }
  }
}

// ----- the eight pieces -----

interface HouseSpec {
  wallW: number;
  wallH: number;
  roofH: number;
  doorW: number;
  doorH: number;
  windows: number;
  storeys: number;
}

function house(b: Bld, spec: HouseSpec): void {
  const rng = b.rng;
  const x0 = b.cx - Math.floor(spec.wallW / 2);
  const x1 = x0 + spec.wallW - 1;
  const wallTop = b.ground - spec.wallH;
  const overhang = 3;
  const roofH = Math.max(
    8,
    Math.round(spec.roofH * ROOF_STYLE[b.biome].steep + (rng() < 0.5 ? 0 : 1)),
  );
  const peak = wallTop - roofH;

  wallBlock(b, "wall", x0, x1, wallTop, b.ground - 1);

  // Timber frame on the timber biomes: two corner posts and a tie beam.
  const timber =
    b.biome === "swamp" || b.biome === "jungle" || b.biome === "caverns" || b.biome === "highlands";
  if (timber) {
    beam(b, "post-l", x0, wallTop, x0 + 1, b.ground - 1, b.wood);
    beam(b, "post-r", x1 - 1, wallTop, x1, b.ground - 1, b.wood);
  }
  if (spec.storeys > 1) {
    const midY = wallTop + Math.floor(spec.wallH / 2);
    beam(b, "floor-beam", x0, midY, x1, midY + 1, b.wood);
  }

  gableRoof(b, {
    x0: x0 - overhang,
    x1: x1 + overhang,
    eaveY: wallTop,
    peakY: peak,
  });
  ridgeTrim(b, x0 - overhang + 2, x1 + overhang - 2, peak);

  // Chimney on the side away from the light (top-left), seated on the roof.
  if (rng() < 0.65) {
    const side = rng() < 0.5 ? -1 : 1;
    const chx = Math.round(b.cx + side * spec.wallW * 0.26);
    const base = wallTop - Math.round(roofH * 0.55);
    chimney(b, chx, peak - 5, base);
  }

  // Door, off centre, with windows beside it.
  const doorX = b.cx + (rng() < 0.5 ? -1 : 1) * Math.max(3, Math.round(spec.wallW * 0.2));
  doorAt(b, doorX, spec.doorW, spec.doorH);

  const winY = wallTop + 3;
  const winY2 = winY + Math.floor(spec.wallH / 2);
  const spots: number[] = [];
  if (spec.windows >= 1) spots.push(doorX > b.cx ? b.cx - 9 : b.cx + 4);
  if (spec.windows >= 2) spots.push(doorX > b.cx ? b.cx + 4 : b.cx - 9);
  if (spec.windows >= 3) spots.push(b.cx - 12, b.cx + 2);
  for (let i = 0; i < spots.length; i++) {
    const wx = spots[i]!;
    if (wx < x0 + 3 || wx + 6 > x1 - 2) continue;
    windowAt(b, wx, i >= 2 ? winY2 + 1 : winY, 5, 5);
  }

  biomeDetail(b, x0, x1);
}

const houseSmall = (b: Bld): void =>
  house(b, { wallW: 24, wallH: 13, roofH: 11, doorW: 6, doorH: 10, windows: 1, storeys: 1 });

const houseMedium = (b: Bld): void =>
  house(b, { wallW: 34, wallH: 17, roofH: 14, doorW: 7, doorH: 12, windows: 2, storeys: 1 });

const houseLarge = (b: Bld): void =>
  house(b, { wallW: 46, wallH: 23, roofH: 17, doorW: 8, doorH: 13, windows: 4, storeys: 2 });

function marketStall(b: Bld): void {
  const sk = b.sk;
  const half = 15;
  const x0 = b.cx - half;
  const x1 = b.cx + half;
  const counterTop = b.ground - 12;

  // Counter: a plank face, a lighter top ledge, and a dark foot.
  wallBlock(b, "counter", x0, x1, counterTop, b.ground - 1);
  beam(b, "ledge", x0 - 1, counterTop - 2, x1 + 1, counterTop - 1, b.wood);
  // A shadow line under the ledge and the front panel split.
  for (let x = x0; x <= x1; x++) sk.dot(x, counterTop, b.wall[3]!);

  // Two posts holding the awning, on the back edge.
  beam(b, "post-l", x0 + 1, counterTop - 17, x0 + 2, counterTop - 3, b.wood);
  beam(b, "post-r", x1 - 2, counterTop - 17, x1 - 1, counterTop - 3, b.wood);

  // Awning: a slanted striped canopy with a scalloped front edge.
  const aTop = counterTop - 22;
  const aBot = counterTop - 11;
  const ax0 = x0 - 4;
  const ax1 = x1 + 4;
  const acx = (ax0 + ax1) / 2;
  const aHalf = (ax1 - ax0) / 2;
  const awning = blob(
    b,
    "awning",
    ax0,
    aTop,
    ax1,
    aBot + 1,
    (x, y) => {
      const d = Math.abs(x - acx) / aHalf;
      const topY = aTop + Math.round(d * 3);
      const botY = aBot + ((x - ax0) % 5 === 2 ? 1 : 0);
      return y >= topY && y <= botY;
    },
    b.cloth,
  );
  if (awning) {
    for (let x = ax0; x <= ax1; x++) {
      const d = Math.abs(x - acx) / aHalf;
      const topY = aTop + Math.round(d * 3);
      const botY = aBot + ((x - ax0) % 5 === 2 ? 1 : 0);
      const band = Math.floor((x - ax0) / 3) % 2 === 1;
      for (let y = topY; y <= botY; y++) {
        if (!awning.has(x, y)) continue;
        const tone = y <= topY + 1 ? 0 : y >= botY - 1 ? 2 : 1;
        sk.dot(x, y, (band ? b.cloth2 : b.cloth)[tone]!);
      }
      // A lit top edge on the left, a shadowed edge on the right.
      if (x < acx) sk.dot(x, topY, b.cloth[0]!);
      sk.dot(x, botY, band ? b.cloth2[3]! : b.cloth[3]!);
    }
  }

  // Wares on the ledge: small laid-out piles (fruit, loaves, a cloth bolt).
  const wares = 2 + Math.floor(b.rng() * 2);
  for (let i = 0; i < wares; i++) {
    const wx = x0 + 3 + Math.floor(((i + 0.5) / wares) * (x1 - x0 - 6));
    const col = i % 2 === 0 ? b.trim : b.cloth;
    blob(
      b,
      "ware",
      wx,
      counterTop - 6,
      wx + 3,
      counterTop - 3,
      (px, py) =>
        py >= counterTop - 5 && px >= wx + (py === counterTop - 5 ? 1 : 0) && px <= wx + 2,
      col,
    );
    sk.dot(wx + 1, counterTop - 6, col[0]!);
    sk.dot(wx + 2, counterTop - 5, col[0]!);
    sk.dot(wx, counterTop - 4, col[3]!);
    sk.dot(wx + 3, counterTop - 4, col[3]!);
  }
  // A crate leaning on the side.
  blob(
    b,
    "crate",
    x1 + 3,
    b.ground - 6,
    x1 + 8,
    b.ground - 1,
    (px, py) => px >= x1 + 3 && px <= x1 + 8 && py >= b.ground - 6,
    b.wood,
  );
  for (let i = 1; i <= 4; i++) {
    sk.dot(x1 + 3 + i, b.ground - 5, b.wood[0]!);
    sk.dot(x1 + 3 + i, b.ground - 3, b.wood[3]!);
  }
  sk.dot(x1 + 8, b.ground - 1, b.wood[3]!);

  // A hanging lantern on the left post.
  blob(
    b,
    "lantern",
    x0 - 2,
    counterTop - 14,
    x0,
    counterTop - 11,
    (px, py) => px >= x0 - 1 && py <= counterTop - 12,
    b.wood,
    2,
  );
  sk.dot(x0 - 2, counterTop - 13, b.glow);
  sk.dot(x0 - 2, counterTop - 12, b.glowLo);
  sk.dot(x0 - 1, counterTop - 13, b.glowLo);
}

function tavern(b: Bld): void {
  const sk = b.sk;
  const rng = b.rng;
  const x0 = b.cx - 26;
  const x1 = b.cx + 25;
  const wallH = 24;
  const wallTop = b.ground - wallH;
  const roofH = Math.round(19 * ROOF_STYLE[b.biome].steep);
  const peak = wallTop - roofH;

  wallBlock(b, "wall", x0, x1, wallTop, b.ground - 1);
  beam(b, "post-l", x0, wallTop, x0 + 1, b.ground - 1, b.wood);
  beam(b, "post-r", x1 - 1, wallTop, x1, b.ground - 1, b.wood);
  beam(b, "floor-beam", x0, wallTop + 11, x1, wallTop + 12, b.wood);

  gableRoof(b, {
    x0: x0 - 4,
    x1: x1 + 4,
    eaveY: wallTop,
    peakY: peak,
  });
  ridgeTrim(b, x0 - 2, x1 + 2, peak);

  // Chimney seated on the roof.
  chimney(b, x0 + 8, peak - 6, wallTop - Math.round(roofH * 0.55));

  // Door in the middle, two lower windows, two upper.
  doorAt(b, b.cx - 2, 9, 14);
  windowAt(b, x0 + 4, wallTop + 4, 6, 6);
  windowAt(b, x1 - 12, wallTop + 4, 6, 6);
  windowAt(b, x0 + 5, wallTop + 15, 5, 5);
  windowAt(b, x1 - 11, wallTop + 15, 5, 5);

  // Hanging sign board on a bracket, right of the door.
  const sx = b.cx + 12;
  const sy = wallTop + 6;
  beam(b, "sign-arm", sx, sy, sx + 8, sy, b.wood);
  const board = blob(
    b,
    "sign",
    sx + 1,
    sy + 1,
    sx + 7,
    sy + 7,
    (px, py) => px >= sx + 1 && px <= sx + 7 && py >= sy + 1 && py <= sy + 7,
    b.wood,
  );
  if (board) {
    // The tavern's mark: a tankard in the cloth colour.
    for (const [dx, dy] of [
      [3, 3],
      [4, 3],
      [5, 3],
      [3, 4],
      [4, 4],
      [5, 4],
      [4, 2],
      [3, 5],
      [5, 5],
    ] as const) {
      sk.dot(sx + dx, sy + dy, dy === 5 ? b.cloth[2]! : dy === 2 ? b.cloth[0]! : b.cloth[1]!);
    }
    sk.dot(sx + 6, sy + 4, b.cloth[0]!);
    sk.dot(sx + 1, sy + 1, b.wood[0]!);
    sk.dot(sx + 7, sy + 7, b.wood[3]!);
  }

  // A barrel beside the door and a lantern opposite.
  const bx = b.cx + 7;
  blob(
    b,
    "barrel",
    bx,
    b.ground - 8,
    bx + 5,
    b.ground - 1,
    (px, py) =>
      px >= bx &&
      px <= bx + 5 &&
      py >= b.ground - 8 &&
      px - bx + (py === b.ground - 8 ? 1 : 0) >= 0,
    b.wood,
  );
  for (let i = 0; i < 6; i++) {
    sk.dot(bx + i, b.ground - 7, b.trim[2]!);
    sk.dot(bx + i, b.ground - 4, b.trim[3]!);
  }
  sk.dot(bx + 1, b.ground - 8, b.wood[0]!);
  sk.dot(bx + 2, b.ground - 8, b.wood[0]!);
  const lx = b.cx - 8;
  sk.dot(lx, wallTop + 12, b.glow);
  sk.dot(lx, wallTop + 13, b.glowLo);
  sk.dot(lx + 1, wallTop + 13, b.glowLo);

  biomeDetail(b, x0, x1);
  if (rng() < 0.5 && b.biome !== "jungle" && b.biome !== "swamp") {
    const st = blob(
      b,
      "tub",
      x1 + 3,
      b.ground - 5,
      x1 + 8,
      b.ground - 1,
      (px, py) =>
        px >= x1 + 3 &&
        px <= x1 + 8 &&
        py >= b.ground - 5 + (py === b.ground - 5 && px > x1 + 6 ? 1 : 0),
      b.wood,
    );
    if (st) sk.dot(x1 + 4, b.ground - 5, b.wood[0]!);
  }
}

function shrine(b: Bld): void {
  const sk = b.sk;
  const cx = b.cx;
  const half = 12;

  // Two stone steps.
  beam(b, "step-low", cx - half - 4, b.ground - 3, cx + half + 3, b.ground - 1, b.wall);
  beam(b, "step-high", cx - half - 1, b.ground - 7, cx + half, b.ground - 4, b.wall);

  // Two columns and the entablature above them.
  const colTop = b.ground - 27;
  for (const dx of [-8, 7]) {
    beam(b, "column", cx + dx, colTop, cx + dx + 2, b.ground - 8, b.wall);
    for (let y = colTop + 4; y <= b.ground - 10; y++) sk.dot(cx + dx, y, b.wall[0]!);
    beam(b, "col-base", cx + dx - 1, b.ground - 10, cx + dx + 3, b.ground - 8, b.wood);
  }
  beam(b, "lintel", cx - half - 1, colTop - 4, cx + half, colTop - 1, b.wood);

  // Roof over the pediment.
  const roofH = Math.round(13 * ROOF_STYLE[b.biome].steep);
  const peak = colTop - 5 - roofH;
  gableRoof(b, {
    x0: cx - half - 4,
    x1: cx + half + 3,
    eaveY: colTop - 5,
    peakY: peak,
  });
  ridgeTrim(b, cx - half, cx + half - 1, peak);

  // A glowing emblem in the pediment: a diamond with a lit heart.
  for (const [dx, dy, c] of [
    [0, 0, b.glow],
    [-1, 1, b.glowLo],
    [0, 1, hex("#fff6d8")],
    [1, 1, b.glowLo],
    [-2, 2, b.glowLo],
    [-1, 2, b.glow],
    [0, 2, b.glow],
    [1, 2, b.glow],
    [2, 2, b.glowLo],
    [-1, 3, b.glowLo],
    [0, 3, b.glow],
    [1, 3, b.glowLo],
    [0, 4, b.glowLo],
  ] as const) {
    sk.dot(cx + dx, colTop - 11 + dy, c);
  }

  // The altar fire between the columns: a brazier with a lit flame.
  const by = b.ground - 14;
  beam(b, "altar", cx - 5, by + 4, cx + 4, by + 6, b.wall);
  blob(
    b,
    "brazier",
    cx - 3,
    by + 2,
    cx + 2,
    by + 3,
    (px, py) => px >= cx - 3 && px <= cx + 2 && py <= by + 3,
    b.trim,
  );
  blob(
    b,
    "flame",
    cx - 2,
    by - 1,
    cx + 1,
    by + 1,
    (px, py) => {
      const h = by + 1 - py;
      return h <= (px === cx - 1 || px === cx ? 3 : 1);
    },
    b.cloth,
  );
  sk.dot(cx - 1, by, hex("#ffe07a"));
  sk.dot(cx, by, hex("#fff6d8"));
  sk.dot(cx - 1, by - 1, b.glow);
  sk.dot(cx, by - 1, hex("#ffe07a"));
  sk.dot(cx - 1, by - 2, hex("#fff6d8"));

  biomeDetail(b, cx - half - 3, cx + half + 2);
}

function dock(b: Bld): void {
  const sk = b.sk;
  const rng = b.rng;
  const half = 32;
  const x0 = b.cx - half;
  const x1 = b.cx + half;
  const deckTop = b.ground - 7;
  const deckBot = b.ground - 1;

  // Stilts running into the water below the deck.
  const stilts = [x0 + 4, x0 + 18, x0 + 32, x0 + 46];
  for (const sx of stilts) {
    blob(
      b,
      "stilt",
      sx,
      deckBot + 1,
      sx + 2,
      b.ground + 11,
      (px, py) => px <= sx + 2 && py <= b.ground + 11,
      b.wood,
    );
    for (let y = deckBot + 1; y <= b.ground + 10; y++) {
      sk.dot(sx, y, b.wood[1]!);
      sk.dot(sx + 1, y, b.wood[3]!);
      sk.dot(sx + 2, y, b.wood[3]!);
    }
    sk.dot(sx + 2, b.ground + 9, hex("#cfeee6"));
    sk.dot(sx + 1, b.ground + 10, hex("#a8dad0"));
    sk.dot(sx + 2, b.ground + 10, hex("#a8dad0"));
  }
  // Brace beams under the deck.
  for (let x = x0 + 2; x <= x1 - 2; x++) sk.dot(x, deckBot + 1, b.wood[3]!);

  // The deck: plank courses as horizontal breaks, a lit top edge, a dark front edge.
  const m = sk.mask(
    x0,
    deckTop,
    x1,
    deckBot,
    (x, y) => x >= x0 && x <= x1 && y >= deckTop && y <= deckBot,
  );
  sk.fill("deck", m, b.wood, { attach: false });
  for (let x = x0; x <= x1; x++) {
    sk.dot(x, deckTop, b.wood[0]!);
    sk.dot(x, deckTop + 1, b.wood[1]!);
    sk.dot(x, deckBot, b.wood[3]!);
    sk.dot(x, deckBot - 1, b.wood[2]!);
    if ((x - x0) % 7 === 0) {
      for (let y = deckTop + 2; y <= deckBot - 2; y++) sk.dot(x, y, b.wood[3]!);
    }
  }
  grow(b, x0, deckTop, x1, deckBot);

  // Bollards along the deck edge, and a rope slung between two of them.
  const posts = [x0 + 10, x0 + 26, x0 + 42, x1 - 6];
  for (const [i, bx] of posts.entries()) {
    const bh = 5 + (i % 2);
    beam(b, "bollard", bx, deckTop - bh, bx + 1, deckTop - 1, b.wood);
    sk.dot(bx, deckTop - bh, b.wood[0]!);
    sk.dot(bx + 1, deckTop - bh, b.wood[2]!);
  }
  for (const bx of [posts[0]!, posts[2]!]) {
    for (let i = 1; i <= 12; i++) {
      const sag = Math.round(Math.sin((i / 13) * Math.PI) * 2);
      sk.dot(bx + 1 + i, deckTop - 3 + sag, i % 3 === 0 ? b.cloth[1]! : b.cloth[2]!);
    }
  }

  // A low rail along the back half and a stack of crates plus a rope coil on deck.
  for (let x = x0 + 30; x <= x1 - 4; x += 8) {
    for (let y = deckTop - 8; y <= deckTop - 1; y++)
      sk.dot(x, y, y === deckTop - 8 ? b.wood[1]! : b.wood[2]!);
  }
  for (let x = x0 + 30; x <= x1 - 4; x++) sk.dot(x, deckTop - 8, b.wood[1]!);
  for (let x = x0 + 32; x <= x1 - 6; x++) sk.dot(x, deckTop - 5, b.wood[2]!);
  const crx = x0 + 33;
  blob(
    b,
    "crates",
    crx,
    deckTop - 8,
    crx + 8,
    deckTop - 1,
    (px, py) => {
      const rel = deckTop - 1 - py;
      return px <= crx + 8 - (rel > 4 ? 3 : 0) && px >= crx && py >= deckTop - 8;
    },
    b.wood,
  );
  for (let i = 0; i < 8; i++) sk.dot(crx + i, deckTop - 2, b.wood[3]!);
  sk.dot(crx + 1, deckTop - 8, b.wood[0]!);
  sk.dot(crx + 2, deckTop - 8, b.wood[0]!);
  sk.dot(crx + 6, deckTop - 8, b.wood[1]!);
  sk.dot(crx + 7, deckTop - 8, b.wood[1]!);
  // Rope coil at the far end.
  blob(
    b,
    "rope",
    x1 - 14,
    deckTop - 4,
    x1 - 5,
    deckTop - 1,
    (px, py) => py >= deckTop - 3 && px >= x1 - 13 && px <= x1 - 6,
    b.cloth,
    1,
  );
  for (let i = 0; i < 6; i++)
    sk.dot(x1 - 12 + i, deckTop - 4, i % 2 === 0 ? b.cloth[0]! : b.cloth[1]!);
  for (let i = 0; i < 4; i++) sk.dot(x1 - 11 + i, deckTop - 2, b.cloth[3]!);

  // A lamp post on the land end, with a warm lantern.
  const lx = x0 + 2;
  beam(b, "lamp-post", lx, deckTop - 17, lx + 1, deckTop - 1, b.wood);
  beam(b, "lamp-arm", lx, deckTop - 18, lx + 4, deckTop - 18, b.wood);
  blob(
    b,
    "lamp",
    lx + 3,
    deckTop - 17,
    lx + 5,
    deckTop - 14,
    (px, py) => px >= lx + 3 && px <= lx + 5 && py >= deckTop - 17 && py <= deckTop - 15,
    b.wood,
    2,
  );
  sk.dot(lx + 4, deckTop - 16, b.glow);
  sk.dot(lx + 4, deckTop - 15, b.glowLo);
  sk.dot(lx + 3, deckTop - 16, b.glowLo);
  if (rng() < 0.5) {
    blob(
      b,
      "crate-small",
      x0 + 5,
      deckTop - 5,
      x0 + 9,
      deckTop - 1,
      (px, py) => px >= x0 + 5 && px <= x0 + 9 && py >= deckTop - 5,
      b.wood,
    );
    sk.dot(x0 + 6, deckTop - 5, b.wood[0]!);
  }
}

function wallGate(b: Bld): void {
  const sk = b.sk;
  const half = 31;
  const x0 = b.cx - half;
  const x1 = b.cx + half;
  const wallH = 17;
  const wallTop = b.ground - wallH;
  const towerW = 11;
  const towerTop = wallTop - 9;

  // Curtain wall with merlons along the top.
  wallBlock(b, "wall", x0, x1, wallTop, b.ground - 1);
  for (let x = x0 + 2; x + 5 <= x1 - 2; x += 10) {
    beam(b, "merlon", x, wallTop - 4, x + 5, wallTop - 1, b.wall);
  }
  // A dark walkway line under the merlons.
  for (let x = x0 + 1; x <= x1 - 1; x++) sk.dot(x, wallTop + 1, b.wall[3]!);

  // End towers rising above the wall, each with its own cap and an arrow slit.
  for (const [tx0, isLeft] of [
    [x0 - 4, true],
    [x1 - towerW + 4, false],
  ] as const) {
    const tx1 = tx0 + towerW - 1;
    wallBlock(b, "tower", tx0, tx1, towerTop, b.ground - 1);
    for (let x = tx0 + 1; x + 3 <= tx1 - 1; x += 6) {
      beam(b, "tower-merlon", x, towerTop - 4, x + 3, towerTop - 1, b.wall);
    }
    // A shadowed string course under the tower cap.
    for (let x = tx0 + 1; x <= tx1 - 1; x++) sk.dot(x, towerTop + 3, b.wall[3]!);
    // Arrow slit with a lit top edge.
    const sx = Math.round((tx0 + tx1) / 2) - 1;
    for (let y = towerTop + 5; y <= towerTop + 10; y++) {
      sk.dot(sx, y, b.wall[3]!);
      sk.dot(sx + 1, y, b.wall[3]!);
    }
    sk.dot(sx, towerTop + 4, b.wall[0]!);
    sk.dot(sx + 1, towerTop + 4, b.wall[1]!);
    // A lit quoins column on the outer corner.
    const qx = isLeft ? tx0 : tx1;
    for (let y = towerTop + 1; y < b.ground - 1; y += 4) {
      sk.dot(qx, y, b.wall[0]!);
      sk.dot(qx, y + 1, b.wall[1]!);
    }
  }

  // Sparse stone blocks scattered over the wall face (never a brick grid).
  for (let i = 0; i < 9; i++) {
    const bx = x0 + 6 + Math.floor(b.rng() * (x1 - x0 - 14));
    const by = wallTop + 5 + Math.floor(b.rng() * (wallH - 9));
    if (Math.abs(bx - b.cx) < 12) continue;
    sk.dot(bx, by, b.wall[0]!);
    sk.dot(bx + 1, by, b.wall[1]!);
    sk.dot(bx, by + 1, b.wall[3]!);
    sk.dot(bx + 1, by + 2, b.wall[3]!);
  }

  // The gate: an arched opening with a lit interior, a raised portcullis and a step.
  const gw = 18;
  const gx0 = b.cx - gw / 2;
  const gx1 = b.cx + gw / 2 - 1;
  const gy0 = wallTop + 1;
  const arch = 6;
  const m = sk.mask(gx0, gy0, gx1, b.ground - 1, (px, py) => {
    if (px < gx0 || px > gx1 || py < gy0 || py > b.ground - 1) return false;
    if (py >= gy0 + arch) return true;
    const dx = (px + 0.5 - (gx0 + gx1 + 1) / 2) / (gw / 2);
    const dy = (gy0 + arch - py) / arch;
    return dx * dx + dy * dy <= 1;
  });
  sk.fill("gate", m, b.inside, { attach: false });
  // Stone voussoirs around the arch, lit on the left.
  const gcx = (gx0 + gx1) / 2;
  for (let px = gx0 - 2; px <= gx1 + 2; px++) {
    for (let py = gy0 - 2; py <= b.ground - 1; py++) {
      if (m.has(px, py)) continue;
      const near = m.has(px + 1, py) || m.has(px - 1, py) || m.has(px, py + 1) || m.has(px, py - 1);
      if (!near) continue;
      sk.dot(px, py, px < gcx ? b.wall[0]! : b.wall[2]!);
    }
  }
  // Raised portcullis teeth at the top of the opening.
  for (let px = gx0 + 2; px <= gx1 - 2; px += 3) {
    sk.dot(px, gy0 + arch - 1, b.wood[2]!);
    sk.dot(px, gy0 + arch - 2, b.wood[1]!);
    sk.dot(px + 1, gy0 + arch - 1, b.wood[3]!);
  }
  // Warm light pooling inside the arch and a shadowed threshold step.
  for (let px = gx0 + 2; px <= gx1 - 2; px += 2) sk.dot(px, gy0 + arch + 1, b.inside[0]!);
  for (let px = gx0 - 2; px <= gx1 + 2; px++) sk.dot(px, b.ground, b.wood[2]!);
  for (let px = gx0; px <= gx1; px++) sk.dot(px, b.ground - 1, b.inside[3]!);
  grow(b, gx0 - 2, gy0 - 2, gx1 + 2, b.ground);

  // Two banners on poles either side of the gate (a neutral cloth, no tribe):
  // the pole stands on the wall walk and the flag flies outward from it.
  for (const [px, side] of [
    [gx0 - 8, -1],
    [gx1 + 8, 1],
  ] as const) {
    const top = wallTop - 15;
    beam(b, "banner-pole", px, top, px, wallTop - 1, b.wood);
    const fx0 = side < 0 ? px - 5 : px + 1;
    const fx1 = side < 0 ? px - 1 : px + 5;
    const bm = blob(
      b,
      "banner",
      fx0,
      top + 1,
      fx1,
      top + 12,
      (tx, ty) => {
        const rel = side < 0 ? px - tx : tx - px;
        const y = ty - (top + 1);
        if (rel < 1 || rel > 4 || y > 9) return false;
        if (y >= 7) return rel <= 9 - y;
        return true;
      },
      b.cloth,
    );
    if (bm) {
      const bx = side < 0 ? px - 4 : px + 1;
      for (let y = 0; y < 7; y++) {
        for (let i = 0; i < 4; i++) {
          if (!bm.has(bx + i, top + 1 + y)) continue;
          const emblem = (i === 1 || i === 2) && y >= 2 && y <= 4;
          const tone = emblem ? 0 : y <= 1 ? 1 : y >= 5 ? 3 : 2;
          sk.dot(bx + i, top + 1 + y, emblem ? b.cloth2[tone]! : b.cloth[tone]!);
        }
      }
      if (bm.has(bx, top + 1)) sk.dot(bx, top + 1, b.cloth[0]!);
    }
  }

  // A brazier warming the gate on the left and a buttress on the right.
  const lxp = gx0 - 3;
  blob(
    b,
    "gate-lamp",
    lxp - 1,
    wallTop + 9,
    lxp + 1,
    wallTop + 12,
    (px, py) => px >= lxp - 1 && px <= lxp + 1 && py >= wallTop + 9 && py <= wallTop + 12,
    b.wood,
    2,
  );
  sk.dot(lxp, wallTop + 10, b.glow);
  sk.dot(lxp, wallTop + 11, b.glowLo);
  sk.dot(lxp - 1, wallTop + 10, b.glowLo);
  beam(b, "buttress", gx1 + 3, wallTop + 6, gx1 + 5, b.ground - 1, b.wood);

  biomeDetail(b, x0 - 4, x1 + 4);
}

const BUILDERS: Record<BuildingKind, (b: Bld) => void> = {
  "house-small": houseSmall,
  "house-medium": houseMedium,
  "house-large": houseLarge,
  "market-stall": marketStall,
  tavern,
  shrine,
  dock,
  "wall-gate": wallGate,
};

// ----- finish -----

function finish(b: Bld, sk: Sketch, parts: string[], shadow: boolean): BuildingArt {
  // Hard contact shadow: a flat dark ellipse offset away from the top-left light.
  if (shadow) {
    const rx = Math.max(6, (b.body.x1 - b.body.x0) / 2 + 2);
    const ry = 3;
    const scx = (b.body.x0 + b.body.x1) / 2 + 3;
    const scy = GROUND + 1;
    for (let y = Math.floor(scy - ry); y <= scy + ry; y++)
      for (let x = Math.floor(scx - rx); x <= scx + rx; x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const i = (y * W + x) * 4;
        if (sk.col[i + 3]! > 0) continue;
        if (((x + 0.5 - scx) / rx) ** 2 + ((y + 0.5 - scy) / ry) ** 2 > 1) continue;
        sk.col[i] = 8;
        sk.col[i + 1] = 11;
        sk.col[i + 2] = 20;
        sk.col[i + 3] = 96;
      }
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
    body: {
      x0: b.body.x0 - x0,
      y0: b.body.y0 - y0,
      x1: b.body.x1 - x0,
      y1: b.body.y1 - y0,
    },
  };
}

/** Composes one building. Deterministic: the same inputs always give the same pixels. */
export function composeBuilding(kind: BuildingKind, biome: BiomeId, seed: string): BuildingArt {
  const rng = mulberry(hashString(`building:v${BUILDING_KIT_VERSION}:${kind}:${biome}:${seed}`));
  const sk = new Sketch(W, H, GROUND);
  const b = makeBld(rng, biome, sk);
  BUILDERS[kind](b);
  sk.outline();
  return finish(b, sk, [...sk.kept], kind !== "dock");
}

/** FNV-1a hash of a composed sprite, for determinism tests. */
export function hashBuilding(art: BuildingArt): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < art.data.length; i++) {
    h ^= art.data[i]!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
