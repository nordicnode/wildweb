// Draws the Wildweb logo (ADR-0081, docs/ART.md "Logo") as real pixel art and
// writes every size the game, the browser and the README use. Pure code, no
// dependencies beyond Node, deterministic. Re-run after editing:
//
//   node scripts/art/logo.ts
//
// The mark is the Sprout: a small forest critter with two leaf ears and a
// seedling tuft, so its silhouette is a W. It is drawn by hand as pixel grids
// at 16 px (toolbar) and 32 px (everything larger), in the creature sprites'
// style: four-tone ramps lit from the top left and a dark outline tinted from the
// colour it touches. The wordmark is a custom 12 px cap-height pixel font in the
// panel's gold with the same seedling growing from the I, a 1 px #1a1626 outline
// and a 2 px drop. Larger sizes are integer nearest-neighbour multiples only.
//
// Writes:
//   extension/public/icon-16.png, icon-32.png, icon-48.png, icon-128.png
//   extension/public/art/logo/lockup.png              (emblem + wordmark, 1x)
//   docs/logo/banner.png                              (README header, 3x)
//   docs/logo/store-300.png                           (Edge store logo, 32 px art x9)
//   docs/store/images/promo-*.png                     (440x280 + 1400x560 tiles, ADR-0603)
//   docs/logo/lockup-8x.png, icons.png, concepts.png  (previews for review)
//   docs/logo/emblem.svg, lockup.svg                  (same pixels as rects)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

type Rgba = readonly [number, number, number, number];
interface Img {
  width: number;
  height: number;
  data: Uint8Array;
}

const OUTLINE = "#1a1626";
/** The panel's frame shadow (sidepanel.css --frame): the wordmark's drop. */
const DROP = "#060b19";
const NAVY = "#0b1328";

function hex(value: string): Rgba {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

function image(width: number, height: number, fill?: string): Img {
  const img = { width, height, data: new Uint8Array(width * height * 4) };
  if (fill) {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(img, x, y, hex(fill));
  }
  return img;
}

function get(img: Img, x: number, y: number): Rgba {
  const i = (y * img.width + x) * 4;
  const d = img.data;
  return [d[i] as number, d[i + 1] as number, d[i + 2] as number, d[i + 3] as number];
}

function set(img: Img, x: number, y: number, c: Rgba): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  img.data.set(c, (y * img.width + x) * 4);
}

const opaque = (img: Img, x: number, y: number) =>
  x >= 0 && y >= 0 && x < img.width && y < img.height && get(img, x, y)[3] > 0;

/** Source-over for 1-bit alpha art: opaque pixels replace, transparent ones keep. */
function paste(dst: Img, src: Img, ox: number, oy: number, flip = false): void {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const c = get(src, flip ? src.width - 1 - x : x, y);
      if (c[3] > 0) set(dst, ox + x, oy + y, c);
    }
  }
}

/** Nearest-neighbour integer scale: every pixel becomes a k x k block. */
function scale(src: Img, k: number): Img {
  const out = image(src.width * k, src.height * k);
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++)
      set(out, x, y, get(src, Math.floor(x / k), Math.floor(y / k)));
  }
  return out;
}

function crop(src: Img): Img {
  let x0 = src.width;
  let y0 = src.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      if (opaque(src, x, y)) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  }
  const out = image(x1 - x0 + 1, y1 - y0 + 1);
  paste(out, { ...src }, -x0, -y0);
  return out;
}

function fromGrid(rows: readonly string[], palette: Readonly<Record<string, string>>): Img {
  const img = image(Math.max(...rows.map((r) => r.length)), rows.length);
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === ".") return;
      const colour = palette[ch];
      if (!colour) throw new Error(`no palette colour for "${ch}"`);
      set(img, x, y, hex(colour));
    });
  });
  return img;
}

// ---------------------------------------------------------------------------
// Emblem: hand-placed pixels. Edit the grids directly; every character is one
// pixel. 16 px is its own drawing (not a downscale) so it reads in the toolbar.

