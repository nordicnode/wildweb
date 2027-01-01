// Tree outlines (Mikey 2026-12-31: "some trees seem to have some weird white
// outline"): scenery trees and plants keep their dark outline and their own
// leaf shading; near-white appears only on the deliberate snow variants.
import { type BiomeId, WORLD_BIOMES } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { FLORA_KINDS, FLORA_VARIANTS, type FloraKind, flora } from "../src/hub/atlas/close/flora";
import { TREE_P } from "../src/hub/atlas/paint";
import { PixBuf } from "../src/hub/atlas/pix";
import * as S from "../src/hub/atlas/sprites";

const nearWhite = (r: number, g: number, b: number): boolean =>
  Math.min(r, g, b) > 185 && Math.max(r, g, b) - Math.min(r, g, b) < 50;

/** Trees and plants (crags, rocks, crystals and mushrooms are not foliage). */
const PLANTS: FloraKind[] = [
  "tree",
  "treeAlt",
  "bloomTree",
  "palm",
  "pine",
  "willow",
  "dead",
  "bush",
  "bloomBush",
  "cactus",
  "reeds",
  "fern",
];

/** Near-white pixels within two pixels of the sprite's edge (outline and the rim inside it). */
function rimWhite(w: number, h: number, data: Uint8ClampedArray): number {
  const op = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3]! > 0;
  let n = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!op(x, y)) continue;
      let edge = false;
      for (let j = -2; j <= 2 && !edge; j++)
        for (let k = -2; k <= 2; k++)
          if (Math.abs(j) + Math.abs(k) <= 2 && !op(x + k, y + j)) {
            edge = true;
            break;
          }
      const i = (y * w + x) * 4;
      if (edge && nearWhite(data[i]!, data[i + 1]!, data[i + 2]!)) n++;
    }
  return n;
}

describe("tree outlines", () => {
  it("has snow on the pineSnow variant only, never on plain pines", () => {
    expect(FLORA_KINDS).toContain("pineSnow");
    for (const b of WORLD_BIOMES)
      for (let v = 0; v < FLORA_VARIANTS; v++) {
        const plain = flora(b as BiomeId, "pine", (v + 0.5) / FLORA_VARIANTS);
        const snowy = flora(b as BiomeId, "pineSnow", (v + 0.5) / FLORA_VARIANTS);
        expect(rimWhite(plain.w, plain.h, plain.data)).toBe(0);
        expect(rimWhite(snowy.w, snowy.h, snowy.data)).toBeGreaterThan(0);
      }
  });

  it("draws no near-white outline pixel on any Close tree or plant in any biome", () => {
    for (const b of WORLD_BIOMES)
      for (const k of PLANTS)
        for (let v = 0; v < FLORA_VARIANTS; v++) {
          const a = flora(b as BiomeId, k, (v + 0.5) / FLORA_VARIANTS);
          expect(rimWhite(a.w, a.h, a.data), `${b} ${k} #${v}`).toBe(0);
        }
  });

  it("draws no near-white pixel on any Region tree in any biome", () => {
    for (const b of WORLD_BIOMES) {
      const p = TREE_P[b as BiomeId];
      const buf = new PixBuf(64, 64, 0, 0);
      S.pine(buf, 12, 40, 12, p);
      S.roundTree(buf, 30, 40, 4.3, p);
      S.palm(buf, 46, 40, 9, false, p);
      S.willow(buf, 20, 60, 3.8, p);
      S.deadTree(buf, 44, 60, 7);
      let n = 0;
      for (let i = 0; i < buf.data.length; i += 4)
        if (buf.data[i + 3] && nearWhite(buf.data[i]!, buf.data[i + 1]!, buf.data[i + 2]!)) n++;
      expect(n, b).toBe(0);
    }
  });
});
