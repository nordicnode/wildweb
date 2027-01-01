// Procedural village buildings (living villages M1 part 1, ADR-0556; reused
// from the art/wila-buildings attempt, which met the good-* bar): the first
// six settlement pieces for one biome — house, market stall, well, wall, shrine
// and tavern — built from the same primitives and rules as the den lairs
// (docs/ART.md "Map art style"): four-tone ramps lit from the top left, flat
// fills with hard breaks, a one-pixel hue-tinted outline, every part attached
// (nothing floats), a hard contact shadow offset away from the light, and
// everything from the seed so the same seed always gives the same pixels.
import type { BiomeId } from "@wildweb/shared";
import { type Mask, Sketch } from "../lairs/sketch";
import { hashString, mulberry } from "../noise";
import { hex, type RGB } from "../pix";
import { jitter, type Ramp, ramp4 } from "../style";

export const BUILDING_KIT_VERSION = 2;

export type BuildingKind = "house" | "market-stall" | "well" | "wall" | "shrine" | "tavern";

export const BUILDING_KINDS: readonly BuildingKind[] = [
  "house",
  "market-stall",
  "well",
  "wall",
  "shrine",
  "tavern",
];

/** The biome this first set is authored, reviewed and pinned for. */
export const BUILDING_BIOME: BiomeId = "bazaar";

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
  stone: string;
  gold: string;
  water: string;
  plant: string;
  glow: string;
}

