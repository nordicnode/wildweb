// Slices the 50 base creature sprites into snap-together parts (ADR-0033).
//
//   node scripts/art/build-creature-parts.ts
//
// Reads  scripts/art/creature-bases/<id>.png   48x48 base sprites (from build-art's sprite step)
//        data/creature-bases.json               hand-tuned slicing guides per base
// Writes extension/public/art/parts/creature-parts.png   parts atlas (grey + alpha, encoded)
//        data/creature-parts.json                        part rects, anchors, sockets, palettes
//
// Every opaque pixel is stored as (channel, shade) instead of a colour:
// channel 0 outline, 1 primary, 2 secondary, 3 accent; shade 0-7 by OKLab
// lightness. The grey value is channel * 64 + shade * 8. The composer in
// shared/src/creature-compose.ts paints these from one palette, so parts from
// different bases match. Requires ImageMagick 7 (`magick`). Runs with Node's
// built-in TypeScript type stripping.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  oklchToRgb,
  type Rgb,
  rgbToHex,
  rgbToOklab,
  rgbToOklch,
  SHADE_LIGHTNESS,
  SHADES,
} from "../../shared/src/creature-palette.ts";
import {
  CREATURE_SPRITE_SIZE,
  DEFAULT_KINDS,
  DEFAULT_SOCKET_FRACTIONS,
  type PartSlot,
} from "../../shared/src/creature-skeleton.ts";

type Rect = [number, number, number, number];
type BaseConfig = {
  id: string;
  name: string;
  biome: string;
  type: keyof typeof DEFAULT_KINDS;
  rare?: boolean;
  syll: [string, string, string];
  head: Rect;
  crest?: Rect | Rect[];
  crestKind?: string;
  wings?: Rect | Rect[];
  wingKind?: string;
  tail?: Rect | Rect[];
  tailKind?: string;
  front?: Rect | Rect[];
  back?: Rect | Rect[];
  legsY?: number;
  split?: number;
  limbKind?: string;
  headKind?: string;
  eye: [number, number];
  eyeR?: number;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const N = CREATURE_SPRITE_SIZE;
const ATLAS_WIDTH = 256;
const CHANNEL_STEP = 64;
const SHADE_STEP = 8;
const OVERLAP = 2; // px of parent copied under each child's seam
const EMPTY = -1;
const OVERLAP_ALPHA = 192;

const config = JSON.parse(readFileSync(path.join(ROOT, "data/creature-bases.json"), "utf8")) as {
  bases: BaseConfig[];
};

function readRgba(file: string): Buffer {
  const out = execFileSync("magick", [file, "-depth", "8", "rgba:-"]);
  if (out.length !== N * N * 4) {
    throw new Error(`${file} is not ${N}x${N}`);
  }
  return out;
}

const rectsOf = (r: Rect | Rect[] | undefined): Rect[] =>
  r === undefined ? [] : Array.isArray(r[0]) ? (r as Rect[]) : [r as Rect];
const inRects = (rects: Rect[], x: number, y: number) =>
  rects.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);

// --- colour classification -------------------------------------------------

type Code = number; // channel * 8 + shade, or EMPTY

