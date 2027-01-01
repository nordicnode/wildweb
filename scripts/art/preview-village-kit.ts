// Preview sheets for the village art kit M1 part 1 (ADR-0556): folk sprites
// and the six bazaar building pieces, rendered from the real kit code.
//   node --experimental-transform-types --import ./scripts/art/ts-hooks.mjs \
//     scripts/art/preview-village-kit.ts <out-dir>
// (transform-types: the atlas sketch builder uses parameter properties)
// Sheets (never committed; attach them to the PR):
//   folk-8x.png       every role × direction × walk frame (bazaar), 8×
//   folk-biomes-8x.png  every role in every biome tunic, front, 8×
//   buildings-8x.png  the six bazaar pieces, one seed, 8×
//   buildings-1x.png  the six pieces × four seeds at 1× on grass
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import {
  BUILDING_BIOME,
  BUILDING_KINDS,
  composeBuilding,
} from "../../extension/src/hub/atlas/buildings/kit";
import {
  FOLK_BIOMES,
  FOLK_DIRECTIONS,
  FOLK_ROLES,
  folkSprite,
} from "../../extension/src/hub/atlas/folk/kit";
import { PixBuf } from "../../extension/src/hub/atlas/pix";
import {
  paintVillageCluster,
  paintVillageIcon,
} from "../../extension/src/hub/atlas/village/cluster";

const out = process.argv[2] ?? "/tmp/village-kit";
mkdirSync(out, { recursive: true });

const NAVY: readonly [number, number, number] = [0x0b, 0x13, 0x29];
const GRASS: readonly [number, number, number] = [0x6f, 0x8f, 0x4c];
const SAND: readonly [number, number, number] = [0xd8, 0xb0, 0x78];

interface Sheet {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

function sheet(w: number, h: number, bg: readonly [number, number, number]): Sheet {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }
  return { w, h, data };
}

/** Blit RGBA art at an integer scale; alpha blends over the sheet. */
function blit(
  s: Sheet,
  art: { w: number; h: number; data: Uint8ClampedArray },
  dx: number,
  dy: number,
  scale: number,
): void {
  for (let y = 0; y < art.h * scale; y++) {
    for (let x = 0; x < art.w * scale; x++) {
      const si = (Math.floor(y / scale) * art.w + Math.floor(x / scale)) * 4;
      const a = art.data[si + 3]!;
      if (a === 0) continue;
      const tx = dx + x;
      const ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= s.w || ty >= s.h) continue;
      const ti = (ty * s.w + tx) * 4;
      const k = a / 255;
      for (let c = 0; c < 3; c++)
        s.data[ti + c] = Math.round(art.data[si + c]! * k + s.data[ti + c]! * (1 - k));
      s.data[ti + 3] = 255;
    }
  }
}

