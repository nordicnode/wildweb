// Preview sheet for the villager kit (art kit trial A): every role × biome ×
// direction at 1x on the top block and the same set at 4x below, on the dark
// panel background. Nothing is written into the repo; pass the output path.
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-folk.ts out.png
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import {
  FOLK_BIOMES,
  FOLK_CELL_H,
  FOLK_CELL_W,
  FOLK_DIRECTIONS,
  FOLK_ROLES,
  type FolkSprite,
  folkSprite,
} from "../../extension/src/hub/atlas/folk/kit";

const out = process.argv[2];
if (!out) throw new Error("usage: preview-folk.ts <out.png>");

const COLS = 12;
const GAP = 2;
const BIG = 4;
const BG = [0x2a, 0x24, 0x38];

const figures: Array<{ label: string; sprite: FolkSprite }> = [];
for (const role of FOLK_ROLES) {
  for (const biome of FOLK_BIOMES) {
    for (const direction of FOLK_DIRECTIONS) {
      figures.push({
        label: `${role} ${biome} ${direction}`,
        sprite: folkSprite({
          role,
          biome,
          variant: 0,
          direction,
          frame: 0,
          seed: `${role}:${biome}`,
        }),
      });
    }
  }
}

const cell1 = FOLK_CELL_W + GAP;
const cell4 = FOLK_CELL_W * BIG + GAP * 2;
const rows = Math.ceil(figures.length / COLS);
const width = COLS * cell4 + GAP;
const block1 = rows * (FOLK_CELL_H + GAP) + GAP;
const block4 = rows * (FOLK_CELL_H * BIG + GAP * 2) + GAP;
const height = block1 + block4;
const rgba = new Uint8Array(width * height * 4);
for (let i = 0; i < width * height; i++) rgba.set([...BG, 255], i * 4);

function blit(sprite: FolkSprite, ox: number, oy: number, scale: number): void {
  for (let y = 0; y < sprite.h; y++) {
    for (let x = 0; x < sprite.w; x++) {
      const i = (y * sprite.w + x) * 4;
      if (sprite.data[i + 3] === 0) continue;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const to = ((oy + y * scale + sy) * width + ox + x * scale + sx) * 4;
          rgba[to] = sprite.data[i] as number;
          rgba[to + 1] = sprite.data[i + 1] as number;
          rgba[to + 2] = sprite.data[i + 2] as number;
          rgba[to + 3] = 255;
        }
      }
    }
  }
}

figures.forEach((figure, i) => {
  const column = i % COLS;
  const row = Math.floor(i / COLS);
  blit(figure.sprite, GAP + column * cell1, GAP + row * (FOLK_CELL_H + GAP), 1);
  blit(
    figure.sprite,
    GAP + column * cell4,
    block1 + GAP + row * (FOLK_CELL_H * BIG + GAP * 2),
    BIG,
  );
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
console.log(`wrote ${figures.length} villagers at 1x and ${BIG}x to ${out}`);
