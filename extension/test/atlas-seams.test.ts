// Chunk seams (ADR-0076): every terrain chunk must be exactly the matching
// quarter of one painting of the 2x2 square around it, at every level, in
// dense mountains, forest and around hamlet lairs. A sprite anchored in one
// chunk and reaching into its neighbour is drawn by both, chosen the same way
// and in the same order, so the edge between them never shows.
import { type BiomeId, WORLD_BIOMES, WORLD_HEIGHT, WORLD_WIDTH } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { flora } from "../src/hub/atlas/close/flora";
import { closeReach } from "../src/hub/atlas/close/ground";
import { buildFeatures } from "../src/hub/atlas/features";
import { ART_PX, CHUNK, type Lod } from "../src/hub/atlas/lod";
import { paintTerrain, paintTerrainRect } from "../src/hub/atlas/paint";
import { sample } from "../src/hub/atlas/terrain";

const features = buildFeatures();

/** The tile with the strongest ridges in a biome (dense mountains). */
function ridgeTile(biome: BiomeId): { x: number; y: number } {
  let best = { x: 0, y: 0, m: -1 };
  for (let y = 2; y < WORLD_HEIGHT - 2; y++)
    for (let x = 2; x < WORLD_WIDTH - 2; x++) {
      const s = sample(x + 0.5, y + 0.5, 1);
      if (!s.land || WORLD_BIOMES[s.bi] !== biome) continue;
      if (s.mtn > best.m) best = { x, y, m: s.mtn };
    }
  return best;
}

/** The tile with the densest moisture (forest) in a biome. */
function forestTile(biome: BiomeId): { x: number; y: number } {
  let best = { x: 0, y: 0, m: -1 };
  for (let y = 2; y < WORLD_HEIGHT - 2; y++)
    for (let x = 2; x < WORLD_WIDTH - 2; x++) {
      const s = sample(x + 0.5, y + 0.5, 1);
      if (!s.land || WORLD_BIOMES[s.bi] !== biome || s.mtn > 0.3) continue;
      if (s.moist > best.m) best = { x, y, m: s.moist };
    }
  return best;
}

/** Mismatched pixels between four chunks and one painting of their 2x2 square. */
function seamMismatch(lod: Lod, tile: { x: number; y: number }): number {
  const A = ART_PX[lod];
  // The chunk corner nearest the tile, so both seams cross the feature.
  const cx = Math.max(0, Math.round((tile.x * A) / CHUNK) - 1);
  const cy = Math.max(0, Math.round((tile.y * A) / CHUNK) - 1);
  const big = paintTerrainRect(features, lod, cx * CHUNK, cy * CHUNK, CHUNK * 2);
  let bad = 0;
  for (const [dx, dy] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ] as const) {
    const ch = paintTerrain(features, lod, cx + dx, cy + dy);
    for (let y = 0; y < CHUNK; y++)
      for (let x = 0; x < CHUNK; x++) {
        const i = (y * CHUNK + x) * 4;
        const j = ((y + dy * CHUNK) * CHUNK * 2 + x + dx * CHUNK) * 4;
        if (
          ch.data[i] !== big.data[j] ||
          ch.data[i + 1] !== big.data[j + 1] ||
          ch.data[i + 2] !== big.data[j + 2] ||
          ch.data[i + 3] !== big.data[j + 3]
        )
          bad++;
      }
  }
  return bad;
}

describe("chunk seams (ADR-0076)", () => {
  it("sizes the Close candidate window from the tallest and widest scenery", () => {
    const r = closeReach();
    for (const b of WORLD_BIOMES)
      for (const k of ["crag", "cragSnow", "pine", "pineSnow", "tree", "spire"] as const)
        for (let v = 0; v < 6; v++) {
          const art = flora(b as BiomeId, k, (v + 0.5) / 6);
          expect(art.ay).toBeLessThan(r.up);
          expect(Math.max(art.ax, art.w - 1 - art.ax)).toBeLessThan(r.side);
        }
    // Crags are far taller than the old 64 px candidate margin reached below.
    expect(r.up).toBeGreaterThan(64);
  }, 60_000);

  for (const lod of [0, 1] as const)
    it(`matches one big painting across chunk edges at ${lod === 0 ? "World" : "Region"}`, () => {
      for (const t of [
        ridgeTile("caverns"),
        ridgeTile("highlands"),
        forestTile("jungle"),
        features.places[0]!,
      ])
        expect(seamMismatch(lod, t)).toBe(0);
    }, 120_000);

  it("matches one big painting across chunk edges at Close: cavern and highland ranges", () => {
    expect(seamMismatch(2, ridgeTile("caverns"))).toBe(0);
    expect(seamMismatch(2, ridgeTile("highlands"))).toBe(0);
  }, 120_000);

  it("matches one big painting across chunk edges at Close: forest and a hamlet's lairs", () => {
    expect(seamMismatch(2, forestTile("jungle"))).toBe(0);
    const pl = features.places.find((p) => p.biome === "highlands") ?? features.places[0]!;
    expect(seamMismatch(2, pl)).toBe(0);
  }, 120_000);
});
