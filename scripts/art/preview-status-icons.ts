// Preview sheet of the battle status icons (ADR-0065): every icon at 1x on the
// top row and at 4x below, on the dark panel background. Nothing is written
// into the repo; pass the output path.
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-status-icons.ts out.png
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { STATUS_ICON_SIZE, STATUS_ICONS } from "../../extension/src/status-icons";
import { STATUS_IDS } from "../../shared/src/battle/v2/techniques";

const out = process.argv[2];
if (!out) throw new Error("usage: preview-status-icons.ts <out.png>");

const N = STATUS_ICON_SIZE;
const GAP = 4;
const BIG = 4;
const COLS = 7;
const cell1 = N + GAP;
const cell4 = N * BIG + GAP * 2;
const width = Math.max(STATUS_IDS.length * cell1, COLS * cell4) + GAP;
const rows4 = Math.ceil(STATUS_IDS.length / COLS);
const height = cell1 + GAP + rows4 * cell4 + GAP;
const BG = [0x2a, 0x24, 0x38];
const rgba = new Uint8Array(width * height * 4);
for (let i = 0; i < width * height; i++) rgba.set([...BG, 255], i * 4);

function hex(value: string): number[] {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

function blit(id: (typeof STATUS_IDS)[number], ox: number, oy: number, scale: number): void {
  const icon = STATUS_ICONS[id];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const ch = icon.rows[y]?.[x] ?? ".";
      const colour = icon.palette?.[ch];
      if (!colour) continue;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          rgba.set(hex(colour), ((oy + y * scale + sy) * width + ox + x * scale + sx) * 4);
        }
      }
    }
  }
}

STATUS_IDS.forEach((id, i) => {
  blit(id, GAP + i * cell1, GAP, 1);
  blit(id, GAP + (i % COLS) * cell4, cell1 + GAP + Math.floor(i / COLS) * cell4, BIG);
});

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

const raw = Buffer.alloc(height * (width * 4 + 1));
for (let y = 0; y < height; y++) {
  raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(width, 0);
ihdr.writeUInt32BE(height, 4);
ihdr[8] = 8;
ihdr[9] = 6;
writeFileSync(
  out,
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]),
);
console.log(`wrote ${STATUS_IDS.length} status icons to ${out}`);
