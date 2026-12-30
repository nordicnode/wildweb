import { type BiomeId, NO_BIOME, TERRAIN, WORLD_BIOMES, type WorldMap } from "@wildweb/shared";

// Procedural pixel art for the world map (ADR-0028). Each tile is drawn as an
// 8x8 pixel block from a biome palette plus small hand-made sprites, into a
// plain RGBA buffer. No image assets, no network: the whole world is baked from
// the shared generator, so it looks the same for everyone.

export const TILE_PX = 8;

type Rgb = number;

interface BiomePalette {
  ground: [Rgb, Rgb, Rgb, Rgb]; // base, alt, dark speck, light speck
  beach: Rgb;
  beachEdge: Rgb;
  lake: Rgb;
  shallow: Rgb;
}

const PALETTES: Record<BiomeId, BiomePalette> = {
  swamp: {
    ground: [0x4f7a3a, 0x5b8a40, 0x3a5e2c, 0x7aa04e],
    beach: 0x6b7d3c,
    beachEdge: 0x55652f,
    lake: 0x4d7466,
    shallow: 0x2c5a6e,
  },
  bazaar: {
    ground: [0xe9b552, 0xf0c262, 0xc98a35, 0xf7dc8f],
    beach: 0xd9773a,
    beachEdge: 0xb85e2c,
    lake: 0x3f8fb0,
    shallow: 0x285a86,
  },
  caverns: {
    ground: [0x4a5163, 0x535b6f, 0x343a49, 0x6a7389],
    beach: 0x2b303c,
    beachEdge: 0x1f232c,
    lake: 0x23324a,
    shallow: 0x22406a,
  },
  reef: {
    ground: [0x6faa4a, 0x7cba52, 0x4f8a3a, 0x9fd06a],
    beach: 0xf0d9a0,
    beachEdge: 0xe2c482,
    lake: 0x3fb6d3,
    shallow: 0x2fa7c4,
  },
  jungle: {
    ground: [0x2f7d32, 0x37903a, 0x1f5c24, 0x4fae45],
    beach: 0x8a6a3a,
    beachEdge: 0x6e5230,
    lake: 0x2f6f6a,
    shallow: 0x265a80,
  },
  highlands: {
    ground: [0x8cbf4f, 0x98ca5a, 0x6e9e3c, 0xb2dc74],
    beach: 0x8b6b45,
    beachEdge: 0x6f5436,
    lake: 0x4a86c8,
    shallow: 0x2a5f90,
  },
};

const DEEP = 0x0f1a33;
const DEEP_SPECK = 0x13203d;
const OCEAN = 0x16284a;
const OCEAN_SPECK = 0x1b2f55;
const FOAM = 0x9ad8ea;

// 8x8 sprites. "." is transparent; letters index the sprite's colour map.
type Sprite = { rows: readonly string[]; colours: Record<string, Rgb> };

