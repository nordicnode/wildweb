// Task #21: stage-1 silhouettes must read at Close-view map scale.
// Each branch kind grows a silhouette appendage (crest/horns/tail/
// crown) outside the scaled body, in branch colours. Regions exclude
// the top-left branch badge, which already sits in the corner.
import { describe, expect, it } from "vitest";
import { evolutionLook, evolvedSpritePixels } from "../src/evolution-look";

function blob(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(48 * 48 * 4);
  for (let y = 18; y < 38; y++) {
    for (let x = 16; x < 32; x++) px.set([120, 90, 60, 255], (y * 48 + x) * 4);
  }
  return px;
}

const opaque = (px: Uint8ClampedArray, x: number, y: number) =>
  (px[(y * 48 + x) * 4 + 3] ?? 0) >= 128;

function anyOpaque(px: Uint8ClampedArray, x0: number, x1: number, y0: number, y1: number) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (opaque(px, x, y)) return true;
  return false;
}

const evolved = (branch: string) => {
  const look = evolutionLook({ stage: 1, evolution: branch });
  if (!look) throw new Error(branch);
  return evolvedSpritePixels(blob(), look);
};

describe("stage-1 silhouette appendages (task #21)", () => {
  it("weather grows a crest above the body centre", () => {
    // Scaled body top is ~16; crest spikes reach y<=11 over the centre.
    expect(anyOpaque(evolved("weather:snow"), 18, 30, 6, 11)).toBe(true);
  });
  it("phase grows horns at both top corners of the body", () => {
    const px = evolved("phase:night");
    expect(anyOpaque(px, 11, 17, 6, 13)).toBe(true);
    expect(anyOpaque(px, 30, 36, 6, 13)).toBe(true);
  });
  it("biome grows tail fins at both lower sides", () => {
    const px = evolved("biome:swamp");
    expect(anyOpaque(px, 6, 12, 28, 37)).toBe(true);
    expect(anyOpaque(px, 35, 41, 28, 37)).toBe(true);
  });
  it("item grows a crown above the body", () => {
    expect(anyOpaque(evolved("item:berry-pouch"), 18, 30, 6, 11)).toBe(true);
  });
  it("base pixels are not mutated and appendages differ per branch", () => {
    const base = blob();
    const before = new Uint8ClampedArray(base);
    const look = evolutionLook({ stage: 1, evolution: "weather:snow" });
    if (!look) throw new Error("look");
    evolvedSpritePixels(base, look);
    expect(base).toEqual(before);
    const sig = (b: string) => {
      const px = evolved(b);
      let s = "";
      for (let i = 3; i < px.length; i += 4) s += (px[i] ?? 0) >= 128 ? "1" : "0";
      return s;
    };
    const sigs = ["weather:snow", "phase:night", "biome:swamp", "item:x"].map(sig);
    expect(new Set(sigs).size).toBe(4);
  });
});
