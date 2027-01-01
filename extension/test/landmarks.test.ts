// Landmark art and footprint QA (ADR-0078).
import { LANDMARKS, TRIBE_IDS } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { closeRoadPts } from "../src/hub/atlas/close/paths";
import { buildFeatures, inLandmarkFoot, LANDMARK_PORCH, type Pt } from "../src/hub/atlas/features";
import { largestFlat, strayLines } from "../src/hub/atlas/lairs/art-qa";
import { composeLandmark } from "../src/hub/atlas/lairs/landmarks";

/** Whether a point is on a landmark door's own approach (the straight porch stretch). */
const onApproach = (p: Pt, l: { x: number; y: number }) =>
  Math.abs(p.x - (l.x + 0.5)) <= 0.7 && p.y - (l.y + 0.5) >= -0.05;

describe("landmark footprints and roads", () => {
  const features = buildFeatures();
  const land = features.roads.filter((r) => r.kind !== "ferry");

  it("keeps every road out of every landmark footprint, in the plan and in the Close view", () => {
    const bad: string[] = [];
    for (const r of land)
      for (const [view, pts] of [
        ["plan", r.pts],
        ["close", closeRoadPts(r, features)],
      ] as const)
        for (const l of LANDMARKS)
          for (const p of pts)
            if (inLandmarkFoot(p, l) && !onApproach(p, l))
              bad.push(`${view} ${l.name} ${p.x.toFixed(2)},${p.y.toFixed(2)}`);
    expect(bad).toEqual([]);
  }, 60_000);

  it("brings every landmark's roads to its door from the porch, in front", () => {
    for (const l of LANDMARKS) {
      const door = { x: l.x + 0.5, y: l.y + 0.5 };
      const ends = land
        .map((r) => r.pts)
        .map((pts) => {
          const a = pts[0]!;
          return Math.hypot(a.x - door.x, a.y - door.y) < 1e-6 ? [...pts].reverse() : pts;
        })
        .filter((pts) => {
          const z = pts[pts.length - 1]!;
          return Math.hypot(z.x - door.x, z.y - door.y) < 1e-6;
        });
      // Every landmark is reached by a road or (islands) a ferry.
      const ferry = features.roads.some(
        (r) =>
          r.kind === "ferry" &&
          [r.pts[0]!, r.pts[r.pts.length - 1]!].some(
            (p) => Math.hypot(p.x - door.x, p.y - door.y) < 1e-6,
          ),
      );
      expect(ends.length > 0 || ferry, l.name).toBe(true);
      for (const pts of ends) {
        // The last stretch runs straight up from the porch to the door.
        let k = pts.length - 1;
        while (k > 0 && Math.abs(pts[k]!.y - door.y - LANDMARK_PORCH) > 1e-6) k--;
        const porch = pts[k]!;
        expect(porch.y - door.y, l.name).toBeCloseTo(LANDMARK_PORCH, 6);
        expect(porch.x, l.name).toBeCloseTo(door.x, 6);
        for (const p of pts.slice(k)) expect(p.x, l.name).toBeCloseTo(door.x, 6);
      }
    }
  });
});

describe("landmark art quality", () => {
  const owners = [null, ...TRIBE_IDS] as const;

  it("has no 1 px stray lines and no large flat fills, deterministically", () => {
    for (const l of LANDMARKS)
      for (const t of owners) {
        const a = composeLandmark(l.domain, l.biome, t);
        expect(strayLines(a), `${l.name} ${t}`).toEqual([]);
        // The ground skirt (at and below the anchor) is meant to be flat.
        expect(largestFlat(a, a.anchorY - 8), `${l.name} ${t}`).toBeLessThan(1000);
      }
    const a = composeLandmark("bbc.co.uk", "swamp", null);
    const b = composeLandmark("bbc.co.uk", "swamp", null);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
  }, 120_000);

  it("finds a dashed 1 px line of a foreign colour across a surface", () => {
    const w = 20;
    const h = 5;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([120, 114, 106, 255], i * 4);
    for (let x = 2; x < 18; x++) if (x % 4 !== 3) data.set([118, 160, 70, 255], (2 * w + x) * 4);
    expect(strayLines({ w, h, data })).toHaveLength(1);
    expect(largestFlat({ w, h, data })).toBeGreaterThan(10);
  });
});
