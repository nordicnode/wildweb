// Folk sprite checks (living villages M1 part 1, ADR-0556): 5×8 bodies in
// 7×10 cells, at most six colours, one connected silhouette with a dark
// outline, roles/directions/frames that actually differ, determinism with
// pinned hashes, the 512×512 atlas manifest, and reduced motion freezing
// the walk cycle.
import { describe, expect, it } from "vitest";
import { FOLK_ATLAS_SIZE, folkAtlas } from "../src/hub/atlas/folk/atlas";
import {
  FOLK_ANCHOR,
  FOLK_BIOMES,
  FOLK_BODY_H,
  FOLK_BODY_W,
  FOLK_CELL_H,
  FOLK_CELL_W,
  FOLK_DIRECTIONS,
  FOLK_FRAMES,
  FOLK_OUTLINE,
  FOLK_ROLES,
  FOLK_VARIANTS,
  type FolkSpec,
  folkFrameAt,
  folkSprite,
  hashFolk,
} from "../src/hub/atlas/folk/kit";

const spec = (over: Partial<FolkSpec> = {}): FolkSpec => ({
  role: "farmer",
  biome: "bazaar",
  variant: 0,
  direction: "front",
  frame: 0,
  seed: "test-folk",
  ...over,
});

function opaque(sprite: ReturnType<typeof folkSprite>, x: number, y: number): boolean {
  return sprite.data[(y * sprite.w + x) * 4 + 3] === 255;
}

function components(sprite: ReturnType<typeof folkSprite>): number {
  const seen = new Uint8Array(sprite.w * sprite.h);
  let count = 0;
  for (let y = 0; y < sprite.h; y++) {
    for (let x = 0; x < sprite.w; x++) {
      if (!opaque(sprite, x, y) || seen[y * sprite.w + x]) continue;
      count++;
      const stack: [number, number][] = [[x, y]];
      seen[y * sprite.w + x] = 1;
      while (stack.length > 0) {
        const [cx, cy] = stack.pop()!;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= sprite.w || ny >= sprite.h) continue;
          if (!opaque(sprite, nx, ny) || seen[ny * sprite.w + nx]) continue;
          seen[ny * sprite.w + nx] = 1;
          stack.push([nx, ny]);
        }
      }
    }
  }
  return count;
}