function classify(rgba: Buffer): {
  codes: Int16Array;
  swatches: Record<"p" | "s" | "a", string[]>;
} {
  const counts = new Map<number, number>();
  for (let i = 0; i < N * N; i++) {
    if ((rgba[i * 4 + 3] as number) >= 128) {
      const key =
        ((rgba[i * 4] as number) << 16) |
        ((rgba[i * 4 + 1] as number) << 8) |
        (rgba[i * 4 + 2] as number);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const colours = [...counts.entries()]
    .map(([key, count]) => {
      const rgb: Rgb = [(key >> 16) & 255, (key >> 8) & 255, key & 255];
      const lab = rgbToOklab(rgb);
      return { key, count, rgb, lab, lch: rgbToOklch(rgb) };
    })
    .sort((a, b) => b.count - a.count || a.key - b.key);
  const isOutline = (c: (typeof colours)[number]) => c.lab[0] < 0.27 && c.lch.c < 0.09;
  const body = colours.filter((c) => !isOutline(c));
  // Weighted k-means (k = 3) on hue/chroma with a little lightness, deterministic init.
  const feature = (c: (typeof colours)[number]) => [c.lab[1] * 3, c.lab[2] * 3, c.lab[0] * 0.6];
  const dist = (a: number[], b: number[]) =>
    a.reduce((s, v, i) => s + (v - (b[i] as number)) ** 2, 0);
  const centres: number[][] = [];
  if (body.length > 0) {
    centres.push(feature(body[0] as (typeof body)[number]));
  }
  while (centres.length < 3 && centres.length < body.length) {
    let best = body[0] as (typeof body)[number];
    let bestScore = -1;
    for (const c of body) {
      const d = Math.min(...centres.map((m) => dist(feature(c), m))) * Math.sqrt(c.count);
      if (d > bestScore) {
        bestScore = d;
        best = c;
      }
    }
    centres.push(feature(best));
  }
  let assign = body.map(() => 0);
  for (let iter = 0; iter < 20; iter++) {
    assign = body.map((c) => {
      let k = 0;
      centres.forEach((m, i) => {
        if (dist(feature(c), m) < dist(feature(c), centres[k] as number[])) k = i;
      });
      return k;
    });
    centres.forEach((_, k) => {
      const members = body.filter((_, i) => assign[i] === k);
      const total = members.reduce((s, c) => s + c.count, 0);
      if (total > 0) {
        centres[k] = [0, 1, 2].map(
          (d) => members.reduce((s, c) => s + (feature(c)[d] as number) * c.count, 0) / total,
        );
      }
    });
  }
  // Order clusters by pixel count: primary, secondary, accent.
  const totals = centres.map((_, k) =>
    body.reduce((s, c, i) => s + (assign[i] === k ? c.count : 0), 0),
  );
  const order = totals
    .map((t, k) => ({ t, k }))
    .sort((a, b) => b.t - a.t || a.k - b.k)
    .map((o) => o.k);
  const channelOf = new Map<number, number>();
  body.forEach((c, i) => {
    channelOf.set(c.key, order.indexOf(assign[i] as number) + 1);
  });
  const shadeOf = (l: number) => {
    let best = 0;
    SHADE_LIGHTNESS.forEach((v, i) => {
      if (Math.abs(v - l) < Math.abs((SHADE_LIGHTNESS[best] as number) - l)) best = i;
    });
    return best;
  };
  const codes = new Int16Array(N * N).fill(EMPTY);
  const codeOf = new Map<number, Code>();
  for (const c of colours) {
    const channel = channelOf.get(c.key) ?? 0;
    codeOf.set(c.key, channel === 0 ? 0 : channel * SHADES + shadeOf(c.lab[0]));
  }
  for (let i = 0; i < N * N; i++) {
    if ((rgba[i * 4 + 3] as number) >= 128) {
      const key =
        ((rgba[i * 4] as number) << 16) |
        ((rgba[i * 4 + 1] as number) << 8) |
        (rgba[i * 4 + 2] as number);
      codes[i] = codeOf.get(key) as Code;
    }
  }
  // Natural ramps: mean colour per (channel, shade); gaps filled at the shade's lightness.
  const ramp = (channel: number): string[] => {
    const acc = Array.from({ length: SHADES }, () => ({ l: 0, a: 0, b: 0, n: 0 }));
    for (const c of colours) {
      if (channelOf.get(c.key) === channel) {
        const s = acc[shadeOf(c.lab[0])] as (typeof acc)[number];
        s.l += c.lab[0] * c.count;
        s.a += c.lab[1] * c.count;
        s.b += c.lab[2] * c.count;
        s.n += c.count;
      }
    }
    const known = acc.map((s, i) => ({ i, s })).filter((o) => o.s.n > 0);
    if (known.length === 0) {
      // A base with fewer than three colour groups: reuse the primary hue, greyed.
      return SHADE_LIGHTNESS.map((l) => rgbToHex(oklchToRgb({ l, c: 0.02, h: 60 })));
    }
    return SHADE_LIGHTNESS.map((l, i) => {
      const nearest = known.reduce((best, o) =>
        Math.abs(o.i - i) < Math.abs(best.i - i) ? o : best,
      );
      const { a, b, n } = nearest.s;
      const fade = nearest.i === i ? 1 : 0.85;
      const lightness = nearest.i === i ? nearest.s.l / n : l;
      return rgbToHex(
        oklchToRgb({
          l: lightness,
          c: Math.hypot(a / n, b / n) * fade,
          h: ((Math.atan2(b / n, a / n) * 180) / Math.PI + 360) % 360,
        }),
      );
    });
  };
  return { codes, swatches: { p: ramp(1), s: ramp(2), a: ramp(3) } };
}

// --- slicing -------------------------------------------------------------

type SlotName = PartSlot;
const SLOT_IDS: Record<SlotName, number> = {
  body: 0,
  head: 1,
  crest: 2,
  wings: 3,
  tail: 4,
  frontLimbs: 5,
  backLimbs: 6,
};
const SLOT_BY_ID = Object.fromEntries(Object.entries(SLOT_IDS).map(([k, v]) => [v, k])) as Record<
  number,
  SlotName
>;

function slice(base: BaseConfig, codes: Int16Array): Int8Array {
  const slots = new Int8Array(N * N).fill(-1);
  const crest = rectsOf(base.crest);
  const head = rectsOf(base.head);
  const wings = rectsOf(base.wings);
  const tail = rectsOf(base.tail);
  const front = rectsOf(base.front);
  const back = rectsOf(base.back);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      if (codes[i] === EMPTY) continue;
      let slot: SlotName = "body";
      if (inRects(crest, x, y)) slot = "crest";
      else if (inRects(head, x, y)) slot = "head";
      else if (inRects(wings, x, y)) slot = "wings";
      else if (inRects(tail, x, y)) slot = "tail";
      else if (inRects(front, x, y)) slot = "frontLimbs";
      else if (inRects(back, x, y)) slot = "backLimbs";
      else if (base.legsY !== undefined && y >= base.legsY) {
        slot = x >= (base.split ?? 24) ? "frontLimbs" : "backLimbs";
      }
      slots[i] = SLOT_IDS[slot];
    }
  }
  refineLegs(base, codes, slots);
  absorbRemnants(slots);
  // Tiny islands (1-2 px) of a slot fall back to the neighbour they touch most.
  const seen = new Uint8Array(N * N);
  for (let start = 0; start < N * N; start++) {
    const slot = slots[start] as number;
    if (slot <= 0 || seen[start]) continue;
    const stack = [start];
    const members: number[] = [];
    seen[start] = 1;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      members.push(i);
      const x = i % N;
      const y = Math.floor(i / N);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
          const j = ny * N + nx;
          if (!seen[j] && slots[j] === slot) {
            seen[j] = 1;
            stack.push(j);
          }
        }
      }
    }
    if (members.length <= 2) {
      for (const i of members) slots[i] = slot === SLOT_IDS.crest ? SLOT_IDS.head : SLOT_IDS.body;
    }
  }
  return slots;
}

