// Writes preview sheets of procedurally composed creatures (ADR-0033, ADR-0039):
//   node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-creatures.ts <out-dir> [seed]
// <out-dir>/procedural-preview.png   10x10 random wild creatures (4x, on the panel navy)
// <out-dir>/procedural-300.png       300 wild creatures, 20 a row (ADR-0047 review sheet)
// <out-dir>/procedural-breeding.png  three parent pairs, each A + B -> 4 children
// <out-dir>/procedural-founders.png  every base as a founder genome
// <out-dir>/procedural-variants.png  a plain row, then every variant on the same five creatures, labelled
// <out-dir>/procedural-new-parts.png one row per feature kind (ADR-0045) on five creatures, labelled
// <out-dir>/procedural-review.png   aquatic creatures in water, dark coats, Chimeras, on #0b1329 (ADR-0045)
// <out-dir>/procedural-debug.png     layout debug sheet (debug-creatures.ts) for 16 wild creatures
// <out-dir>/procedural-shape-genes.png length, span and curl from -2 to +2 on the few-part bodies (ADR-0048)
// <out-dir>/procedural-titanborn.png  a wild creature and the founder of every body, Titanborn (ADR-0048)
// <out-dir>/procedural-body-<id>.png 40 wild creatures of each few-part body (ADR-0048)
// Every sprite goes through the quality gate (resolveGenome), as in the game.
// Requires ImageMagick 7 (`magick`).

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  addChimeraPart,
  breedClutch,
  CREATURE_BASE_IDS,
  CREATURE_BASES,
  CREATURE_VARIANTS,
  type CreatureGenome,
  composeCreature,
  creatureDisplayName,
  creatureRng,
  FEATURE_KINDS,
  FEATURE_RULES,
  type FeatureKind,
  featureAllowed,
  featureEnabled,
  founderGenome,
  genomeSpace,
  genomeToRecipe,
  normalizeVariants,
  randomGenome,
  renderCreature,
  resolveGenome,
  setFeature,
} from "../../shared/src/index.ts";
import { debugSheet, loadAtlas } from "./debug-creatures.ts";

const outDir = path.resolve(process.argv[2] ?? ".");
const seed = process.argv[3] ?? "wildweb";
mkdirSync(outDir, { recursive: true });

const atlas = loadAtlas();
const CELL = 48;
const SCALE = 4;
let BG: readonly [number, number, number] = [26, 34, 56];

// Tiny pixel glyphs for the breeding strip.
const GLYPHS: Record<string, string[]> = {
  "+": ["..#..", "..#..", "#####", "..#..", "..#.."],
  ">": ["#....", "##...", "###..", "####.", "###..", "##...", "#...."],
};

type Cell = CreatureGenome | string | null;

function sheet(
  file: string,
  cols: number,
  cells: Cell[],
  labels?: string[],
  allFeatures = false,
  raw = false,
): void {
  const rows = Math.ceil(cells.length / cols);
  const w = cols * CELL;
  const h = rows * CELL;
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) buf.set([BG[0], BG[1], BG[2], 255], i * 4);
  cells.forEach((genome, n) => {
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
    // Switched-off feature kinds (ADR-0046) are drawn only on the review sheet.
    const px = allFeatures
      ? renderCreature(genomeToRecipe(genome, { features: "all" }), atlas).pixels
      : raw
        ? renderCreature(genomeToRecipe(genome), atlas).pixels
        : composeCreature(genome, atlas);
    const ox = (n % cols) * CELL;
    const oy = Math.floor(n / cols) * CELL;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const s = (y * CELL + x) * 4;
        const a = (px[s + 3] as number) / 255;
        if (a === 0) continue;
        const mix = (k: number) =>
          Math.round((px[s + k] as number) * a + (BG[k as 0 | 1 | 2] as number) * (1 - a));
        buf.set([mix(0), mix(1), mix(2), 255], ((oy + y) * w + ox + x) * 4);
      }
    }
  });
  // Row labels (the variants sheet) go in a strip on the left, after the upscale.
  const labelArgs = labels
    ? [
        "-background",
        `rgb(${BG.join(",")})`,
        "-gravity",
        "west",
        "-splice",
        `${Math.max(260, 20 + 17 * Math.max(...labels.map((l) => l.length)))}x0`,
        "-gravity",
        "northwest",
        "-fill",
        "rgb(240,230,200)",
        "-font",
        "DejaVu-Sans-Bold",
        "-pointsize",
        "30",
        ...labels.flatMap((label, row) => [
          "-annotate",
          `+16+${row * CELL * SCALE + (CELL * SCALE) / 2 - 18}`,
          label,
        ]),
      ]
    : [];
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
      ...labelArgs,
      file,
    ],
    { input: buf },
  );
}

