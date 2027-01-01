// Review sheet for the villager kit (docs/design/living-villages/people.md §7).
// Everything the kit can draw, on the dark panel background:
//
//   1. every role × biome × variant × direction, frame 0, at 1× and at 4×,
//   2. the four walk frames of every role and direction at 4×.
//
// Layout of block 1 (both scales): one row per role × biome; inside a row the
// nine cells are variant 0 front, side, back, then variant 1, then variant 2.
// Block 2 has one row per role and one strip of four frames per direction.
// Nothing is written into the repo; pass the output path.
//
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-folk.ts out.png
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import {
  FOLK_BIOMES,
  FOLK_CELL_H,
  FOLK_CELL_W,
  FOLK_DIRECTIONS,
  FOLK_FRAMES,
  FOLK_ROLES,
  FOLK_VARIANTS,
  type FolkSprite,
  folkSprite,
} from "../../extension/src/hub/atlas/folk/kit";

const out = process.argv[2];
if (!out) throw new Error("usage: preview-folk.ts <out.png>");

const VAR_COLS = FOLK_VARIANTS.length * FOLK_DIRECTIONS.length;
const WALK_COLS = FOLK_FRAMES * FOLK_DIRECTIONS.length;
const GAP = 2;
const GROUP_GAP = 6;
const BIG = 4;
const BG = [0x2a, 0x24, 0x38];
const SEED = "preview";

type Cell = { sprite: FolkSprite; x: number; y: number; scale: number };

const cells: Cell[] = [];
const width = GAP + WALK_COLS * (FOLK_CELL_W * BIG + GAP);
let top = GAP;

// Block 1a: every variant at 1×, then block 1b: the same set at 4×.
top += drawVariants(1, top) + GROUP_GAP;
top += drawVariants(BIG, top) + GROUP_GAP;
// Block 2: the walk, four frames a strip, one strip per role × direction.
for (const [roleIndex, role] of FOLK_ROLES.entries()) {
  for (const [directionIndex, direction] of FOLK_DIRECTIONS.entries()) {
    for (let frame = 0; frame < FOLK_FRAMES; frame++) {
      cells.push({
        sprite: folkSprite({ role, biome: "bazaar", variant: 0, direction, frame, seed: SEED }),
        x: GAP + (directionIndex * FOLK_FRAMES + frame) * (FOLK_CELL_W * BIG + GAP),
        y: top + roleIndex * (FOLK_CELL_H * BIG + GAP),
        scale: BIG,
      });
    }
  }
}
top += FOLK_ROLES.length * (FOLK_CELL_H * BIG + GAP);
const height = top + GAP;

/** Lays out block 1 at one scale from `startY`; returns the height it used. */
function drawVariants(scale: number, startY: number): number {
  const rowH = FOLK_CELL_H * scale + GAP;
  const cellW = FOLK_CELL_W * scale + GAP;
  let row = 0;
  for (const role of FOLK_ROLES) {
    for (const biome of FOLK_BIOMES) {
      for (const [variantIndex, variant] of FOLK_VARIANTS.entries()) {
        for (const [directionIndex, direction] of FOLK_DIRECTIONS.entries()) {
          cells.push({
            sprite: folkSprite({ role, biome, variant, direction, frame: 0, seed: SEED }),
            x: GAP + (variantIndex * FOLK_DIRECTIONS.length + directionIndex) * cellW,
            y: startY + row * rowH,
            scale,
          });
        }
      }
      row++;
    }
    row++;
  }
  return row * rowH;
}

const rgba = new Uint8Array(width * height * 4);
for (let i = 0; i < width * height; i++) rgba.set([...BG, 255], i * 4);

for (const { sprite, x, y, scale } of cells) {
  for (let sy = 0; sy < sprite.h; sy++) {
    for (let sx = 0; sx < sprite.w; sx++) {
      const from = (sy * sprite.w + sx) * 4;
      if (sprite.data[from + 3] === 0) continue;
      for (let py = 0; py < scale; py++) {
        for (let px = 0; px < scale; px++) {
          const to = ((y + sy * scale + py) * width + x + sx * scale + px) * 4;
          rgba[to] = sprite.data[from] as number;
          rgba[to + 1] = sprite.data[from + 1] as number;
          rgba[to + 2] = sprite.data[from + 2] as number;
          rgba[to + 3] = 255;
        }
      }
    }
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
console.log(`wrote ${cells.length} figures at 1x and ${BIG}x to ${out} (${width}x${height})`);