/**
 * Limbs cut by `legsY` keep only pixels that hang down to the feet: each must
 * have a path straight or diagonally downwards through limb pixels to the
 * sprite's bottom rows. Belly pixels between the legs (nothing below them)
 * go back to the body, so a limb part is the leg itself, not a slab of belly
 * that would float under a different body (ADR-0039).
 */
function refineLegs(base: BaseConfig, codes: Int16Array, slots: Int8Array): void {
  // Insect legs splay outwards faster than a pixel per row, and fins are not
  // legs; both stay as cut.
  if (base.legsY === undefined || base.type === "insectoid" || base.type === "aquatic") return;
  const explicit = [...rectsOf(base.front), ...rectsOf(base.back)];
  const isLimb = (s: number) => s === SLOT_IDS.frontLimbs || s === SLOT_IDS.backLimbs;
  // Feet zone per limb slot: the slot's lowest rows (the far leg of a pair may
  // stand a few pixels higher in the three-quarter view).
  const bottomOf = new Map<number, number>();
  for (let i = 0; i < N * N; i++) {
    const s = slots[i] as number;
    if (isLimb(s)) bottomOf.set(s, Math.max(bottomOf.get(s) ?? 0, Math.floor(i / N)));
  }
  const reaches = new Uint8Array(N * N);
  for (let y = N - 1; y >= base.legsY; y--) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const s = slots[i] as number;
      if (!isLimb(s)) continue;
      // A foot: a limb pixel with nothing below it, low enough to stand on.
      const below = [-1, 0, 1].some((dx) => {
        const nx = x + dx;
        return y + 1 < N && nx >= 0 && nx < N && codes[(y + 1) * N + nx] !== EMPTY;
      });
      if (!below && y >= Math.max(base.legsY + 3, (bottomOf.get(s) ?? N) - 8)) {
        reaches[i] = 1;
        continue;
      }
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        if (nx >= 0 && nx < N && reaches[(y + 1) * N + nx]) {
          reaches[i] = 1;
          break;
        }
      }
    }
  }
  for (let y = base.legsY; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      if (isLimb(slots[i] as number) && !reaches[i] && !inRects(explicit, x, y)) {
        slots[i] = SLOT_IDS.body;
      }
    }
  }
}