/** Emblem palette: one character per colour ("." is transparent). */
const EMBLEM_PALETTE: Readonly<Record<string, string>> = {
  a: "#1b292a",
  b: "#7fcf6a",
  c: "#2f7a45",
  d: "#c8f08a",
  e: "#3fa35c",
  f: "#f4c68a",
  g: "#271c23",
  h: "#dc9a5e",
  i: "#b87444",
  j: "#4a2a1c",
  k: "#84502e",
  l: "#ffffff",
  m: "#1a1626",
  n: "#f29aa8",
  o: "#fffbe8",
  p: "#3a1f24",
  q: "#c9a66b",
  r: "#f1deb0",
  s: "#7d8fd0",
  t: "#5a2a30",
  u: "#40463c",
  v: "#303f35",
  w: "#1f2c2d",
  x: "#1b253e",
  y: "#2c1f27",
  z: "#6b3f2a",
  A: "#1d5a94",
  B: "#2f8fd8",
  C: "#7cc8f0",
  D: "#c4ecff",
  E: "#1f314d",
  F: "#223532",
  G: "#f08fa8",
  H: "#494244",
  I: "#403635",
  J: "#8fc79a",
};

const EMBLEM_16: readonly string[] = [
  ".aa..........aa.",
  "abca........abca",
  "abdca.a..a.abdca",
  "acedcacaacabdeca",
  ".abdcabbbcabdca.",
  ".acedffccffdeca.",
  "..gffhhffiifjg..",
  ".gfhhhhhiiiikjg.",
  "gfhlmhhhiiilmkjg",
  "gihmmhhiiiimmkjg",
  "gknihhoppqikknjg",
  ".giiiqrrrrqkkjg.",
  ".gkiiiqqqqkkkjg.",
  "..gkkiiikkkjjg..",
  "...ggjjjjjjgg...",
  ".....gggggg.....",
];

const EMBLEM_32: readonly string[] = [
  "....a......................a....",
  "...aca....................aca...",
  "..abeca..................abeca..",
  "..abedca................abbeca..",
  "..abedeca..............abebeca..",
  "..aceddeca..aa....aa..abebbeca..",
  "...abedeecaadba..abdaabeebeca...",
  "...abeddecaabeeaabeeaabebbeca...",
  "...aceedeecaaceeeecaabeebeeca...",
  "....abedeeca.aaccaa.abeebeca....",
  "....aceedecaggaccaggabebeeca....",
  ".....aceddeffffffffffebbeca.....",
  "......abfffhhhhhiiiiifffca......",
  ".....gffhhhhhhhhhiiiiiiikjg.....",
  "....gfhhhhhhhhhhhiiiiiiiikjg....",
  "...gfhhhmmmhhhhhhiiiimmmikkjg...",
  "...ghhhmllmmhhhhhiiimllmmkkjg...",
  "..gfhhhmllmmhhhhhiiimllmmkkkjg..",
  "..ghhhhmmmmmhhhhiiiimmmmmkkkjg..",
  ".gfhhhhmmmsmhhhhiiiimmmsmkkkkjg.",
  "gkkihhhhmmmhhhhiiiiiimmmkkkkkjjg",
  ".ggiihhhhhhhoooooooqiiikkkkkjgg.",
  "..giinnhhhoorrrpprrroqikknnkjg..",
  ".gfiiiiiiirrrtrttrtrrqkkkkkkkjg.",
  "gkkkiiiiiqrrrrtrrtrrrrqkkkkkjjjg",
  ".gggiiiiiirrrrrrrrrrrqkkkkkjggg.",
  "...gkiiiiiqrrrrrrrrrrqkkkkkjg...",
  "....gkkiiiiqqrrrrrrqqkkkkjjg....",
  ".....ggkkiiiiqqqqqqkkkkjjgg.....",
  ".......ggkkkiiikkkkkjjjgg.......",
  ".........gggjjjjjjjjggg.........",
  "............gggggggg............",
];

