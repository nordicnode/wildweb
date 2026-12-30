// Writes preview sheets of procedurally composed creatures (ADR-0033):
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-creatures.ts <out-dir> [seed]
// <out-dir>/procedural-preview.png   10x10 random wild creatures (4x, on the panel navy)
// <out-dir>/procedural-breeding.png  parent A + parent B -> 4 children
// <out-dir>/procedural-founders.png  every base as a founder genome
// Requires ImageMagick 7 (`magick`).

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  breed,
  CREATURE_BASE_IDS,
  CREATURE_PARTS,
  type CreatureGenome,
  composeCreature,
  creatureName,
  founderGenome,
  genomeSpace,
  type RgbaImage,
  randomGenome,
} from "../../shared/src/index.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.resolve(process.argv[2] ?? ".");
const seed = process.argv[3] ?? "wildweb";
mkdirSync(outDir, { recursive: true });

const atlasFile = path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src);
const atlas: RgbaImage = {
  width: CREATURE_PARTS.atlas.width,
  height: CREATURE_PARTS.atlas.height,
  data: execFileSync("magick", [atlasFile, "-depth", "8", "rgba:-"]),
};

const CELL = 48;
const SCALE = 4;
const BG = [26, 34, 56] as const;

// Tiny pixel glyphs for the breeding strip.
const GLYPHS: Record<string, string[]> = {
  "+": ["..#..", "..#..", "#####", "..#..", "..#.."],
  ">": ["#....", "##...", "###..", "####.", "###..", "##...", "#...."],
};

function sheet(file: string, cols: number, genomes: Array<CreatureGenome | string | null>): void {
  const rows = Math.ceil(genomes.length / cols);
  const w = cols * CELL;
  const h = rows * CELL;
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) buf.set([BG[0], BG[1], BG[2], 255], i * 4);
  genomes.forEach((genome, n) => {
    if (typeof genome === "string") {
      const glyph = GLYPHS[genome] ?? [];
      const ox = (n % cols) * CELL + Math.floor((CELL - (glyph[0]?.length ?? 0) * 2) / 2);
      const oy = Math.floor(n / cols) * CELL + Math.floor((CELL - glyph.length * 2) / 2);
      glyph.forEach((row, gy) => {
        [...row].forEach((ch, gx) => {
          if (ch !== "#") return;
          for (let k = 0; k < 4; k++) {
            buf.set(
              [240, 230, 200, 255],
              ((oy + gy * 2 + (k >> 1)) * w + ox + gx * 2 + (k & 1)) * 4,
            );
          }
        });
      });
      return;
    }
    if (!genome) return;
    const px = composeCreature(genome, atlas);
    const ox = (n % cols) * CELL;
    const oy = Math.floor(n / cols) * CELL;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const s = (y * CELL + x) * 4;
        if ((px[s + 3] as number) < 128) continue;
        buf.set(
          [px[s] as number, px[s + 1] as number, px[s + 2] as number, 255],
          ((oy + y) * w + ox + x) * 4,
        );
      }
    }
  });
  execFileSync(
    "magick",
    [
      "-size",
      `${w}x${h}`,
      "-depth",
      "8",
      "rgba:-",
      "-filter",
      "point",
      "-resize",
      `${SCALE * 100}%`,
      file,
    ],
    { input: buf },
  );
}

const wild = Array.from({ length: 100 }, (_, i) => randomGenome(`${seed}:${i}`));
sheet(path.join(outDir, "procedural-preview.png"), 10, wild);
sheet(path.join(outDir, "procedural-founders.png"), 10, CREATURE_BASE_IDS.map(founderGenome));

// Breeding strip: a cross-biome pair, then four eggs.
const parentA = randomGenome(`${seed}:parent-a`, { biome: "reef" });
const parentB = randomGenome(`${seed}:parent-b`, { biome: "jungle" });
const kids = [0, 1, 2, 3].map((i) => breed(parentA, parentB, `${seed}:egg:${i}`).child);
sheet(path.join(outDir, "procedural-breeding.png"), 8, [parentA, "+", parentB, ">", ...kids]);

console.log("wild names:", wild.slice(0, 10).map(creatureName).join(", "));
console.log(
  "parents:",
  creatureName(parentA),
  "x",
  creatureName(parentB),
  "->",
  kids.map(creatureName).join(", "),
);
console.log("space:", JSON.stringify(genomeSpace()));
