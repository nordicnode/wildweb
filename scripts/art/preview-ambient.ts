// Preview sheets for the living-world layer (ADR-0073):
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-ambient.ts <out-dir>
// <out-dir>/ambient-1x.png   every variant of the layer at 1x (one art pixel = one pixel)
// <out-dir>/ambient-4x.png   the same variants at 4x, for judging individual pixels
// The scenes are the ones the Hub draws: the same ambientDots() output, the same
// phase wash, the same integer-pixel rects on a flat backdrop (the real map
// underneath is shown by `pnpm shots`).
// Requires ImageMagick 7 (`magick`) for the labelled montage.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  type AmbientGrid,
  type AmbientScene,
  ambientDots,
  type FolkActivity,
  phaseWash,
  viewPhase,
  villagers,
  zoneGrid,
} from "../../extension/src/hub/atlas/ambient.ts";
import type { BiomeId, PhaseId, WeatherIcon } from "../../shared/src/index.ts";

const W = 40;
const H = 30;
const PX_CLOSE = 40;
const BACKDROP = "#0b1329";
/** Flat Close-view grass base per biome (ground.ts GROUND[biome].grass[1]). */
const GRASS: Record<BiomeId, string> = {
  jungle: "#6cb243",
  swamp: "#7d8e4e",
  reef: "#82c450",
  highlands: "#86a852",
  bazaar: "#e2b472",
  caverns: "#585270",
};

interface Rgba {
  r: number;
  g: number;
  b: number;
}

const hex = (c: string): Rgba => ({
  r: Number.parseInt(c.slice(1, 3), 16),
  g: Number.parseInt(c.slice(3, 5), 16),
  b: Number.parseInt(c.slice(5, 7), 16),
});

interface Canvas {
  w: number;
  h: number;
  px: Uint8Array;
}

function blank(w: number, h: number, bg: string): Canvas {
  const px = new Uint8Array(w * h * 4);
  const c = hex(bg);
  for (let i = 0; i < w * h; i++) {
    px[i * 4] = c.r;
    px[i * 4 + 1] = c.g;
    px[i * 4 + 2] = c.b;
    px[i * 4 + 3] = 255;
  }
  return { w, h, px };
}

function over(cv: Canvas, x: number, y: number, w: number, h: number, c: string, a: number): void {
  const col = hex(c);
  for (let yy = Math.max(0, y); yy < Math.min(cv.h, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(cv.w, x + w); xx++) {
      const i = (yy * cv.w + xx) * 4;
      cv.px[i] = Math.round(cv.px[i]! * (1 - a) + col.r * a);
      cv.px[i + 1] = Math.round(cv.px[i + 1]! * (1 - a) + col.g * a);
      cv.px[i + 2] = Math.round(cv.px[i + 2]! * (1 - a) + col.b * a);
    }
  }
}

