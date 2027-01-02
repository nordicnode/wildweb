// Stage-1 evolution look (task #33, Hark review on PR #304): pure pixel
// code with no DOM, so the preview sheet (extension/shots/preview-evolution.ts)
// and the battle replay paint exactly what the panel and Hub draw through
// creatureArt. See creature-art.ts for how it is wired into the renderer.

// --- Stage-1 evolution look (task #33, Hark review on PR #304) -------------
//
// An evolved creature must look evolved everywhere it is drawn. The genome
// itself never changes (rule 1: old genomes draw as they did); instead the
// shared renderer lays a render-time layer over the sprite keyed on
// `stage`/`evolution`: the sprite draws about a tenth larger (nearest
// neighbour, feet planted on the same ground line), a 1px rim in the branch's
// colours hugs the silhouette (highlight top-left, shadow bottom-right, the
// house light), and a small branch mark sits in the top-left corner — snow
// flake, moon, leaf, gilded coin and friends. Phase branches also get a
// second, darker glow ring. Because this lives in `creatureArt` /
// `evolvedSpritePixels`, the panel, Hub, dex and battle replay all show the
// same evolved form from the same pixels.

export type EvolutionKind = "weather" | "phase" | "biome" | "item";

export interface EvolutionLook {
  kind: EvolutionKind;
  /** The branch value: a weather, phase, biome or item id ("" when unknown). */
  value: string;
  /** Rim highlight (top/left) and shadow (bottom/right), house four-tone style. */
  rimHi: readonly [number, number, number];
  rimLo: readonly [number, number, number];
  /** 7x7 branch mark: `#` rim colour, `o` pale centre, `.` clear. */
  glyph: readonly string[];
  /** Phase branches glow: a second ring outside the rim. */
  glow: boolean;
}

type Rgb = readonly [number, number, number];
const OUTLINE: Rgb = [0x1a, 0x16, 0x26];
const PALE: Rgb = [255, 248, 230];

const GLYPHS = {
  snow: ["#..#..#", ".#.#.#.", "..###..", "###o###", "..###..", ".#.#.#.", "#..#..#"],
  bolt: ["....##.", "...##..", "..##...", ".#####.", "...##..", "..##...", ".##...."],
  drop: ["...#...", "..###..", "..###..", ".#####.", ".##o##.", ".#####.", "..###.."],
  sun: ["#..#..#", ".#####.", ".#ooo#.", "##ooo##", ".#ooo#.", ".#####.", "#..#..#"],
  moon: ["...####", "..##...", ".##....", ".##..o.", ".##....", "..##...", "...####"],
  wind: ["######.", ".....#.", ".......", ".#####.", ".#.....", ".......", "####..."],
  wave: [".......", ".##..##", "#..##..", ".......", "..##..#", ".#..##.", "......."],
  flower: ["..#.#..", ".#####.", "##ooo##", ".#####.", "..#.#..", "..#....", "..#...."],
  leaf: ["....##.", "...#o#.", "..#o#..", ".#o#...", "#o#....", "##.....", "#......"],
  gem: [".......", ".#####.", "##ooo##", ".#ooo#.", "..#o#..", "...#...", "......."],
  peak: [".......", "....#..", "...###.", "..#o###", ".#####.", "#######", "......."],
  coin: [".#####.", "#.....#", "#.###.#", "#.#o#.#", "#.###.#", "#.....#", ".#####."],
  mist: [".......", ".#####.", ".......", "..####.", ".......", ".#####.", "......."],
  echo: ["..###..", ".#...#.", "#..#..#", "#.#o#.#", "#..#..#", ".#...#.", "..###.."],
  star: ["...#...", "...#...", ".#####.", "..###..", ".##.##.", "#.....#", "......."],
} as const;

interface LookStyle {
  rimHi: Rgb;
  rimLo: Rgb;
  glyph: readonly string[];
}

