import { LANDMARKS, WORLD_HEIGHT, WORLD_WIDTH } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { CLOSE_PUFF_R } from "../src/hub/atlas/close/fog";
import { landGrid, VEIL_WATER_ALPHA } from "../src/hub/atlas/fog-veil";
import { ART_PX, CHUNK, type Lod } from "../src/hub/atlas/lod";
import { paintFog } from "../src/hub/atlas/paint";

// Fog veil (ADR-0074): unexplored land shows through a dithered veil, water
// gets a thin wash, Close puffs stay small and only on the fog's edge.
const cols = Math.ceil(WORLD_WIDTH / 4);
const rows = Math.ceil(WORLD_HEIGHT / 4);
const field = (fill: (c: number, r: number) => number) => {
  const explored = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) explored[r * cols + c] = fill(c, r);
  return { cols, rows, cellTiles: 4, explored };
};
const dark = field(() => 0);
const chunkOf = (lod: Lod, x: number, y: number): [number, number] => [
  Math.floor((x * ART_PX[lod]) / CHUNK),
  Math.floor((y * ART_PX[lod]) / CHUNK),
];

/** Mean alpha over land and over water pixels of a painted chunk. */
function cover(lod: Lod, cx: number, cy: number, buf: { data: Uint8ClampedArray }) {
  const g = landGrid(cx * CHUNK, cy * CHUNK, CHUNK, ART_PX[lod], 1);
  let land = 0;
  let landN = 0;
  let water = 0;
  let waterN = 0;
  for (let i = 0; i < CHUNK * CHUNK; i++) {
    const a = buf.data[i * 4 + 3]! / 255;
    if (g.land[i]) {
      land += a;
      landN++;
    } else {
      water += a;
      waterN++;
    }
  }
  return { land: land / Math.max(1, landN), landN, water: water / Math.max(1, waterN), waterN };
}

describe("fog veil (ADR-0074)", () => {
  const caverns = LANDMARKS.find((l) => l.biome === "caverns")!;

  it("paints the same pixels twice (deterministic) at every level", () => {
    for (const lod of [0, 1, 2] as const) {
      const [cx, cy] = chunkOf(lod, caverns.x, caverns.y);
      const a = paintFog(dark, lod, cx, cy);
      const b = paintFog(dark, lod, cx, cy);
      expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    }
  });

  it("keeps unexplored land visible at Close: ~55-70% veil on land, thinner on water", () => {
    for (const lm of LANDMARKS.filter((_, i) => i % 4 === 0)) {
      const [cx, cy] = chunkOf(2, lm.x + 0.5, lm.y + 0.5);
      const c = cover(2, cx, cy, paintFog(dark, 2, cx, cy));
      expect(c.landN).toBeGreaterThan(1000);
      expect(c.land).toBeGreaterThanOrEqual(0.55);
      expect(c.land).toBeLessThanOrEqual(0.7);
      if (c.waterN > 1000) expect(c.water).toBeLessThanOrEqual(VEIL_WATER_ALPHA + 0.02);
    }
  });

  it("World fog keeps continents as silhouettes: land veiled, sea only washed", () => {
    // A World chunk spanning a coast: the whole map unexplored.
    let checked = 0;
    for (let cy = 0; cy * CHUNK < WORLD_HEIGHT * ART_PX[0]; cy++)
      for (let cx = 0; cx * CHUNK < WORLD_WIDTH * ART_PX[0]; cx++) {
        const c = cover(0, cx, cy, paintFog(dark, 0, cx, cy));
        if (c.landN < 2000 || c.waterN < 2000) continue;
        checked++;
        expect(c.land).toBeGreaterThanOrEqual(0.5);
        expect(c.land).toBeLessThanOrEqual(0.72);
        // Water reads as water: a flat wash, plus the lit rim where it meets explored map.
        expect(c.water).toBeLessThan(c.land - 0.2);
      }
    expect(checked).toBeGreaterThan(0);
  });

  it("clears explored map and draws Close cloud banks only on the fog's edge, never screen-sized", () => {
    const clear = paintFog(
      field(() => 1),
      2,
      ...chunkOf(2, caverns.x, caverns.y),
    );
    expect(clear.data.some((v, i) => i % 4 === 3 && v > 0)).toBe(false);
    // Half the map explored (left of the caverns landmark): the edge runs through its chunk.
    const edgeCol = Math.floor(caverns.x / 4);
    const half = field((c) => (c < edgeCol ? 1 : 0));
    const [cx, cy] = chunkOf(2, caverns.x, caverns.y);
    const buf = paintFog(half, 2, cx, cy);
    let solid = 0;
    let bright = 0;
    // Cloud banks are see-through mist, never solid stepping-stone ovals:
    // most bank pixels stay near the veil's tone, only crowns catch light.
    for (let i = 3; i < buf.data.length; i += 4) {
      if (buf.data[i]! >= 140 && buf.data[i - 1]! > 125) solid++;
      if (buf.data[i - 1]! > 165) bright++;
    }
    expect(solid).toBeGreaterThan(200); // cloud banks along the edge
    expect(solid).toBeLessThan(CHUNK * CHUNK * 0.35); // ...not a wall of cloud
    expect(bright).toBeLessThan(solid * 0.5);
    // Largest lobe: at most a third of a tile in radius (13 art px at 40 px/tile).
    expect(Math.max(...CLOSE_PUFF_R) * 1.35).toBeLessThanOrEqual(0.34);
  });
});
