import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREATURE_PARTS } from "../src/creature-parts";
import {
  type CreatureGenome,
  GILDED_PITCH,
  genomeToRecipe,
  type RgbaImage,
  randomGenome,
  renderCreature,
} from "../src/index";
import { decodePng } from "./helpers/png";

// ADR-0062: Gilded facets are drawn on the finished 48 px sprite as one-pixel
// lines at a fixed pitch, so they read the same at every size instead of
// breaking into noise on small creatures.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const atlas: RgbaImage = decodePng(path.join(ROOT, "extension/public", CREATURE_PARTS.atlas.src));
const FX = 4;
const bright = (c: number) => c === FX * 8 + 6 || c === FX * 8 + 7;

describe("Gilded facets (ADR-0062)", () => {
  it("draws one-pixel lines at every size: no two bright facet pixels side by side", () => {
    let lines = 0;
    for (let i = 0; i < 40; i++) {
      for (const size of [0, 1, 2, 3] as const) {
        const g = { ...randomGenome(`gilded-test:${i}`), size, variants: ["gilded"] };
        const r = renderCreature(genomeToRecipe(g as CreatureGenome), atlas);
        for (let y = 0; y < 48; y++) {
          for (let x = 0; x < 47; x++) {
            const a = r.codes[y * 48 + x] as number;
            if (!bright(a)) continue;
            lines++;
            expect(
              bright(r.codes[y * 48 + x + 1] as number),
              `${i} size ${size} at ${x},${y}`,
            ).toBe(false);
          }
        }
      }
    }
    // Enough lattice to read: about one bright pixel per pitch along each line.
    expect(lines).toBeGreaterThan(40 * 4 * 12);
    expect(GILDED_PITCH).toBe(6);
  });
});