/** Biome anchors near the palette anchors in docs/ART.md. */
const PALETTE: Record<BiomeId, Palette> = {
  swamp: {
    wall: "#9a8a58",
    roof: "#5c7a3e",
    trim: "#3d5a38",
    wood: "#6a5334",
    cloth: "#c8a24a",
    cloth2: "#e8dca0",
    stone: "#7d7a62",
    gold: "#d8b24a",
    water: "#4a8a8a",
    plant: "#5d7f3c",
    glow: "#ffe08a",
  },
  bazaar: {
    wall: "#e6b47c",
    roof: "#c8522e",
    trim: "#8a3c22",
    wood: "#96633a",
    cloth: "#de5f38",
    cloth2: "#f4d99a",
    stone: "#c9986a",
    gold: "#e8b53c",
    water: "#3f9ac8",
    plant: "#6e9a3c",
    glow: "#ffe6a0",
  },
  caverns: {
    wall: "#6b6480",
    roof: "#454056",
    trim: "#3a9aa8",
    wood: "#57495a",
    cloth: "#4a8a9a",
    cloth2: "#8a6ad0",
    stone: "#565064",
    gold: "#6fd8e0",
    water: "#2c6a88",
    plant: "#4f8a78",
    glow: "#8ff2ff",
  },
  reef: {
    wall: "#f0dbc0",
    roof: "#dd6a58",
    trim: "#a85ac8",
    wood: "#96725e",
    cloth: "#e86a8a",
    cloth2: "#4aa8c8",
    stone: "#d8c2a8",
    gold: "#f0c050",
    water: "#3aa0c8",
    plant: "#4a9a5e",
    glow: "#ffe6a0",
  },
  jungle: {
    wall: "#c8a468",
    roof: "#3f9440",
    trim: "#d95e8c",
    wood: "#77522f",
    cloth: "#e86a9a",
    cloth2: "#3f9440",
    stone: "#8a7a58",
    gold: "#e0b040",
    water: "#3f8a8a",
    plant: "#3f9a40",
    glow: "#ffe08a",
  },
  highlands: {
    wall: "#a8aaae",
    roof: "#63687a",
    trim: "#8e64a0",
    wood: "#87755f",
    cloth: "#68789a",
    cloth2: "#c8b06a",
    stone: "#8e9096",
    gold: "#d8b860",
    water: "#3f7aa8",
    plant: "#6f9a48",
    glow: "#ffe6a0",
  },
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
  stone: Ramp;
  gold: Ramp;
  water: Ramp;
  plant: Ramp;
  /** Door and niche interior: a lit, shaded warm ramp (never a black hole). */
  inside: Ramp;
  glow: RGB;
  glowLo: RGB;
  glowHi: RGB;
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
    roof: ramp(p.roof, -0.02),
    trim: ramp(p.trim),
    wood: ramp(p.wood),
    cloth: ramp(p.cloth),
    cloth2: ramp(p.cloth2),
    stone: ramp(p.stone),
    gold: ramp(p.gold),
    water: ramp(p.water),
    plant: ramp(p.plant),
    inside: ramp4(jitter(hex("#b4763e"), dh * 0.5, dl), 0.9),
    glow,
    glowLo: ramp4(glow, 0.6)[2]!,
    glowHi: hex("#fff6d8"),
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

/** Draws a shaped part as its own outlined piece, optionally in one fixed tone. */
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

/** A lit-top, shaded-right timber beam. */
function beam(b: Bld, name: string, x0: number, y0: number, x1: number, y1: number, r: Ramp): Mask {
  const m = rect(b, name, x0, y0, x1, y1, r);
  if (!m) return b.sk.mask(x0, y0, x1, y1, () => false);
  for (let x = x0; x <= x1; x++) b.sk.dot(x, y0, r[0]!);
  for (let y = y0; y <= y1; y++) b.sk.dot(x1, y, r[2]!);
  if (y1 > y0 + 1) for (let x = x0; x <= x1; x++) b.sk.dot(x, y1, r[2]!);
  return m;
}

/** Plaster wall: eave shadow at the top, shaded edges and a stone plinth at the foot. */
function plasterWall(b: Bld, x0: number, x1: number, yTop: number, yBot: number): void {
  const sk = b.sk;
  const r = b.wall;
  const m = sk.mask(x0, yTop, x1, yBot, (x, y) => x >= x0 && x <= x1 && y >= yTop && y <= yBot);
  sk.fill("wall", m, r, { attach: false });
  for (let x = x0; x <= x1; x++) {
    sk.dot(x, yTop, r[2]!);
    if (yTop + 1 < yBot - 2) sk.dot(x, yTop + 1, r[2]!);
  }
  for (let y = yTop; y <= yBot; y++) {
    sk.dot(x0, y, r[0]!);
    sk.dot(x1, y, r[2]!);
  }
  // Stone plinth: two rows at the foot, lit on top, dark at the ground.
  const py0 = yBot - 2;
  const pm = sk.mask(x0, py0, x1, yBot, (x, y) => x >= x0 && x <= x1 && y >= py0 && y <= yBot);
  sk.fill("plinth", pm, b.stone, { attach: false, texture: 0.02 });
  for (let x = x0; x <= x1; x++) {
    sk.dot(x, py0, b.stone[1]!);
    sk.dot(x, yBot, b.stone[3]!);
    if ((x - x0) % 7 === 3) {
      sk.dot(x, py0 + 1, b.stone[3]!);
      sk.dot(x, yBot, b.stone[3]!);
    }
  }
  for (let y = py0; y <= yBot; y++) {
    sk.dot(x0, y, b.stone[0]!);
    sk.dot(x1, y, b.stone[3]!);
  }
  grow(b, x0, yTop, x1, yBot);
}

/**
 * Terracotta tile roof: a gable with a scalloped eave, lit top-left slope and
 * shaded right slope, a ridge cap and horizontal tile courses with a scattered
 * highlight on each row.
 */
function tileRoof(b: Bld, x0: number, x1: number, eaveY: number, peakY: number): void {
  const sk = b.sk;
  const r = b.roof;
  const cx = (x0 + x1) / 2;
  const halfW = Math.max(1, (x1 - x0) / 2);
  const topAt = (x: number): number =>
    Math.round(peakY + (eaveY - peakY) * Math.min(1, Math.abs(x - cx) / halfW));
  const eaveAt = (x: number): number => eaveY + ((x - x0) % 3 === 1 ? 1 : 0);
  const m = sk.mask(x0, peakY, x1, eaveY + 1, (x, y) => y >= topAt(x) && y <= eaveAt(x));
  if (!sk.fill("roof", m, r, { attach: false, texture: 0.03 })) return;
  for (let x = x0; x <= x1; x++) {
    const ty = topAt(x);
    const by = eaveAt(x);
    const left = x < cx - 0.5;
    // Lit ridge edge on the left slope, shadowed on the right.
    sk.dot(x, ty, left ? r[0]! : r[2]!);
    // Horizontal tile courses with a staggered scute highlight.
    for (let y = ty + 2; y < by; y++) {
      const row = (y - peakY) % 3;
      if (row === 0) sk.dot(x, y, left ? r[2]! : r[3]!);
      else if (row === 2 && (x + row * 2) % 3 === 0) sk.dot(x, y, left ? r[0]! : r[1]!);
    }
    // Dark eave line under the tile ends.
    sk.dot(x, by, r[3]!);
    if (by - 1 > ty) sk.dot(x, by - 1, left ? r[2]! : r[3]!);
  }
  grow(b, x0, peakY, x1, eaveY + 1);
}

/** Lit arched doorway: a stone surround, a warm interior and a step. */
function doorAt(b: Bld, x: number, w: number, h: number): void {
  const sk = b.sk;
  const yBot = b.ground - 1;
  const x0 = x - Math.floor(w / 2);
  const x1 = x0 + w - 1;
  const y0 = yBot - h + 1;
  const arch = Math.max(2, Math.floor(w / 2));
  const opening = sk.mask(x0, y0, x1, yBot, (px, py) => {
    if (px < x0 || px > x1 || py < y0 || py > yBot) return false;
    if (py >= y0 + arch) return true;
    const dx = (px + 0.5 - (x0 + x1 + 1) / 2) / (w / 2);
    const dy = (y0 + arch - py) / arch;
    return dx * dx + dy * dy <= 1;
  });
  // A 2 px stone surround, its own part so the wall draws an inner contour to it.
  const frame = sk.mask(x0 - 2, y0 - 2, x1 + 2, yBot, (px, py) => {
    if (px < x0 - 2 || px > x1 + 2 || py < y0 - 2 || py > yBot) return false;
    if (opening.has(px, py)) return false;
    return (
      opening.has(px + 1, py) ||
      opening.has(px - 1, py) ||
      opening.has(px, py + 1) ||
      opening.has(px, py + 2) ||
      opening.has(px + 1, py + 1) ||
      opening.has(px - 1, py + 1) ||
      opening.has(px + 1, py - 1) ||
      opening.has(px - 1, py - 1)
    );
  });
  if (sk.fill("door-frame", frame, b.stone, { attach: false })) {
    for (let px = x0 - 2; px <= x1 + 2; px++) {
      for (let py = y0 - 2; py <= yBot; py++) {
        if (!frame.has(px, py)) continue;
        if (px === x0 - 2) sk.dot(px, py, b.stone[0]!);
        else if (px === x1 + 2 || px === x1 + 1) sk.dot(px, py, b.stone[3]!);
        else if (!frame.has(px, py - 1))
          sk.dot(px, py, px < (x0 + x1) / 2 ? b.stone[0]! : b.stone[1]!);
      }
    }
    grow(b, x0 - 2, y0 - 2, x1 + 2, yBot);
  }
  if (!sk.fill("door", opening, b.inside, { attach: false })) return;
  // Warm light pooling at the head of the opening, a shaded threshold below.
  for (let py = y0; py <= yBot; py++) {
    for (let px = x0; px <= x1; px++) {
      if (!opening.has(px, py)) continue;
      const fromTop = py - y0;
      if (fromTop <= 1) sk.dot(px, py, b.inside[0]!);
      else if (py >= yBot - 1) sk.dot(px, py, b.inside[3]!);
      else if (px === x1) sk.dot(px, py, b.inside[2]!);
      else if (fromTop === 2 || fromTop === 3) sk.dot(px, py, b.inside[1]!);
    }
  }
  // A stone step under the door.
  for (let px = x0 - 3; px <= x1 + 3; px++) sk.dot(px, b.ground, b.stone[1]!);
  for (let px = x0 - 2; px <= x1 + 2; px++) sk.dot(px, b.ground, b.stone[2]!);
  grow(b, x0 - 3, y0 - 2, x1 + 3, b.ground);
}

/** A lit window: 1 px frame, warm panes, a cross mullion and a sill shadow. */
function windowAt(b: Bld, x: number, y: number, w = 5, h = 5): void {
  const sk = b.sk;
  for (let j = 0; j < h + 2; j++) for (let i = 0; i < w + 2; i++) sk.dot(x + i, y + j, b.trim[2]!);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const lit = (i + j) / Math.max(1, w + h - 2);
      sk.dot(x + 1 + i, y + 1 + j, lit < 0.42 ? b.glow : b.glowLo);
    }
  const mx = x + 1 + Math.floor(w / 2);
  const my = y + 1 + Math.floor(h / 2);
  for (let j = 0; j < h; j++) sk.dot(mx, y + 1 + j, b.trim[2]!);
  for (let i = 0; i < w; i++) sk.dot(x + 1 + i, my, b.trim[2]!);
  sk.dot(x, y, b.trim[1]!);
  sk.dot(x + w + 1, y, b.trim[2]!);
  for (let i = -1; i <= w; i++) sk.dot(x + 1 + i, y + h + 1, b.wall[3]!);
  grow(b, x, y, x + w + 1, y + h + 1);
}

/** A striped cloth awning with a scalloped hem, lit on the left. */
function awning(b: Bld, x0: number, x1: number, yTop: number): void {
  const sk = b.sk;
  const yBot = yTop + 3;
  const m = sk.mask(x0, yTop, x1, yBot + 1, (x, y) => {
    if (x < x0 || x > x1 || y < yTop) return false;
    const hem = (x - x0) % 4 === 3 ? 1 : 0;
    return y <= yBot + hem;
  });
  if (!sk.fill("awning", m, b.cloth, { attach: false })) return;
  for (let x = x0; x <= x1; x++) {
    const band = Math.floor((x - x0) / 3) % 2 === 1;
    const r = band ? b.cloth2 : b.cloth;
    const hem = (x - x0) % 4 === 3 ? 1 : 0;
    const by = yBot + hem;
    const left = x - x0 < (x1 - x0) / 2;
    for (let y = yTop; y <= by; y++) {
      if (!m.has(x, y)) continue;
      const tone = y === yTop ? (left ? 0 : 1) : y >= by ? 3 : left ? 1 : 2;
      sk.dot(x, y, r[tone]!);
    }
  }
  grow(b, x0, yTop, x1, yBot + 1);
}

