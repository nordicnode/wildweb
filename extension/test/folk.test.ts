import { describe, expect, it } from "vitest";
import {
  FOLK_ATLAS_SIZE,
  FOLK_STRIP_H,
  FOLK_STRIP_W,
  type FolkEntry,
  folkAtlas,
  folkEntryId,
} from "../src/hub/atlas/folk/atlas";
import {
  FOLK_ANCHOR,
  FOLK_BIOMES,
  FOLK_CELL_H,
  FOLK_CELL_W,
  FOLK_DIRECTIONS,
  FOLK_ELDER_HAIR,
  FOLK_FRAMES,
  FOLK_HAIR,
  FOLK_OUTLINE,
  FOLK_ROLES,
  FOLK_VARIANTS,
  type FolkSpec,
  folkPalette,
  folkSprite,
  spriteColours,
} from "../src/hub/atlas/folk/kit";

const FARMER_HASH = "a107b444";
const STEPS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function everySpec(seed: string): FolkSpec[] {
  const specs: FolkSpec[] = [];
  for (const role of FOLK_ROLES) {
    for (const biome of FOLK_BIOMES) {
      for (const variant of FOLK_VARIANTS) {
        for (const direction of FOLK_DIRECTIONS) {
          for (let frame = 0; frame < FOLK_FRAMES; frame++) {
            specs.push({ role, biome, variant, direction, frame, seed });
          }
        }
      }
    }
  }
  return specs;
}

