// Draws Wildweb's 16x16 forage material icons (ADR-0068, docs/ART.md) and writes
// them to extension/public/art/materials/<id>.png. Pure code, no dependencies
// beyond Node, deterministic. Re-run after editing:
//
//   node scripts/art/material-icons.ts
//
// Same build as the world icons (ADR-0034) but closer to the creature sprites:
// each icon is a few masks, each mask gets a four-tone ramp shaded from the top
// left (light on top/left edges, shadow on bottom/right, optional sphere or facet
// shading), and every transparent pixel touching paint becomes a dark outline
// tinted by the colour it touches (never pure black). Paint stays inside 1..14 so
// the outline fits in the 16 px cell. Ids match data/materials.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const SIZE = 16;
type Rgba = [number, number, number, number];
/** shadow, base, light, highlight */
type Ramp = readonly [string, string, string, string];
type Pixel = { colour: Rgba; shadow: Rgba };
type Canvas = (Pixel | null)[];
type Mask = Set<number>;

const OUTLINE: Rgba = [0x1a, 0x16, 0x26, 255];

function hex(value: string): Rgba {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
    255,
  ];
}

const idx = (x: number, y: number) => y * SIZE + x;
const inside = (x: number, y: number) => x >= 1 && y >= 1 && x < SIZE - 1 && y < SIZE - 1;

function maskOf(test: (x: number, y: number) => boolean): Mask {
  const m: Mask = new Set();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (inside(x, y) && test(x, y)) {
        m.add(idx(x, y));
      }
    }
  }
  return m;
}

const ellipse = (cx: number, cy: number, rx: number, ry: number): Mask =>
  maskOf((x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.08);
const disc = (cx: number, cy: number, r: number): Mask => ellipse(cx, cy, r, r);
const rect = (x0: number, y0: number, w: number, h: number): Mask =>
  maskOf((x, y) => x >= x0 && y >= y0 && x < x0 + w && y < y0 + h);

/** Pixels whose centre lies inside the polygon (even-odd rule). */
function poly(points: readonly (readonly [number, number])[]): Mask {
  return maskOf((x, y) => {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i] as readonly [number, number];
      const [xj, yj] = points[j] as readonly [number, number];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        hit = !hit;
      }
    }
    return hit;
  });
}

/** A thick segment: pixels within width/2 of the line from (x0,y0) to (x1,y1). */
function stroke(x0: number, y0: number, x1: number, y1: number, width = 1): Mask {
  const len2 = (x1 - x0) ** 2 + (y1 - y0) ** 2 || 1;
  const r = width / 2;
  return maskOf((x, y) => {
    const t = Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / len2));
    const dx = x - (x0 + t * (x1 - x0));
    const dy = y - (y0 + t * (y1 - y0));
    return dx * dx + dy * dy <= r * r + 0.15;
  });
}

/** A path of thick segments through the points. */
function path2(points: readonly (readonly [number, number])[], width = 1): Mask {
  const out: Mask = new Set();
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1] as readonly [number, number];
    const [bx, by] = points[i] as readonly [number, number];
    for (const p of stroke(ax, ay, bx, by, width)) out.add(p);
  }
  return out;
}

function union(...masks: Mask[]): Mask {
  const out: Mask = new Set();
  for (const m of masks) for (const p of m) out.add(p);
  return out;
}

function minus(a: Mask, b: Mask): Mask {
  return new Set([...a].filter((p) => !b.has(p)));
}

type Shade = "edge" | "sphere" | { facet: number };

/**
 * Paints a mask with a four-tone ramp lit from the top left. "edge": light on a
 * top/left border, shadow on a bottom/right border. "sphere": tone by distance
 * along the light diagonal from the mask's centre. facet: light left of x, base
 * right of it, shadow on the bottom/right border (gem faces).
 */
