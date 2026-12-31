// Preview sheet of the held item icons (ADR-0070): every icon at 1x on the top
// rows and at 4x below, each 4x icon labelled with its item id in a tiny pixel
// font, on the dark panel background. Nothing is written into the repo; pass
// the output path.
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-item-icons.ts out.png
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { ITEM_ICON_SIZE, ITEM_ICONS } from "../../extension/src/item-icons";
import { ITEM_IDS } from "../../shared/src/battle/v2/passives";

const out = process.argv[2];
if (!out) throw new Error("usage: preview-item-icons.ts <out.png>");

// 3x5 glyphs for a-z, 0-9 and "-", one string of 15 bits per glyph (rows top-down).
const FONT: Record<string, string> = {
  a: "010101111101101",
  b: "110101110101110",
  c: "011100100100011",
  d: "110101101101110",
  e: "111100110100111",
  f: "111100110100100",
  g: "011100101101011",
  h: "101101111101101",
  i: "111010010010111",
  j: "001001001101010",
  k: "101101110101101",
  l: "100100100100111",
  m: "101111111101101",
  n: "110101101101101",
  o: "010101101101010",
  p: "110101110100100",
  q: "010101101111011",
  r: "110101110101101",
  s: "011100010001110",
  t: "111010010010010",
  u: "101101101101111",
  v: "101101101101010",
  w: "101101111111101",
  x: "101101010101101",
  y: "101101010010010",
  z: "111001010100111",
  "-": "000000111000000",
};

const N = ITEM_ICON_SIZE;
const GAP = 4;
const BIG = 4;
const COLS = 6;
const LABEL = 8;
const cell1 = N + GAP;
const cell4w = Math.max(N * BIG, 4 * 17) + GAP * 2;
const cell4h = N * BIG + GAP + LABEL + GAP;
const perRow1 = 16;
const rows1 = Math.ceil(ITEM_IDS.length / perRow1);
const width = Math.max(perRow1 * cell1, COLS * cell4w) + GAP;
const rows4 = Math.ceil(ITEM_IDS.length / COLS);
const top = rows1 * cell1 + GAP;
const height = top + rows4 * cell4h + GAP;
const BG = [0x2a, 0x24, 0x38];
const rgba = new Uint8Array(width * height * 4);
for (let i = 0; i < width * height; i++) rgba.set([...BG, 255], i * 4);

function hex(value: string): number[] {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

function blit(id: (typeof ITEM_IDS)[number], ox: number, oy: number, scale: number): void {
  const icon = ITEM_ICONS[id];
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

function text(s: string, ox: number, oy: number): void {
  let x = ox;
  for (const ch of s) {
    const glyph = FONT[ch];
    if (glyph) {
      for (let i = 0; i < 15; i++) {
        if (glyph[i] === "1") {
          const px = x + (i % 3);
          const py = oy + Math.floor(i / 3);
          if (px < width) rgba.set([0xe8, 0xe0, 0xf0, 255], (py * width + px) * 4);
        }
      }
    }
    x += 4;
  }
}

ITEM_IDS.forEach((id, i) => {
  blit(id, GAP + (i % perRow1) * cell1, GAP + Math.floor(i / perRow1) * cell1, 1);
  const ox = GAP + (i % COLS) * cell4w;
  const oy = top + Math.floor(i / COLS) * cell4h;
  blit(id, ox + GAP, oy, BIG);
  text(id, ox + GAP, oy + N * BIG + GAP);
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
console.log(`wrote ${ITEM_IDS.length} item icons to ${out}`);