function chimney(b: Bld, x: number, yTop: number, yBot: number): void {
  const sk = b.sk;
  const w = 5;
  const x1 = Math.min(x + w - 1, b.cx + 34);
  for (let y = yTop; y <= yBot; y++)
    for (let i = 0; i < w; i++) {
      const c = i === 0 ? b.wall[1]! : i >= w - 2 ? b.wall[3]! : b.wall[2]!;
      sk.dot(x + i, y, c);
    }
  for (let i = -1; i <= w; i++) sk.dot(x + i, yTop, i <= w - 3 ? b.wall[0]! : b.wall[2]!);
  for (let i = -1; i <= w; i++) sk.dot(x + i, yTop + 1, i <= 1 ? b.wall[1]! : b.wall[3]!);
  // Cap band at the mouth.
  for (let i = 0; i < w; i++) sk.dot(x + i, yTop + 2, b.stone[2]!);
  grow(b, x - 1, yTop, Math.max(x1, x + w), yBot);
}

/** A clay jar standing on the ground line. */
function pot(b: Bld, x: number, big = false): void {
  const sk = b.sk;
  const w = big ? 6 : 5;
  const h = big ? 8 : 7;
  const yBot = b.ground - 1;
  const yTop = yBot - h + 1;
  const x1 = x + w - 1;
  const cxm = (x + x1 + 1) / 2;
  const m = sk.mask(x, yTop, x1, yBot, (px, py) => {
    const t = (py - yTop) / (h - 1);
    const prof =
      t < 0.22 ? 0.6 : t < 0.68 ? 0.6 + ((t - 0.22) / 0.46) * 0.4 : 1 - ((t - 0.68) / 0.32) * 0.28;
    return Math.abs(px + 0.5 - cxm) <= (w / 2) * prof;
  });
  if (!sk.fill("pot", m, b.roof, { attach: false })) return;
  for (let px = x; px <= x1; px++) {
    if (m.has(px, yTop)) sk.dot(px, yTop, b.roof[1]!);
    if (m.has(px, yTop + 1)) sk.dot(px, yTop + 1, b.roof[3]!);
  }
  for (let py = yTop; py <= yBot; py++) {
    for (let px = x; px <= x1; px++) {
      if (!m.has(px, py)) continue;
      if (px === x1) sk.dot(px, py, b.roof[3]!);
      else if (px === x && py > yTop + 1) sk.dot(px, py, b.roof[0]!);
    }
  }
  grow(b, x, yTop, x1, yBot);
}

/** A staved barrel with two iron hoops. */
function barrel(b: Bld, x: number, baseY: number): void {
  const sk = b.sk;
  const w = 6;
  const h = 8;
  const x1 = x + w - 1;
  const y0 = baseY - h + 1;
  const m = sk.mask(x, y0, x1, baseY, (px, py) => {
    const inset = py === y0 || py === baseY ? 1 : 0;
    return px >= x + inset && px <= x1 - inset;
  });
  if (!sk.fill("barrel", m, b.wood, { attach: false })) return;
  for (const y of [y0 + 2, baseY - 2])
    for (let px = x; px <= x1; px++)
      if (m.has(px, y)) sk.dot(px, y, y === y0 + 2 ? b.stone[1]! : b.stone[2]!);
  for (let px = x; px <= x1; px++) {
    if (m.has(px, y0)) sk.dot(px, y0, b.wood[0]!);
    if (m.has(px, baseY)) sk.dot(px, baseY, b.wood[3]!);
  }
  for (let py = y0; py <= baseY; py++) {
    if (m.has(x + 1, py)) sk.dot(x + 1, py, b.wood[1]!);
    if (m.has(x1, py)) sk.dot(x1, py, b.wood[3]!);
  }
  // Stave seams.
  for (let py = y0 + 1; py < baseY; py++) {
    if (m.has(x + 3, py)) sk.dot(x + 3, py, b.wood[2]!);
    if (m.has(x + 4, py)) sk.dot(x + 4, py, b.wood[2]!);
  }
  grow(b, x, y0, x1, baseY);
}

/** A wooden crate with a plank seam. */
function crate(b: Bld, x: number, baseY: number, w = 7): void {
  const sk = b.sk;
  const h = w;
  const x1 = x + w - 1;
  const y0 = baseY - h + 1;
  const m = sk.mask(x, y0, x1, baseY, (px, py) => px >= x && px <= x1 && py >= y0 && py <= baseY);
  if (!sk.fill("crate", m, b.wood, { attach: false })) return;
  for (let px = x; px <= x1; px++) {
    sk.dot(px, y0, b.wood[0]!);
    sk.dot(px, baseY, b.wood[3]!);
  }
  for (let py = y0; py <= baseY; py++) {
    sk.dot(x, py, b.wood[0]!);
    sk.dot(x1, py, b.wood[3]!);
  }
  for (let px = x + 1; px < x1; px++) sk.dot(px, y0 + Math.floor(h / 2), b.wood[3]!);
  grow(b, x, y0, x1, baseY);
}

/** A little hanging lantern: wooden cap, two lit pixels. */
function lantern(b: Bld, x: number, y: number): void {
  const sk = b.sk;
  sk.dot(x, y, b.wood[2]!);
  sk.dot(x + 1, y, b.wood[1]!);
  sk.dot(x, y + 1, b.glowLo);
  sk.dot(x + 1, y + 1, b.glow);
  sk.dot(x, y + 2, b.glow);
  sk.dot(x + 1, y + 2, b.glowLo);
  sk.dot(x, y + 3, b.wood[2]!);
  sk.dot(x + 1, y + 3, b.wood[3]!);
  grow(b, x, y, x + 1, y + 3);
}

