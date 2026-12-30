// Draws Wildweb's 16x16 world icons (phases and weather) as pixel art and writes
// them to extension/public/art/world/ (ADR-0034, docs/ART.md). Pure code: no
// generated source images, no dependencies beyond Node. Re-run after editing:
//
//   node scripts/art/world-icons.ts
//
// Each icon is painted from a few shapes, then given the shared dark outline
// (#1a1626) on every transparent pixel that touches a painted one.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const SIZE = 16;
type Rgba = [number, number, number, number];
type Canvas = (Rgba | null)[];

const OUTLINE: Rgba = [0x1a, 0x16, 0x26, 255];

function hex(value: string): Rgba {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

function canvas(): Canvas {
  return Array.from({ length: SIZE * SIZE }, () => null);
}

function px(c: Canvas, x: number, y: number, colour: Rgba): void {
  if (x >= 1 && y >= 1 && x < SIZE - 1 && y < SIZE - 1) {
    c[y * SIZE + x] = colour;
  }
}

function disc(c: Canvas, cx: number, cy: number, r: number, colour: Rgba): void {
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r + r * 0.6) {
        px(c, x, y, colour);
      }
    }
  }
}

function rect(c: Canvas, x0: number, y0: number, w: number, h: number, colour: Rgba): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      px(c, x, y, colour);
    }
  }
}

function line(c: Canvas, x0: number, y0: number, x1: number, y1: number, colour: Rgba): void {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    px(c, x, y, colour);
    if (x === x1 && y === y1) {
      return;
    }
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

/** A puffy cloud with a lighter top, spanning x 2-13. */
function cloud(c: Canvas, top: number, body: Rgba, light: Rgba): void {
  disc(c, 5, top + 5, 2.2, body);
  disc(c, 9, top + 4, 2.8, body);
  disc(c, 11, top + 6, 1.6, body);
  rect(c, 3, top + 6, 10, 2, body);
  px(c, 8, top + 1, light);
  px(c, 9, top + 1, light);
  px(c, 7, top + 2, light);
  px(c, 4, top + 3, light);
}

function outline(c: Canvas): void {
  const painted = c.map((p) => p !== null);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (painted[y * SIZE + x]) {
        continue;
      }
      const near = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].some(([dx = 0, dy = 0]) => {
        const nx = x + dx;
        const ny = y + dy;
        return nx >= 0 && ny >= 0 && nx < SIZE && ny < SIZE && painted[ny * SIZE + nx];
      });
      if (near) {
        c[y * SIZE + x] = OUTLINE;
      }
    }
  }
}

const SUN = hex("#ffd23f");
const SUN_LIGHT = hex("#fff3b0");
const ORANGE = hex("#ff8a3d");
const PINK = hex("#ff6f91");
const VIOLET = hex("#8b5cf6");
const MOON = hex("#f1ecd2");
const STAR = hex("#fff7c2");
const WHITE = hex("#f4f7fb");
const GREY = hex("#b8c0cc");
const DARK = hex("#5b6475");
const DARKER = hex("#3d4454");
const BLUE = hex("#4aa3ff");
const BLUE_LIGHT = hex("#9fd3ff");
const TEAL = hex("#2fc4b2");
const CYAN = hex("#4fe3ff");
const GREEN = hex("#4cc96a");
const LEAF = hex("#2f9e4f");
const AMBER = hex("#e8b86a");
const GOLD = hex("#ffc93c");
const GOLD_DARK = hex("#c98a12");
const GRASS = hex("#5fae5a");