/**
 * Thin remnants of a child part left in the body by a guide rect that did not
 * quite cover it (the outline of a tail, the root of an antenna) move to the
 * child they touch: body pixels that a 3x3 morphological opening of the body
 * removes and that connect to a child slot. Otherwise those lines stay on the
 * body and float wherever another base's part replaces the child (ADR-0039).
 */
function absorbRemnants(slots: Int8Array): void {
  const body = (i: number) => slots[i] === SLOT_IDS.body;
  const eroded = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let all = true;
      for (let dy = -1; dy <= 1 && all; dy++) {
        for (let dx = -1; dx <= 1 && all; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          all = nx >= 0 && ny >= 0 && nx < N && ny < N && body(ny * N + nx);
        }
      }
      eroded[y * N + x] = all ? 1 : 0;
    }
  }
  const core = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!eroded[y * N + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < N && ny < N) core[ny * N + nx] = 1;
        }
      }
    }
  }
  reassignBodyIslands(slots);
  // Grow children into thin body pixels until nothing changes.
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < N * N; i++) {
      if (!body(i) || core[i]) continue;
      const votes = new Map<number, number>();
      for (const j of neighbours4(i)) {
        const s = slots[j] as number;
        if (s > 0) votes.set(s, (votes.get(s) ?? 0) + 1);
      }
      const best = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      if (best) {
        slots[i] = best[0];
        changed = true;
      }
    }
  }
  reassignBodyIslands(slots);
}

/** Body pieces cut off from the main body (a tail tip outside its guide rect) join the child they touch most. */
function reassignBodyIslands(slots: Int8Array): void {
  const body = (i: number) => slots[i] === SLOT_IDS.body;
  const label = new Int32Array(N * N).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < N * N; s++) {
    if (!body(s) || label[s] !== -1) continue;
    const id = sizes.length;
    const stack = [s];
    label[s] = id;
    let n = 0;
    while (stack.length > 0) {
      const i = stack.pop() as number;
      n++;
      const x = i % N;
      const y = Math.floor(i / N);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
          const j = ny * N + nx;
          if (body(j) && label[j] === -1) {
            label[j] = id;
            stack.push(j);
          }
        }
      }
    }
    sizes.push(n);
  }
  const mainBody = sizes.indexOf(Math.max(...sizes));
  for (let id = 0; id < sizes.length; id++) {
    if (id === mainBody) continue;
    const members: number[] = [];
    for (let i = 0; i < N * N; i++) if (label[i] === id) members.push(i);
    const votes = new Map<number, number>();
    for (const i of members) {
      for (const j of neighbours4(i)) {
        const s = slots[j] as number;
        if (s > 0) votes.set(s, (votes.get(s) ?? 0) + 1);
      }
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (best) for (const i of members) slots[i] = best[0];
  }
}

type PartOut = {
  x: number;
  y: number;
  w: number;
  h: number;
  ox: number;
  oy: number;
  px: number;
  kind?: string;
  anchor?: [number, number];
  seam?: number;
  seamDir?: "h" | "v";
  sockets?: Record<string, [number, number]>;
  own?: string[];
  eye?: [number, number];
  pixels: Int16Array; // w*h codes, filled before packing
  /** 1 where the pixel is the parent's overlap under the seam, not the part itself. */
  overlap: Uint8Array;
};