function paint(c: Canvas, mask: Mask, ramp: Ramp, shade: Shade = "edge"): void {
  const tones = ramp.map(hex) as [Rgba, Rgba, Rgba, Rgba];
  const has = (x: number, y: number) => mask.has(idx(x, y));
  let sx = 0;
  let sy = 0;
  let r = 0;
  if (shade === "sphere") {
    for (const p of mask) {
      sx += p % SIZE;
      sy += Math.floor(p / SIZE);
    }
    sx /= mask.size;
    sy /= mask.size;
    r = Math.sqrt(mask.size / Math.PI);
  }
  for (const p of mask) {
    const x = p % SIZE;
    const y = Math.floor(p / SIZE);
    const tl = !has(x - 1, y) || !has(x, y - 1);
    const br = !has(x + 1, y) || !has(x, y + 1);
    let tone = 1;
    if (shade === "sphere") {
      const d = (x - sx + (y - sy)) / (r * 1.3);
      tone = d < -0.5 ? 2 : d > 0.42 || br ? 0 : 1;
    } else if (shade === "edge") {
      tone = tl && !br ? 2 : br && !tl ? 0 : 1;
    } else {
      tone = br && x >= shade.facet ? 0 : x < shade.facet ? 2 : 1;
    }
    c[p] = { colour: tones[tone] as Rgba, shadow: tones[0] };
  }
}

/** Single pixels in one tone of a ramp (highlights, texture, insects). */
function dots(
  c: Canvas,
  points: readonly (readonly [number, number])[],
  colour: string,
  shadowOf?: string,
): void {
  for (const [x, y] of points) {
    if (inside(x, y)) {
      c[idx(x, y)] = { colour: hex(colour), shadow: hex(shadowOf ?? colour) };
    }
  }
}

/** Recolours already painted pixels (texture inside a shape), keeping their outline tint. */
function tint(c: Canvas, points: readonly (readonly [number, number])[], colour: string): void {
  for (const [x, y] of points) {
    const p = c[idx(x, y)];
    if (inside(x, y) && p) {
      c[idx(x, y)] = { colour: hex(colour), shadow: p.shadow };
    }
  }
}

function outline(c: Canvas): Rgba[] {
  const out: Rgba[] = c.map((p) => (p ? p.colour : ([0, 0, 0, 0] as Rgba)));
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (c[idx(x, y)]) continue;
      const near = (
        [
          [0, 1],
          [-1, 0],
          [1, 0],
          [0, -1],
        ] as const
      )
        .map(([dx, dy]) => {
          const nx = x + dx;
          const ny = y + dy;
          return nx >= 0 && ny >= 0 && nx < SIZE && ny < SIZE ? c[idx(nx, ny)] : null;
        })
        .find((p) => p);
      if (near) {
        out[idx(x, y)] = mix(near.shadow, OUTLINE, 0.72);
      }
    }
  }
  return out;
}

