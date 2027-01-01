import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLogo, encodePng, wordmark } from "../../scripts/art/logo";
import { ART_SIZES, LOGO_ART } from "../src/art";

// The logo (ADR-0081) is drawn in code from hand-placed pixel grids. These tests
// pin the committed PNGs to the generator, so an edited grid that was not
// re-rendered (or a hand-edited PNG) fails here.

const publicFile = (relative: string) =>
  readFileSync(new URL(`../public/${relative}`, import.meta.url));

function alphaAt(png: { width: number; data: Uint8Array }, x: number, y: number): number {
  return png.data[(y * png.width + x) * 4 + 3] as number;
}

describe("Wildweb logo (ADR-0081)", () => {
  const logo = buildLogo();

  it("keeps the committed lockup and icons in step with scripts/art/logo.ts", () => {
    expect(encodePng(logo.lock).equals(publicFile(LOGO_ART.lockup))).toBe(true);
    expect(encodePng(logo.e16).equals(publicFile("icon-16.png"))).toBe(true);
    expect(encodePng(logo.e32).equals(publicFile("icon-32.png"))).toBe(true);
  });

  it("draws the emblem at 16 and 32 px on a transparent square", () => {
    for (const [img, size] of [
      [logo.e16, 16],
      [logo.e32, 32],
    ] as const) {
      expect([img.width, img.height]).toEqual([size, size]);
      for (const [x, y] of [
        [0, 0],
        [size - 1, 0],
        [0, size - 1],
        [size - 1, size - 1],
      ] as const) {
        expect(alphaAt(img, x, y)).toBe(0);
      }
      // Solid enough to read as a shape in the toolbar: at least half the cell.
      let solid = 0;
      for (let i = 3; i < img.data.length; i += 4) solid += img.data[i] ? 1 : 0;
      expect(solid).toBeGreaterThan((size * size) / 2);
    }
  });

  it("uses 1-bit alpha only, so nearest-neighbour scaling stays crisp", () => {
    for (const img of [logo.e16, logo.e32, logo.mark, logo.lock]) {
      for (let i = 3; i < img.data.length; i += 4) {
        expect([0, 255]).toContain(img.data[i]);
      }
    }
  });

  it("lays the lockup out at the size the UI reserves for it", () => {
    expect({ width: logo.lock.width, height: logo.lock.height }).toEqual(ART_SIZES.logo);
  });

  it("is deterministic", () => {
    expect(encodePng(wordmark()).equals(encodePng(buildLogo().mark))).toBe(true);
  });
});