const CONCEPT_GLOBE_16: readonly string[] = [
  "........uv......",
  "......vudbv.....",
  ".....vbdecwvu...",
  "......vbecvbdu..",
  "......xyzebecw..",
  "....xxABBzBAx...",
  "...xABCDBBBBAx..",
  "..xABCbdeBBBBAx.",
  "..EBCbeeeBBbeAx.",
  ".xABCBeecBbeeBAx",
  ".xABBBBcBBeecBAx",
  ".xABbdBBBBBcBBAx",
  "..xAeecBBBBBBAx.",
  "..xAAecBBBBAAAx.",
  "...xAAAAAAAAAx..",
  "....xxxxxxxxx...",
];

const CONCEPT_EGG_16: readonly string[] = [
  "................",
  "....u......u....",
  "...udu....udu...",
  "...vbeFvvFecw...",
  "...Feebbbbecw...",
  "..vbeeeeeeeecw..",
  "..vbelmeelmecw..",
  "..vbemmeemmecw..",
  "..FeeeeGGeeecwH.",
  ".HrHrFeeeecHrHrH",
  ".HrorrrcccrrHrrH",
  ".HrorrrrrrrrrrqI",
  ".HrorrJrrrrJrrqI",
  "..HrrrrrrrJrrqI.",
  "...IqrrrrrrqqI..",
  "....IHHHHHHII...",
];

// ---------------------------------------------------------------------------
// Wordmark: a custom pixel font, 12 px cap height, 3 px stems. Each glyph is a
// mask; shading, the chiselled stem tops, the outline and the drop are applied
// in code so every letter is lit the same way.

const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  W: [
    "XXX.......XXX",
    "XXX.......XXX",
    "XXX.......XXX",
    "XXX.......XXX",
    "XXX..XXX..XXX",
    "XXX..XXX..XXX",
    "XXX..XXX..XXX",
    "XXX..XXX..XXX",
    "XXX.XXXXX.XXX",
    ".XXXXX.XXXXX.",
    ".XXXX...XXXX.",
    "..XX.....XX..",
  ],
  I: ["XXX", "XXX", "XXX", "XXX", "XXX", "XXX", "XXX", "XXX", "XXX", "XXX", "XXX", "XXX"],
  L: [
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXXXXXXX",
    "XXXXXXXX",
  ],
  D: [
    "XXXXXXX...",
    "XXXXXXXX..",
    "XXX...XXX.",
    "XXX....XXX",
    "XXX....XXX",
    "XXX....XXX",
    "XXX....XXX",
    "XXX....XXX",
    "XXX....XXX",
    "XXX...XXX.",
    "XXXXXXXX..",
    "XXXXXXX...",
  ],
  E: [
    "XXXXXXXX",
    "XXXXXXXX",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXXXXXX.",
    "XXXXXXX.",
    "XXX.....",
    "XXX.....",
    "XXX.....",
    "XXXXXXXX",
    "XXXXXXXX",
  ],
  B: [
    "XXXXXXXX..",
    "XXXXXXXXX.",
    "XXX....XXX",
    "XXX....XXX",
    "XXX...XXX.",
    "XXXXXXXX..",
    "XXXXXXXXX.",
    "XXX....XXX",
    "XXX....XXX",
    "XXX....XXX",
    "XXXXXXXXX.",
    "XXXXXXXX..",
  ],
};

/** The seedling that grows from the I: the same two-leaf sprout as the emblem. */
const SEEDLING = [".LL...LL.", "LLLL.LLLL", ".LLLLLLL.", "...LSL...", "....S...."];

/** Wordmark gold: the panel accent ramp (sidepanel.css --accent-lo/--accent/--accent-hi). */
const GOLD = ["#b27a22", "#e9b552", "#f6d488", "#fff3c4"] as const;
const LEAF = ["#1f5a34", "#2f7a45", "#3fa35c", "#7fcf6a"] as const;
const CAP = 12;

/** Cuts the top-left pixel off every stem top: a hand-cut, slightly wild edge. */
function chisel(glyph: readonly string[]): string[] {
  const rows = glyph.map((r) => [...r]);
  const top = rows[0] as string[];
  for (let x = 0; x < top.length; x++) {
    if (top[x] === "X" && (x === 0 || glyph[0]?.[x - 1] !== "X")) top[x] = ".";
  }
  return rows.map((r) => r.join(""));
}

