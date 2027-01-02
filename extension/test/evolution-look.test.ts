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

// A non-rectangular silhouette: low body on the left, head up on the
// right. Its bounding box is mostly empty air, so appendages placed
// from the box (the old code) float; rooted ones touch the body.
function offsetHead(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(48 * 48 * 4);
  const rect = (x0: number, x1: number, y0: number, y1: number) => {
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) px.set([120, 90, 60, 255], (y * 48 + x) * 4);
  };
  rect(6, 26, 30, 42); // body
  rect(24, 38, 26, 31); // neck
  rect(34, 41, 12, 27); // head, top-right
  return px;
}

function wide(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(48 * 48 * 4);
  for (let y = 16; y < 40; y++)
    for (let x = 1; x < 47; x++) px.set([120, 90, 60, 255], (y * 48 + x) * 4);
  return px;
}

const BRANCH_COLOURS: Record<string, Array<[number, number, number]>> = {
  "weather:snow": [
    [223, 244, 255],
    [127, 184, 216],
  ],
  "phase:night": [
    [154, 140, 255],
    [90, 74, 184],
  ],
  "biome:swamp": [
    [154, 184, 74],
    [90, 122, 42],
  ],
  "item:berry-pouch": [
    [246, 212, 136],
    [178, 122, 34],
  ],
};

// Every branch-coloured pixel outside the corner badge must be
// 4-connected to the body (through body/appendage/rim pixels): no
// floating parts, no empty row or column between part and body.
function expectConnected(base: Uint8ClampedArray, branch: string) {
  const look = evolutionLook({ stage: 1, evolution: branch });
  if (!look) throw new Error(branch);
  const px = evolvedSpritePixels(base, look);
  const isBody = (x: number, y: number) => {
    const i = (y * 48 + x) * 4;
    return px[i] === 120 && px[i + 1] === 90 && px[i + 2] === 60;
  };
  const seen = new Set<number>();
  const queue: Array<[number, number]> = [];
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 48; x++)
      if (isBody(x, y)) {
        seen.add(y * 48 + x);
        queue.push([x, y]);
      }
  expect(queue.length).toBeGreaterThan(0);
  while (queue.length) {
    const [x, y] = queue.pop() as [number, number];
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ] as const) {
      if (nx < 0 || ny < 0 || nx >= 48 || ny >= 48 || seen.has(ny * 48 + nx)) continue;
      if (!opaque(px, nx, ny)) continue;
      seen.add(ny * 48 + nx);
      queue.push([nx, ny]);
    }
  }
  const colours = BRANCH_COLOURS[branch] ?? [];
  let checked = 0;
  for (let y = 0; y < 48; y++) {
    for (let x = 0; x < 48; x++) {
      if (y < 10 && (x < 10 || x > 37)) continue; // corner badge
      const i = (y * 48 + x) * 4;
      if (!colours.some(([r, g, b]) => px[i] === r && px[i + 1] === g && px[i + 2] === b)) continue;
      checked++;
      expect(seen.has(y * 48 + x), `${branch} pixel at ${x},${y} floats`).toBe(true);
    }
  }
  expect(checked).toBeGreaterThan(10);
}

function countColour(
  px: Uint8ClampedArray,
  colour: [number, number, number],
  x0: number,
  x1: number,
  y0: number,
  y1: number,
) {
  let n = 0;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const i = (y * 48 + x) * 4;
      if (px[i] === colour[0] && px[i + 1] === colour[1] && px[i + 2] === colour[2]) n++;
    }
  return n;
}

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
  it("appendages root on the body of a non-rectangular silhouette", () => {
    for (const branch of Object.keys(BRANCH_COLOURS)) expectConnected(offsetHead(), branch);
  });
  it("both horns and both fins survive a sprite that fills the width", () => {
    const phase = evolutionLook({ stage: 1, evolution: "phase:night" });
    const biome = evolutionLook({ stage: 1, evolution: "biome:swamp" });
    if (!phase || !biome) throw new Error("look");
    const horns = evolvedSpritePixels(wide(), phase);
    // Horn shadow colour above the scaled body top (~y14), each side.
    expect(countColour(horns, [90, 74, 184], 0, 23, 0, 12)).toBeGreaterThan(4);
    expect(countColour(horns, [90, 74, 184], 24, 47, 0, 12)).toBeGreaterThan(4);
    const fins = evolvedSpritePixels(wide(), biome);
    // Fin shadow colour at flank height, each side (mirrored inward
    // when the body leaves no room outside the frame).
    expect(countColour(fins, [90, 122, 42], 0, 11, 18, 36)).toBeGreaterThan(4);
    expect(countColour(fins, [90, 122, 42], 36, 47, 18, 36)).toBeGreaterThan(4);
    for (const branch of Object.keys(BRANCH_COLOURS)) expectConnected(wide(), branch);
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