// Ramps (shadow, base, light, highlight) kept near the docs/ART.md anchors.
const PEAT: Ramp = ["#3b2418", "#5a3a26", "#76503a", "#9a6e4e"];
const PEAT_TOP: Ramp = ["#5a3a26", "#7a5538", "#94704e", "#b48d64"];
const SPROUT: Ramp = ["#2a7a34", "#46b04f", "#7fe07a", "#d2ffc0"];
const REED: Ramp = ["#3e5a1e", "#5f8a2a", "#8bb848", "#c8e88a"];
const CATTAIL: Ramp = ["#4a2a16", "#7a4a26", "#9e6a3c", "#c89466"];
const TWINE: Ramp = ["#8a6a3a", "#c9a46a", "#e8c88e", "#fff0c8"];
const BRASS: Ramp = ["#7a4f14", "#b8862a", "#e8bc4c", "#fff0a8"];
const SILK: Ramp = ["#6e2462", "#b0408a", "#de6fb2", "#ffc0e2"];
const SILK_END: Ramp = ["#8a3478", "#c9579f", "#f08cc6", "#ffd6ee"];
const ROCK: Ramp = ["#3a4252", "#5b6475", "#7d879a", "#a8b0c0"];
const GLOW: Ramp = ["#1b6f8a", "#2fb8d8", "#6aeaff", "#e0fcff"];
const COPPER: Ramp = ["#7a3416", "#b85a24", "#e08a4a", "#ffc79a"];
const WOOD: Ramp = ["#4a3020", "#7a5236", "#a07450", "#c89a70"];
const CORAL: Ramp = ["#a8324e", "#e0556f", "#ff8c9c", "#ffd0d6"];
const SAND: Ramp = ["#8a7046", "#c2a46a", "#e0c890", "#fff0c8"];
const SHELL: Ramp = ["#94566a", "#d48a98", "#f2b8b8", "#ffe4dc"];
const PEARL: Ramp = ["#8f98bc", "#d8ddf0", "#f4f6ff", "#ffffff"];
const STEM: Ramp = ["#3e4a1a", "#5e6e24", "#879a34", "#c0d070"];
const LEAF: Ramp = ["#1f6a2e", "#33a046", "#62d470", "#c4ffc0"];
const AMBER: Ramp = ["#8a4208", "#d07a14", "#f6aa2e", "#ffe08a"];
const SLATE: Ramp = ["#2e3a4e", "#4f5f78", "#7486a0", "#a8b8cc"];
const WOOL: Ramp = ["#a08a68", "#d8c4a0", "#f2e6cc", "#fffaf0"];