const SPRITES: Record<BiomeId, readonly [Sprite, Sprite]> = {
  swamp: [
    {
      // Willow
      rows: [
        "..gggg..",
        ".gGgggg.",
        "gggGgggg",
        "gGggggGg",
        ".g.tt.g.",
        ".g.tt.g.",
        "...tt...",
        "..tttt..",
      ],
      colours: { g: 0x2f5a2a, G: 0x4f8a3a, t: 0x4a3524 },
    },
    {
      // Reeds
      rows: [
        "........",
        ".r...r..",
        ".r.r.r..",
        ".r.r.r.r",
        ".rrr.r.r",
        "..rr.rrr",
        "...rrrr.",
        "........",
      ],
      colours: { r: 0x8aa05a },
    },
  ],
  bazaar: [
    {
      // Market tent
      rows: [
        "...ww...",
        "..wcww..",
        ".wccccw.",
        "wccwwccw",
        "cccccccc",
        ".c....c.",
        ".c.dd.c.",
        "........",
      ],
      colours: { w: 0xf4ead5, c: 0xc8433a, d: 0x5a3a22 },
    },
    {
      // Mud hut
      rows: [
        "........",
        "...hh...",
        "..hhhh..",
        ".hHhhHh.",
        ".bbbbbb.",
        ".bbddbb.",
        ".bbddbb.",
        "........",
      ],
      colours: { h: 0x8a5a2e, H: 0xa8713a, b: 0xc9925a, d: 0x4a2e18 },
    },
  ],
  caverns: [
    {
      // Crystal cluster
      rows: [
        "....c...",
        "...cCc..",
        ".c.cCc..",
        "cCccCc.c",
        "cCcCCccC",
        ".cCCCcCc",
        "..ssssss",
        "........",
      ],
      colours: { c: 0x4fc3f7, C: 0xbff4ff, s: 0x2a2f3a },
    },
    {
      // Rock spire
      rows: [
        "........",
        "...r....",
        "...rR...",
        "..rrR...",
        "..rrRr..",
        ".rrrRrr.",
        "rrrrrRrr",
        "........",
      ],
      colours: { r: 0x5b6375, R: 0x8a93a8 },
    },
  ],
  reef: [
    {
      // Palm
      rows: [
        ".ll.ll..",
        "lLllLll.",
        ".l.tl.l.",
        "...t....",
        "...t....",
        "...t....",
        "..tt....",
        "........",
      ],
      colours: { l: 0x3f8f3a, L: 0x6fc04f, t: 0x8a6a3a },
    },
    {
      // Bush
      rows: [
        "........",
        "........",
        "..bbb...",
        ".bBbbb..",
        "bbbbBbb.",
        ".bbbbb..",
        "........",
        "........",
      ],
      colours: { b: 0x3f7f35, B: 0x6faa4a },
    },
  ],
  jungle: [
    {
      // Canopy tree
      rows: [
        ".gggggg.",
        "gGgggGgg",
        "ggggggGg",
        "gGgggggg",
        ".gggggg.",
        "...tt...",
        "...tt...",
        "..tttt..",
      ],
      colours: { g: 0x1a5220, G: 0x3c8f3a, t: 0x3d2a1a },
    },
    {
      // Jungle palm
      rows: [
        "l..l..l.",
        ".lLlLl..",
        "..lll...",
        "...t....",
        "...t....",
        "...t....",
        "...t....",
        "........",
      ],
      colours: { l: 0x2f8f35, L: 0x5fbf45, t: 0x5a4022 },
    },
  ],
  highlands: [
    {
      // Standing stone
      rows: [
        "........",
        "...ss...",
        "..sSs...",
        "..sSs...",
        "..sss...",
        "..sSs...",
        ".ssssss.",
        "........",
      ],
      colours: { s: 0x8a9199, S: 0xb7bec6 },
    },
    {
      // Peak
      rows: [
        "...w....",
        "..wwr...",
        "..wrrr..",
        ".rrrRrr.",
        ".rrRrrrr",
        "rrRrrrrr",
        "rrrrrrrr",
        "........",
      ],
      colours: { w: 0xf2f4f7, r: 0x7d848c, R: 0xa2a9b1 },
    },
  ],
};

const CORAL: Sprite = {
  rows: [
    "........",
    "..p..p..",
    ".pPp.pp.",
    "..p.pP..",
    "..pp.p..",
    "...pp...",
    "........",
    "........",
  ],
  colours: { p: 0xff6fa0, P: 0xffb3cf },
};

const LILY: Sprite = {
  rows: [
    "........",
    "........",
    "..ll....",
    ".lLll...",
    "..ll.pl.",
    ".....ll.",
    "........",
    "........",
  ],
  colours: { l: 0x6fae4a, L: 0x9fd06a, p: 0xf3a3c7 },
};