/** Small seeded details fastened to the foot of a piece (never floating). */
function footDetail(b: Bld, x0: number, x1: number): void {
  const side = b.rng() < 0.5 ? -1 : 1;
  switch (b.biome) {
    case "bazaar": {
      const big = b.rng() < 0.5;
      if (side < 0) pot(b, x0 - (big ? 6 : 5), big);
      else pot(b, x1 + 1, big);
      break;
    }
    case "swamp": {
      const tall = 5 + Math.floor(b.rng() * 3);
      blob(
        b,
        "reed",
        x0 - 3,
        b.ground - tall,
        x0 - 1,
        b.ground - 1,
        (px, py) => {
          const h = b.ground - 1 - py;
          return h <= tall - 1 - Math.abs(px - (x0 - 2));
        },
        b.plant,
      );
      blob(
        b,
        "moss",
        x0 + 3,
        b.ground - 3,
        x0 + 9,
        b.ground - 1,
        (px, py) => py >= b.ground - 2 - ((px + 1) % 2),
        b.plant,
      );
      break;
    }
    case "caverns": {
      const cxp = x1 + 3;
      const hgt = 5 + Math.floor(b.rng() * 3);
      blob(
        b,
        "crystal",
        cxp - 2,
        b.ground - hgt,
        cxp + 2,
        b.ground - 1,
        (px, py) => {
          const h = b.ground - py;
          return h <= hgt - Math.max(0, Math.abs(px - cxp) * 2);
        },
        b.trim,
        1,
      );
      for (let i = 0; i < hgt - 1; i++)
        b.sk.dot(cxp, b.ground - 1 - i, i > hgt - 3 ? hex("#e6fdff") : b.glow);
      b.sk.dot(cxp - 1, b.ground - 2, b.glowLo);
      break;
    }
    case "reef": {
      blob(
        b,
        "coral",
        x1 + 1,
        b.ground - 5,
        x1 + 3,
        b.ground - 1,
        (px, py) => py >= b.ground - 4 + Math.abs(px - (x1 + 2)),
        b.cloth,
        1,
      );
      b.sk.dot(x1 + 2, b.ground - 5, b.cloth[0]!);
      break;
    }
    case "jungle": {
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
        b.plant,
      );
      b.sk.dot(lx + 1, b.ground - 8, b.plant[0]!);
      blob(
        b,
        "flower",
        x0 - 3,
        b.ground - 5,
        x0 - 1,
        b.ground - 1,
        (px, py) => px >= x0 - 3 && py >= b.ground - 4 + (px === x0 - 3 ? 1 : 0),
        b.cloth,
        1,
      );
      b.sk.dot(x0 - 2, b.ground - 5, b.cloth[0]!);
      break;
    }
    case "highlands": {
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
        b.plant,
      );
      break;
    }
  }
}

// ----- the six pieces -----

interface HouseSpec {
  wallW: number;
  wallH: number;
  roofH: number;
  doorW: number;
  doorH: number;
  doorOffset: number;
  windowOffset: number;
  storeys: number;
}

function house(b: Bld, spec: HouseSpec): void {
  const rng = b.rng;
  const x0 = b.cx - Math.floor(spec.wallW / 2);
  const x1 = x0 + spec.wallW - 1;
  const wallTop = b.ground - spec.wallH;
  const overhang = 3;
  const roofH = Math.max(8, spec.roofH + (rng() < 0.5 ? 0 : 1));
  const peak = wallTop - roofH;

  plasterWall(b, x0, x1, wallTop, b.ground - 1);
  if (spec.storeys > 1) beam(b, "floor-beam", x0, b.ground - 13, x1, b.ground - 12, b.wood);

  tileRoof(b, x0 - overhang, x1 + overhang, wallTop, peak);
  for (let x = x0 - overhang + 3; x <= x1 + overhang - 3; x++) {
    if (b.sk.filled(x, peak)) b.sk.dot(x, peak, x < b.cx ? b.roof[0]! : b.roof[1]!);
  }

  // Chimney on the side away from the light (top-left), seated on the roof.
  if (rng() < 0.55) {
    const side = rng() < 0.5 ? -1 : 1;
    const chx = Math.round(b.cx + side * spec.wallW * 0.26);
    const base = wallTop - Math.round(roofH * 0.5);
    chimney(b, chx, peak - 5, base);
  }

  // Door off centre, with a striped awning right above its frame.
  const dir = rng() < 0.5 ? -1 : 1;
  const doorX = b.cx + dir * spec.doorOffset;
  doorAt(b, doorX, spec.doorW, spec.doorH);
  awning(
    b,
    doorX - Math.floor(spec.doorW / 2) - 3,
    doorX + Math.ceil(spec.doorW / 2) + 2,
    b.ground - spec.doorH - 5,
  );

  // One lit window on the side away from the door, and an upper pair on the
  // two-storey house.
  const wx = b.cx - dir * spec.windowOffset - 3;
  const wy = spec.storeys > 1 ? b.ground - spec.doorH + 3 : wallTop + 4;
  if (wx >= x0 + 3 && wx + 7 <= x1 - 2) windowAt(b, wx, wy, 5, 5);
  if (spec.storeys > 1) {
    for (const ux of [b.cx - 14, b.cx + 4]) {
      if (ux < x0 + 4 || ux + 7 > x1 - 3) continue;
      windowAt(b, ux, wallTop + 3, 5, 5);
    }
  }

  footDetail(b, x0, x1);
}