/** Adds a 1 px outline (8-neighbour) around the art, then a drop below it. */
function outlineAndDrop(img: Img, drop: number): Img {
  const out = image(img.width, img.height);
  paste(out, img, 0, 0);
  const dark = hex(OUTLINE);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (opaque(img, x, y)) continue;
      let near = false;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) near ||= opaque(img, x + dx, y + dy);
      if (near) set(out, x, y, dark);
    }
  }
  const body = image(out.width, out.height);
  paste(body, out, 0, 0);
  for (let d = 1; d <= drop; d++) {
    for (let y = 0; y < body.height; y++) {
      for (let x = 0; x < body.width; x++) {
        if (opaque(body, x, y) && !opaque(out, x, y + d)) set(out, x, y + d, hex(DROP));
      }
    }
  }
  return out;
}

export function wordmark(text = "WILDWEB", gap = 2, drop = 2): Img {
  const glyphs = [...text].map((ch) => {
    const g = GLYPHS[ch];
    if (!g) throw new Error(`no glyph for ${ch}`);
    return chisel(g);
  });
  const top = SEEDLING.length + 2;
  const width =
    glyphs.reduce((w, g) => w + (g[0] as string).length, 0) + gap * (glyphs.length - 1) + 4;
  const canvas = image(width, top + CAP + drop + 2);
  const fill = new Map<number, number>();
  const key = (x: number, y: number) => y * width + x;
  const leaf = new Set<number>();
  const stem = new Set<number>();
  let x = 2;
  [...text].forEach((ch, i) => {
    const g = glyphs[i] as string[];
    g.forEach((row, r) => {
      [...row].forEach((c, dx) => {
        if (c === "X") fill.set(key(x + dx, top + r), r);
      });
    });
    if (ch === "I") {
      SEEDLING.forEach((row, r) => {
        [...row].forEach((c, dx) => {
          const k = key(x + 1 - 4 + dx, top - SEEDLING.length + r);
          if (c === "L") leaf.add(k);
          if (c === "S") stem.add(k);
        });
      });
    }
    x += (g[0] as string).length + gap;
  });
  for (const [k, r] of fill) {
    const px = k % width;
    const py = Math.floor(k / width);
    let tone = r <= 1 ? 3 : r <= 5 ? 2 : r <= 9 ? 1 : 0;
    if (!fill.has(key(px - 1, py)) && r > 1 && r < 10) tone = Math.min(3, tone + 1);
    if (!fill.has(key(px + 1, py)) && r > 1) tone = Math.max(0, tone - 1);
    set(canvas, px, py, hex(GOLD[tone] as string));
  }
  const green = (k: number) => leaf.has(k) || stem.has(k);
  for (const k of leaf) {
    const px = k % width;
    const py = Math.floor(k / width);
    let tone = 2;
    if (!green(key(px - 1, py)) || !green(key(px, py - 1))) tone = 3;
    if (!green(key(px + 1, py)) && !green(key(px, py + 1))) tone = 1;
    set(canvas, px, py, hex(LEAF[tone] as string));
  }
  for (const k of stem) set(canvas, k % width, Math.floor(k / width), hex(LEAF[1]));
  return crop(outlineAndDrop(canvas, drop));
}

// ---------------------------------------------------------------------------
// Caption font: 3 x 5 capitals (W and M are 5 wide) for the banner tagline and
// the labels on the review sheets.