// Minimal RGBA PNG (colour type 6), no ancillary chunks.
function encodePng(cv: Canvas): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(cv.w, 0);
  ihdr.writeUInt32BE(cv.h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((cv.w * 4 + 1) * cv.h);
  for (let y = 0; y < cv.h; y++) {
    raw[y * (cv.w * 4 + 1)] = 0;
    Buffer.from(cv.px.buffer, y * cv.w * 4, cv.w * 4).copy(raw, y * (cv.w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function gridFor(biome: BiomeId): AmbientGrid {
  const terrain = new Uint8Array(W * H).fill(4);
  const zone = new Uint8Array(W * H).fill(0);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      // A lake on the left (for fishers) and open sea off the right coast.
      if (x >= 2 && x <= 6 && y >= 9 && y <= 12) terrain[i] = 5;
      if (x >= 36) terrain[i] = 1;
    }
  }
  return {
    width: W,
    height: H,
    terrain,
    zone: zoneGrid(W, H, terrain, zone),
    biomes: [biome],
  };
}

interface Variant {
  name: string;
  biome: BiomeId;
  phase?: PhaseId;
  weather?: WeatherIcon;
  bustle?: number;
  /** 4x sheet includes this variant when set. */
  detail?: boolean;
  /** The folk activity this variant must show; the hour is searched for it. */
  needs?: FolkActivity;
}

function sceneFor(v: Variant, rect: AmbientScene["rect"], hour: number): AmbientScene {
  const lairs = [
    { x: rect.x0 + 2.5, y: rect.y1 - 2.5, tier: 1 as const, biome: v.biome },
    { x: rect.x0 + 5.5, y: rect.y1 - 1.6, tier: 0 as const, biome: v.biome },
  ];
  const path: { x: number; y: number }[] = [];
  for (let i = 0; i < (rect.x1 - rect.x0) * 4 + 1; i++)
    path.push({ x: rect.x0 + i * 0.25, y: rect.y1 - 3.5 });
  return {
    lod: 2,
    rect,
    hour,
    t: 1_767_225_600_000,
    phases: v.phase ? { [v.biome]: v.phase } : {},
    weather: v.weather ? { [v.biome]: v.weather } : {},
    bustle: () => v.bustle ?? 0.5,
    lairs,
    places: [],
    paths: [path],
  };
}

function render(v: Variant, rect: AmbientScene["rect"], scale: number, hour = 491_000): Canvas {
  const px = PX_CLOSE;
  const grid = gridFor(v.biome);
  const scene = sceneFor(v, rect, hour);
  const w = Math.round((rect.x1 - rect.x0) * px * scale);
  const h = Math.round((rect.y1 - rect.y0) * px * scale);
  const cv = blank(w, h, GRASS[v.biome]);
  const wash = phaseWash(viewPhase(scene, grid));
  if (wash) over(cv, 0, 0, cv.w, cv.h, wash.c, wash.a);
  const tile = px * scale;
  for (const d of ambientDots(scene, grid)) {
    const x = Math.round((d.x - rect.x0) * tile);
    const y = Math.round((d.y - rect.y0) * tile);
    const dw = Math.max(1, Math.round(d.w * scale));
    const dh = Math.max(1, Math.round(d.h * scale));
    over(cv, x, y, dw, dh, d.c, d.a);
  }
  return cv;
}

/** The first hour (from 491000) whose Close frame shows the wanted activity. */
function hourFor(v: Variant, rect: AmbientScene["rect"]): number {
  if (!v.needs) return 491_000;
  const grid = gridFor(v.biome);
  for (let h = 491_000; h < 491_400; h++) {
    const scene = sceneFor(v, rect, h);
    if (villagers(scene, grid, null).some((f) => f.activity === v.needs)) return h;
  }
  throw new Error(`no ${v.needs} in ${v.name}`);
}

const VARIANTS: Variant[] = [
  { name: "day, no weather", biome: "jungle", phase: "day", detail: true },
  { name: "rain", biome: "jungle", phase: "day", weather: "rain", detail: true },
  { name: "downpour", biome: "swamp", phase: "day", weather: "downpour" },
  { name: "snow", biome: "highlands", phase: "day", weather: "snow", detail: true },
  { name: "mist", biome: "reef", phase: "dawn", weather: "mist" },
  { name: "gold rain", biome: "bazaar", phase: "dusk", weather: "gold-rain" },
  { name: "glowfall", biome: "caverns", phase: "night", weather: "glowfall", detail: true },
  { name: "dusk wash + lit windows", biome: "jungle", phase: "dusk" },
  { name: "night wash + windows", biome: "swamp", phase: "night", detail: true },
  { name: "night fireflies, busy", biome: "jungle", phase: "night", bustle: 1, needs: "walk" },
  {
    name: "market stall (bustle 1)",
    biome: "jungle",
    phase: "day",
    bustle: 1,
    detail: true,
    needs: "stall",
  },
  { name: "quiet day (bustle 0)", biome: "swamp", phase: "day", bustle: 0 },
];

const outDir = process.argv[2] ?? "/tmp/wildweb-preview-ambient";
mkdirSync(outDir, { recursive: true });

const rect1: AmbientScene["rect"] = { x0: 8, y0: 12, x1: 16, y1: 18 };
const rect4: AmbientScene["rect"] = { x0: 10, y0: 13, x1: 16, y1: 17 };
const cells1x: Array<{ file: string; label: string }> = [];
const cells4x: Array<{ file: string; label: string }> = [];
for (const [i, v] of VARIANTS.entries()) {
  const hour = hourFor(v, v.detail ? rect4 : rect1);
  const one = path.join(outDir, `cell-${i}-1x.png`);
  writeFileSync(one, encodePng(render(v, rect1, 1, hour)));
  cells1x.push({ file: one, label: v.name });
  if (v.detail) {
    const four = path.join(outDir, `cell-${i}-4x.png`);
    writeFileSync(four, encodePng(render(v, rect4, 4, hour)));
    cells4x.push({ file: four, label: v.name });
  }
}

const montage = (
  cells: Array<{ file: string; label: string }>,
  out: string,
  cols: number,
): void => {
  const args = ["montage", "-background", "#0b1329", "-fill", "#e8e8f0", "-pointsize", "16"];
  for (const c of cells) args.push("-label", c.label, c.file);
  args.push("-tile", `${cols}x`, "-geometry", "+8+8", out);
  execFileSync("magick", args);
};

montage(cells1x, path.join(outDir, "ambient-1x.png"), 3);
montage(cells4x, path.join(outDir, "ambient-4x.png"), 2);
console.log(`wrote ${outDir}/ambient-1x.png and ${outDir}/ambient-4x.png`);