function marketStall(b: Bld): void {
  const sk = b.sk;
  const half = 14;
  const x0 = b.cx - half;
  const x1 = b.cx + half;
  const counterTop = b.ground - 11;

  // Counter: a plaster face with a timber ledge and a shaded foot.
  plasterWall(b, x0, x1, counterTop, b.ground - 1);
  beam(b, "ledge", x0 - 1, counterTop - 2, x1 + 1, counterTop - 1, b.wood);
  for (let x = x0; x <= x1; x++) sk.dot(x, counterTop, b.wall[3]!);

  // Two posts holding the awning, standing on the counter ledge.
  beam(b, "post-l", x0 + 1, counterTop - 17, x0 + 2, counterTop - 3, b.wood);
  beam(b, "post-r", x1 - 2, counterTop - 17, x1 - 1, counterTop - 3, b.wood);

  // Slanted striped canopy with a scalloped hem.
  const aTop = counterTop - 23;
  const aBot = counterTop - 12;
  const ax0 = x0 - 4;
  const ax1 = x1 + 4;
  const acx = (ax0 + ax1) / 2;
  const aHalf = (ax1 - ax0) / 2;
  const awningMask = sk.mask(ax0, aTop, ax1, aBot + 1, (x, y) => {
    const d = Math.abs(x - acx) / aHalf;
    const topY = aTop + Math.round(d * 3);
    const hem = (x - ax0) % 5 === 2 ? 1 : 0;
    return y >= topY && y <= aBot + hem;
  });
  if (sk.fill("awning", awningMask, b.cloth, { attach: false })) {
    for (let x = ax0; x <= ax1; x++) {
      const d = Math.abs(x - acx) / aHalf;
      const topY = aTop + Math.round(d * 3);
      const hem = (x - ax0) % 5 === 2 ? 1 : 0;
      const botY = aBot + hem;
      const band = Math.floor((x - ax0) / 3) % 2 === 1;
      const r = band ? b.cloth2 : b.cloth;
      const left = x < ax0 + (ax1 - ax0) * 0.45;
      for (let y = topY; y <= botY; y++) {
        if (!awningMask.has(x, y)) continue;
        const tone = y === topY ? (left ? 0 : 1) : y >= botY ? 3 : left ? 1 : 2;
        sk.dot(x, y, r[tone]!);
      }
    }
    grow(b, ax0, aTop, ax1, aBot + 1);
  }

  // Wares on the ledge: a basket of fruit, greens and loaves, each its own part.
  for (let i = 0; i < 3; i++) {
    const wx = x0 + 1 + i * 9;
    const ware = i === 0 ? b.cloth : i === 1 ? b.plant : b.gold;
    const basket = sk.mask(
      wx,
      counterTop - 5,
      wx + 5,
      counterTop - 3,
      (px, py) => px >= wx && px <= wx + 5 && py >= counterTop - 5 && py <= counterTop - 3,
    );
    if (sk.fill(`basket-${i}`, basket, b.wood, { attach: false })) {
      for (let px = wx; px <= wx + 5; px++) {
        sk.dot(px, counterTop - 5, b.wood[0]!);
        sk.dot(px, counterTop - 4, (px - wx) % 2 === 0 ? b.wood[1]! : b.wood[2]!);
        sk.dot(px, counterTop - 3, b.wood[3]!);
      }
      sk.dot(wx + 5, counterTop - 5, b.wood[2]!);
      grow(b, wx, counterTop - 5, wx + 5, counterTop - 3);
    }
    const pcx = wx + 3;
    const pile = sk.mask(wx + 1, counterTop - 9, wx + 5, counterTop - 6, (px, py) => {
      const dy = counterTop - 6 - py;
      if (dy < 0 || dy > 3) return false;
      const half = dy === 0 ? 2.4 : dy === 1 ? 2.2 : dy === 2 ? 1.5 : 0.6;
      return Math.abs(px + 0.5 - pcx) <= half;
    });
    if (sk.fill(`ware-${i}`, pile, ware, { attach: false })) {
      for (let px = wx; px <= wx + 6; px++) {
        for (let py = counterTop - 9; py <= counterTop - 6; py++) {
          if (!pile.has(px, py)) continue;
          if (!pile.has(px - 1, py - 1) && px < pcx) sk.dot(px, py, ware[0]!);
          if (!pile.has(px + 1, py + 1)) sk.dot(px, py, ware[3]!);
        }
      }
      grow(b, wx + 1, counterTop - 9, wx + 5, counterTop - 6);
    }
  }

  // A crate on the right and a clay jar on the left, both on the ground.
  crate(b, x1 + 1, b.ground - 1, b.rng() < 0.5 ? 7 : 6);
  const potBig = b.rng() < 0.5;
  pot(b, x0 - (potBig ? 6 : 5), potBig);

  // A lantern hung from the left post.
  lantern(b, x0 - 2, counterTop - 15);
}

/** A wooden bucket with an iron hoop, standing at `baseY`. */
function bucket(b: Bld, x: number, baseY: number): void {
  const sk = b.sk;
  const w = 6;
  const h = 5;
  const x1 = x + w - 1;
  const y0 = baseY - h + 1;
  const m = sk.mask(x, y0, x1, baseY, (px, py) => {
    const inset = py === baseY ? 1 : 0;
    return px >= x + inset && px <= x1 - inset;
  });
  if (!sk.fill("bucket", m, b.wood, { attach: false })) return;
  for (let px = x; px <= x1; px++) {
    if (m.has(px, y0)) sk.dot(px, y0, b.wood[0]!);
    if (m.has(px, y0 + 2)) sk.dot(px, y0 + 2, b.trim[2]!);
    if (m.has(px, baseY)) sk.dot(px, baseY, b.wood[3]!);
  }
  for (let py = y0; py <= baseY; py++) {
    if (m.has(x, py)) sk.dot(x, py, b.wood[0]!);
    if (m.has(x1, py)) sk.dot(x1, py, b.wood[3]!);
  }
  grow(b, x, y0, x1, baseY);
}

function well(b: Bld): void {
  const sk = b.sk;
  const cx = b.cx;
  const g = b.ground;
  const x0 = cx - 11;
  const x1 = cx + 10;
  const rimTop = g - 15;

  // Stone drum: a slightly tapered cylinder with staggered block seams.
  const dm = sk.mask(x0, rimTop + 2, x1, g - 1, (px, py) => {
    const t = (py - (rimTop + 2)) / (g - 1 - (rimTop + 2));
    const inset = t > 0.85 ? 1 : 0;
    return px >= x0 + inset && px <= x1 - inset;
  });
  if (sk.fill("drum", dm, b.stone, { attach: false, texture: 0.03 })) {
    for (let px = x0; px <= x1; px++) {
      if (dm.has(px, rimTop + 2)) sk.dot(px, rimTop + 2, b.stone[3]!);
      if (dm.has(px, g - 1)) sk.dot(px, g - 1, b.stone[3]!);
    }
    for (const y of [rimTop + 8, rimTop + 12])
      for (let px = x0; px <= x1; px++) if (dm.has(px, y)) sk.dot(px, y, b.stone[3]!);
    for (let px = x0 + 2; px <= x1 - 1; px += 5) {
      if (dm.has(px, rimTop + 5)) sk.dot(px, rimTop + 5, b.stone[3]!);
      if (dm.has(px + 2, rimTop + 10)) sk.dot(px + 2, rimTop + 10, b.stone[3]!);
    }
    for (let py = rimTop + 2; py <= g - 1; py++) {
      if (dm.has(x0, py)) sk.dot(x0, py, b.stone[0]!);
      if (dm.has(x1, py)) sk.dot(x1, py, b.stone[3]!);
    }
    grow(b, x0, rimTop, x1, g - 1);
  }

  // Coping rim with the open mouth, and the water inside it.
  const rx0 = x0 - 1;
  const rx1 = x1 + 1;
  const mouthAt = (px: number, py: number): boolean =>
    ((px + 0.5 - cx) / 7.6) ** 2 + ((py + 0.5 - (rimTop + 1.6)) / 1.9) ** 2 <= 1;
  const rim = sk.mask(rx0, rimTop, rx1, rimTop + 3, (px, py) => !mouthAt(px, py));
  if (sk.fill("rim", rim, b.stone, { attach: false })) {
    for (let px = rx0; px <= rx1; px++) {
      if (rim.has(px, rimTop)) sk.dot(px, rimTop, px < cx ? b.stone[0]! : b.stone[1]!);
      if (rim.has(px, rimTop + 3)) sk.dot(px, rimTop + 3, b.stone[3]!);
    }
    for (let py = rimTop; py <= rimTop + 3; py++) {
      if (rim.has(rx0, py)) sk.dot(rx0, py, b.stone[0]!);
      if (rim.has(rx1, py)) sk.dot(rx1, py, b.stone[3]!);
    }
    grow(b, rx0, rimTop, rx1, rimTop + 3);
  }
  const mouth = sk.mask(x0, rimTop, x1, rimTop + 3, mouthAt);
  if (sk.fill("water", mouth, b.water, { attach: false })) {
    for (let px = x0; px <= x1; px++) {
      for (let py = rimTop; py <= rimTop + 3; py++) {
        if (!mouth.has(px, py)) continue;
        if (py <= rimTop) sk.dot(px, py, b.water[3]!);
        else if (py === rimTop + 1) sk.dot(px, py, b.water[2]!);
        else sk.dot(px, py, b.water[1]!);
      }
    }
    sk.dot(cx - 5, rimTop + 2, b.water[0]!);
    sk.dot(cx - 4, rimTop + 2, b.water[0]!);
    sk.dot(cx - 3, rimTop + 3, b.water[0]!);
  }

  // Posts, windlass roller and the little tiled roof over the well.
  const roofY = rimTop - 17;
  const postL = cx - 10;
  const postR = cx + 8;
  beam(b, "post-l", postL, roofY + 2, postL + 1, rimTop, b.wood);
  beam(b, "post-r", postR, roofY + 2, postR + 1, rimTop, b.wood);
  beam(b, "roller", postL + 2, rimTop - 9, postR - 1, rimTop - 7, b.wood);
  for (let px = postL + 4; px <= postR - 3; px += 3) {
    sk.dot(px, rimTop - 9, b.cloth2[2]!);
    sk.dot(px, rimTop - 8, b.cloth2[1]!);
    sk.dot(px, rimTop - 7, b.cloth2[3]!);
  }
  beam(b, "crank", postR + 2, rimTop - 9, postR + 2, rimTop - 4, b.wood);
  sk.dot(postR + 3, rimTop - 6, b.wood[0]!);
  sk.dot(postR + 3, rimTop - 5, b.wood[1]!);

  // Rope running from the roller down into the water.
  for (let py = rimTop - 6; py < rimTop + 2; py++) {
    sk.dot(cx - 1, py, b.cloth2[1]!);
    sk.dot(cx - 2, py, b.cloth2[2]!);
  }

  tileRoof(b, cx - 15, cx + 14, roofY + 2, roofY - 8);
  for (let px = cx - 12; px <= cx + 11; px++) {
    if (sk.filled(px, roofY - 8)) sk.dot(px, roofY - 8, px < cx ? b.roof[0]! : b.roof[1]!);
  }

  // A bucket and a clay jar on the ground either side of the well.
  const side = b.rng() < 0.5 ? -1 : 1;
  const potBig = b.rng() < 0.5;
  if (side < 0) {
    bucket(b, x0 - 6, g - 1);
    pot(b, x1 + 1, potBig);
  } else {
    pot(b, x0 - (potBig ? 6 : 5), potBig);
    bucket(b, x1 + 1, g - 1);
  }
}

