// Preview sheets for the procedural building kit (art kit trial B): every piece
// x biome at 1x and at 4x on the dark panel background (and 1x on grass), plus
// the time it takes to compose each piece. Rows are the pieces in BUILDING_KINDS
// order; columns are swamp, bazaar, caverns, reef, jungle, highlands.
//
// Run under the lock (vitest compiles the atlas TypeScript):
//   BUILDING_PREVIEW_DIR=<out-dir> pnpm --filter @wildweb/extension exec \
//     vitest run test/buildings-preview.test.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  BUILDING_KINDS,
  type BuildingArt,
  type BuildingKind,
  composeBuilding,
} from "../../extension/src/hub/atlas/buildings/kit";

export const PREVIEW_BIOMES = [
  "swamp",
  "bazaar",
  "caverns",
  "reef",
  "jungle",
  "highlands",
] as const;
type PreviewBiome = (typeof PREVIEW_BIOMES)[number];

const CELL_W = 92;
const CELL_H = 84;
const PAD = 6;
const BG: readonly [number, number, number] = [0x0b, 0x13, 0x29];
const BG_GRASS: readonly [number, number, number] = [0x6f, 0x8f, 0x4c];

const arts = new Map<string, BuildingArt>();
const timings: { kind: BuildingKind; biome: PreviewBiome; ms: number }[] = [];
for (const kind of BUILDING_KINDS) {
  for (const biome of PREVIEW_BIOMES) {
    const t0 = performance.now();
    const art = composeBuilding(kind, biome, biome);
    timings.push({ kind, biome, ms: performance.now() - t0 });
    arts.set(`${kind}/${biome}`, art);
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

function sheet(
  scale: number,
  bg: readonly [number, number, number],
): { w: number; h: number; rgba: Uint8Array } {
  const cols = PREVIEW_BIOMES.length;
  const rows = BUILDING_KINDS.length;
  const cellW = CELL_W * scale;
  const cellH = CELL_H * scale;
  const w = PAD * 2 + cols * cellW;
  const h = PAD * 2 + rows * cellH;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([bg[0], bg[1], bg[2], 255], i * 4);
  BUILDING_KINDS.forEach((kind, r) => {
    PREVIEW_BIOMES.forEach((biome, c) => {
      const art = arts.get(`${kind}/${biome}`)!;
      const ox = PAD + c * cellW + Math.round((cellW - art.w * scale) / 2);
      const oy = PAD + r * cellH + Math.round((cellH - art.h * scale) / 2);
      for (let y = 0; y < art.h; y++)
        for (let x = 0; x < art.w; x++) {
          const a = art.data[(y * art.w + x) * 4 + 3]!;
          if (a === 0) continue;
          const src = art.data.subarray((y * art.w + x) * 4, (y * art.w + x) * 4 + 4);
          for (let sy = 0; sy < scale; sy++)
            for (let sx = 0; sx < scale; sx++) {
              const px = ox + x * scale + sx;
              const py = oy + y * scale + sy;
              if (px < 0 || py < 0 || px >= w || py >= h) continue;
              const k = (py * w + px) * 4;
              const alpha = a / 255;
              rgba[k] = Math.round(src[0]! * alpha + rgba[k]! * (1 - alpha));
              rgba[k + 1] = Math.round(src[1]! * alpha + rgba[k + 1]! * (1 - alpha));
              rgba[k + 2] = Math.round(src[2]! * alpha + rgba[k + 2]! * (1 - alpha));
              rgba[k + 3] = 255;
            }
        }
    });
  });
  return { w, h, rgba };
}

/** Writes the 1x, 4x and grass sheets for every piece x biome into `outDir`. */
export function writeBuildingSheets(outDir: string): { file: string; w: number; h: number }[] {
  mkdirSync(outDir, { recursive: true });
  const written: { file: string; w: number; h: number }[] = [];
  for (const [name, scale, bg] of [
    ["buildings-1x.png", 1, BG],
    ["buildings-4x.png", 4, BG],
    ["buildings-1x-grass.png", 1, BG_GRASS],
  ] as const) {
    const s = sheet(scale, bg);
    writePng(join(outDir, name), s.w, s.h, s.rgba);
    written.push({ file: name, w: s.w, h: s.h });
  }
  const ms = timings.map((t) => t.ms).sort((a, b) => a - b);
  const sum = ms.reduce((a, b) => a + b, 0);
  console.log(
    `composed ${timings.length} pieces (mean ${(sum / ms.length).toFixed(2)} ms, p95 ${ms[Math.floor(ms.length * 0.95)]!.toFixed(2)} ms, max ${ms[ms.length - 1]!.toFixed(2)} ms)`,
  );
  return written;
}

export function composeTimings(): { kind: BuildingKind; biome: PreviewBiome; ms: number }[] {
  return timings;
}
