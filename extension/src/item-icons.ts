import type { ItemId } from "@wildweb/shared";
import type { PixelIcon } from "./pixel-icons";

// Held item icons (ADR-0070): one 16x16 pixel-art icon per held item in
// data/items.json (ADR-0116), drawn in code in the style of the forage material
// icons (ADR-0068) and battle status icons (ADR-0065). Each icon is a few masks,
// each painted with a four-tone ramp lit from the top left (light on top/left
// edges, shadow on bottom/right, optional sphere shading), then every empty
// pixel touching paint becomes a dark outline tinted by the colour it touches
// (never pure black). Paint stays inside 1..14 so the outline fits the cell.
// The result is a PixelIcon grid, so `iconCanvas` from pixel-icons.ts draws it
// at any integer scale; UI reads ITEM_ICONS by item id.

export const ITEM_ICON_SIZE = 16;

const SIZE = ITEM_ICON_SIZE;
type Rgb = [number, number, number];
/** shadow, base, light, highlight */
type Ramp = readonly [string, string, string, string];
type Pixel = { colour: string; shadow: string };
type Canvas = (Pixel | null)[];
type Mask = Set<number>;
type Pt = readonly [number, number];

const OUTLINE: Rgb = [0x1a, 0x16, 0x26];

function rgb(value: string): Rgb {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hexOf([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** The outline colour beside a pixel whose ramp shadow is `shadow`. */
function outlineOf(shadow: string): string {
  const s = rgb(shadow);
  return hexOf(s.map((c, i) => Math.round(c + ((OUTLINE[i] as number) - c) * 0.72)) as Rgb);
}

const idx = (x: number, y: number) => y * SIZE + x;
const inside = (x: number, y: number) => x >= 1 && y >= 1 && x < SIZE - 1 && y < SIZE - 1;

function maskOf(test: (x: number, y: number) => boolean): Mask {
  const m: Mask = new Set();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (inside(x, y) && test(x, y)) m.add(idx(x, y));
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
function poly(points: readonly Pt[]): Mask {
  return maskOf((x, y) => {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i] as Pt;
      const [xj, yj] = points[j] as Pt;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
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
function path(points: readonly Pt[], width = 1): Mask {
  const out: Mask = new Set();
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1] as Pt;
    const [bx, by] = points[i] as Pt;
    for (const p of stroke(ax, ay, bx, by, width)) out.add(p);
  }
  return out;
}

function minus(a: Mask, b: Mask): Mask {
  return new Set([...a].filter((p) => !b.has(p)));
}

function union(...masks: Mask[]): Mask {
  const out: Mask = new Set();
  for (const m of masks) for (const p of m) out.add(p);
  return out;
}

type Shade = "edge" | "sphere" | "flat";

/**
 * Paints a mask with a four-tone ramp lit from the top left. "edge": light on a
 * top/left border, shadow on a bottom/right border. "sphere": tone by distance
 * along the light diagonal from the mask's centre. "flat": base tone only.
 */
function paint(c: Canvas, mask: Mask, ramp: Ramp, shade: Shade = "edge"): void {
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
    }
    c[p] = { colour: ramp[tone] as string, shadow: ramp[0] };
  }
}

/** Single pixels in one colour (highlights, carvings, seeds). */
function dots(c: Canvas, points: readonly Pt[], colour: string, shadowOf?: string): void {
  for (const [x, y] of points) {
    if (inside(x, y)) c[idx(x, y)] = { colour, shadow: shadowOf ?? colour };
  }
}

/** Recolours already painted pixels, keeping their outline tint. */
function tint(c: Canvas, points: readonly Pt[], colour: string): void {
  for (const [x, y] of points) {
    const p = c[idx(x, y)];
    if (inside(x, y) && p) c[idx(x, y)] = { colour, shadow: p.shadow };
  }
}

/** Recolours every painted pixel of a mask. */
function tintMask(c: Canvas, mask: Mask, colour: string): void {
  tint(
    c,
    [...mask].map((p) => [p % SIZE, Math.floor(p / SIZE)] as const),
    colour,
  );
}

// Ramps (shadow, base, light, highlight), near the docs/ART.md anchors and the
// type colours in data/types.json.
const WOOD: Ramp = ["#4a3020", "#7a5236", "#a07450", "#c89a70"];
const BARK: Ramp = ["#3a2618", "#5e3e28", "#82583a", "#a87a52"];
const STEEL: Ramp = ["#3d4454", "#5f6a80", "#9aa4b6", "#d4dae4"];
const BRASS: Ramp = ["#7a4f14", "#b8862a", "#e8bc4c", "#fff0a8"];
const TWINE: Ramp = ["#8a6a3a", "#c9a46a", "#e8c88e", "#fff0c8"];
const GOURD: Ramp = ["#8a4208", "#d07a14", "#f6aa2e", "#ffe08a"];
const GOURD_NECK: Ramp = ["#7a5a14", "#b89028", "#dcc050", "#fff0a0"];
const CORK: Ramp = ["#4a2a10", "#7a4a1a", "#b27a3a", "#e8c08a"];
const FEATHER: Ramp = ["#3c80b8", "#72c0e8", "#b8ecff", "#f2feff"];
const QUILL: Ramp = ["#8a7a58", "#c8b890", "#f4ecd8", "#ffffff"];
const SILK: Ramp = ["#6e2462", "#b0408a", "#de6fb2", "#ffc0e2"];
const TEAL: Ramp = ["#106058", "#1d9a90", "#36d6bf", "#b8fff2"];
const SILVER: Ramp = ["#5b6a8a", "#8ea3c0", "#c9d8e8", "#f4f7fb"];
const AUTUMN: Ramp = ["#8a2a10", "#dd4c13", "#fc9509", "#fcdf30"];
const SHELL: Ramp = ["#94566a", "#d48a98", "#f2b8b8", "#ffe4dc"];
const STORM_STONE: Ramp = ["#2e2a4a", "#4a4470", "#6e66a0", "#a49ccc"];
const SPARK: Ramp = ["#9a5e0a", "#e0a010", "#fcdf30", "#fffbd0"];
const MAGMA: Ramp = ["#3a1c18", "#5e2c22", "#84402c", "#a85a3a"];
const FLAME: Ramp = ["#8a2a10", "#dd4c13", "#fc9509", "#fcdf30"];
const RAIN_STONE: Ramp = ["#1a3a6a", "#2a5aa0", "#4a86d0", "#8ab8f0"];
const WATER: Ramp = ["#1a3a80", "#4aa3ff", "#bfe6ff", "#ffffff"];
const ICE: Ramp = ["#3c80b8", "#72c0e8", "#b8ecff", "#f2feff"];
const SNOW: Ramp = ["#8a9ab8", "#d6e2f0", "#ffffff", "#ffffff"];
const GLASS: Ramp = ["#4b5f94", "#7d95c8", "#bcd0f0", "#f4f7fb"];
const AZURE: Ramp = ["#1a3274", "#2a56b8", "#4a8cf0", "#c8e4ff"];
const GOLD: Ramp = ["#7a520a", "#c98a12", "#ffc93c", "#fff3b0"];
const BONE: Ramp = ["#8a7a58", "#c8b890", "#f4ecd8", "#ffffff"];
const LEATHER: Ramp = ["#4a2a16", "#7a4a26", "#a06a3c", "#c89466"];
const BERRY: Ramp = ["#6a1020", "#b02030", "#f04848", "#ffb0a0"];
const STONE: Ramp = ["#3a4252", "#5b6475", "#7d879a", "#a8b0c0"];
const STONE_WARM: Ramp = ["#4a4038", "#6e6458", "#948878", "#bab0a0"];
const CLOVER: Ramp = ["#1f6a2e", "#33a046", "#62d470", "#c4ffc0"];
const STEM: Ramp = ["#3e4a1a", "#5e6e24", "#879a34", "#c0d070"];
const RIBBON: Ramp = ["#701e48", "#b83a78", "#f070a8", "#ffc8e0"];
const SLATE: Ramp = ["#2e3a4e", "#4f5f78", "#7486a0", "#a8b8cc"];
const MOSS: Ramp = ["#2f5a2a", "#4a8a3a", "#76b858", "#b0e090"];

/** One type's totem: the carved post's ramp and the emblem's ramp. */
type TotemRamps = { post: Ramp; emblem: Ramp };

const TOTEM: Record<string, TotemRamps> = {
  mire: {
    post: ["#3a2a3a", "#5a425a", "#7b5e7b", "#a084a0"],
    emblem: ["#5a3e5a", "#9a74a0", "#c8a0d0", "#f0d8f8"],
  },
  storm: { post: STORM_STONE, emblem: SPARK },
  gilt: { post: ["#3e2a14", "#5e4022", "#805a32", "#a87a48"], emblem: GOLD },
  ember: { post: MAGMA, emblem: FLAME },
  crystal: { post: ["#1a4a66", "#1f6a8a", "#2f90b0", "#5ab8d0"], emblem: ICE },
  circuit: {
    post: ["#2a2050", "#40327a", "#5a48a8", "#8a6cf0"],
    emblem: ["#1d5a4a", "#2f9a7a", "#4fe0b0", "#c0fff0"],
  },
  tide: { post: RAIN_STONE, emblem: WATER },
  mind: {
    post: ["#4a1a34", "#7a2a54", "#a83a72", "#d94f8a"],
    emblem: ["#8a2a5a", "#e070a8", "#ffc0e0", "#ffffff"],
  },
  verdant: { post: WOOD, emblem: CLOVER },
  feral: { post: ["#3a2010", "#6a3a1a", "#8a5226", "#b8692e"], emblem: BONE },
  gale: {
    post: ["#3e4a2e", "#5e6e44", "#86986a", "#b5c99a"],
    emblem: ["#7a8aa0", "#c8d6e4", "#f0f6fc", "#ffffff"],
  },
  frost: { post: SLATE, emblem: ICE },
};

/**
 * A totem: a carved post with a face and a wider foot, crowned with the type's
 * emblem. The post sits at x 5..10, y 8..14; the emblem fills y 1..7.
 */
function totem(c: Canvas, type: string, emblem: (c: Canvas, e: Ramp) => void): void {
  const r = TOTEM[type] as TotemRamps;
  paint(c, union(rect(5, 8, 6, 6), rect(4, 13, 8, 2)), r.post);
  // Carved brow band, eyes and mouth in the post's shadow tone.
  tint(
    c,
    [
      [5, 9],
      [6, 9],
      [7, 9],
      [8, 9],
      [9, 9],
    ],
    r.post[3],
  );
  dots(
    c,
    [
      [6, 10],
      [9, 10],
    ],
    r.post[0],
  );
  tint(
    c,
    [
      [7, 12],
      [8, 12],
    ],
    r.post[0],
  );
  emblem(c, r.emblem);
}

const PAINTERS: Readonly<Record<ItemId, (c: Canvas) => void>> = {
  // Mire: three bog bubbles rising off the post.
  "mire-totem": (c) =>
    totem(c, "mire", (c, e) => {
      paint(c, disc(6.5, 5, 3), e, "sphere");
      paint(c, disc(11.5, 2.5, 1.7), e, "sphere");
      dots(
        c,
        [
          [5, 3],
          [5, 4],
          [6, 3],
          [11, 2],
        ],
        e[3],
        e[0],
      );
      dots(
        c,
        [
          [8, 6],
          [7, 7],
        ],
        e[0],
      );
    }),
  // Storm: a zig-zag lightning bolt.
  "storm-totem": (c) =>
    totem(c, "storm", (c, e) => {
      paint(
        c,
        poly([
          [7, 0.5],
          [12.5, 0.5],
          [9.5, 3.2],
          [12.5, 3.2],
          [5.5, 9],
          [7.5, 5],
          [4, 5],
        ]),
        e,
      );
      dots(
        c,
        [
          [8, 1],
          [7, 3],
        ],
        e[3],
        e[0],
      );
    }),
  // Gilt: a gold coin with an inner rim.
  "gilt-totem": (c) =>
    totem(c, "gilt", (c, e) => {
      paint(c, disc(7.5, 4.5, 3.6), e, "sphere");
      tint(
        c,
        [
          [6, 3],
          [7, 3],
          [8, 3],
          [6, 4],
          [6, 5],
          [7, 6],
          [8, 6],
          [9, 4],
          [9, 5],
        ],
        e[1],
      );
      dots(
        c,
        [
          [7, 4],
          [8, 4],
          [7, 5],
          [8, 5],
        ],
        e[2],
        e[0],
      );
      dots(c, [[6, 2]], e[3], e[0]);
    }),
  // Ember: a flame rising off the post.
  "ember-totem": (c) =>
    totem(c, "ember", (c, e) => {
      paint(
        c,
        union(
          disc(7.5, 5.5, 3),
          poly([
            [4.5, 5],
            [7.8, 0.5],
            [10.5, 5],
          ]),
          poly([
            [9, 4],
            [11.5, 1.5],
            [10.5, 6],
          ]),
        ),
        e,
      );
      dots(
        c,
        [
          [7, 5],
          [8, 5],
          [7, 6],
          [8, 6],
          [7, 4],
        ],
        e[3],
        e[0],
      );
    }),
  // Crystal: a tall faceted diamond.
  "crystal-totem": (c) =>
    totem(c, "crystal", (c, e) => {
      paint(
        c,
        poly([
          [7.5, 0.5],
          [11, 4],
          [7.5, 8.5],
          [4, 4],
        ]),
        e,
      );
      tint(
        c,
        [
          [8, 2],
          [8, 3],
          [9, 3],
          [8, 4],
          [9, 4],
          [10, 4],
          [8, 5],
          [9, 5],
          [8, 6],
        ],
        e[1],
      );
      dots(
        c,
        [
          [6, 3],
          [7, 2],
        ],
        e[3],
        e[0],
      );
    }),
  // Circuit: a chip with pins and a lit core.
  "circuit-totem": (c) =>
    totem(c, "circuit", (c, e) => {
      paint(c, rect(5, 2, 6, 5), e);
      for (const y of [3, 5]) {
        dots(
          c,
          [
            [3, y],
            [4, y],
            [11, y],
            [12, y],
          ],
          e[1],
          e[0],
        );
      }
      for (const x of [6, 9]) dots(c, [[x, 1]], e[1], e[0]);
      dots(
        c,
        [
          [7, 4],
          [8, 4],
        ],
        e[3],
        e[0],
      );
      tint(
        c,
        [
          [7, 3],
          [8, 3],
          [7, 5],
          [8, 5],
        ],
        e[0],
      );
    }),
  // Tide: two rows of scalloped waves.
  "tide-totem": (c) =>
    totem(c, "tide", (c, e) => {
      const rows = [
        "...###...###..",
        "..#####.#####.",
        ".##...###...##",
        "..............",
        ".###...###....",
        "#####.#####...",
        "#...###...###.",
      ];
      const wave = maskOf((x, y) => rows[y - 1]?.[x - 1] === "#");
      paint(c, wave, e);
      dots(
        c,
        [
          [4, 1],
          [10, 1],
          [2, 5],
          [8, 5],
        ],
        e[3],
        e[0],
      );
    }),
  // Mind: a staring, almond-shaped eye.
  "mind-totem": (c) =>
    totem(c, "mind", (c, e) => {
      paint(
        c,
        poly([
          [1.5, 4.5],
          [4.5, 1.5],
          [10.5, 1.5],
          [13.5, 4.5],
          [10.5, 7.5],
          [4.5, 7.5],
        ]),
        e,
      );
      paint(c, disc(7.5, 4.5, 2.1), ["#2a1040", "#4a2a8a", "#7a5ad0", "#c0b0ff"], "sphere");
      dots(
        c,
        [
          [7, 4],
          [8, 4],
          [7, 5],
          [8, 5],
        ],
        "#2a1040",
      );
      dots(c, [[7, 4]], "#ffffff", "#4a2a8a");
    }),
  // Verdant: a broad leaf with a midrib.
  "verdant-totem": (c) =>
    totem(c, "verdant", (c, e) => {
      paint(
        c,
        poly([
          [3, 7.5],
          [4, 3],
          [8, 1],
          [12.5, 0.8],
          [11.5, 5],
          [8, 7.5],
        ]),
        e,
      );
      tint(
        c,
        [
          [4, 7],
          [5, 6],
          [6, 5],
          [7, 4],
          [8, 3],
          [9, 3],
          [10, 2],
        ],
        e[0],
      );
    }),
  // Feral: three raking claws.
  "feral-totem": (c) =>
    totem(c, "feral", (c, e) => {
      for (const x of [3.5, 7, 10.5]) {
        paint(
          c,
          poly([
            [x - 1.2, 7.5],
            [x + 1.2, 7.5],
            [x + 2.2, 1],
            [x + 1.2, 1.6],
          ]),
          e,
        );
      }
    }),
  // Gale: a whirlwind funnel, wide at the top.
  "gale-totem": (c) =>
    totem(c, "gale", (c, e) => {
      paint(
        c,
        path(
          [
            [2, 1],
            [12, 1],
          ],
          1.2,
        ),
        e,
      );
      paint(
        c,
        path(
          [
            [4, 3],
            [12, 3],
          ],
          1.2,
        ),
        e,
      );
      paint(
        c,
        path(
          [
            [5, 5],
            [10, 5],
          ],
          1.2,
        ),
        e,
      );
      paint(
        c,
        path(
          [
            [7, 7],
            [9, 7],
          ],
          1.2,
        ),
        e,
      );
      dots(
        c,
        [
          [2, 1],
          [4, 3],
          [5, 5],
        ],
        e[3],
        e[0],
      );
      dots(
        c,
        [
          [12, 1],
          [12, 3],
          [10, 5],
        ],
        e[0],
      );
    }),
  // Frost: a six-armed snowflake.
  "frost-totem": (c) =>
    totem(c, "frost", (c, e) => {
      paint(
        c,
        union(
          stroke(7.5, 0.6, 7.5, 7.4, 1),
          stroke(4.5, 2, 10.5, 6, 1),
          stroke(4.5, 6, 10.5, 2, 1),
        ),
        e,
      );
      dots(
        c,
        [
          [6, 1],
          [9, 1],
          [7, 4],
          [8, 4],
        ],
        e[3],
        e[0],
      );
      dots(
        c,
        [
          [3, 4],
          [12, 4],
        ],
        e[1],
        e[0],
      );
    }),

  // A calabash gourd with a cork stopper and a twine strap.
  "stamina-gourd": (c) => {
    paint(c, disc(7.5, 10, 4.3), GOURD, "sphere");
    paint(c, ellipse(7.5, 5.2, 2.4, 2.1), GOURD_NECK, "sphere");
    paint(c, rect(6, 1, 3, 2), CORK);
    paint(
      c,
      path(
        [
          [3, 9],
          [5, 6],
          [7, 7],
          [10, 6],
          [12, 9],
        ],
        1,
      ),
      TWINE,
    );
    dots(
      c,
      [
        [5, 9],
        [6, 8],
      ],
      GOURD[3],
      GOURD[0],
    );
  },
  // A long blue feather on a slant, with a pale quill.
  "swift-feather": (c) => {
    paint(
      c,
      poly([
        [13.5, 1],
        [11, 1.5],
        [6, 5],
        [3.5, 9.5],
        [4.5, 10.5],
        [9, 9],
        [12.5, 5],
      ]),
      FEATHER,
    );
    paint(
      c,
      path(
        [
          [2, 13],
          [12.5, 2],
        ],
        1,
      ),
      QUILL,
      "flat",
    );
    tint(
      c,
      [
        [6, 7],
        [9, 4],
        [10, 6],
      ],
      FEATHER[0],
    );
    dots(c, [[11, 2]], FEATHER[3], FEATHER[0]);
  },
  // A slab of bark bound by an iron band with rivets.
  "iron-bark": (c) => {
    paint(
      c,
      poly([
        [3, 2],
        [12, 1.5],
        [13, 13.5],
        [2.5, 14],
      ]),
      BARK,
    );
    tint(
      c,
      [
        [5, 3],
        [5, 4],
        [5, 5],
        [9, 3],
        [9, 4],
        [7, 11],
        [7, 12],
        [11, 11],
        [11, 12],
        [4, 12],
      ],
      BARK[0],
    );
    tint(
      c,
      [
        [6, 3],
        [10, 3],
        [8, 11],
        [12, 12],
      ],
      BARK[3],
    );
    paint(c, rect(2, 6, 12, 3), STEEL);
    dots(
      c,
      [
        [4, 7],
        [8, 7],
        [11, 7],
      ],
      STEEL[3],
      STEEL[0],
    );
  },
  // A sheer silk veil hanging from a brass rod, folds and a scalloped hem.
  "silk-veil": (c) => {
    paint(
      c,
      path(
        [
          [1.5, 2],
          [13.5, 2],
        ],
        1.2,
      ),
      BRASS,
    );
    const cloth = minus(
      poly([
        [3, 2.5],
        [12, 2.5],
        [13.5, 13.5],
        [1.5, 13.5],
      ]),
      union(...[3, 6.5, 10].map((x) => disc(x + 1, 14.4, 1))),
    );
    paint(c, cloth, SILK);
    for (const x of [4, 7, 10]) {
      tintMask(c, stroke(x, 3, x + (x - 7) * 0.25, 12, 1), SILK[0]);
      tintMask(c, stroke(x + 1, 4, x + 1 + (x - 7) * 0.25, 12, 1), SILK[3]);
    }
    dots(
      c,
      [
        [2, 1],
        [13, 1],
      ],
      BRASS[2],
      BRASS[0],
    );
  },
  // A teal pendant on a cord loop with a white droplet.
  "cleansing-charm": (c) => {
    paint(
      c,
      path(
        [
          [4, 6],
          [5, 2],
          [7.5, 1],
          [10, 2],
          [11, 6],
        ],
        1,
      ),
      TWINE,
      "flat",
    );
    paint(
      c,
      poly([
        [7.5, 5],
        [12, 8],
        [12, 11],
        [7.5, 14],
        [3, 11],
        [3, 8],
      ]),
      TEAL,
    );
    paint(c, union(disc(7.5, 10.5, 1.3), rect(7, 8, 1, 2)), SILVER);
    dots(c, [[7, 10]], SILVER[3], SILVER[0]);
    dots(c, [[5, 8]], TEAL[3], TEAL[0]);
  },
  // A single autumn leaf on a stem.
  "last-leaf": (c) => {
    paint(
      c,
      poly([
        [3, 12],
        [2.5, 7],
        [5, 3],
        [10, 1],
        [13.5, 1],
        [13, 5],
        [11, 10],
        [7, 12.5],
      ]),
      AUTUMN,
    );
    paint(
      c,
      path(
        [
          [1.5, 14],
          [4, 11],
        ],
        1,
      ),
      STEM,
      "flat",
    );
    tint(
      c,
      [
        [5, 10],
        [6, 9],
        [7, 8],
        [8, 6],
        [9, 5],
        [10, 4],
        [11, 3],
        [12, 2],
      ],
      AUTUMN[0],
    );
    tint(
      c,
      [
        [6, 7],
        [5, 7],
        [9, 8],
        [10, 7],
      ],
      AUTUMN[0],
    );
    dots(
      c,
      [
        [5, 4],
        [4, 5],
      ],
      AUTUMN[3],
      AUTUMN[0],
    );
  },
  // A ridged pink shell shaped into a bell, with a clapper.
  "shell-bell": (c) => {
    paint(c, rect(7, 1, 2, 2), BRASS);
    paint(
      c,
      poly([
        [5, 3],
        [10, 3],
        [12, 9],
        [13.5, 12],
        [1.5, 12],
        [3, 9],
      ]),
      SHELL,
    );
    for (const [x0, x1] of [
      [6, 4],
      [9, 11],
    ] as const) {
      tint(
        c,
        [
          [x0, 4],
          [Math.round((x0 * 2 + x1) / 3), 7],
          [Math.round((x0 + 2 * x1) / 3), 9],
        ],
        SHELL[0],
      );
    }
    tint(
      c,
      [
        [7, 5],
        [7, 6],
        [7, 7],
        [7, 8],
      ],
      SHELL[3],
    );
    paint(c, disc(7.5, 13.2, 1), BRASS);
  },
  // A dark violet egg-stone with a yellow bolt cut into it.
  "storm-stone": (c) => {
    paint(c, ellipse(7.5, 7.8, 4.6, 6), STORM_STONE, "sphere");
    paint(
      c,
      poly([
        [8.5, 2.5],
        [10.5, 2.5],
        [8.5, 6.5],
        [10.5, 6.5],
        [6, 13],
        [7, 8.5],
        [5.5, 8.5],
      ]),
      SPARK,
    );
  },
  // A round cinder stone with glowing orange cracks.
  "heat-stone": (c) => {
    paint(
      c,
      poly([
        [5, 3],
        [11, 2.5],
        [14, 7],
        [12.5, 12.5],
        [6, 13.5],
        [2, 10],
        [2, 6],
      ]),
      MAGMA,
    );
    paint(
      c,
      path(
        [
          [4, 6],
          [7, 7],
          [8, 10],
          [11, 11],
        ],
        1,
      ),
      FLAME,
      "flat",
    );
    paint(
      c,
      path(
        [
          [7, 7],
          [10, 5],
          [12, 5],
        ],
        1,
      ),
      FLAME,
      "flat",
    );
    dots(
      c,
      [
        [7, 7],
        [8, 10],
      ],
      FLAME[3],
      FLAME[0],
    );
    dots(
      c,
      [
        [5, 4],
        [4, 5],
      ],
      MAGMA[3],
      MAGMA[0],
    );
  },
  // A blue drop-shaped stone with a pale droplet set in it.
  "rain-stone": (c) => {
    paint(
      c,
      union(
        disc(7.5, 9.5, 4.6),
        poly([
          [7.5, 0.5],
          [12, 8],
          [3, 8],
        ]),
      ),
      RAIN_STONE,
      "sphere",
    );
    paint(
      c,
      union(
        disc(7.5, 10, 1.8),
        poly([
          [7.5, 5.5],
          [9.3, 9.5],
          [5.7, 9.5],
        ]),
      ),
      WATER,
    );
    dots(c, [[7, 9]], WATER[3], WATER[0]);
  },
  // A six-sided ice stone with a snowflake frosted into it.
  "snow-stone": (c) => {
    paint(
      c,
      poly([
        [4.5, 1.5],
        [10.5, 1.5],
        [13.5, 7.5],
        [10.5, 13.5],
        [4.5, 13.5],
        [1.5, 7.5],
      ]),
      ICE,
    );
    paint(
      c,
      union(
        stroke(7.5, 4, 7.5, 11, 1),
        stroke(4.5, 5.5, 10.5, 9.5, 1),
        stroke(4.5, 9.5, 10.5, 5.5, 1),
      ),
      SNOW,
      "flat",
    );
    dots(
      c,
      [
        [5, 3],
        [4, 4],
      ],
      ICE[3],
      ICE[0],
    );
  },
  // A long jagged shard of mirror glass with bright reflection streaks.
  "mirror-shard": (c) => {
    paint(
      c,
      poly([
        [10.5, 0.5],
        [13.5, 2.5],
        [11, 8.5],
        [12, 10],
        [7, 14],
        [2.5, 12.5],
        [5.5, 8],
        [5, 6],
      ]),
      GLASS,
    );
    tint(
      c,
      [
        [10, 2],
        [9, 3],
        [8, 5],
        [7, 7],
        [6, 9],
      ],
      GLASS[3],
    );
    tint(
      c,
      [
        [11, 3],
        [10, 5],
        [9, 8],
        [8, 10],
        [7, 12],
      ],
      GLASS[2],
    );
    tint(
      c,
      [
        [4, 12],
        [5, 12],
        [10, 9],
      ],
      GLASS[0],
    );
  },
  // A blue banner hanging from a pole, a gold shield sewn on.
  "wardens-banner": (c) => {
    paint(c, rect(2, 1, 2, 14), WOOD);
    paint(c, rect(4, 1, 1, 1), GOLD);
    paint(
      c,
      poly([
        [4, 2],
        [13.5, 2],
        [13.5, 12],
        [8.75, 9.5],
        [4, 12],
      ]),
      AZURE,
    );
    paint(
      c,
      union(
        rect(7, 4, 4, 3),
        poly([
          [6.5, 7],
          [11.5, 7],
          [9, 9.5],
        ]),
      ),
      GOLD,
    );
  },
  // A curved war horn with brass bands and a strap.
  "siege-horn": (c) => {
    const horn = union(
      path(
        [
          [2, 12],
          [5, 12],
          [9, 10],
          [11.5, 7],
        ],
        2,
      ),
      ellipse(12, 4.5, 2.4, 3.2),
      path(
        [
          [10, 9],
          [11.5, 6],
        ],
        3,
      ),
    );
    paint(c, horn, BONE);
    dots(
      c,
      [
        [12, 3],
        [12, 4],
        [12, 5],
        [11, 4],
      ],
      BONE[0],
    );
    tintMask(c, new Set([...horn].filter((p) => [5, 9].includes(p % SIZE))), BRASS[1]);
    paint(
      c,
      path(
        [
          [3, 11],
          [5, 8],
          [9, 7],
        ],
        1,
      ),
      LEATHER,
      "flat",
    );
  },
  // A tied leather pouch with red berries spilling at the mouth.
  "berry-pouch": (c) => {
    paint(c, union(disc(7.5, 10, 4.3), rect(5, 5, 6, 3)), LEATHER, "sphere");
    paint(c, rect(4, 5, 8, 1), TWINE);
    paint(c, disc(5.5, 3, 1.4), BERRY, "sphere");
    paint(c, disc(9.5, 2.8, 1.4), BERRY, "sphere");
    paint(c, disc(7.5, 4, 1.2), BERRY, "sphere");
    dots(
      c,
      [
        [5, 2],
        [9, 2],
      ],
      BERRY[3],
      BERRY[0],
    );
    dots(c, [[7, 1]], CLOVER[2], CLOVER[0]);
    tint(
      c,
      [
        [6, 10],
        [9, 11],
        [7, 12],
      ],
      LEATHER[0],
    );
  },
  // Two round stone weights on a wooden bar.
  "training-weights": (c) => {
    paint(c, rect(1, 7, 14, 2), WOOD);
    for (const x of [3.5, 11.5]) {
      paint(c, ellipse(x, 7.5, 2, 5.6), STONE_WARM, "sphere");
      dots(
        c,
        [
          [Math.floor(x) - 1, 4],
          [Math.floor(x) - 1, 5],
        ],
        STONE_WARM[3],
        STONE_WARM[0],
      );
    }
  },
  // A four-leaf clover on a curved stem.
  "lucky-clover": (c) => {
    paint(
      c,
      path(
        [
          [7.5, 8],
          [9, 11],
          [11, 14],
        ],
        1,
      ),
      STEM,
      "flat",
    );
    for (const [x, y] of [
      [5, 4.5],
      [10, 4.5],
      [5, 9],
      [10, 9],
    ] as const) {
      paint(c, disc(x, y, 2.6), CLOVER, "sphere");
    }
    tint(
      c,
      [
        [7, 6],
        [8, 6],
        [7, 7],
        [8, 7],
        [6, 6],
        [9, 7],
      ],
      CLOVER[0],
    );
    dots(
      c,
      [
        [4, 3],
        [9, 3],
      ],
      CLOVER[3],
      CLOVER[0],
    );
  },
  // A cairn of balanced flat stones with a moss tuft: holding still.
  stillstone: (c) => {
    paint(c, ellipse(7.5, 12.5, 6, 1.6), STONE);
    paint(c, ellipse(7, 9.2, 4.6, 1.6), SLATE);
    paint(c, ellipse(8, 6.2, 3.4, 1.4), STONE);
    paint(c, ellipse(7.5, 3.4, 2.2, 1.3), SLATE);
    dots(
      c,
      [
        [4, 12],
        [3, 12],
        [9, 2],
      ],
      MOSS[2],
      MOSS[0],
    );
    dots(
      c,
      [
        [5, 9],
        [6, 6],
      ],
      SLATE[3],
      SLATE[0],
    );
  },
  // A pink ribbon tied in a bow, its tails trailing.
  "bond-ribbon": (c) => {
    const loops = union(
      poly([
        [7.5, 6],
        [2, 2],
        [1.5, 8.5],
      ]),
      poly([
        [7.5, 6],
        [13, 2],
        [13.5, 8.5],
      ]),
    );
    paint(c, loops, RIBBON);
    paint(
      c,
      path(
        [
          [7, 7],
          [4, 13.5],
        ],
        2,
      ),
      RIBBON,
    );
    paint(
      c,
      path(
        [
          [8, 7],
          [11, 13.5],
        ],
        2,
      ),
      RIBBON,
    );
    paint(c, rect(6, 5, 3, 3), BERRY);
    tint(
      c,
      [
        [4, 5],
        [11, 5],
      ],
      RIBBON[0],
    );
  },
};

const CHARS = "abcdefghijlmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** Outlines and packs a canvas into a PixelIcon. */
function finish(c: Canvas): PixelIcon {
  const colours: (string | null)[] = c.map((p) => p?.colour ?? null);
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
      if (near) colours[idx(x, y)] = outlineOf(near.shadow);
    }
  }
  const palette: Record<string, string> = {};
  const byColour = new Map<string, string>();
  const rows: string[] = [];
  for (let y = 0; y < SIZE; y++) {
    let row = "";
    for (let x = 0; x < SIZE; x++) {
      const colour = colours[idx(x, y)];
      if (!colour) {
        row += ".";
        continue;
      }
      let ch = byColour.get(colour);
      if (!ch) {
        ch = CHARS[byColour.size];
        if (!ch) throw new Error("item icon has too many colours");
        byColour.set(colour, ch);
        palette[ch] = colour;
      }
      row += ch;
    }
    rows.push(row);
  }
  return { width: SIZE, height: SIZE, rows, palette };
}

function draw(id: ItemId): PixelIcon {
  const c: Canvas = Array.from({ length: SIZE * SIZE }, () => null);
  PAINTERS[id](c);
  return finish(c);
}

/** One icon per held item id (draw with `iconCanvas` from pixel-icons.ts). */
export const ITEM_ICONS: Readonly<Record<ItemId, PixelIcon>> = Object.fromEntries(
  (Object.keys(PAINTERS) as ItemId[]).map((id) => [id, draw(id)]),
) as Record<ItemId, PixelIcon>;

/** The held item's icon, or undefined for an unknown id. */
export function itemIcon(id: string): PixelIcon | undefined {
  return (ITEM_ICONS as Readonly<Record<string, PixelIcon>>)[id];
}