function wallSegment(b: Bld): void {
  const sk = b.sk;
  const g = b.ground;
  const WALL = 44;
  const x0 = b.cx - WALL / 2;
  const x1 = x0 + WALL - 1;
  const wallH = 18;
  const wallTop = g - wallH;
  const pierW = 3;

  // Masonry body across the whole segment, so neighbouring pieces meet cleanly.
  const body = sk.mask(
    x0,
    wallTop,
    x1,
    g - 1,
    (px, py) => px >= x0 && px <= x1 && py >= wallTop && py <= g - 1,
  );
  if (sk.fill("wall", body, b.stone, { attach: false, texture: 0.04 })) {
    for (let px = x0; px <= x1; px++) {
      sk.dot(px, wallTop, b.stone[3]!);
      sk.dot(px, wallTop + 1, b.stone[2]!);
      sk.dot(px, g - 2, b.stone[2]!);
      sk.dot(px, g - 1, b.stone[3]!);
    }
    for (let py = wallTop; py <= g - 1; py++) {
      sk.dot(x0, py, b.stone[0]!);
      sk.dot(x1, py, b.stone[3]!);
    }
    grow(b, x0, wallTop, x1, g - 1);
  }

  // Scattered stone blocks (seeded, never a brick grid) and the arrow slit.
  const sl = b.cx - 1;
  for (let i = 0; i < 5; i++) {
    const bx = x0 + pierW + 1 + Math.floor(b.rng() * (WALL - pierW * 2 - 7));
    const by = wallTop + 3 + Math.floor(b.rng() * (wallH - 10));
    if (Math.abs(bx + 1 - sl) < 5) continue;
    for (let dx = 0; dx < 4; dx++) {
      for (let dy = 0; dy < 2; dy++) {
        if (!body.has(bx + dx, by + dy)) continue;
        const c =
          dy === 0 ? (dx === 0 ? b.stone[0]! : b.stone[1]!) : dx === 3 ? b.stone[2]! : b.stone[3]!;
        sk.dot(bx + dx, by + dy, c);
      }
    }
  }
  for (let py = wallTop + 4; py <= wallTop + 10; py++) {
    sk.dot(sl, py, b.stone[3]!);
    sk.dot(sl + 1, py, b.stone[3]!);
  }
  sk.dot(sl, wallTop + 3, b.stone[0]!);
  sk.dot(sl + 1, wallTop + 3, b.stone[1]!);
  sk.dot(sl + 2, wallTop + 4, b.stone[1]!);
  sk.dot(sl + 2, wallTop + 5, b.stone[2]!);

  // Merlons in a repeating period of 10 px (6 wide), so tiled segments line
  // up; each wears a terracotta cap tile that ties the wall to the roofs.
  for (let mx = x0 + 4; mx + 5 <= x1 - pierW; mx += 10) {
    const m = sk.mask(
      mx,
      wallTop - 4,
      mx + 5,
      wallTop - 1,
      (px, py) => px >= mx && px <= mx + 5 && py >= wallTop - 4 && py <= wallTop - 1,
    );
    if (!sk.fill("merlon", m, b.stone, { attach: false })) continue;
    for (let px = mx; px <= mx + 5; px++) {
      sk.dot(px, wallTop - 4, px === mx ? b.roof[0]! : px < mx + 3 ? b.roof[1]! : b.roof[2]!);
      sk.dot(px, wallTop - 1, b.stone[3]!);
    }
    for (let py = wallTop - 3; py <= wallTop - 1; py++) {
      sk.dot(mx, py, b.stone[0]!);
      sk.dot(mx + 5, py, b.stone[3]!);
    }
    grow(b, mx, wallTop - 4, mx + 5, wallTop - 1);
  }

  // Stout end piers, 1 px proud of the wall, with quoins: two segments butt
  // together to make one column.
  for (const [px0, left] of [
    [x0, true],
    [x1 - pierW + 1, false],
  ] as const) {
    const px1 = px0 + pierW - 1;
    const m = sk.mask(
      px0,
      wallTop - 5,
      px1,
      g - 1,
      (px, py) => px >= px0 && px <= px1 && py >= wallTop - 5 && py <= g - 1,
    );
    if (!sk.fill("pier", m, b.stone, { attach: false })) continue;
    for (let py = wallTop - 5; py <= g - 1; py++) {
      for (let px = px0; px <= px1; px++) {
        const q = (py - (wallTop - 5)) % 4;
        const tone = q === 0 ? 0 : q === 2 ? 2 : 1;
        sk.dot(px, py, left ? b.stone[tone]! : b.stone[Math.min(3, tone + 1)]!);
      }
    }
    for (let px = px0; px <= px1; px++) {
      sk.dot(px, wallTop - 5, left ? b.roof[1]! : b.roof[2]!);
      sk.dot(px, g - 1, b.stone[3]!);
    }
    for (let py = wallTop - 5; py <= g - 1; py++) {
      sk.dot(px0, py, left ? b.stone[0]! : b.stone[2]!);
      sk.dot(px1, py, b.stone[3]!);
    }
    grow(b, px0, wallTop - 5, px1, g - 1);
  }
}