const SMALL: Readonly<Record<string, readonly string[]>> = {
  A: [".X.", "X.X", "XXX", "X.X", "X.X"],
  B: ["XX.", "X.X", "XX.", "X.X", "XX."],
  C: [".XX", "X..", "X..", "X..", ".XX"],
  D: ["XX.", "X.X", "X.X", "X.X", "XX."],
  E: ["XXX", "X..", "XX.", "X..", "XXX"],
  G: [".XX", "X..", "X.X", "X.X", ".XX"],
  H: ["X.X", "X.X", "XXX", "X.X", "X.X"],
  I: ["XXX", ".X.", ".X.", ".X.", "XXX"],
  K: ["X.X", "X.X", "XX.", "X.X", "X.X"],
  L: ["X..", "X..", "X..", "X..", "XXX"],
  M: ["X...X", "XX.XX", "X.X.X", "X...X", "X...X"],
  N: ["XX.", "X.X", "X.X", "X.X", "X.X"],
  O: [".X.", "X.X", "X.X", "X.X", ".X."],
  P: ["XX.", "X.X", "XX.", "X..", "X.."],
  R: ["XX.", "X.X", "XX.", "X.X", "X.X"],
  S: [".XX", "X..", ".X.", "..X", "XX."],
  T: ["XXX", ".X.", ".X.", ".X.", ".X."],
  U: ["X.X", "X.X", "X.X", "X.X", "XXX"],
  V: ["X.X", "X.X", "X.X", "X.X", ".X."],
  W: ["X...X", "X...X", "X.X.X", "X.X.X", ".X.X."],
  X: ["X.X", "X.X", ".X.", "X.X", "X.X"],
  Y: ["X.X", "X.X", ".X.", ".X.", ".X."],
  Z: ["XXX", "..X", ".X.", "X..", "XXX"],
  "1": [".X.", "XX.", ".X.", ".X.", "XXX"],
  "2": ["XX.", "..X", ".X.", "X..", "XXX"],
  "3": ["XX.", "..X", ".X.", "..X", "XX."],
  "4": ["X.X", "X.X", "XXX", "..X", "..X"],
  "6": [".XX", "X..", "XXX", "X.X", "XXX"],
  "8": ["XXX", "X.X", "XXX", "X.X", "XXX"],
  " ": ["..", "..", "..", "..", ".."],
};

function smallText(text: string, colour: string, shadow = DROP): Img {
  const glyphs = [...text].map((ch) => {
    const g = SMALL[ch];
    if (!g) throw new Error(`no small glyph for ${ch}`);
    return g;
  });
  const width = glyphs.reduce((w, g) => w + (g[0] as string).length + 1, 0) + 1;
  const img = image(width, 7);
  let x = 0;
  for (const g of glyphs) {
    g.forEach((row, y) => {
      [...row].forEach((c, dx) => {
        if (c === "X") {
          set(img, x + dx + 1, y + 1, hex(shadow));
          set(img, x + dx, y, hex(colour));
        }
      });
    });
    x += (g[0] as string).length + 1;
  }
  return img;
}

// ---------------------------------------------------------------------------
// Compositions

function lockup(emblem: Img, mark: Img, gap = 3): Img {
  const height = Math.max(emblem.height, mark.height);
  const out = image(emblem.width + gap + mark.width, height);
  paste(out, emblem, 0, Math.floor((height - emblem.height) / 2));
  paste(out, mark, emblem.width + gap, Math.floor((height - mark.height) / 2) + 1);
  return out;
}

/** Centres art inside a transparent square (the store icon keeps a 16 px margin). */
function pad(src: Img, size: number): Img {
  const out = image(size, size);
  paste(out, src, Math.floor((size - src.width) / 2), Math.floor((size - src.height) / 2));
  return out;
}

/** Deterministic pseudo-random numbers for the banner's stars. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function line(img: Img, x0: number, y0: number, x1: number, y1: number, c: Rgba): void {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (;;) {
    set(img, x, y, c);
    if (x === x1 && y === y1) return;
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

/** A corner spider web: radial threads and sagging rings, in faint panel blue. */
function web(img: Img, cx: number, cy: number, dir: 1 | -1, reach: number): void {
  const thread = hex("#1a2442");
  const angles = [4, 22, 42, 62, 82].map((a) => (a * Math.PI) / 180);
  const spoke = (a: number, r: number) =>
    [Math.round(cx + dir * Math.cos(a) * r), Math.round(cy + Math.sin(a) * r)] as const;
  for (const a of angles) {
    const [x, y] = spoke(a, reach);
    line(img, cx, cy, x, y, thread);
  }
  for (const r of [12, 24, 37, 51].map((v) => Math.round((v * reach) / 64))) {
    for (let i = 1; i < angles.length; i++) {
      const [ax, ay] = spoke(angles[i - 1] as number, r);
      const [bx, by] = spoke(angles[i] as number, r);
      const [mx, my] = spoke(((angles[i - 1] as number) + (angles[i] as number)) / 2, r * 0.86);
      line(img, ax, ay, mx, my, thread);
      line(img, mx, my, bx, by, thread);
    }
  }
}