function crop(
  art: { w: number; h: number; data: Uint8ClampedArray },
  x0: number,
  y0: number,
  w: number,
  h: number,
): { w: number; h: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    data.set(
      art.data.subarray(((y0 + y) * art.w + x0) * 4, ((y0 + y) * art.w + x0 + w) * 4),
      y * w * 4,
    );
  return { w, h, data };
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

function writePng(path: string, s: Sheet): void {
  const raw = Buffer.alloc(s.h * (s.w * 4 + 1));
  for (let y = 0; y < s.h; y++)
    raw.set(s.data.subarray(y * s.w * 4, (y + 1) * s.w * 4), y * (s.w * 4 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(s.w, 0);
  ihdr.writeUInt32BE(s.h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  writeFileSync(path, png);
  console.log(`${path} ${s.w}×${s.h} ${png.length} bytes`);
}

// Folk: role rows, direction groups of four walk frames, 8× on navy with a
// sand ground strip under each row so feet and outlines read as in game.
{
  const scale = 8;
  const cellW = 7 * scale + 16;
  const cellH = 10 * scale + 28;
  const cols = FOLK_DIRECTIONS.length * 4;
  const s = sheet(cols * cellW + 16, FOLK_ROLES.length * cellH + 16, NAVY);
  FOLK_ROLES.forEach((role, r) => {
    FOLK_DIRECTIONS.forEach((direction, d) => {
      for (let frame = 0; frame < 4; frame++) {
        const art = folkSprite({
          role,
          biome: "bazaar",
          variant: 0,
          direction,
          frame,
          seed: `preview:${role}`,
        });
        const x = 16 + (d * 4 + frame) * cellW;
        const y = 16 + r * cellH;
        // Ground strip at the feet.
        for (let gy = 0; gy < 10; gy++)
          for (let gx = 0; gx < 7 * scale; gx++) {
            const i = ((y + 9 * scale + gy) * s.w + x + gx) * 4;
            s.data[i] = SAND[0];
            s.data[i + 1] = SAND[1];
            s.data[i + 2] = SAND[2];
          }
        blit(s, art, x, y, scale);
      }
    });
  });
  writePng(join(out, "folk-8x.png"), s);
}

// Folk biome tunics: role rows, biome columns, front frame 0, 8×.
{
  const scale = 8;
  const cellW = 7 * scale + 16;
  const cellH = 10 * scale + 20;
  const s = sheet(FOLK_BIOMES.length * cellW + 16, FOLK_ROLES.length * cellH + 16, NAVY);
  FOLK_ROLES.forEach((role, r) => {
    FOLK_BIOMES.forEach((biome, b) => {
      const art = folkSprite({
        role,
        biome,
        variant: (b % 3) as 0 | 1 | 2,
        direction: "front",
        frame: 0,
        seed: `preview:${role}:${biome}`,
      });
      blit(s, art, 16 + b * cellW, 16 + r * cellH, scale);
    });
  });
  writePng(join(out, "folk-biomes-8x.png"), s);
}

// Buildings at 8×: the six bazaar pieces, bodies cropped, three per row.
{
  const scale = 8;
  const pieces = BUILDING_KINDS.map((kind) => {
    const art = composeBuilding(kind, BUILDING_BIOME, "preview-village");
    const pad = 3;
    const body = crop(
      art,
      Math.max(0, art.body.x0 - pad),
      Math.max(0, art.body.y0 - pad),
      art.body.x1 - art.body.x0 + 1 + pad * 2,
      art.body.y1 - art.body.y0 + 1 + pad * 2,
    );
    return { kind, body };
  });
  const cellW = Math.max(...pieces.map((p) => p.body.w)) * scale + 24;
  const cellH = Math.max(...pieces.map((p) => p.body.h)) * scale + 24;
  const s = sheet(cellW * 3 + 24, cellH * 2 + 24, NAVY);
  pieces.forEach((p, i) => {
    const x = 24 + (i % 3) * cellW + Math.floor((cellW - p.body.w * scale) / 2);
    const y = 24 + Math.floor(i / 3) * cellH + (cellH - 24 - p.body.h * scale);
    blit(s, p.body, x, y, scale);
  });
  writePng(join(out, "buildings-8x.png"), s);
}

// Buildings at 1× on grass: six pieces × four seeds, as they sit in game.
{
  const seeds = ["one", "two", "three", "four"];
  const cellW = 84;
  const cellH = 76;
  const s = sheet(seeds.length * cellW + 12, BUILDING_KINDS.length * cellH + 12, GRASS);
  BUILDING_KINDS.forEach((kind, r) => {
    seeds.forEach((seed, c) => {
      const art = composeBuilding(kind, BUILDING_BIOME, seed);
      blit(
        s,
        art,
        12 + c * cellW + Math.floor(cellW / 2) - art.anchorX,
        12 + r * cellH + cellH - 8 - art.anchorY,
        1,
      );
    });
  });
  writePng(join(out, "buildings-1x.png"), s);
}

// The village cluster as baked into Close terrain, 2× on bazaar sand, plus
// the Region rooftop icon at 8× in the corner.
{
  const buf = new PixBuf(420, 300, -210, -150);
  paintVillageCluster(buf, 0, 10, "preview-village");
  const scene: Sheet = { w: 420, h: 300, data: new Uint8ClampedArray(420 * 300 * 4) };
  for (let i = 0; i < 420 * 300; i++) {
    scene.data[i * 4] = SAND[0];
    scene.data[i * 4 + 1] = SAND[1];
    scene.data[i * 4 + 2] = SAND[2];
    scene.data[i * 4 + 3] = 255;
  }
  blit(scene, buf, 0, 0, 1);
  const big = sheet(840, 600, SAND);
  blit(big, scene, 0, 0, 2);
  writePng(join(out, "village-cluster-2x.png"), big);

  const iconBuf = new PixBuf(24, 24, -12, -12);
  paintVillageIcon(iconBuf, 0, 0);
  const icon = sheet(24 * 8, 24 * 8, NAVY);
  blit(icon, iconBuf, 0, 0, 8);
  writePng(join(out, "village-icon-8x.png"), icon);
}
