// One 512×512 sheet for every villager (people.md §7, ADR-0556; packing
// reused from the art/walkers-folk attempt, sprites redrawn in kit.ts). Each
// manifest entry is a strip of four walk frames for one role, biome, tunic
// variant and direction, so the renderer looks a villager up by id and never
// by position. This is the sheet C6's stateless walkers will draw from.

import type { BiomeId } from "@wildweb/shared";
import {
  FOLK_ANCHOR,
  FOLK_BIOMES,
  FOLK_CELL_H,
  FOLK_CELL_W,
  FOLK_DIRECTIONS,
  FOLK_FRAMES,
  FOLK_ROLES,
  FOLK_VARIANTS,
  type FolkDirection,
  type FolkRole,
  type FolkSprite,
  type FolkVariant,
  folkSprite,
} from "./kit";

export const FOLK_ATLAS_SIZE = 512;
/** Width of a four-frame walk strip. */
export const FOLK_STRIP_W = FOLK_CELL_W * FOLK_FRAMES;
export const FOLK_STRIP_H = FOLK_CELL_H;

export interface FolkEntry {
  /** `<role>:<biome>:<variant>:<direction>`. */
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  frames: number;
  /** Foot centre inside one frame, in pixels. */
  anchor: { x: number; y: number };
}

export interface FolkAtlas {
  size: number;
  /** RGBA, size × size, row-major. */
  data: Uint8ClampedArray;
  manifest: FolkEntry[];
  /** Share of the sheet that carries pixels (0..1). */
  used: number;
}

export function folkEntryId(
  role: FolkRole,
  biome: BiomeId,
  variant: FolkVariant,
  direction: FolkDirection,
): string {
  return `${role}:${biome}:${variant}:${direction}`;
}

function blit(
  atlas: Uint8ClampedArray,
  size: number,
  sprite: FolkSprite,
  ox: number,
  oy: number,
): void {
  for (let y = 0; y < sprite.h; y++) {
    for (let x = 0; x < sprite.w; x++) {
      const from = (y * sprite.w + x) * 4;
      if (sprite.data[from + 3] === 0) continue;
      const to = ((oy + y) * size + ox + x) * 4;
      atlas[to] = sprite.data[from] as number;
      atlas[to + 1] = sprite.data[from + 1] as number;
      atlas[to + 2] = sprite.data[from + 2] as number;
      atlas[to + 3] = 255;
    }
  }
}

/** Packs every villager into one sheet, four walk frames per strip. */
export function folkAtlas(seed = ""): FolkAtlas {
  const size = FOLK_ATLAS_SIZE;
  const data = new Uint8ClampedArray(size * size * 4);
  const manifest: FolkEntry[] = [];
  const columns = Math.floor(size / FOLK_STRIP_W);
  let index = 0;
  for (const role of FOLK_ROLES) {
    for (const biome of FOLK_BIOMES) {
      for (const variant of FOLK_VARIANTS) {
        for (const direction of FOLK_DIRECTIONS) {
          const x = (index % columns) * FOLK_STRIP_W;
          const y = Math.floor(index / columns) * FOLK_STRIP_H;
          for (let frame = 0; frame < FOLK_FRAMES; frame++) {
            const sprite = folkSprite({
              role,
              biome,
              variant,
              direction,
              frame,
              seed: seed ? `${seed}:${role}:${biome}:${variant}` : undefined,
            });
            blit(data, size, sprite, x + frame * FOLK_CELL_W, y);
          }
          manifest.push({
            id: folkEntryId(role, biome, variant, direction),
            x,
            y,
            w: FOLK_STRIP_W,
            h: FOLK_STRIP_H,
            frames: FOLK_FRAMES,
            anchor: { x: FOLK_ANCHOR.x, y: FOLK_ANCHOR.y },
          });
          index++;
        }
      }
    }
  }
  let filled = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) filled++;
  }
  return { size, data, manifest, used: filled / (size * size) };
}