const FOUNDERS = [
  "bognewt",
  "gilded-magpie",
  "glowmoth",
  "reef-puffer",
  "canopy-howler",
  "highland-ibex",
] as const;

/** README banner at native size: lockup, tagline and the six founders, one per biome. */
function banner(lock: Img): Img {
  const W = 276;
  const H = 116;
  const out = image(W, H, NAVY);
  web(out, 1, 1, 1, 64);
  web(out, W - 2, 1, -1, 64);
  const rand = lcg(0x5eed);
  for (let i = 0; i < 46; i++) {
    const x = Math.floor(rand() * W);
    const y = Math.floor(rand() * 60);
    set(out, x, y, hex(rand() < 0.2 ? "#3d4a78" : "#24305a"));
  }
  paste(out, lock, Math.floor((W - lock.width) / 2), 8);
  const tag = smallText("EVERY WEBSITE IS A WILD PLACE", "#8d97b8");
  paste(out, tag, Math.floor((W - tag.width) / 2), 46);
  const step = 44;
  const left = Math.floor((W - step * 5 - 48) / 2);
  FOUNDERS.forEach((id, i) => {
    const sprite = readPng(path.join(root, "extension/public/art/creatures", `${id}.png`));
    const x = left + i * step;
    const y = 58;
    for (let dx = 11; dx < 37; dx++) {
      const edge = dx < 14 || dx > 33;
      set(out, x + dx, y + 46, hex(DROP));
      if (!edge) set(out, x + dx, y + 47, hex(DROP));
    }
    paste(out, sprite, x, y, i >= 3);
  });
  frame(out, 2);
  return out;
}

/** Pixel frame: a dark rim with an inner panel edge, corners knocked off. */
function frame(out: Img, t: number): void {
  const { width: W, height: H } = out;
  // Horizontal bands first, then vertical, so the corners match the banner.
  for (let i = 0; i < t; i++) {
    const c = hex(i === t - 1 ? "#2b3558" : DROP);
    for (let x = 0; x < W; x++) {
      set(out, x, i, c);
      set(out, x, H - 1 - i, c);
    }
  }
  for (let i = 0; i < t; i++) {
    const c = hex(i === t - 1 ? "#2b3558" : DROP);
    for (let y = 0; y < H; y++) {
      set(out, i, y, c);
      set(out, W - 1 - i, y, c);
    }
  }
  for (const [x, y] of [
    [0, 0],
    [W - 1, 0],
    [0, H - 1],
    [W - 1, H - 1],
  ] as const) {
    set(out, x, y, [0, 0, 0, 0]);
  }
}

/**
 * Store promo tile (ADR-0603, the ADR-0081 follow-up): the banner parts —
 * lockup, tagline, the six founders, corner webs, stars, pixel frame — laid
 * out at integer scales on the exact canvas a store asks for. No new art.
 */
