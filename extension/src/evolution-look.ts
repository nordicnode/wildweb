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
  // outline. Every part is rooted on an opaque body pixel (the top
  // edge of its own column, the head's top row, the flank's outermost
  // pixel), never placed from the bounding box: a box-anchored part
  // floats off any creature whose head is not box-centred, which is
  // the floating-antler failure in docs/art-reference/bad-*.
  let sMinX = width;
  let sMaxX = -1;
  let sMinY = height;
  let sMaxY = -1;
  const topAt = new Array<number>(width).fill(-1);
  const leftAt = new Array<number>(height).fill(-1);
  const rightAt = new Array<number>(height).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!opaque(x, y)) continue;
      sMinX = Math.min(sMinX, x);
      sMaxX = Math.max(sMaxX, x);
      sMinY = Math.min(sMinY, y);
      sMaxY = Math.max(sMaxY, y);
      if (topAt[x] === -1) topAt[x] = y;
      if (leftAt[y] === -1) leftAt[y] = x;
      rightAt[y] = x;
    }
  }
  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  // The head: columns reaching the silhouette's top row. Their median
  // is where a crown sits and what horns root either side of.
  const headCols: number[] = [];
  for (let x = 0; x < width; x++) if (topAt[x] === sMinY) headCols.push(x);
  const headCx = headCols[Math.floor(headCols.length / 2)] ?? Math.round((sMinX + sMaxX) / 2);
  // Nearest column to `want` whose top edge is within `rise` rows of
  // the silhouette top, so a part rooted there grows from the head or
  // back ridge rather than from a low flank.
  const ridgeColumn = (want: number, rise: number): number => {
    let best = headCx;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let x = 0; x < width; x++) {
      const top = topAt[x] ?? -1;
      if (top < 0 || top > sMinY + rise) continue;
      const dist = Math.abs(x - want);
      if (dist < bestDist) {
        bestDist = dist;
        best = x;
      }
    }
    return best;
  };
  const parts: Array<[number, number, Rgb]> = [];
  // A spike rooted at (baseX, baseY) — baseY is a body or band row, so
  // the lowest spike row overlaps what it grows from. Height shrinks
  // to fit the frame instead of clipping.
  const spike = (baseX: number, baseY: number, tall: number): void => {
    const heightFit = Math.min(tall, baseY + 1);
    for (let i = 0; i < heightFit; i++) {
      const half = i < heightFit - 2 ? 1 : 0;
      for (let dx = -half; dx <= half; dx++) {
        const x = clamp(baseX + dx, 0, width - 1);
        parts.push([x, baseY - i, i >= heightFit - 2 ? look.rimHi : look.rimLo]);
      }
    }
  };
  if (look.kind === "weather") {
    // Crest spikes at the quartiles of the upper-body columns, each
    // starting at the first opaque pixel of its own column.
    const upper: number[] = [];
    for (let x = 0; x < width; x++) {
      const top = topAt[x] ?? -1;
      if (top >= 0 && top <= sMinY + (sMaxY - sMinY) / 2) upper.push(x);
    }
    const at = (q: number): number => upper[Math.floor(q * (upper.length - 1))] ?? headCx;
    for (const [x, tall] of [
      [at(0.2), 7],
      [at(0.5), 9],
      [at(0.8), 7],
    ] as const) {
      spike(clamp(x, 1, width - 2), topAt[x] ?? sMinY, tall);
    }
  } else if (look.kind === "phase") {
    for (const dir of [-1, 1] as const) {
      // Root on the head's top edge, inset from the frame where the
      // head allows it; the curve eases outward every row (no dashed
      // gaps) and its reach shrinks to the room available.
      const rootX = ridgeColumn(clamp(headCx + dir * 4, 10, width - 11), 3);
      const rootY = topAt[rootX] ?? sMinY;
      const room = dir < 0 ? rootX : width - 1 - rootX;
      const reach = Math.min(4, Math.max(0, room - 1));
      const tall = Math.min(10, rootY);
      for (let i = 0; i <= tall; i++) {
        const x = rootX + dir * Math.round(reach * (i / 10) ** 1.5);
        const colour = i >= tall - 2 ? look.rimHi : look.rimLo;
        parts.push([x, rootY - i, colour]);
        if (i < 8) parts.push([clamp(x + dir, 0, width - 1), rootY - i, colour]);
        if (i < 3) parts.push([clamp(x - dir, 0, width - 1), rootY - i, look.rimLo]);
      }
    }
  } else if (look.kind === "biome") {
    // Fins join the flank at its widest lower row, anchored on that
    // row's outermost opaque pixel. With no room outside the frame
    // the fin mirrors inward over the body rather than clipping away.
    let finY = clamp(sMaxY - 6, 3, height - 4);
    let bestScore = -1;
    for (let y = Math.floor(sMinY + (sMaxY - sMinY) * 0.4); y <= sMaxY - 3; y++) {
      const left = leftAt[y] ?? -1;
      const right = rightAt[y] ?? -1;
      if (left < 0) continue;
      const score = right - left - Math.abs(y - (sMaxY - 6)) * 2;
      if (score > bestScore) {
        bestScore = score;
        finY = clamp(y, 3, height - 4);
      }
    }
    for (const dir of [-1, 1] as const) {
      const edgeX = (dir < 0 ? leftAt[finY] : rightAt[finY]) ?? headCx;
      const room = dir < 0 ? edgeX : width - 1 - edgeX;
      const out = room >= 3 ? dir : -dir;
      const length = room >= 3 ? Math.min(6, room) : 6;
      for (let i = 0; i <= length; i++) {
        const half = i <= 2 ? 2 : i <= 4 ? 1 : 0;
        for (let dy = -half; dy <= half; dy++) {
          parts.push([
            clamp(edgeX + out * i, 0, width - 1),
            finY + dy,
            i >= length - 1 ? look.rimHi : look.rimLo,
          ]);
        }
      }
    }
  } else {
    // Crown band on the head's own top row, overlapping it, centred on
    // the head and always spanning the head column so it touches.
    const cx = clamp(headCx, 7, width - 8);
    const bandLo = Math.min(cx - 6, headCx);
    const bandHi = Math.max(cx + 6, headCx);
    for (let x = bandLo; x <= bandHi; x++) parts.push([x, sMinY, look.rimLo]);
    spike(cx - 6, sMinY, 5);
    spike(cx, sMinY, 7);
    spike(cx + 6, sMinY, 5);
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

  // The branch mark in a top corner, with the shared dark outline so
  // it reads as a badge on the sprite rather than stray sparkle
  // pixels. It takes the corner the appendages leave emptier, so the
  // badge never paints over a horn or crest rooted near the frame.
  const cornerParts = (right: boolean): number =>
    parts.filter(([x, y]) => y < 9 && (right ? x >= width - 9 : x < 9)).length;
  const markX = cornerParts(true) < cornerParts(false) ? width - 8 : 1;
  const mark: Array<[number, number, Rgb]> = [];
  look.glyph.forEach((row, gy) => {
    [...row].forEach((ch, gx) => {
      if (ch === "#") mark.push([gx + markX, gy + 1, look.rimHi]);
      else if (ch === "o") mark.push([gx + markX, gy + 1, PALE]);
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