const ICONS: Record<string, (c: Canvas) => void> = {
  // A cut block of bog peat with a fresh sprout on top.
  peat: (c) => {
    paint(c, rect(2, 6, 10, 8), PEAT);
    paint(
      c,
      poly([
        [2, 6.5],
        [4.5, 3.5],
        [14, 3.5],
        [11.5, 6.5],
      ]),
      PEAT_TOP,
    );
    paint(
      c,
      poly([
        [12, 6],
        [14, 4],
        [14, 11],
        [12, 13.5],
      ]),
      [PEAT[0], PEAT[0], PEAT[1], PEAT[2]],
    );
    tint(
      c,
      [
        [3, 8],
        [4, 8],
        [7, 9],
        [8, 9],
        [9, 9],
        [4, 11],
        [5, 11],
        [8, 12],
        [9, 12],
        [10, 11],
      ],
      "#3b2418",
    );
    tint(
      c,
      [
        [6, 8],
        [10, 10],
        [3, 12],
      ],
      "#8a6040",
    );
    paint(
      c,
      path2(
        [
          [8, 4],
          [8, 2],
        ],
        1,
      ),
      SPROUT,
    );
    paint(
      c,
      poly([
        [8, 3],
        [5, 0.5],
        [6, 3.5],
      ]),
      SPROUT,
    );
    paint(
      c,
      poly([
        [8, 3],
        [11.5, 1],
        [10.5, 3.5],
      ]),
      SPROUT,
    );
    dots(c, [[6, 2]], SPROUT[3]);
  },
  // Three marsh reeds with cattail heads, tied with twine.
  reed: (c) => {
    paint(
      c,
      path2(
        [
          [4.5, 14],
          [4, 6],
        ],
        2,
      ),
      REED,
    );
    paint(
      c,
      path2(
        [
          [8, 14],
          [8, 5],
        ],
        2,
      ),
      REED,
    );
    paint(
      c,
      path2(
        [
          [11.5, 14],
          [12, 7],
        ],
        2,
      ),
      REED,
    );
    paint(
      c,
      path2(
        [
          [10, 11],
          [13.5, 4.5],
        ],
        1,
      ),
      REED,
    );
    paint(c, ellipse(4, 4, 1.4, 2.6), CATTAIL, "sphere");
    paint(c, ellipse(8, 3, 1.4, 2.6), CATTAIL, "sphere");
    paint(c, ellipse(12, 5, 1.4, 2.6), CATTAIL, "sphere");
    dots(
      c,
      [
        [3, 3],
        [7, 2],
        [11, 4],
      ],
      CATTAIL[3],
      CATTAIL[0],
    );
    paint(c, rect(3, 10, 11, 2), TWINE);
    dots(
      c,
      [
        [6, 10],
        [10, 10],
      ],
      TWINE[0],
    );
  },
  // A brass cog: eight teeth, a bevelled rim and an open hub.
  brass: (c) => {
    const teeth: Mask[] = [];
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      teeth.push(
        stroke(
          8 + 4 * Math.cos(a),
          8 + 4 * Math.sin(a),
          8 + 6.2 * Math.cos(a),
          8 + 6.2 * Math.sin(a),
          2.6,
        ),
      );
    }
    const body = minus(union(disc(8, 8, 4.6), ...teeth), disc(8, 8, 1.6));
    paint(c, body, BRASS, "sphere");
    const ring = minus(disc(8, 8, 3), disc(8, 8, 2.2));
    tint(
      c,
      [...ring]
        .filter((p) => (p % SIZE) + Math.floor(p / SIZE) >= 16)
        .map((p) => [p % SIZE, Math.floor(p / SIZE)] as [number, number]),
      BRASS[2],
    );
    tint(
      c,
      [...ring]
        .filter((p) => (p % SIZE) + Math.floor(p / SIZE) < 16)
        .map((p) => [p % SIZE, Math.floor(p / SIZE)] as [number, number]),
      BRASS[0],
    );
    dots(
      c,
      [
        [5, 5],
        [6, 4],
      ],
      BRASS[3],
      BRASS[0],
    );
  },
  // A rolled bolt of silk with its loose end draping down.
  silk: (c) => {
    paint(
      c,
      poly([
        [9.5, 9],
        [13.6, 11],
        [13, 14],
        [10, 12.5],
        [8, 13],
      ]),
      SILK,
    );
    paint(c, stroke(5, 10, 11, 4, 6.4), SILK);
    tint(
      c,
      [
        [7, 5],
        [8, 4],
        [9, 3],
        [10, 3],
      ],
      SILK[2],
    );
    tint(
      c,
      [
        [11, 8],
        [10, 9],
        [12, 6],
      ],
      SILK[0],
    );
    paint(c, disc(4.6, 10.4, 3.1), SILK_END);
    const end = minus(disc(4.6, 10.4, 2.1), disc(4.6, 10.4, 0.9));
    tint(
      c,
      [...end].map((p) => [p % SIZE, Math.floor(p / SIZE)] as [number, number]),
      SILK[0],
    );
    dots(c, [[5, 10]], SILK[0]);
    dots(c, [[3, 9]], SILK_END[3], SILK[0]);
  },
  // A cluster of glowing cave crystals on a rock.
  crystal: (c) => {
    paint(
      c,
      poly([
        [3, 4.5],
        [5.5, 6],
        [6.5, 12],
        [3, 12],
      ]),
      GLOW,
      { facet: 5 },
    );
    paint(
      c,
      poly([
        [13.5, 6],
        [12.5, 12],
        [9.5, 12],
        [11, 7],
      ]),
      GLOW,
      { facet: 12 },
    );
    paint(
      c,
      poly([
        [8, 0.6],
        [10.6, 4],
        [10, 12],
        [6, 12],
        [5.4, 4],
      ]),
      GLOW,
      { facet: 8 },
    );
    paint(c, ellipse(8, 12.6, 6.4, 2), ROCK);
    dots(
      c,
      [
        [7, 3],
        [6, 5],
        [4, 7],
      ],
      GLOW[3],
      GLOW[0],
    );
    dots(
      c,
      [
        [5, 13],
        [10, 13],
      ],
      ROCK[0],
    );
  },
  // A wooden spool wound with copper wire and a loose end.
  wire: (c) => {
    paint(c, rect(4, 4, 8, 9), COPPER);
    for (let y = 4; y <= 12; y++) {
      const row: [number, number][] = [];
      for (let x = 4; x <= 11; x++) row.push([x, y]);
      tint(c, row, y % 2 === 0 ? (y < 8 ? COPPER[3] : COPPER[2]) : y < 9 ? COPPER[1] : COPPER[0]);
    }
    paint(c, ellipse(3, 8, 1.5, 6), WOOD);
    paint(c, ellipse(12.6, 8, 1.5, 6), WOOD);
    dots(c, [[3, 8]], WOOD[0]);
    paint(
      c,
      path2(
        [
          [8, 12],
          [9, 14],
          [13, 14],
        ],
        1,
      ),
      COPPER,
    );
  },
  // A branching pink coral on a tuft of sand.
  coral: (c) => {
    const trunk = path2(
      [
        [8, 13],
        [8, 8],
        [5, 5],
        [4.5, 2.5],
      ],
      2,
    );
    const right = path2(
      [
        [8, 10],
        [11, 6.5],
        [11.5, 2.5],
      ],
      2,
    );
    const twig = union(
      path2(
        [
          [8, 8],
          [8, 4],
        ],
        2,
      ),
      path2(
        [
          [5, 6],
          [2.5, 4],
        ],
        2,
      ),
      path2(
        [
          [11, 7],
          [13.5, 5.5],
        ],
        1.6,
      ),
    );
    paint(c, union(trunk, right, twig), CORAL);
    paint(c, union(disc(4.5, 2, 1.2), disc(11.5, 2, 1.2), disc(8, 3.6, 1.2)), CORAL, "sphere");
    dots(
      c,
      [
        [4, 2],
        [11, 2],
        [7, 3],
      ],
      CORAL[3],
      CORAL[0],
    );
    paint(c, ellipse(8, 13.6, 5.5, 1.3), SAND);
  },
  // An open clam holding a pearl.
  pearl: (c) => {
    paint(
      c,
      poly([
        [2, 7],
        [4, 2.5],
        [8, 1],
        [12, 2.5],
        [14, 7],
      ]),
      SHELL,
    );
    tint(
      c,
      [
        [5, 4],
        [5, 5],
        [8, 3],
        [8, 4],
        [11, 4],
        [11, 5],
      ],
      SHELL[0],
    );
    paint(
      c,
      maskOf((x, y) => y >= 9 && ((x - 8) / 6.3) ** 2 + ((y - 9) / 5) ** 2 <= 1.05),
      SHELL,
    );
    tint(
      c,
      [
        [5, 11],
        [5, 12],
        [8, 12],
        [8, 13],
        [11, 11],
        [11, 12],
      ],
      SHELL[0],
    );
    paint(c, disc(8, 8.4, 2.6), PEARL, "sphere");
    dots(c, [[7, 7]], PEARL[3], PEARL[0]);
  },
  // A curling jungle vine with three leaves.
  vine: (c) => {
    paint(
      c,
      path2(
        [
          [2, 14],
          [4, 10],
          [8, 9],
          [10, 6],
          [10.5, 3],
          [12.5, 2],
          [13.5, 4],
          [12, 5],
        ],
        1.6,
      ),
      STEM,
    );
    paint(
      c,
      poly([
        [4, 10],
        [1, 8],
        [2, 5.5],
        [5, 7],
      ]),
      LEAF,
    );
    paint(
      c,
      poly([
        [8, 9],
        [10.5, 11],
        [13.5, 10.5],
        [11, 8],
      ]),
      LEAF,
    );
    paint(
      c,
      poly([
        [10, 6],
        [6.5, 6],
        [5, 3],
        [8.5, 3.5],
      ]),
      LEAF,
    );
    dots(
      c,
      [
        [2, 6],
        [11, 9],
        [6, 4],
      ],
      LEAF[3],
      LEAF[0],
    );
  },
  // A honey-coloured amber nugget with an insect inside.
  amber: (c) => {
    paint(
      c,
      poly([
        [3, 6],
        [6, 2],
        [11, 2.5],
        [14, 7],
        [12.5, 12.5],
        [7, 14],
        [2.5, 11],
      ]),
      AMBER,
      "sphere",
    );
    // A small winged fly trapped inside: pale wings, dark body, head and legs.
    dots(
      c,
      [
        [6, 7],
        [7, 7],
        [9, 7],
        [10, 7],
        [6, 8],
        [7, 8],
        [9, 8],
        [10, 8],
      ],
      "#fff0c0",
      AMBER[0],
    );
    dots(
      c,
      [
        [8, 6],
        [8, 7],
        [8, 8],
        [8, 9],
        [7, 10],
        [9, 10],
      ],
      "#4a2204",
    );
    dots(
      c,
      [
        [5, 4],
        [6, 4],
        [4, 5],
      ],
      AMBER[3],
      AMBER[0],
    );
  },
  // Three stacked slabs of highland slate, the top one chipped.
  slate: (c) => {
    paint(
      c,
      poly([
        [1.5, 11],
        [12, 10.5],
        [14.5, 11.5],
        [13.5, 14.5],
        [1.5, 14.5],
      ]),
      SLATE,
    );
    paint(
      c,
      poly([
        [3, 7.5],
        [13.5, 7],
        [12.5, 10.5],
        [2.5, 10.5],
      ]),
      SLATE,
    );
    paint(
      c,
      poly([
        [4, 3.5],
        [9, 3],
        [12.5, 4.5],
        [11.5, 7],
        [4, 7],
      ]),
      SLATE,
    );
    tint(
      c,
      [
        [6, 12],
        [7, 12],
        [10, 13],
        [7, 9],
        [8, 9],
        [6, 5],
        [9, 5],
      ],
      SLATE[0],
    );
    dots(
      c,
      [
        [5, 4],
        [4, 8],
        [2, 11],
      ],
      SLATE[3],
      SLATE[0],
    );
  },
  // A ball of highland wool with a loose strand.
  wool: (c) => {
    paint(c, disc(7.5, 7.5, 5.6), WOOL, "sphere");
    paint(
      c,
      path2(
        [
          [11, 11],
          [12, 13],
          [14, 14],
        ],
        1,
      ),
      WOOL,
    );
    for (const [x, y] of [
      [4, 6],
      [5, 5],
      [6, 4],
      [7, 3],
      [5, 9],
      [6, 8],
      [7, 7],
      [8, 6],
      [9, 5],
      [10, 4],
      [7, 11],
      [8, 10],
      [9, 9],
      [10, 8],
      [11, 7],
      [12, 6],
    ] as const) {
      tint(c, [[x, y]], WOOL[0]);
    }
    dots(
      c,
      [
        [5, 3],
        [4, 4],
      ],
      WOOL[3],
      WOOL[0],
    );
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
function encodePng(pixels: Rgba[]): Buffer {
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  for (let y = 0; y < SIZE; y++) {
    raw[y * (SIZE * 4 + 1)] = 0;
    for (let x = 0; x < SIZE; x++) {
      raw.set(pixels[idx(x, y)] as Rgba, y * (SIZE * 4 + 1) + 1 + x * 4);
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
const data = JSON.parse(readFileSync(path.join(root, "data/materials.json"), "utf8")) as {
  materials: { id: string }[];
};
const out = path.join(root, "extension/public/art/materials");
mkdirSync(out, { recursive: true });
for (const { id } of data.materials) {
  const paintIcon = ICONS[id];
  if (!paintIcon) {
    throw new Error(`no icon painter for material ${id}`);
  }
  const c: Canvas = Array.from({ length: SIZE * SIZE }, () => null);
  paintIcon(c);
  writeFileSync(path.join(out, `${id}.png`), encodePng(outline(c)));
}
console.log(`wrote ${data.materials.length} material icons to ${path.relative(root, out)}`);
