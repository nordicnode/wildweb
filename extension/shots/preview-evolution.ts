// Preview sheet of the stage-1 evolution look (task #33, PR #304 review):
// every branch kind on three species, base form first, at 1x then 4x, on the
// panel navy. Columns: base, weather (snow), phase (night), biome (swamp),
// item (gilded). Rows per species: 1x, then 4x. Same pixels the game draws
// (composeCreature + evolvedSpritePixels), never a mockup.
//
//   node --import ./scripts/art/ts-hooks.mjs extension/shots/preview-evolution.ts <out.png>
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { composeCreature, founderGenome } from "../../shared/src/index.ts";
import { evolutionLook, evolvedSpritePixels } from "../src/evolution-look.ts";
import { decodePng } from "../test/png.ts";

const out = process.argv[2];
if (!out) throw new Error("usage: preview-evolution.ts <out.png>");

const atlas = decodePng(
  new URL("../public/art/parts/creature-parts.png", import.meta.url).pathname,
);
const species = ["highland-ibex", "bognewt", "glowmoth"];
const branches: Array<string | null> = [
  null,
  "weather:snow",
  "phase:night",
  "biome:swamp",
  "item:berry-pouch",
];
const pad = 8;
const cell = 48 * 4 + pad;
const width = pad + branches.length * cell;
const height = pad + species.length * (48 + pad + 48 * 4 + pad);
const rgba = new Uint8Array(width * height * 4);
for (let i = 0; i < width * height; i++) rgba.set([0x14, 0x1b, 0x31, 255], i * 4);

function blit(sprite: Uint8ClampedArray, ox: number, oy: number, scale: number): void {
  for (let y = 0; y < 48; y++) {
    for (let x = 0; x < 48; x++) {
      const si = (y * 48 + x) * 4;
      if ((sprite[si + 3] ?? 0) < 128) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          rgba.set(
            sprite.subarray(si, si + 4),
            ((oy + y * scale + dy) * width + ox + x * scale + dx) * 4,
          );
        }
      }
    }
  }
}

let oy = pad;
for (const speciesId of species) {
  const base = composeCreature(founderGenome(speciesId), atlas);
  const sprites = branches.map((branch) => {
    if (!branch) return base;
    const look = evolutionLook({ stage: 1, evolution: branch });
    if (!look) throw new Error(`no look for ${branch}`);
    return evolvedSpritePixels(base, look);
  });
  for (const scale of [1, 4]) {
    sprites.forEach((sprite, i) => {
      blit(sprite, pad + i * cell + (4 - scale) * 24, oy, scale);
    });
    oy += 48 * scale + pad;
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
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]),
);
console.log("wrote", out, `${width}x${height}`);