function promoTile(
  lock: Img,
  W: number,
  H: number,
  o: {
    lockScale: number;
    tagScale: number;
    founderScale: number;
    step: number;
    lockY: number;
    tagY: number;
    founderY: number;
    webReach: number;
    frameT: number;
    stars: number;
  },
): Img {
  const out = image(W, H, NAVY);
  web(out, 1, 1, 1, o.webReach);
  web(out, W - 2, 1, -1, o.webReach);
  const rand = lcg(0x5eed);
  for (let i = 0; i < o.stars; i++) {
    const x = Math.floor(rand() * W);
    const y = Math.floor(rand() * (H / 2));
    set(out, x, y, hex(rand() < 0.2 ? "#3d4a78" : "#24305a"));
  }
  const bigLock = scale(lock, o.lockScale);
  paste(out, bigLock, Math.floor((W - bigLock.width) / 2), o.lockY);
  const tag = scale(smallText("EVERY WEBSITE IS A WILD PLACE", "#8d97b8"), o.tagScale);
  paste(out, tag, Math.floor((W - tag.width) / 2), o.tagY);
  const spriteSize = 48 * o.founderScale;
  const left = Math.floor((W - o.step * 5 - spriteSize) / 2);
  FOUNDERS.forEach((id, i) => {
    const sprite = scale(
      readPng(path.join(root, "extension/public/art/creatures", `${id}.png`)),
      o.founderScale,
    );
    const x = left + i * o.step;
    const k = o.founderScale;
    for (let dx = 11 * k; dx < 37 * k; dx++) {
      const edge = dx < 14 * k || dx > 33 * k;
      set(out, x + dx, o.founderY + 46 * k, hex(DROP));
      if (!edge) set(out, x + dx, o.founderY + 47 * k, hex(DROP));
    }
    paste(out, sprite, x, o.founderY, i >= 3);
  });
  frame(out, o.frameT);
  return out;
}

/** A labelled row of art on a flat background, for the review sheets. */
function sheet(rows: { label: string; items: Img[] }[], bg: string, gap = 8): Img {
  const width = Math.max(...rows.map((r) => r.items.reduce((w, i) => w + i.width + gap, gap))) + 2;
  const height = rows.reduce(
    (h, r) => h + 10 + Math.max(...r.items.map((i) => i.height)) + gap,
    gap,
  );
  const out = image(width, height, bg);
  let y = gap;
  for (const row of rows) {
    paste(out, smallText(row.label, "#8d97b8"), gap, y);
    y += 10;
    let x = gap;
    const h = Math.max(...row.items.map((i) => i.height));
    for (const item of row.items) {
      paste(out, item, x, y + h - item.height);
      x += item.width + gap;
    }
    y += h + gap;
  }
  return out;
}

// ---------------------------------------------------------------------------
// PNG and SVG

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 255] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function encodePng(img: Img): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(img.width, 0);
  header.writeUInt32BE(img.height, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(6, 9); // RGBA
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

/** Reads an 8-bit RGBA, non-interlaced PNG (the creature sprites). */
function readPng(file: string): Img {
  const buf = readFileSync(file);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (buf[24] !== 8 || buf[25] !== 6 || buf[28] !== 0) throw new Error(`${file}: need 8-bit RGBA`);
  const parts: Buffer[] = [];
  for (let at = 8; at < buf.length; ) {
    const len = buf.readUInt32BE(at);
    if (buf.toString("ascii", at + 4, at + 8) === "IDAT")
      parts.push(buf.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * 4;
  const img = image(width, height);
  const prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number;
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? (cur[i - 4] as number) : 0;
      const b = prev[i] as number;
      const c = i >= 4 ? (prev[i - 4] as number) : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][
        filter
      ];
      cur[i] = ((row[i] as number) + (predictor as number)) & 255;
    }
    img.data.set(cur, y * stride);
    prev.set(cur);
  }
  // Alpha is 1-bit in the sprite set; snap any soft edge so pasting stays crisp.
  for (let i = 3; i < img.data.length; i += 4)
    img.data[i] = (img.data[i] as number) >= 128 ? 255 : 0;
  return img;
}