function pixelHash(x: number, y: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

export interface Bitmap {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function put(bitmap: Bitmap, x: number, y: number, rgb: Rgb): void {
  const i = (y * bitmap.width + x) * 4;
  bitmap.data[i] = (rgb >> 16) & 0xff;
  bitmap.data[i + 1] = (rgb >> 8) & 0xff;
  bitmap.data[i + 2] = rgb & 0xff;
  bitmap.data[i + 3] = 255;
}

function drawSprite(bitmap: Bitmap, ox: number, oy: number, sprite: Sprite, tint?: Rgb): void {
  for (let row = 0; row < TILE_PX; row++) {
    const line = sprite.rows[row] ?? "";
    for (let col = 0; col < TILE_PX; col++) {
      const key = line[col];
      if (!key || key === ".") {
        continue;
      }
      let colour = sprite.colours[key];
      if (colour === undefined) {
        continue;
      }
      if (tint !== undefined && key === "c") {
        colour = tint;
      }
      put(bitmap, ox + col, oy + row, colour);
    }
  }
}

const TENT_COLOURS = [0xc8433a, 0x3a6fc8, 0x3a9a4a, 0x8a4ac8, 0xd8a02a];

function biomeAt(world: WorldMap, x: number, y: number): BiomeId | null {
  if (x < 0 || y < 0 || x >= world.width || y >= world.height) {
    return null;
  }
  const code = world.biome[y * world.width + x] ?? NO_BIOME;
  return code === NO_BIOME ? null : (WORLD_BIOMES[code] ?? null);
}

function terrainAt(world: WorldMap, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= world.width || y >= world.height) {
    return TERRAIN.deep;
  }
  return world.terrain[y * world.width + x] ?? TERRAIN.deep;
}

function isDry(terrain: number): boolean {
  return terrain === TERRAIN.land || terrain === TERRAIN.beach;
}

/** Bakes the whole world into an RGBA bitmap, TILE_PX pixels per tile. Deterministic. */
export function bakeWorld(world: WorldMap): Bitmap {
  const bitmap: Bitmap = {
    width: world.width * TILE_PX,
    height: world.height * TILE_PX,
    data: new Uint8ClampedArray(world.width * TILE_PX * world.height * TILE_PX * 4),
  };
  for (let ty = 0; ty < world.height; ty++) {
    for (let tx = 0; tx < world.width; tx++) {
      drawTile(bitmap, world, tx, ty);
    }
  }
  return bitmap;
}

function drawTile(bitmap: Bitmap, world: WorldMap, tx: number, ty: number): void {
  const index = ty * world.width + tx;
  const terrain = world.terrain[index] ?? TERRAIN.deep;
  const biome = biomeAt(world, tx, ty);
  const variant = world.variant[index] ?? 0;
  const feature = world.feature[index] ?? 0;
  const ox = tx * TILE_PX;
  const oy = ty * TILE_PX;
  const palette = biome ? PALETTES[biome] : null;

  // Which neighbours are dry, for foam and coast shading.
  const dryUp = isDry(terrainAt(world, tx, ty - 1));
  const dryDown = isDry(terrainAt(world, tx, ty + 1));
  const dryLeft = isDry(terrainAt(world, tx - 1, ty));
  const dryRight = isDry(terrainAt(world, tx + 1, ty));

  for (let py = 0; py < TILE_PX; py++) {
    for (let px = 0; px < TILE_PX; px++) {
      const gx = ox + px;
      const gy = oy + py;
      const noise = pixelHash(gx, gy);
      let colour: Rgb;
      switch (terrain) {
        case TERRAIN.deep:
          colour = noise < 0.04 ? DEEP_SPECK : DEEP;
          break;
        case TERRAIN.ocean:
          colour = noise < 0.05 ? OCEAN_SPECK : OCEAN;
          break;
        case TERRAIN.shallow: {
          colour = palette?.shallow ?? OCEAN;
          const nearDry =
            (dryUp && py === 0) ||
            (dryDown && py === TILE_PX - 1) ||
            (dryLeft && px === 0) ||
            (dryRight && px === TILE_PX - 1);
          if (nearDry && noise < 0.7) {
            colour = FOAM;
          } else if (noise < 0.015) {
            colour = FOAM;
          }
          break;
        }
        case TERRAIN.beach: {
          colour = palette?.beach ?? 0xe3cf94;
          if (noise < 0.18) {
            colour = palette?.beachEdge ?? colour;
          }
          break;
        }
        case TERRAIN.lake:
          colour = palette?.lake ?? OCEAN;
          if (noise < 0.02) {
            colour = FOAM;
          }
          break;
        default: {
          const ground = palette?.ground ?? [0x777777, 0x888888, 0x555555, 0x999999];
          colour = (noise + variant * 0.07) % 1 < 0.5 ? ground[0] : ground[1];
          if (noise < 0.05) {
            colour = ground[2];
          } else if (noise > 0.96) {
            colour = ground[3];
          }
          break;
        }
      }
      put(bitmap, gx, gy, colour);
    }
  }

  if (!biome || feature === 0) {
    return;
  }
  if (terrain === TERRAIN.land) {
    const sprite = SPRITES[biome][feature === 1 ? 0 : 1];
    const tint =
      biome === "bazaar" && feature === 1 ? TENT_COLOURS[variant % TENT_COLOURS.length] : undefined;
    drawSprite(bitmap, ox, oy, sprite, tint);
  } else if (terrain === TERRAIN.shallow && biome === "reef") {
    drawSprite(bitmap, ox, oy, CORAL);
  } else if (terrain === TERRAIN.lake && biome === "swamp") {
    drawSprite(bitmap, ox, oy, LILY);
  }
}