function shrine(b: Bld): void {
  const sk = b.sk;
  const cx = b.cx;
  const g = b.ground;

  // Two stone steps.
  beam(b, "step-low", cx - 19, g - 3, cx + 18, g - 1, b.stone);
  beam(b, "step-high", cx - 13, g - 6, cx + 12, g - 4, b.stone);
  // Plinth under the columns.
  beam(b, "plinth", cx - 11, g - 9, cx + 10, g - 7, b.stone);

  const colTop = g - 28;
  const railTop = g - 10;

  // The niche behind the columns: a warm, shaded recess with an arched head.
  const nx0 = cx - 6;
  const nx1 = cx + 5;
  const ny0 = colTop + 9;
  const ny1 = g - 7;
  const niche = sk.mask(nx0, ny0, nx1, ny1, (px, py) => {
    if (px < nx0 || px > nx1 || py < ny0 || py > ny1) return false;
    const archH = 4;
    if (py >= ny0 + archH) return true;
    const dx = (px + 0.5 - (nx0 + nx1 + 1) / 2) / ((nx1 - nx0 + 1) / 2);
    const dy = (ny0 + archH - py) / archH;
    return dx * dx + dy * dy <= 1;
  });
  if (sk.fill("niche", niche, b.inside, { attach: false })) {
    for (let px = nx0; px <= nx1; px++) {
      for (let py = ny0; py <= ny1; py++) {
        if (!niche.has(px, py)) continue;
        if (py <= ny0 + 1) sk.dot(px, py, b.inside[1]!);
        if (py >= ny1 - 1) sk.dot(px, py, b.inside[3]!);
      }
    }
    grow(b, nx0, ny0, nx1, ny1);
  }
  // A hanging lamp in the niche, its light pooling on the back wall and the
  // offering bowl on the sill below it.
  const lx = cx - 1;
  for (let py = ny0 + 4; py <= ny0 + 8; py++)
    for (let px = lx - 3; px <= lx + 3; px++)
      if (niche.has(px, py) && Math.abs(px - lx) + Math.abs(py - (ny0 + 6)) <= 3)
        sk.dot(px, py, b.inside[0]!);
  sk.dot(lx, ny0 + 3, b.trim[3]!);
  sk.dot(lx, ny0 + 4, b.wood[1]!);
  sk.dot(lx + 1, ny0 + 4, b.wood[2]!);
  sk.dot(lx, ny0 + 5, b.glow);
  sk.dot(lx + 1, ny0 + 5, b.glow);
  sk.dot(lx, ny0 + 6, b.glowHi);
  sk.dot(lx + 1, ny0 + 6, b.glow);
  sk.dot(lx, ny0 + 7, b.glowLo);
  sk.dot(lx + 1, ny0 + 7, b.glowLo);
  const ox = cx - 2;
  sk.dot(ox, ny1 - 2, b.gold[0]!);
  sk.dot(ox + 1, ny1 - 2, b.gold[1]!);
  sk.dot(ox + 2, ny1 - 2, b.gold[1]!);
  sk.dot(ox + 3, ny1 - 2, b.gold[2]!);
  sk.dot(ox + 1, ny1 - 1, b.gold[2]!);
  sk.dot(ox + 2, ny1 - 1, b.gold[3]!);

  // Two columns with a base, a capital and a fluted shaft.
  for (const dx of [-10, 6]) {
    const ux0 = cx + dx;
    const ux1 = ux0 + 4;
    beam(b, "column", ux0, colTop + 2, ux1, railTop, b.wall);
    for (let py = colTop + 5; py <= railTop - 2; py += 4) {
      sk.dot(ux0 + 1, py, b.wall[2]!);
      sk.dot(ux0 + 3, py, b.wall[2]!);
    }
    beam(b, "capital", ux0 - 1, colTop, ux1 + 1, colTop + 1, b.stone);
    beam(b, "col-base", ux0 - 1, railTop - 1, ux1 + 1, railTop, b.stone);
    grow(b, ux0 - 1, colTop, ux1 + 1, railTop);
  }
  // A low rail joining the column bases.
  beam(b, "rail", cx - 8, railTop - 1, cx + 4, railTop, b.stone);

  // Entablature: a stone band with a terracotta dentil course.
  beam(b, "entablature", cx - 13, colTop - 5, cx + 12, colTop - 2, b.stone);
  for (let px = cx - 11; px <= cx + 10; px += 3) {
    sk.dot(px, colTop - 3, b.roof[1]!);
    sk.dot(px + 1, colTop - 3, b.roof[2]!);
  }

  // The golden dome: an onion curve on a terracotta collar, with a finial.
  const domeBase = colTop - 6;
  const domeTop = domeBase - 16;
  const halfW = 12;
  const dm = sk.mask(cx - halfW, domeTop, cx + halfW - 1, domeBase, (px, py) => {
    const t = (py - domeTop) / (domeBase - domeTop);
    // Onion profile: narrow tip, full belly low down, tucked in at the collar.
    const w =
      halfW *
      Math.sin(Math.min(1, t) * Math.PI * 0.5) ** 1.35 *
      (t > 0.85 ? 1 - (t - 0.85) * 3.2 : 1);
    return Math.abs(px + 0.5 - cx) <= w;
  });
  if (sk.fill("dome", dm, b.gold, { attach: false })) {
    for (let py = domeTop; py < domeBase; py++) {
      for (let px = cx - halfW; px <= cx + halfW - 1; px++) {
        if (!dm.has(px, py)) continue;
        const dx = px + 0.5 - cx;
        const t = (py - domeTop) / (domeBase - domeTop);
        let c = b.gold[1]!;
        if (!dm.has(px + 1, py)) c = b.gold[3]!;
        else if (!dm.has(px - 1, py)) c = dx < 0 ? b.gold[0]! : b.gold[2]!;
        else if (Math.abs(Math.abs(dx) - 4.5) < 0.6) c = b.gold[2]!;
        else if (dx < -2 && t < 0.42) c = b.gold[0]!;
        else if (dx > 3 && t > 0.35) c = b.gold[2]!;
        sk.dot(px, py, c);
      }
    }
    sk.dot(cx - 5, domeTop + 6, b.glowHi);
    sk.dot(cx - 4, domeTop + 7, b.glowHi);
    sk.dot(cx - 6, domeTop + 8, b.glowHi);
    grow(b, cx - halfW, domeTop, cx + halfW - 1, domeBase);
  }
  // Collar under the dome.
  beam(b, "collar", cx - 12, domeBase - 1, cx + 11, domeBase, b.roof);
  // Finial: a little gold orb on a short pole.
  const fx = cx - 1;
  const fin = sk.mask(fx - 1, domeTop - 6, fx + 1, domeTop + 1, (px, py) => {
    if (py >= domeTop - 3) return px === fx;
    return py >= domeTop - 6;
  });
  if (sk.fill("finial", fin, b.gold, { attach: false })) {
    for (let px = fx - 1; px <= fx + 1; px++) {
      for (let py = domeTop - 6; py <= domeTop; py++) {
        if (!fin.has(px, py)) continue;
        if (py >= domeTop - 3) sk.dot(px, py, b.gold[1]!);
        else if (px < fx) sk.dot(px, py, b.gold[0]!);
        else if (px > fx) sk.dot(px, py, b.gold[2]!);
      }
    }
    sk.dot(fx, domeTop - 6, b.glowHi);
    grow(b, fx - 1, domeTop - 6, fx + 1, domeTop);
  }

  // A small brazier with a lit flame at each end of the lower step.
  for (const bx of [cx - 19, cx + 14]) {
    const base = g - 4;
    const bm = sk.mask(bx, base - 5, bx + 4, base, (px, py) => {
      const dx = px - (bx + 2);
      const dy = base - py;
      if (dy <= 2) return Math.abs(dx) <= 2;
      if (dy === 3) return Math.abs(dx) <= 1;
      if (dy === 4) return dx === 0;
      return false;
    });
    if (!sk.fill("brazier", bm, b.trim, { attach: false })) continue;
    for (let px = bx; px <= bx + 4; px++) {
      if (bm.has(px, base)) sk.dot(px, base, b.trim[3]!);
      if (bm.has(px, base - 1)) sk.dot(px, base - 1, b.trim[2]!);
    }
    sk.dot(bx + 2, base - 2, b.glow);
    sk.dot(bx + 1, base - 2, b.glowLo);
    sk.dot(bx + 3, base - 2, b.glowLo);
    sk.dot(bx + 2, base - 3, b.glowHi);
    sk.dot(bx + 1, base - 3, b.glow);
    sk.dot(bx + 3, base - 3, b.glow);
    sk.dot(bx + 2, base - 4, b.glow);
    grow(b, bx, base - 5, bx + 4, base);
  }

  footDetail(b, cx - 19, cx + 18);
}