/** The same pixels as crisp SVG rects (one per horizontal run of a colour). */
function toSvg(img: Img, title: string): string {
  const rects: string[] = [];
  for (let y = 0; y < img.height; y++) {
    let x = 0;
    while (x < img.width) {
      const c = get(img, x, y);
      if (c[3] === 0) {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < img.width && get(img, end, y).join() === c.join()) end++;
      const fill = `#${c
        .slice(0, 3)
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("")}`;
      rects.push(`<rect x="${x}" y="${y}" width="${end - x}" height="1" fill="${fill}"/>`);
      x = end;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${img.width} ${img.height}" width="${img.width * 8}" height="${img.height * 8}" shape-rendering="crispEdges" role="img" aria-label="${title}"><title>${title}</title>${rects.join("")}</svg>\n`;
}

// ---------------------------------------------------------------------------

function write(relative: string, data: Buffer | string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

export function buildLogo() {
  const e16 = fromGrid(EMBLEM_16, EMBLEM_PALETTE);
  const e32 = fromGrid(EMBLEM_32, EMBLEM_PALETTE);
  const mark = wordmark();
  const lock = lockup(e32, mark);
  return { e16, e32, mark, lock };
}

function main(): void {
  const { e16, e32, mark, lock } = buildLogo();
  const icons = { 16: e16, 32: e32, 48: scale(e16, 3), 128: pad(scale(e32, 3), 128) };
  for (const [size, img] of Object.entries(icons)) {
    write(`extension/public/icon-${size}.png`, encodePng(img));
  }
  write("extension/public/art/logo/lockup.png", encodePng(lock));

  write("docs/logo/banner.png", encodePng(scale(banner(lock), 3)));
  write("docs/logo/lockup-8x.png", encodePng(scale(pad2(lock, 4, NAVY), 8)));
  const iconRow = [e16, e32, icons[48], icons[128]];
  write(
    "docs/logo/icons.png",
    encodePng(
      scale(
        sheet(
          [
            { label: "16 32 48 128 ON THE PANEL", items: iconRow },
            { label: "TOOLBAR SIZES AT 4X", items: [scale(e16, 4), scale(e32, 4)] },
          ],
          NAVY,
        ),
        2,
      ),
    ),
  );
  write(
    "docs/logo/icons-light.png",
    encodePng(scale(sheet([{ label: "ON LIGHT", items: iconRow }], "#f2f2f2"), 2)),
  );
  const globe = fromGrid(CONCEPT_GLOBE_16, EMBLEM_PALETTE);
  const egg = fromGrid(CONCEPT_EGG_16, EMBLEM_PALETTE);
  write(
    "docs/logo/concepts.png",
    encodePng(
      scale(
        sheet(
          [
            { label: "A WILD GLOBE", items: [globe, scale(globe, 4), lockup(globe, mark)] },
            { label: "B HATCHLING EGG", items: [egg, scale(egg, 4), lockup(egg, mark)] },
            { label: "C THE SPROUT PICKED", items: [e16, scale(e16, 4), lock] },
          ],
          NAVY,
        ),
        3,
      ),
    ),
  );
  write("docs/logo/store-300.png", encodePng(pad(scale(e32, 9), 300)));
  // Store promo tiles at the exact Chrome/Edge sizes (ADR-0603).
  write(
    "docs/store/images/promo-small-440x280.png",
    encodePng(
      promoTile(lock, 440, 280, {
        lockScale: 3,
        tagScale: 2,
        founderScale: 1,
        step: 64,
        lockY: 26,
        tagY: 138,
        founderY: 196,
        webReach: 96,
        frameT: 3,
        stars: 70,
      }),
    ),
  );
  write(
    "docs/store/images/promo-marquee-1400x560.png",
    encodePng(
      promoTile(lock, 1400, 560, {
        lockScale: 6,
        tagScale: 4,
        founderScale: 3,
        step: 196,
        lockY: 48,
        tagY: 268,
        founderY: 336,
        webReach: 190,
        frameT: 5,
        stars: 160,
      }),
    ),
  );
  write("docs/logo/emblem.svg", toSvg(e32, "Wildweb"));
  write("docs/logo/lockup.svg", toSvg(lock, "Wildweb"));
}

/** Surrounds art with a flat margin (for the preview sheets). */
function pad2(src: Img, margin: number, bg: string): Img {
  const out = image(src.width + margin * 2, src.height + margin * 2, bg);
  paste(out, src, margin, margin);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
