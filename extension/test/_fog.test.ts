import { writeFileSync } from "node:fs";
import { LANDMARKS, WORLD_HEIGHT, WORLD_SEED, WORLD_WIDTH } from "@wildweb/shared";
import { it } from "vitest";
import { buildFeatures } from "../src/hub/atlas/features";
import { ART_PX, CHUNK } from "../src/hub/atlas/lod";
import { paintFog, paintTerrain } from "../src/hub/atlas/paint";

it("fog", () => {
  const f = buildFeatures(WORLD_SEED);
  const lm = LANDMARKS.find((l) => l.biome === "jungle")!;
  const cellTiles = 4;
  const cols = Math.ceil(WORLD_WIDTH / cellTiles),
    rows = Math.ceil(WORLD_HEIGHT / cellTiles);
  const explored = new Float32Array(cols * rows).fill(1);
  const fx = lm.x + 5,
    fy = lm.y + 3;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x = (c + 0.5) * cellTiles,
        y = (r + 0.5) * cellTiles;
      if (Math.hypot(x - fx, (y - fy) * 1.3) < 7) explored[r * cols + c] = 0;
    }
  const field = { cols, rows, cellTiles, explored };
  const cx0 = Math.floor((lm.x * ART_PX[2]) / CHUNK),
    cy0 = Math.floor((lm.y * ART_PX[2]) / CHUNK);
  const W = 3 * CHUNK,
    H = 2 * CHUNK;
  const img = Buffer.alloc(W * H * 4);
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 3; i++) {
      const t = paintTerrain(f, 2, cx0 + i, cy0 + j);
      const g = paintFog(field, 2, cx0 + i, cy0 + j);
      for (let y = 0; y < CHUNK; y++)
        for (let x = 0; x < CHUNK; x++) {
          const s = (y * CHUNK + x) * 4,
            d = ((j * CHUNK + y) * W + i * CHUNK + x) * 4;
          const a = g.data[s + 3]! / 255;
          for (let k = 0; k < 3; k++)
            img[d + k] = Math.round(t.data[s + k]! * (1 - a) + g.data[s + k]! * a);
          img[d + 3] = 255;
        }
    }
  writeFileSync("/tmp/fog.rgba", img);
});