const wild = Array.from({ length: 100 }, (_, i) => randomGenome(`${seed}:${i}`));
sheet(path.join(outDir, "procedural-preview.png"), 10, wild);
// 300 wild creatures (the first 100 are the preview's), for reviewing one-animal coherence (ADR-0047).
sheet(
  path.join(outDir, "procedural-300.png"),
  20,
  Array.from({ length: 300 }, (_, i) => randomGenome(`${seed}:${i}`)),
);
sheet(path.join(outDir, "procedural-founders.png"), 10, CREATURE_BASE_IDS.map(founderGenome));

// Breeding strip: three pairs, each a parent pair and four eggs.
const pairs: Array<[CreatureGenome, CreatureGenome]> = [
  [
    randomGenome(`${seed}:parent-a`, { biome: "reef" }),
    randomGenome(`${seed}:parent-b`, { biome: "jungle" }),
  ],
  [
    randomGenome(`${seed}:parent-c`, { biome: "highlands" }),
    randomGenome(`${seed}:parent-d`, { biome: "highlands" }),
  ],
  [
    randomGenome(`${seed}:parent-e`, { biome: "caverns" }),
    randomGenome(`${seed}:parent-f`, { biome: "swamp" }),
  ],
];
// Pair 2 shows recessive inheritance: A shows Striped, B only carries it, so
// about half the eggs show it and the rest carry it.
(pairs[1] as [CreatureGenome, CreatureGenome])[0].variants = ["striped"];
(pairs[1] as [CreatureGenome, CreatureGenome])[1].carriers = ["striped"];
const strip: Cell[] = [];
for (const [i, [a, b]] of pairs.entries()) {
  const kids = breedClutch(a, b, `${seed}:egg:${i}`, 4).map((r) => r.child);
  strip.push(a, "+", b, ">", ...kids);
  console.log(
    "pair",
    i,
    creatureDisplayName(a),
    "x",
    creatureDisplayName(b),
    "->",
    kids
      .map(
        (k) =>
          `${creatureDisplayName(k)}${k.carriers?.length ? ` (carries ${k.carriers.join("/")})` : ""}`,
      )
      .join(", "),
  );
}
sheet(path.join(outDir, "procedural-breeding.png"), 8, strip);

// Variants: a plain row first, then one row per variant, on the same five creatures.
const models = [3, 11, 27, 42, 58].map((i) => wild[i] as CreatureGenome);
const variantCells: Cell[] = [...models];
const variantLabels = ["(plain)"];
for (const v of CREATURE_VARIANTS) {
  for (const m of models) {
    const g: CreatureGenome = { ...m, mutations: [...m.mutations] };
    if (v.id === "shiny") g.shiny = true;
    else if (v.id === "chimera") addChimeraPart(g, creatureRng(`${seed}:chimera:${m.body}`));
    else g.variants = normalizeVariants([v.id]);
    variantCells.push(g);
  }
  variantLabels.push(v.prefix);
  console.log(
    "variant",
    v.id,
    "->",
    creatureDisplayName({ ...models[0], variants: [v.id] } as CreatureGenome),
  );
}
sheet(path.join(outDir, "procedural-variants.png"), 5, variantCells, variantLabels);

// New parts (ADR-0045): every feature kind on five different creatures, sizes 0-2.
const partCells: Cell[] = [];
const partLabels: string[] = [];
let partsShown = 0;
let partsTried = 0;
for (const kind of FEATURE_KINDS) {
  const rule = FEATURE_RULES[kind];
  const row: CreatureGenome[] = [];
  const bodies = new Set<string>();
  for (let j = 0; j < 400 && row.length < 5; j++) {
    const g = randomGenome(`${seed}:np:${kind}:${j}`);
    delete g.features;
    if (bodies.has(g.body) || !featureAllowed(g, kind)) continue;
    setFeature(g, rule.slot, { kind, size: [1, 2, 0, 1, 2][row.length] as number });
    partsTried++;
    const r = resolveGenome(g, atlas);
    if (r.genome.features?.[rule.slot]?.kind !== kind) continue;
    partsShown++;
    bodies.add(g.body);
    row.push(r.genome);
  }
  while (row.length < 5) row.push(null as never);
  partCells.push(...row);
  partLabels.push(rule.label);
}
console.log(`new parts: ${partsShown} of ${partsTried} tried kept their feature through the gate`);
// Every kind is drawn here, switched on or not; "(off)" marks kinds wild
// creatures and breeding do not use (ADR-0046).
sheet(
  path.join(outDir, "procedural-new-parts.png"),
  5,
  partCells,
  partLabels.map((label, i) =>
    featureEnabled(FEATURE_KINDS[i] as FeatureKind) ? label : `${label} (off)`,
  ),
  true,
);

