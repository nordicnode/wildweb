// Preview sheets for the procedural village building kit (art kit trial B,
// first set): the six bazaar pieces — house, market stall, well, wall, shrine,
// tavern — four seeds each, at 1x and 4x on the dark panel background, plus a
// 1x grass sheet and a tiled wall strip. Prints compose timings.
//
// Run under the lock (vitest compiles the atlas TypeScript):
//   BUILDING_PREVIEW_DIR=<out-dir> pnpm --filter @wildweb/extension exec \
//     vitest run test/buildings-preview.test.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  BUILDING_BIOME,
  BUILDING_KINDS,
  type BuildingArt,
  type BuildingKind,
  composeBuilding,
} from "../../extension/src/hub/atlas/buildings/kit";

export const PREVIEW_SEEDS = ["one", "two", "three", "four"] as const;

const CELL_W = 76;
const CELL_H = 72;
const PAD = 6;
const BG: readonly [number, number, number] = [0x0b, 0x13, 0x29];
const BG_GRASS: readonly [number, number, number] = [0x6f, 0x8f, 0x4c];

const arts = new Map<string, BuildingArt>();
const timings: { kind: BuildingKind; seed: string; ms: number }[] = [];
for (const kind of BUILDING_KINDS) {
  for (const seed of PREVIEW_SEEDS) {
    const t0 = performance.now();
    const art = composeBuilding(kind, BUILDING_BIOME, seed);
    timings.push({ kind, seed, ms: performance.now() - t0 });
    arts.set(`${kind}/${seed}`, art);
  }
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function writePng(path: string, width: number, height: number, rgba: Uint8Array): void {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++)
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}

function blit(
  rgba: Uint8Array,
  w: number,
  h: number,
  art: BuildingArt,
  ox: number,
  oy: number,
  scale: number,
): void {
  for (let y = 0; y < art.h; y++)
    for (let x = 0; x < art.w; x++) {
      const a = art.data[(y * art.w + x) * 4 + 3]!;
      if (a === 0) continue;
      const src = art.data.subarray((y * art.w + x) * 4, (y * art.w + x) * 4 + 4);
      const alpha = a / 255;
      for (let sy = 0; sy < scale; sy++)
        for (let sx = 0; sx < scale; sx++) {
          const px = ox + x * scale + sx;
          const py = oy + y * scale + sy;
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          const k = (py * w + px) * 4;
          rgba[k] = Math.round(src[0]! * alpha + rgba[k]! * (1 - alpha));
          rgba[k + 1] = Math.round(src[1]! * alpha + rgba[k + 1]! * (1 - alpha));
          rgba[k + 2] = Math.round(src[2]! * alpha + rgba[k + 2]! * (1 - alpha));
          rgba[k + 3] = 255;
        }
    }
}

function sheet(
  scale: number,
  bg: readonly [number, number, number],
): { w: number; h: number; rgba: Uint8Array } {
  const cols = PREVIEW_SEEDS.length;
  const rows = BUILDING_KINDS.length;
  const cellW = CELL_W * scale;
  const cellH = CELL_H * scale;
  const w = PAD * 2 + cols * cellW;
  const h = PAD * 2 + rows * cellH;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([bg[0], bg[1], bg[2], 255], i * 4);
  BUILDING_KINDS.forEach((kind, r) => {
    PREVIEW_SEEDS.forEach((seed, c) => {
      const art = arts.get(`${kind}/${seed}`)!;
      const ox = PAD + c * cellW + Math.round((cellW - art.w * scale) / 2);
      const oy = PAD + r * cellH + Math.round((cellH - art.h * scale) / 2);
      blit(rgba, w, h, art, ox, oy, scale);
    });
  });
  return { w, h, rgba };
}

/** Three wall segments butted end to end, to prove the piece tiles. */
function wallStrip(
  scale: number,
  bg: readonly [number, number, number],
): { w: number; h: number; rgba: Uint8Array } {
  const art = arts.get(`wall/${PREVIEW_SEEDS[0]}`)!;
  const w = PAD * 2 + art.w * 3 * scale;
  const h = PAD * 2 + CELL_H * scale;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([bg[0], bg[1], bg[2], 255], i * 4);
  for (let i = 0; i < 3; i++) {
    const ox = PAD + i * art.w * scale;
    const oy = PAD + Math.round((CELL_H * scale - art.h * scale) / 2);
    blit(rgba, w, h, art, ox, oy, scale);
  }
  return { w, h, rgba };
}

/** Writes the 1x and 4x sheets (and the tiled wall strip) into `outDir`. */
export function writeBuildingSheets(outDir: string): { file: string; w: number; h: number }[] {
  mkdirSync(outDir, { recursive: true });
  const written: { file: string; w: number; h: number }[] = [];
  for (const [name, make] of [
    ["buildings-1x.png", () => sheet(1, BG)],
    ["buildings-4x.png", () => sheet(4, BG)],
    ["buildings-1x-grass.png", () => sheet(1, BG_GRASS)],
    ["buildings-wall-1x.png", () => wallStrip(1, BG)],
    ["buildings-wall-4x.png", () => wallStrip(4, BG)],
  ] as const) {
    const s = make();
    writePng(join(outDir, name), s.w, s.h, s.rgba);
    written.push({ file: name, w: s.w, h: s.h });
  }
  const ms = timings.map((t) => t.ms).sort((a, b) => a - b);
  const sum = ms.reduce((a, b) => a + b, 0);
  console.log(
    `composed ${timings.length} pieces (mean ${(sum / ms.length).toFixed(2)} ms, p50 ${ms[Math.floor(ms.length * 0.5)]!.toFixed(2)} ms, p95 ${ms[Math.floor(ms.length * 0.95)]!.toFixed(2)} ms, max ${ms[ms.length - 1]!.toFixed(2)} ms)`,
  );
  return written;
}

export function composeTimings(): { kind: BuildingKind; seed: string; ms: number }[] {
  return timings;
}