function tavern(b: Bld): void {
  const sk = b.sk;
  const rng = b.rng;
  const x0 = b.cx - 24;
  const x1 = b.cx + 23;
  const wallH = 30;
  const wallTop = b.ground - wallH;
  const roofH = 17 + (rng() < 0.5 ? 0 : 1);
  const peak = wallTop - roofH;

  plasterWall(b, x0, x1, wallTop, b.ground - 1);
  beam(b, "post-l", x0, wallTop, x0 + 1, b.ground - 1, b.wood);
  beam(b, "post-r", x1 - 1, wallTop, x1, b.ground - 1, b.wood);
  beam(b, "floor-beam", x0, b.ground - 18, x1, b.ground - 17, b.wood);

  tileRoof(b, x0 - 4, x1 + 4, wallTop, peak);
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    if (sk.filled(x, peak)) sk.dot(x, peak, x < b.cx ? b.roof[0]! : b.roof[1]!);
  }
  chimney(b, x0 + 7, peak - 6, wallTop - Math.round(roofH * 0.5));

  // The door sits left of centre under a striped awning; the upper floor has
  // three lit windows, the lower floor one beside the door.
  const doorX = b.cx - 8;
  doorAt(b, doorX, 9, 14);
  awning(b, doorX - 10, doorX + 9, b.ground - 18);
  windowAt(b, x0 + 3, wallTop + 3, 5, 5);
  windowAt(b, b.cx + 0, wallTop + 3, 5, 5);
  windowAt(b, x1 - 13, wallTop + 3, 5, 5);
  windowAt(b, b.cx + 12, b.ground - 11, 5, 5);

  // Hanging sign on a bracket right of the door: a cream tankard on wood.
  const sx = b.cx + 3;
  const sy = b.ground - 14;
  beam(b, "sign-arm", sx, sy, sx + 7, sy, b.wood);
  const board = sk.mask(
    sx + 1,
    sy + 1,
    sx + 7,
    sy + 7,
    (px, py) => px >= sx + 1 && px <= sx + 7 && py >= sy + 1 && py <= sy + 7,
  );
  if (sk.fill("sign", board, b.wood, { attach: false })) {
    for (let px = sx + 1; px <= sx + 7; px++) {
      sk.dot(px, sy + 1, b.wood[0]!);
      sk.dot(px, sy + 7, b.wood[3]!);
    }
    for (let py = sy + 1; py <= sy + 7; py++) {
      sk.dot(sx + 1, py, b.wood[0]!);
      sk.dot(sx + 7, py, b.wood[3]!);
    }
    // The tavern's mark: a cream tankard with a handle.
    for (const [dx, dy, c] of [
      [2, 2, b.cloth2[1]],
      [3, 2, b.cloth2[1]],
      [4, 2, b.cloth2[1]],
      [2, 3, b.cloth2[1]],
      [3, 3, b.cloth2[2]],
      [4, 3, b.cloth2[1]],
      [2, 4, b.cloth2[1]],
      [3, 4, b.cloth2[2]],
      [4, 4, b.cloth2[2]],
      [2, 5, b.cloth2[2]],
      [3, 5, b.cloth2[3]],
      [4, 5, b.cloth2[3]],
      [5, 3, b.cloth2[0]],
      [5, 4, b.cloth2[1]],
    ] as const) {
      sk.dot(sx + dx, sy + dy, c);
    }
    grow(b, sx + 1, sy + 1, sx + 7, sy + 7);
  }

  // A barrel left of the door, a lantern on the right jamb and a clay jar at
  // the far corner.
  barrel(b, x0 + 3, b.ground - 1);
  lantern(b, b.cx - 1, b.ground - 13);
  pot(b, x1 - 5, true);
}

const BUILDERS: Record<BuildingKind, (b: Bld) => void> = {
  house: (b) => {
    const sizes: HouseSpec[] = [
      {
        wallW: 26,
        wallH: 15,
        roofH: 10,
        doorW: 6,
        doorH: 9,
        doorOffset: 6,
        windowOffset: 6,
        storeys: 1,
      },
      {
        wallW: 34,
        wallH: 18,
        roofH: 13,
        doorW: 7,
        doorH: 11,
        doorOffset: 7,
        windowOffset: 7,
        storeys: 1,
      },
      {
        wallW: 44,
        wallH: 27,
        roofH: 16,
        doorW: 8,
        doorH: 12,
        doorOffset: 10,
        windowOffset: 10,
        storeys: 2,
      },
    ];
    const i = Math.floor(b.rng() * sizes.length);
    house(b, sizes[i]!);
  },
  "market-stall": marketStall,
  well,
  wall: wallSegment,
  shrine,
  tavern,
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
  return finish(b, sk, [...sk.kept], true);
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