// Review sheet (ADR-0045) on the darkest panel colour: aquatic creatures in
// their water, dark coats with the lifted rim, and Chimeras that keep head and legs.
{
  const aquatic: CreatureGenome[] = [];
  for (let j = 0; aquatic.length < 5 && j < 200; j++) {
    const g = randomGenome(`${seed}:aq:${j}`, { biome: "reef" });
    if (["reef-puffer", "anemone-fish", "lagoon-ray", "seal-pup", "tide-turtle"].includes(g.body))
      aquatic.push(g);
  }
  const dark = wild.slice(20, 25).map((g) => ({ ...g, variants: ["melanistic"] }));
  const night = wild.slice(25, 30).map((g) => ({ ...g, variants: ["nocturnal"] }));
  const chimeras = wild.slice(30, 35).map((g) => {
    const c = { ...g, mutations: [...g.mutations] };
    addChimeraPart(c, creatureRng(`${seed}:review-chimera:${g.body}`));
    return c;
  });
  BG = [11, 19, 41];
  sheet(
    path.join(outDir, "procedural-review.png"),
    5,
    [...aquatic, ...dark, ...night, ...chimeras],
    ["Aquatic", "Melanistic", "Nocturnal", "Chimera"],
  );
  BG = [26, 34, 56];
}

// Shape genes (ADR-0048): length, span and curl from -2 to +2 on the founders
// of the bodies with the fewest compatible parts, drawn as composed (before
// the gate), so a gene that draws badly shows here.
const FEW_PART_BODIES = [
  "echo-bat",
  "glowmoth",
  "seal-pup",
  "mossback-turtle",
  "geode-tortoise",
  "tide-turtle",
  "pebble-golem",
  "lagoon-ray",
] as const;
{
  const cells: Cell[] = [];
  const labels: string[] = [];
  for (const gene of ["length", "span", "curl"] as const) {
    for (const id of FEW_PART_BODIES) {
      for (const v of [-2, -1, 0, 1, 2]) {
        const g = founderGenome(id);
        g.morph = {
          posture: "standard",
          shape: { neck: 0, tail: 0, legs: 0, girth: 0, crest: 0, [gene]: v },
          extra: null,
          extraSize: 0,
        };
        cells.push(g);
      }
      labels.push(`${gene} ${id}`);
    }
  }
  sheet(path.join(outDir, "procedural-shape-genes.png"), 5, cells, labels, false, true);
}
// Titanborn on every body (ADR-0048): the crown must sit on the head and the
// plating hug the back. A wild creature of each body, then its founder.
{
  const cells: Cell[] = [];
  for (const id of CREATURE_BASE_IDS) {
    const biome = CREATURE_BASES.get(id)?.biome;
    const g = randomGenome(`${seed}:titan:${id}`, {
      ...(biome ? { biome } : {}),
      bodyWeight: (b) => (b.id === id ? 1 : 0),
    });
    g.variants = normalizeVariants(["titanborn"]);
    const f = founderGenome(id);
    f.variants = ["titanborn"];
    cells.push(g, f);
  }
  sheet(path.join(outDir, "procedural-titanborn.png"), 10, cells);
}

// One sheet per few-part body: 40 wild creatures of that body, through the gate.
for (const id of FEW_PART_BODIES) {
  const biome = CREATURE_BASES.get(id)?.biome;
  sheet(
    path.join(outDir, `procedural-body-${id}.png`),
    10,
    Array.from({ length: 40 }, (_, i) =>
      randomGenome(`${seed}:body:${id}:${i}`, {
        ...(biome ? { biome } : {}),
        bodyWeight: (b) => (b.id === id ? 1 : 0),
      }),
    ),
  );
}

debugSheet(path.join(outDir, "procedural-debug.png"), wild.slice(0, 16), atlas);

console.log("wild names:", wild.slice(0, 10).map(creatureDisplayName).join(", "));
console.log("space:", JSON.stringify(genomeSpace()));