const neighbours4 = (i: number): number[] => {
  const x = i % N;
  const y = Math.floor(i / N);
  const out: number[] = [];
  if (x > 0) out.push(i - 1);
  if (x < N - 1) out.push(i + 1);
  if (y > 0) out.push(i - N);
  if (y < N - 1) out.push(i + N);
  return out;
};

function buildParts(base: BaseConfig, codesIn: Int16Array, slots: Int8Array) {
  const codes = Int16Array.from(codesIn);
  const kinds = DEFAULT_KINDS[base.type];
  const pixelsOf = (slot: SlotName) => {
    const out: number[] = [];
    for (let i = 0; i < N * N; i++) if (slots[i] === SLOT_IDS[slot]) out.push(i);
    return out;
  };
  // Erase the base's own eye from the head: procedural eyes go there.
  const [ex, ey] = base.eye;
  const r = base.eyeR ?? 2;
  const ring = new Map<number, number>();
  for (const i of pixelsOf("head")) {
    const d = Math.hypot((i % N) - ex, Math.floor(i / N) - ey);
    const code = codes[i] as number;
    if (d > r + 0.5 && d <= r + 2.5 && code > 0) ring.set(code, (ring.get(code) ?? 0) + 1);
  }
  const fill = [...ring.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
  if (fill !== undefined) {
    for (const i of pixelsOf("head")) {
      if (Math.hypot((i % N) - ex, Math.floor(i / N) - ey) <= r + 0.5) codes[i] = fill;
    }
  }

  const parts: Partial<Record<SlotName, PartOut>> = {};
  const measured: Partial<
    Record<
      SlotName,
      { at: [number, number]; socketAt: [number, number]; seam: number; dir: "h" | "v" }
    >
  > = {};
  const parentOf = (slot: SlotName): SlotName => (slot === "crest" ? "head" : "body");
  const extra: Partial<Record<SlotName, number[]>> = {};

  for (const slot of ["head", "crest", "wings", "tail", "frontLimbs", "backLimbs"] as SlotName[]) {
    const own = pixelsOf(slot);
    if (own.length === 0) continue;
    const parentId = SLOT_IDS[parentOf(slot)];
    const seam = own.filter((i) => neighbours4(i).some((j) => slots[j] === parentId));
    let at: [number, number];
    let socketAt: [number, number] | undefined;
    if (seam.length > 0) {
      at = [
        Math.round(seam.reduce((s, i) => s + (i % N), 0) / seam.length),
        Math.round(seam.reduce((s, i) => s + Math.floor(i / N), 0) / seam.length),
      ];
      // Overlap: copy the parent's non-outline pixels near the seam into the child.
      const near: number[] = [];
      for (let i = 0; i < N * N; i++) {
        if (slots[i] !== parentId || (codes[i] as number) <= 0) continue;
        const x = i % N;
        const y = Math.floor(i / N);
        if (
          seam.some(
            (j) => Math.max(Math.abs((j % N) - x), Math.abs(Math.floor(j / N) - y)) <= OVERLAP,
          )
        ) {
          near.push(i);
        }
      }
      extra[slot] = near;
    } else {
      // Not touching its parent (e.g. legs hidden behind a tail): join at the
      // closest pair of child and parent pixels.
      const parentPixels = pixelsOf(parentOf(slot));
      let best = { d: Number.POSITIVE_INFINITY, c: own[0] as number, p: parentPixels[0] as number };
      for (const c of own) {
        for (const q of parentPixels) {
          const d = Math.hypot((c % N) - (q % N), Math.floor(c / N) - Math.floor(q / N));
          if (d < best.d) best = { d, c, p: q };
        }
      }
      at = [best.c % N, Math.floor(best.c / N)];
      socketAt = [best.p % N, Math.floor(best.p / N)];
    }
    const sx = seam.map((i) => i % N);
    const sy = seam.map((i) => Math.floor(i / N));
    const dir: "h" | "v" =
      seam.length === 0 || Math.max(...sx) - Math.min(...sx) >= Math.max(...sy) - Math.min(...sy)
        ? "h"
        : "v";
    measured[slot] = { at, socketAt: socketAt ?? at, seam: Math.max(1, seam.length), dir };
  }

  const crop = (slot: SlotName): PartOut => {
    const members = [...pixelsOf(slot), ...(extra[slot] ?? [])];
    const xs = members.map((i) => i % N);
    const ys = members.map((i) => Math.floor(i / N));
    const ox = Math.min(...xs);
    const oy = Math.min(...ys);
    const w = Math.max(...xs) - ox + 1;
    const h = Math.max(...ys) - oy + 1;
    const pixels = new Int16Array(w * h).fill(EMPTY);
    const overlap = new Uint8Array(w * h);
    const ownSet = new Set(pixelsOf(slot));
    for (const i of members) {
      const at = (Math.floor(i / N) - oy) * w + ((i % N) - ox);
      pixels[at] = codes[i] as number;
      overlap[at] = ownSet.has(i) ? 0 : 1;
    }
    return { x: 0, y: 0, w, h, ox, oy, px: ownSet.size, pixels, overlap };
  };

  const socketFor = (parentSlot: SlotName, child: SlotName, part: PartOut): [number, number] => {
    const m = measured[child];
    if (m) return [m.socketAt[0] - part.ox, m.socketAt[1] - part.oy];
    // No own part: default socket from the skeleton fractions, snapped to the parent's nearest pixel.
    const f = DEFAULT_SOCKET_FRACTIONS[child as Exclude<PartSlot, "body">];
    const tx = part.ox + f.fx * (part.w - 1);
    const ty = part.oy + f.fy * (part.h - 1);
    const members = pixelsOf(parentSlot);
    const best = members.reduce((b, i) =>
      Math.hypot((i % N) - tx, Math.floor(i / N) - ty) <
      Math.hypot((b % N) - tx, Math.floor(b / N) - ty)
        ? i
        : b,
    );
    return [(best % N) - part.ox, Math.floor(best / N) - part.oy];
  };

  const body = crop("body");
  body.sockets = {};
  body.own = [];
  for (const child of ["head", "wings", "tail", "frontLimbs", "backLimbs"] as SlotName[]) {
    body.sockets[child] = socketFor("body", child, body);
    if (measured[child]) body.own.push(child);
  }
  parts.body = body;
  for (const slot of ["head", "crest", "wings", "tail", "frontLimbs", "backLimbs"] as SlotName[]) {
    const m = measured[slot];
    if (!m) continue;
    const part = crop(slot);
    part.anchor = [m.at[0] - part.ox, m.at[1] - part.oy];
    part.seam = m.seam;
    part.seamDir = m.dir;
    part.kind =
      slot === "head"
        ? (base.headKind ?? kinds.head)
        : slot === "frontLimbs"
          ? (base.limbKind ?? kinds.limbs)
          : slot === "backLimbs"
            ? kinds.limbs
            : slot === "tail"
              ? (base.tailKind ?? kinds.tail)
              : slot === "wings"
                ? (base.wingKind as string)
                : (base.crestKind as string);
    if (slot === "head") {
      part.sockets = { crest: socketFor("head", "crest", part) };
      part.own = measured.crest ? ["crest"] : [];
      part.eye = [ex - part.ox, ey - part.oy];
    }
    parts[slot] = part;
  }
  for (const slot of ["wings", "crest"] as SlotName[]) {
    if (parts[slot] && !parts[slot]?.kind) throw new Error(`${base.id} ${slot} needs a kind`);
  }
  return { parts, measured };
}

// --- main ---------------------------------------------------------------------

const all: Array<{
  base: BaseConfig;
  parts: Partial<Record<SlotName, PartOut>>;
  swatches: Record<string, string[]>;
}> = [];
const slotMaps: Record<string, Int8Array> = {};
for (const base of config.bases) {
  const rgba = readRgba(path.join(ROOT, "scripts/art/creature-bases", `${base.id}.png`));
  const { codes, swatches } = classify(rgba);
  const slots = slice(base, codes);
  slotMaps[base.id] = slots;
  const { parts } = buildParts(base, codes, slots);
  all.push({ base, parts, swatches });
}

// Shelf-pack every part into the atlas, tallest first, 1 px apart.
const flat = all.flatMap(({ base, parts }) =>
  Object.entries(parts).map(([slot, part]) => ({
    id: `${base.id}/${slot}`,
    part: part as PartOut,
  })),
);
flat.sort((a, b) => b.part.h - a.part.h || b.part.w - a.part.w || a.id.localeCompare(b.id));
let cx = 0;
let cy = 0;
let shelf = 0;
for (const { part } of flat) {
  if (cx + part.w > ATLAS_WIDTH) {
    cx = 0;
    cy += shelf + 1;
    shelf = 0;
  }
  part.x = cx;
  part.y = cy;
  cx += part.w + 1;
  shelf = Math.max(shelf, part.h);
}
const atlasHeight = cy + shelf;
const atlas = Buffer.alloc(ATLAS_WIDTH * atlasHeight * 2);
for (const { part } of flat) {
  for (let y = 0; y < part.h; y++) {
    for (let x = 0; x < part.w; x++) {
      const code = part.pixels[y * part.w + x] as number;
      if (code === EMPTY) continue;
      const channel = Math.floor(code / SHADES);
      const shade = code % SHADES;
      const o = ((part.y + y) * ATLAS_WIDTH + part.x + x) * 2;
      atlas[o] = channel * CHANNEL_STEP + shade * SHADE_STEP;
      // Overlap pixels (the parent's, copied under a child's seam) are marked
      // with a lower alpha; the composer draws them only inside the new parent.
      atlas[o + 1] = part.overlap[y * part.w + x] ? OVERLAP_ALPHA : 255;
    }
  }
}
const atlasRel = "art/parts/creature-parts.png";
const atlasFile = path.join(ROOT, "extension/public", atlasRel);
mkdirSync(path.dirname(atlasFile), { recursive: true });
execFileSync(
  "magick",
  [
    "-size",
    `${ATLAS_WIDTH}x${atlasHeight}`,
    "-depth",
    "8",
    "graya:-",
    "-define",
    "png:color-type=4",
    "-strip",
    atlasFile,
  ],
  { input: atlas },
);

const json = {
  $comment:
    "Generated by scripts/art/build-creature-parts.ts from data/creature-bases.json. Do not edit.",
  version: 1,
  atlas: { src: atlasRel, width: ATLAS_WIDTH, height: atlasHeight },
  encoding: { channelStep: CHANNEL_STEP, shadeStep: SHADE_STEP },
  bases: all.map(({ base, parts, swatches }) => ({
    id: base.id,
    name: base.name,
    biome: base.biome,
    type: base.type,
    rare: base.rare === true,
    syll: base.syll,
    swatches,
    parts: Object.fromEntries(
      Object.entries(parts).map(([slot, p]) => {
        const { pixels: _pixels, overlap: _overlap, ...rest } = p as PartOut;
        return [slot, rest];
      }),
    ),
  })),
};
const jsonFile = path.join(ROOT, "data/creature-parts.json");
writeFileSync(jsonFile, `${JSON.stringify(json)}\n`);

// Debug overlay of the slicing (not shipped): one colour per slot.
if (process.env.PARTS_DEBUG_DIR) {
  const colours: Record<number, Rgb> = {
    0: [120, 120, 120],
    1: [230, 80, 80],
    2: [250, 220, 60],
    3: [90, 200, 250],
    4: [120, 230, 120],
    5: [240, 140, 240],
    6: [160, 110, 250],
  };
  mkdirSync(process.env.PARTS_DEBUG_DIR, { recursive: true });
  for (const [id, slots] of Object.entries(slotMaps)) {
    const buf = Buffer.alloc(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      const s = slots[i] as number;
      if (s < 0) continue;
      const c = colours[s] as Rgb;
      buf.set([c[0], c[1], c[2], 255], i * 4);
    }
    execFileSync(
      "magick",
      [
        "-size",
        `${N}x${N}`,
        "-depth",
        "8",
        "rgba:-",
        path.join(process.env.PARTS_DEBUG_DIR, `${id}.png`),
      ],
      {
        input: buf,
      },
    );
  }
  void SLOT_BY_ID;
}

console.log(`${all.length} bases, ${flat.length} parts, atlas ${ATLAS_WIDTH}x${atlasHeight}`);