function hash(sprite: { data: Uint8ClampedArray }): string {
  let h = 0x811c9dc5;
  for (const byte of sprite.data) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function filled(sprite: {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let y = 0; y < sprite.h; y++) {
    for (let x = 0; x < sprite.w; x++) {
      if (sprite.data[(y * sprite.w + x) * 4 + 3] !== 0) out.push([x, y]);
    }
  }
  return out;
}

describe("villager kit (5×8 folk sprites)", () => {
  it("paints the same pixels for the same spec", () => {
    const a = folkSprite({
      role: "farmer",
      biome: "swamp",
      variant: 0,
      direction: "front",
      frame: 1,
      seed: "den-1",
    });
    const b = folkSprite({
      role: "farmer",
      biome: "swamp",
      variant: 0,
      direction: "front",
      frame: 1,
      seed: "den-1",
    });
    expect(a.data).toEqual(b.data);
    expect(hash(a)).toBe(hash(b));
    expect(hash(a)).toBe(FARMER_HASH);
  });

  it("serves the five roles the living villages slice asks for", () => {
    expect([...FOLK_ROLES]).toEqual(["farmer", "trader", "guard", "child", "elder"]);
    expect([...FOLK_DIRECTIONS]).toEqual(["front", "side", "back"]);
    expect(FOLK_FRAMES).toBe(4);
  });

  it("uses at most six colours a figure, outline included", () => {
    for (const spec of everySpec("budget")) {
      const sprite = folkSprite(spec);
      const colours = spriteColours(sprite);
      expect(colours.length).toBeLessThanOrEqual(6);
      expect(colours).toContain(FOLK_OUTLINE);
      for (const colour of colours) {
        expect(sprite.colours).toContain(colour);
      }
    }
  });

  it("draws one connected piece with a closed outline", () => {
    const outline = [
      Number.parseInt(FOLK_OUTLINE.slice(1, 3), 16),
      Number.parseInt(FOLK_OUTLINE.slice(3, 5), 16),
      Number.parseInt(FOLK_OUTLINE.slice(5, 7), 16),
    ];
    for (const spec of everySpec("shape")) {
      const sprite = folkSprite(spec);
      const pixels = filled(sprite);
      expect(pixels.length).toBeGreaterThan(20);

      const key = (x: number, y: number): string => `${x},${y}`;
      const inside = new Set(pixels.map(([x, y]) => key(x, y)));
      const seen = new Set<string>();
      const first = pixels[0] as [number, number];
      const queue: Array<[number, number]> = [first];
      seen.add(key(first[0], first[1]));
      while (queue.length > 0) {
        const [x, y] = queue.pop() as [number, number];
        for (const [dx, dy] of STEPS) {
          const next = key(x + dx, y + dy);
          if (inside.has(next) && !seen.has(next)) {
            seen.add(next);
            queue.push([x + dx, y + dy]);
          }
        }
      }
      expect(seen.size).toBe(inside.size);

      for (const [x, y] of pixels) {
        const open = STEPS.some(([dx, dy]) => !inside.has(key(x + dx, y + dy)));
        if (!open) continue;
        const i = (y * sprite.w + x) * 4;
        expect([sprite.data[i], sprite.data[i + 1], sprite.data[i + 2]]).toEqual(outline);
      }
    }
  });

  it("keeps the body inside its 5×8 body box in a 7×10 cell, standing on the ground line", () => {
    for (const spec of everySpec("box")) {
      const sprite = folkSprite(spec);
      expect([sprite.w, sprite.h]).toEqual([FOLK_CELL_W, FOLK_CELL_H]);
      const pixels = filled(sprite);
      const xs = pixels.map(([x]) => x);
      const ys = pixels.map(([, y]) => y);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(1);
      expect(Math.max(...xs)).toBeLessThanOrEqual(1 + 5 - 1);
      expect(Math.max(...xs) - Math.min(...xs) + 1).toBeLessThanOrEqual(5);
      expect(Math.max(...ys) - Math.min(...ys) + 1).toBeLessThanOrEqual(8);
    }
    expect(FOLK_ANCHOR).toEqual({ x: 3, y: 9 });
  });

  it("stands every role on the same ground line: children short, elders stooped", () => {
    const heights: Record<string, number> = {};
    for (const role of FOLK_ROLES) {
      for (const direction of FOLK_DIRECTIONS) {
        const pixels = filled(
          folkSprite({ role, biome: "highlands", variant: 1, direction, frame: 0, seed: "h" }),
        );
        const ys = pixels.map(([, y]) => y);
        const top = Math.min(...ys);
        expect(Math.max(...ys)).toBe(FOLK_ANCHOR.y - 1);
        heights[role] = FOLK_ANCHOR.y - 1 - top + 1;
      }
    }
    expect(heights).toEqual({ farmer: 8, trader: 8, guard: 8, child: 6, elder: 7 });
  });

  it("swings all four walk frames so every direction has a distinct cycle", () => {
    for (const role of FOLK_ROLES) {
      for (const direction of FOLK_DIRECTIONS) {
        const frameHashes = [0, 1, 2, 3].map((frame) =>
          hash(
            folkSprite({
              role,
              biome: "bazaar",
              variant: 0,
              direction,
              frame,
              seed: "s",
            }),
          ),
        );
        expect(new Set(frameHashes).size).toBe(FOLK_FRAMES);
      }
    }
  });

  it("gives every role, biome variant and direction its own figure", () => {
    const roleHashes = FOLK_ROLES.map((role) =>
      hash(
        folkSprite({ role, biome: "swamp", variant: 0, direction: "front", frame: 0, seed: "s" }),
      ),
    );
    expect(new Set(roleHashes).size).toBe(FOLK_ROLES.length);
    const variantHashes = FOLK_VARIANTS.map((variant) =>
      hash(
        folkSprite({
          role: "farmer",
          biome: "bazaar",
          variant,
          direction: "front",
          frame: 0,
          seed: "s",
        }),
      ),
    );
    expect(new Set(variantHashes).size).toBe(FOLK_VARIANTS.length);
    const directionHashes = FOLK_DIRECTIONS.map((direction) =>
      hash(
        folkSprite({
          role: "farmer",
          biome: "bazaar",
          variant: 0,
          direction,
          frame: 0,
          seed: "s",
        }),
      ),
    );
    expect(new Set(directionHashes).size).toBe(FOLK_DIRECTIONS.length);
  });

  it("keeps every colour inside the biome ramp, the skin, the hair and the outline", () => {
    for (const biome of FOLK_BIOMES) {
      for (const variant of FOLK_VARIANTS) {
        for (const role of FOLK_ROLES) {
          const palette = folkPalette({ role, biome, variant, seed: "p" });
          const tunic = new Set([palette.T, palette.D, palette.R]);
          const sprite = folkSprite({
            role,
            biome,
            variant,
            direction: "front",
            frame: 0,
            seed: "p",
          });
          for (const colour of spriteColours(sprite)) {
            expect([palette.O, palette.H, palette.S, ...tunic]).toContain(colour);
          }
        }
      }
    }
  });

  it("dresses every elder in the same neutral grey hair and everyone else by seed", () => {
    for (const variant of FOLK_VARIANTS) {
      const elder = folkPalette({ role: "elder", biome: "jungle", variant, seed: "grey" });
      expect(elder.H).toBe(FOLK_ELDER_HAIR);
    }
    for (const hair of FOLK_HAIR) {
      expect(hair).not.toBe(FOLK_ELDER_HAIR);
    }
  });

  it("packs every villager into one 512×512 sheet with a manifest", () => {
    const atlas = folkAtlas();
    expect(atlas.size).toBe(FOLK_ATLAS_SIZE);
    expect(atlas.data.length).toBe(FOLK_ATLAS_SIZE * FOLK_ATLAS_SIZE * 4);
    expect(atlas.manifest.length).toBe(
      FOLK_ROLES.length * FOLK_BIOMES.length * FOLK_VARIANTS.length * FOLK_DIRECTIONS.length,
    );
    expect(new Set(atlas.manifest.map((entry) => entry.id)).size).toBe(atlas.manifest.length);
    expect(atlas.used).toBeLessThan(0.6);

    const id = folkEntryId("elder", "highlands", 2, "side");
    const entry = atlas.manifest.find((item) => item.id === id);
    expect(entry).toBeTruthy();
    if (!entry) throw new Error("missing elder strip");
    expect(entry.frames).toBe(FOLK_FRAMES);
    expect([entry.w, entry.h]).toEqual([FOLK_STRIP_W, FOLK_STRIP_H]);
    expect(entry.x + entry.w).toBeLessThanOrEqual(FOLK_ATLAS_SIZE);
    expect(entry.y + entry.h).toBeLessThanOrEqual(FOLK_ATLAS_SIZE);

    for (let frame = 0; frame < FOLK_FRAMES; frame++) {
      const sprite = folkSprite({
        role: "elder",
        biome: "highlands",
        variant: 2,
        direction: "side",
        frame,
      });
      for (let y = 0; y < sprite.h; y++) {
        for (let x = 0; x < sprite.w; x++) {
          const source = (y * sprite.w + x) * 4;
          const target = ((entry.y + y) * atlas.size + entry.x + frame * FOLK_CELL_W + x) * 4;
          expect(atlas.data[target + 3]).toBe(sprite.data[source + 3]);
          if (sprite.data[source + 3] === 0) continue;
          expect([atlas.data[target], atlas.data[target + 1], atlas.data[target + 2]]).toEqual([
            sprite.data[source],
            sprite.data[source + 1],
            sprite.data[source + 2],
          ]);
        }
      }
    }

    for (let i = 0; i < atlas.manifest.length; i++) {
      for (let j = i + 1; j < atlas.manifest.length; j++) {
        const a = atlas.manifest[i] as FolkEntry;
        const b = atlas.manifest[j] as FolkEntry;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }
    }
  });
});