const WEATHER_LOOKS: Record<string, LookStyle> = {
  snow: { rimHi: [223, 244, 255], rimLo: [127, 184, 216], glyph: GLYPHS.snow },
  drizzle: { rimHi: [111, 195, 255], rimLo: [47, 111, 184], glyph: GLYPHS.drop },
  damp: { rimHi: [111, 195, 255], rimLo: [47, 111, 184], glyph: GLYPHS.drop },
  downpour: { rimHi: [111, 195, 255], rimLo: [47, 111, 184], glyph: GLYPHS.drop },
  clear: { rimHi: [255, 233, 168], rimLo: [217, 164, 65], glyph: GLYPHS.sun },
  mist: { rimHi: [207, 216, 232], rimLo: [141, 151, 184], glyph: GLYPHS.mist },
  haze: { rimHi: [207, 216, 232], rimLo: [141, 151, 184], glyph: GLYPHS.mist },
  humid: { rimHi: [207, 216, 232], rimLo: [141, 151, 184], glyph: GLYPHS.mist },
  bustle: { rimHi: [191, 232, 216], rimLo: [95, 168, 138], glyph: GLYPHS.wind },
  gale: { rimHi: [191, 232, 216], rimLo: [95, 168, 138], glyph: GLYPHS.wind },
  still: { rimHi: [168, 184, 216], rimLo: [95, 111, 168], glyph: GLYPHS.echo },
  calm: { rimHi: [168, 184, 216], rimLo: [95, 111, 168], glyph: GLYPHS.echo },
  echo: { rimHi: [168, 184, 216], rimLo: [95, 111, 168], glyph: GLYPHS.echo },
  swell: { rimHi: [79, 216, 208], rimLo: [31, 138, 150], glyph: GLYPHS.wave },
  bloom: { rimHi: [255, 158, 203], rimLo: [199, 92, 150], glyph: GLYPHS.flower },
};

const PHASE_LOOKS: Record<string, LookStyle> = {
  dawn: { rimHi: [255, 179, 122], rimLo: [199, 106, 58], glyph: GLYPHS.sun },
  day: { rimHi: [255, 233, 168], rimLo: [217, 164, 65], glyph: GLYPHS.sun },
  dusk: { rimHi: [255, 138, 107], rimLo: [184, 74, 58], glyph: GLYPHS.moon },
  night: { rimHi: [154, 140, 255], rimLo: [90, 74, 184], glyph: GLYPHS.moon },
};

const BIOME_LOOKS: Record<string, LookStyle> = {
  swamp: { rimHi: [154, 184, 74], rimLo: [90, 122, 42], glyph: GLYPHS.drop },
  bazaar: { rimHi: [242, 164, 70], rimLo: [168, 106, 32], glyph: GLYPHS.coin },
  caverns: { rimHi: [79, 227, 255], rimLo: [31, 138, 184], glyph: GLYPHS.gem },
  reef: { rimHi: [47, 216, 200], rimLo: [23, 138, 150], glyph: GLYPHS.wave },
  jungle: { rimHi: [122, 208, 90], rimLo: [46, 122, 52], glyph: GLYPHS.leaf },
  highlands: { rimHi: [180, 192, 122], rimLo: [106, 122, 62], glyph: GLYPHS.peak },
};

const ITEM_LOOK: LookStyle = { rimHi: [246, 212, 136], rimLo: [178, 122, 34], glyph: GLYPHS.coin };
const STORM_LOOK: LookStyle = { rimHi: [255, 217, 74], rimLo: [184, 134, 32], glyph: GLYPHS.bolt };

/**
 * The stage-1 look for a creature, or null while it is still in its base
 * form. An evolved row whose branch key is missing or unknown (an older
 * server) still gets the generic gilded look — evolved must read as evolved.
 */