const ICONS: Record<string, (c: Canvas) => void> = {
  "phase-dawn": (c) => {
    disc(c, 8, 11, 4, ORANGE);
    disc(c, 8, 11, 2, SUN);
    rect(c, 1, 11, 14, 4, PINK);
    line(c, 8, 2, 8, 4, SUN);
    line(c, 3, 5, 4, 6, SUN);
    line(c, 13, 5, 12, 6, SUN);
  },
  "phase-day": (c) => {
    disc(c, 8, 8, 3.4, SUN);
    px(c, 7, 7, SUN_LIGHT);
    px(c, 8, 6, SUN_LIGHT);
    for (const [x0, y0, x1, y1] of [
      [8, 1, 8, 2],
      [8, 14, 8, 13],
      [1, 8, 2, 8],
      [14, 8, 13, 8],
      [3, 3, 4, 4],
      [13, 3, 12, 4],
      [3, 13, 4, 12],
      [13, 13, 12, 12],
    ] as const) {
      line(c, x0, y0, x1, y1, SUN);
    }
  },
  "phase-dusk": (c) => {
    disc(c, 8, 12, 4, PINK);
    disc(c, 8, 12, 2, ORANGE);
    rect(c, 1, 12, 14, 3, VIOLET);
    px(c, 3, 3, STAR);
    px(c, 12, 4, STAR);
  },
  "phase-night": (c) => {
    disc(c, 7, 8, 5, MOON);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        if ((x - 10) ** 2 + (y - 6) ** 2 <= 17) {
          c[y * SIZE + x] = null;
        }
      }
    }
    px(c, 12, 11, STAR);
    px(c, 13, 3, STAR);
    px(c, 11, 2, STAR);
  },
  clear: (c) => {
    disc(c, 8, 8, 4, SUN);
    px(c, 6, 6, SUN_LIGHT);
    px(c, 7, 6, SUN_LIGHT);
    px(c, 6, 7, SUN_LIGHT);
  },
  mist: (c) => {
    for (const [y, x0, x1, colour] of [
      [4, 3, 12, GREY],
      [8, 2, 10, WHITE],
      [12, 5, 13, GREY],
    ] as const) {
      line(c, x0, y, x1, y, colour);
    }
  },
  rain: (c) => {
    cloud(c, 1, GREY, WHITE);
    for (const x of [4, 8, 12]) {
      px(c, x, 11, BLUE);
      px(c, x - 1, 13, BLUE);
    }
  },
  downpour: (c) => {
    cloud(c, 1, DARK, GREY);
    for (const x of [3, 6, 9, 12]) {
      line(c, x + 1, 10, x, 14, BLUE);
    }
  },
  storm: (c) => {
    cloud(c, 1, DARKER, DARK);
    line(c, 10, 8, 7, 11, SUN);
    line(c, 7, 11, 10, 11, SUN);
    line(c, 10, 11, 7, 14, SUN);
  },
  wind: (c) => {
    line(c, 2, 4, 10, 4, WHITE);
    px(c, 11, 3, WHITE);
    px(c, 11, 2, WHITE);
    line(c, 2, 8, 13, 8, GREY);
    px(c, 13, 7, GREY);
    line(c, 4, 12, 9, 12, WHITE);
    px(c, 10, 13, WHITE);
  },
  haze: (c) => {
    disc(c, 8, 7, 4, AMBER);
    rect(c, 2, 9, 12, 1, ORANGE);
    rect(c, 3, 12, 10, 1, ORANGE);
  },
  still: (c) => {
    rect(c, 2, 6, 12, 1, BLUE_LIGHT);
    rect(c, 4, 9, 8, 1, TEAL);
    rect(c, 6, 12, 4, 1, BLUE_LIGHT);
  },
  echo: (c) => {
    disc(c, 4, 8, 1.4, VIOLET);
    for (const r of [4, 7]) {
      for (let a = -55; a <= 55; a += 6) {
        const rad = (a * Math.PI) / 180;
        px(c, Math.round(4 + r * Math.cos(rad)), Math.round(8 + r * Math.sin(rad)), VIOLET);
      }
    }
  },
  wave: (c) => {
    disc(c, 8, 9, 5, BLUE);
    disc(c, 9, 8, 3, BLUE_LIGHT);
    disc(c, 10, 9, 2, BLUE);
    rect(c, 1, 12, 14, 3, BLUE);
    px(c, 4, 5, WHITE);
    px(c, 5, 4, WHITE);
  },
  bloom: (c) => {
    for (const [dx, dy] of [
      [0, -3],
      [3, -1],
      [2, 3],
      [-2, 3],
      [-3, -1],
    ] as const) {
      disc(c, 8 + dx, 8 + dy, 2, PINK);
    }
    disc(c, 8, 8, 1.2, SUN);
  },
  snow: (c) => {
    line(c, 8, 2, 8, 13, WHITE);
    line(c, 3, 5, 13, 11, BLUE_LIGHT);
    line(c, 3, 11, 13, 5, BLUE_LIGHT);
    disc(c, 8, 8, 1, WHITE);
  },
  "gold-rain": (c) => {
    cloud(c, 0, GREY, WHITE);
    for (const [x, y] of [
      [4, 11],
      [9, 10],
      [12, 13],
      [6, 14],
    ] as const) {
      px(c, x, y, GOLD);
      px(c, x + 1, y, GOLD_DARK);
      px(c, x, y - 1, GOLD);
    }
  },
  glowfall: (c) => {
    for (const [x, y] of [
      [4, 3],
      [10, 5],
      [6, 9],
      [12, 11],
      [3, 13],
    ] as const) {
      px(c, x, y, CYAN);
      px(c, x - 1, y, BLUE_LIGHT);
      px(c, x + 1, y, BLUE_LIGHT);
      px(c, x, y - 1, BLUE_LIGHT);
      px(c, x, y + 1, BLUE_LIGHT);
    }
  },
  riptide: (c) => {
    for (let angle = 0; angle < 10.5; angle += 0.05) {
      const r = 0.4 + 0.56 * angle;
      px(c, Math.round(8 + r * Math.cos(angle)), Math.round(8 + r * Math.sin(angle)), TEAL);
    }
    px(c, 8, 8, BLUE);
  },
  "canopy-storm": (c) => {
    disc(c, 6, 9, 4, LEAF);
    disc(c, 6, 8, 2, GREEN);
    line(c, 3, 13, 9, 6, GRASS);
    line(c, 12, 2, 10, 6, SUN);
    line(c, 10, 6, 13, 6, SUN);
    line(c, 13, 6, 11, 10, SUN);
  },
  aurora: (c) => {
    for (let x = 2; x <= 13; x++) {
      const wave = Math.round(Math.sin(x / 2) * 1.5);
      px(c, x, 4 + wave, GREEN);
      px(c, x, 5 + wave, GREEN);
      px(c, x, 8 + wave, TEAL);
      px(c, x, 11 + wave, VIOLET);
      px(c, x, 12 + wave, VIOLET);
    }
  },
};

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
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

/** A minimal RGBA PNG (colour type 6), no ancillary chunks. */
export function encodePng(c: Canvas): Buffer {
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 4 + 1)] = 0;
    for (let x = 0; x < SIZE; x++) {
      const p = c[y * SIZE + x] ?? [0, 0, 0, 0];
      raw.set(p, y * (SIZE * 4 + 1) + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(root, "extension/public/art/world");
mkdirSync(out, { recursive: true });
for (const [name, paint] of Object.entries(ICONS)) {
  const c = canvas();
  paint(c);
  outline(c);
  writeFileSync(path.join(out, `${name}.png`), encodePng(c));
}
console.log(`wrote ${Object.keys(ICONS).length} icons to ${path.relative(root, out)}`);