describe("folk kit", () => {
  it("delivers five roles, three directions, four frames in 7×10 cells", () => {
    expect([...FOLK_ROLES]).toEqual(["farmer", "trader", "guard", "child", "elder"]);
    expect([...FOLK_DIRECTIONS]).toEqual(["front", "side", "back"]);
    expect(FOLK_FRAMES).toBe(4);
    expect([FOLK_BODY_W, FOLK_BODY_H]).toEqual([5, 8]);
    const sprite = folkSprite(spec());
    expect([sprite.w, sprite.h]).toEqual([FOLK_CELL_W, FOLK_CELL_H]);
    // The body sits inside the cell with one pixel of padding, feet on row 8.
    for (let x = 0; x < sprite.w; x++) {
      expect(opaque(sprite, x, 0), `top padding ${x}`).toBe(false);
      expect(opaque(sprite, x, FOLK_CELL_H - 1), `bottom padding ${x}`).toBe(false);
    }
    expect(opaque(sprite, FOLK_ANCHOR.x - 1, FOLK_ANCHOR.y - 1)).toBe(true);
    expect(opaque(sprite, FOLK_ANCHOR.x + 1, FOLK_ANCHOR.y - 1)).toBe(true);
  });

  it("keeps every figure to six colours, connected, with the dark outline", () => {
    for (const role of FOLK_ROLES) {
      for (const biome of FOLK_BIOMES) {
        for (const variant of FOLK_VARIANTS) {
          for (const direction of FOLK_DIRECTIONS) {
            for (let frame = 0; frame < FOLK_FRAMES; frame++) {
              const sprite = folkSprite(spec({ role, biome, variant, direction, frame }));
              const label = `${role}/${biome}/${variant}/${direction}/${frame}`;
              expect(sprite.colours.length, label).toBeLessThanOrEqual(6);
              expect(sprite.colours[0], label).toBe(FOLK_OUTLINE);
              expect(components(sprite), label).toBe(1);
            }
          }
        }
      }
    }
  });

  it("is deterministic, and the seed changes skin and hair only", () => {
    const a = folkSprite(spec());
    const b = folkSprite(spec());
    expect(hashFolk(a)).toBe(hashFolk(b));
    const seeds = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    const hashes = new Set(seeds.map((seed) => hashFolk(folkSprite(spec({ seed })))));
    expect(hashes.size).toBeGreaterThan(1);
    // Same silhouette whatever the seed: the opaque mask never changes.
    const mask = (seed: string) =>
      [...folkSprite(spec({ seed })).data].filter((_, i) => i % 4 === 3).join(",");
    for (const seed of seeds) expect(mask(seed)).toBe(mask("one"));
  });

  it("roles, directions and walk frames all read differently", () => {
    const byRole = FOLK_ROLES.map((role) => hashFolk(folkSprite(spec({ role }))));
    expect(new Set(byRole).size).toBe(FOLK_ROLES.length);
    const byDirection = FOLK_DIRECTIONS.map((direction) =>
      hashFolk(folkSprite(spec({ direction }))),
    );
    expect(new Set(byDirection).size).toBe(FOLK_DIRECTIONS.length);
    for (const role of FOLK_ROLES) {
      const frames = [0, 1, 2, 3].map((frame) => hashFolk(folkSprite(spec({ role, frame }))));
      expect(new Set(frames).size, `${role} frames`).toBeGreaterThanOrEqual(3);
    }
  });

  it("the child is shorter than the adults and the elder's robe reaches the ground", () => {
    const topRow = (role: (typeof FOLK_ROLES)[number]) => {
      const sprite = folkSprite(spec({ role }));
      for (let y = 0; y < sprite.h; y++)
        for (let x = 0; x < sprite.w; x++) if (opaque(sprite, x, y)) return y;
      return -1;
    };
    expect(topRow("child")).toBeGreaterThan(topRow("farmer"));
    const elder = folkSprite(spec({ role: "elder" }));
    // Robe hem: the whole bottom body row is filled, cane included.
    for (let x = 1; x <= FOLK_BODY_W; x++) expect(opaque(elder, x, 8)).toBe(true);
  });

  it("reduced motion freezes folk on frame 0 whatever the clock says", () => {
    for (const t of [0, 179, 180, 720, 60_000, 86_400_000]) {
      expect(folkFrameAt(t, true)).toBe(0);
      expect(folkFrameAt(t, true, 3)).toBe(0);
    }
    const frames = new Set([0, 180, 360, 540].map((t) => folkFrameAt(t, false)));
    expect(frames.size).toBe(4);
  });

  it("packs every villager into one 512×512 atlas with a manifest", () => {
    const atlas = folkAtlas("test");
    expect(atlas.size).toBe(FOLK_ATLAS_SIZE);
    expect(atlas.data.length).toBe(512 * 512 * 4);
    expect(atlas.manifest.length).toBe(
      FOLK_ROLES.length * FOLK_BIOMES.length * FOLK_VARIANTS.length * FOLK_DIRECTIONS.length,
    );
    expect(atlas.used).toBeGreaterThan(0);
    expect(atlas.used).toBeLessThan(0.6);
    for (const entry of atlas.manifest) {
      expect(entry.frames).toBe(4);
      expect(entry.x + entry.w).toBeLessThanOrEqual(512);
      expect(entry.y + entry.h).toBeLessThanOrEqual(512);
      expect(entry.anchor).toEqual({ x: FOLK_ANCHOR.x, y: FOLK_ANCHOR.y });
    }
    const again = folkAtlas("test");
    expect(Buffer.from(again.data).equals(Buffer.from(atlas.data))).toBe(true);
  });

  it("matches the pinned pixel hashes (update only with Hark's review)", () => {
    const expected: Record<string, string> = {
      farmer: "da819cc5",
      trader: "16fb294c",
      guard: "ce314789",
      child: "cb792f59",
      elder: "cf512397",
    };
    for (const role of FOLK_ROLES) {
      expect(hashFolk(folkSprite(spec({ role }))), role).toBe(expected[role]);
    }
  });
});