export function evolutionLook(creature: {
  stage?: number | null;
  evolution?: string | null;
}): EvolutionLook | null {
  if ((creature.stage ?? 0) < 1) return null;
  const [kind, value] = (creature.evolution ?? "").split(":", 2);
  const known = kind === "weather" || kind === "phase" || kind === "biome" || kind === "item";
  const branchKind = (known ? kind : "item") as EvolutionKind;
  const branchValue = known ? (value ?? "") : "";
  const style =
    branchKind === "weather"
      ? (WEATHER_LOOKS[branchValue] ?? STORM_LOOK)
      : branchKind === "phase"
        ? (PHASE_LOOKS[branchValue] ?? PHASE_LOOKS.night ?? ITEM_LOOK)
        : branchKind === "biome"
          ? (BIOME_LOOKS[branchValue] ?? BIOME_LOOKS.highlands ?? ITEM_LOOK)
          : ITEM_LOOK;
  return { kind: branchKind, value: branchValue, ...style, glow: branchKind === "phase" };
}

/**
 * The evolved form's 48x48 pixels from the base sprite's: drawn a tenth
 * larger, rimmed in the branch colours, branch mark in the corner. Pure —
 * the input (the stored genome's bake) is never mutated.
 */
export function evolvedSpritePixels(
  pixels: Uint8ClampedArray,
  look: EvolutionLook,
): Uint8ClampedArray {
  const width = 48;
  const height = 48;
  const out = new Uint8ClampedArray(width * height * 4);
  const alphaAt = (src: Uint8ClampedArray, x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (src[(y * width + x) * 4 + 3] ?? 0);
  let minX: number = width;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alphaAt(pixels, x, y) >= 128) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  if (maxX < 0) return out;
  // A tenth larger about the silhouette's centre, feet on the same ground
  // line; nearest neighbour so every pixel stays a hard-edged square.
  const scale = 1.1;
  const cx = (minX + maxX) / 2;
  for (let y = 0; y < height; y++) {
    const srcY = Math.round(maxY - (maxY - y) / scale);
    if (srcY < 0 || srcY >= height) continue;
    for (let x = 0; x < width; x++) {
      const srcX = Math.round(cx + (x - cx) / scale);
      if (srcX < 0 || srcX >= width) continue;
      const from = (srcY * width + srcX) * 4;
      if ((pixels[from + 3] ?? 0) < 128) continue;
      out.set(pixels.subarray(from, from + 4), (y * width + x) * 4);
    }
  }
  // Snapshot the silhouette before painting: rim pixels must not themselves
  // count as opaque, or the rim would flood the whole frame.
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) mask[i] = (out[i * 4 + 3] ?? 0) >= 128 ? 1 : 0;
  const opaque = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;
  const put = (x: number, y: number, colour: Rgb): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    out.set([colour[0], colour[1], colour[2], 255], (y * width + x) * 4);
  };
  // The rim: transparent pixels touching the silhouette. Top/left edges take
  // the highlight, bottom/right the shadow (light from the top left).
  const rim: Array<[number, number]> = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (opaque(x, y)) continue;
      const lit = opaque(x, y + 1) || opaque(x + 1, y);
      const shaded = opaque(x, y - 1) || opaque(x - 1, y);
      if (!lit && !shaded) continue;
      rim.push([x, y]);
      put(x, y, lit ? look.rimHi : look.rimLo);
    }
  }
  if (look.glow) {
    const glowColour: Rgb = [
      Math.round(look.rimLo[0] * 0.55),
      Math.round(look.rimLo[1] * 0.55),
      Math.round(look.rimLo[2] * 0.55),
    ];
    const rimSet = new Set(rim.map(([x, y]) => y * width + x));
    for (const [x, y] of rim) {
      for (const [nx, ny] of [
        [x, y - 1],
        [x, y + 1],
        [x - 1, y],
        [x + 1, y],
      ] as const) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (opaque(nx, ny) || rimSet.has(ny * width + nx)) continue;
        // Only the lit side glows, so the ring reads as light, not a frame.
        if (ny < y || nx < x) put(nx, ny, glowColour);
      }
    }
  }
  // Silhouette appendages (task #21): at Close-view map scale the rim
  // and badge alone do not read, so each branch kind grows a shape
  // outside the scaled body — weather a crest, phase horns, biome
  // tail fins, item a crown — in branch colours with the shared dark
  // outline, anchored to the scaled silhouette's bounding box.
  let sMinX = width;
  let sMaxX = -1;
  let sMinY = height;
  let sMaxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!opaque(x, y)) continue;
      sMinX = Math.min(sMinX, x);
      sMaxX = Math.max(sMaxX, x);
      sMinY = Math.min(sMinY, y);
      sMaxY = Math.max(sMaxY, y);
    }
  }
  const scx = Math.round((sMinX + sMaxX) / 2);
  const parts: Array<[number, number, Rgb]> = [];
  const spike = (baseX: number, baseY: number, tall: number): void => {
    for (let i = 0; i < tall; i++) {
      const half = i < tall - 2 ? 1 : 0;
      for (let dx = -half; dx <= half; dx++) {
        parts.push([baseX + dx, baseY - i, i >= tall - 2 ? look.rimHi : look.rimLo]);
      }
    }
  };
  if (look.kind === "weather") {
    spike(scx - 6, sMinY + 1, 7);
    spike(scx, sMinY + 1, 9);
    spike(scx + 6, sMinY + 1, 7);
  } else if (look.kind === "phase") {
    for (const dir of [-1, 1] as const) {
      const baseX = dir < 0 ? sMinX + 3 : sMaxX - 3;
      const curve: Array<[number, number]> = [
        [0, 0],
        [0, -2],
        [dir, -4],
        [dir * 2, -6],
        [dir * 3, -8],
        [dir * 4, -10],
      ];
      for (const [dx, dy] of curve) {
        parts.push([baseX + dx, sMinY + 1 + dy, dy <= -8 ? look.rimHi : look.rimLo]);
        parts.push([baseX + dx + dir, sMinY + 1 + dy, dy <= -8 ? look.rimHi : look.rimLo]);
        if (dy >= -4) parts.push([baseX + dx - dir, sMinY + 1 + dy, look.rimLo]);
      }
    }
  } else if (look.kind === "biome") {
    for (const dir of [-1, 1] as const) {
      const baseX = dir < 0 ? sMinX + 2 : sMaxX - 2;
      for (let i = 1; i <= 6; i++) {
        const half = i <= 2 ? 2 : i <= 4 ? 1 : 0;
        for (let dy = -half; dy <= half; dy++) {
          parts.push([baseX + dir * i, sMaxY - 6 + dy, i >= 5 ? look.rimHi : look.rimLo]);
        }
      }
    }
  } else {
    for (let dx = -6; dx <= 6; dx++) parts.push([scx + dx, sMinY - 2, look.rimLo]);
    spike(scx - 6, sMinY - 2, 5);
    spike(scx, sMinY - 2, 7);
    spike(scx + 6, sMinY - 2, 5);
  }
  const partSet = new Set(parts.map(([x, y]) => y * width + x));
  for (const [x, y] of parts) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!opaque(x + dx, y + dy) && !partSet.has((y + dy) * width + (x + dx))) {
          put(x + dx, y + dy, OUTLINE);
        }
      }
    }
  }
  for (const [x, y, colour] of parts) put(x, y, colour);

  // The branch mark, top-left, with the shared dark outline so it reads as a
  // badge on the sprite rather than stray sparkle pixels.
  const mark: Array<[number, number, Rgb]> = [];
  look.glyph.forEach((row, gy) => {
    [...row].forEach((ch, gx) => {
      if (ch === "#") mark.push([gx + 1, gy + 1, look.rimHi]);
      else if (ch === "o") mark.push([gx + 1, gy + 1, PALE]);
    });
  });
  const markSet = new Set(mark.map(([x, y]) => y * width + x));
  for (const [x, y] of mark) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!markSet.has((y + dy) * width + (x + dx))) put(x + dx, y + dy, OUTLINE);
      }
    }
  }
  for (const [x, y, colour] of mark) put(x, y, colour);
  return out;
}
