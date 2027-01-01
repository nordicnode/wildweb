import { describe, expect, it } from "vitest";
import {
  type BiomeId,
  CARAVAN_SPEED_TILES_PER_HOUR,
  CONTINENTS,
  caravanPositions,
  coastToward,
  mst,
  pointAlong,
  polylineLength,
  routeLandAt,
} from "../src/index";

const HOUR_MS = 3_600_000;

describe("mst", () => {
  it("joins every point with the shortest total set of edges", () => {
    const square = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ];
    const edges = mst(square);
    expect(edges).toHaveLength(3);
    const total = edges.reduce((sum, [a, b]) => {
      const pa = square[a]!;
      const pb = square[b]!;
      return sum + Math.hypot(pa.x - pb.x, pa.y - pb.y);
    }, 0);
    expect(total).toBeCloseTo(6, 6);
  });

  it("gives the same edges in the same order every time", () => {
    const pts = [
      { x: 3, y: 9 },
      { x: 14, y: 2 },
      { x: 15, y: 8 },
      { x: 8, y: 8 },
      { x: 4, y: 3 },
    ];
    expect(mst(pts)).toEqual(mst(pts));
  });

  it("has nothing to join for zero or one point", () => {
    expect(mst([])).toEqual([]);
    expect(mst([{ x: 1, y: 1 }])).toEqual([]);
  });
});

describe("coastToward", () => {
  it("steps back from the strait to the first land and centres it in the tile", () => {
    const swamp = CONTINENTS.swamp;
    const isLand = (p: { x: number; y: number }) =>
      Math.hypot(p.x - swamp.cx, p.y - swamp.cy) <= 12;
    const land = coastToward("swamp", "bazaar", isLand);
    expect(land.x % 1).toBe(0.5);
    expect(land.y % 1).toBe(0.5);
    expect(Math.hypot(land.x - swamp.cx, land.y - swamp.cy)).toBeLessThanOrEqual(13);
  });

  it("returns the coast of the continent it starts from, not a random spot", () => {
    const a = coastToward("reef", "jungle");
    const b = coastToward("jungle", "reef");
    expect(a).not.toEqual(b);
    for (const [from, to] of [
      ["swamp", "bazaar"],
      ["jungle", "reef"],
      ["caverns", "highlands"],
    ] as [BiomeId, BiomeId][]) {
      expect(routeLandAt(coastToward(from, to).x, coastToward(from, to).y)).toBe(true);
    }
  });

  it("finds a coast with any step size, never past the centre", () => {
    const swamp = CONTINENTS.swamp;
    const isLand = (p: { x: number; y: number }) =>
      Math.hypot(p.x - swamp.cx, p.y - swamp.cy) <= 12;
    const fine = coastToward("swamp", "bazaar", isLand, 0.25);
    const coarse = coastToward("swamp", "bazaar", isLand, 2);
    expect(Math.hypot(fine.x - swamp.cx, fine.y - swamp.cy)).toBeLessThanOrEqual(13);
    expect(Math.hypot(coarse.x - swamp.cx, coarse.y - swamp.cy)).toBeLessThanOrEqual(13);
  });
});

describe("caravans", () => {
  const road = [
    { x: 0, y: 0 },
    { x: 3, y: 4 },
    { x: 3, y: 10 },
  ];

  it("measures the polyline", () => {
    expect(polylineLength(road)).toBeCloseTo(11, 6);
    expect(pointAlong(road, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(road, 5)).toEqual({ x: 3, y: 4 });
    expect(pointAlong(road, 11)).toEqual({ x: 3, y: 10 });
    expect(pointAlong(road, 99)).toEqual({ x: 3, y: 10 });
  });

  it("puts a caravan on the road from the seed and the clock alone", () => {
    const t0 = Date.UTC(2027, 0, 4, 12, 0);
    const before = caravanPositions(road, { seed: "wildweb-world-v1", nowMs: t0, count: 3 });
    const again = caravanPositions(road, { seed: "wildweb-world-v1", nowMs: t0, count: 3 });
    expect(again).toEqual(before);
    expect(before).toHaveLength(3);
    for (const c of before) {
      expect(c.t).toBeGreaterThanOrEqual(0);
      expect(c.t).toBeLessThanOrEqual(1);
      const onRoad = c.x === 0 || c.x === 3 || (c.x > 0 && c.x < 3 && c.y >= 0 && c.y <= 4);
      expect(onRoad).toBe(true);
    }
  });

  it("moves at the set pace, in both directions", () => {
    const t0 = Date.UTC(2027, 0, 4, 12, 0);
    const start = caravanPositions(road, { seed: "s", nowMs: t0, count: 2 });
    const later = caravanPositions(road, { seed: "s", nowMs: t0 + HOUR_MS, count: 2 });
    expect(start[0]!.forward).toBe(true);
    expect(start[1]!.forward).toBe(false);
    const moved = Math.abs(later[0]!.t - start[0]!.t) * polylineLength(road);
    const wrappedMoved = 11 - moved;
    expect(Math.min(moved, wrappedMoved)).toBeCloseTo(CARAVAN_SPEED_TILES_PER_HOUR, 6);
  });

  it("changes place with the seed and wraps around over a day", () => {
    const t0 = Date.UTC(2027, 0, 4, 12, 0);
    const a = caravanPositions(road, { seed: "one", nowMs: t0, count: 1 })[0]!;
    const b = caravanPositions(road, { seed: "two", nowMs: t0, count: 1 })[0]!;
    expect(a.t).not.toBe(b.t);
    const dayLater = caravanPositions(road, {
      seed: "one",
      nowMs: t0 + 24 * HOUR_MS,
      count: 1,
    })[0]!;
    expect(dayLater.t).toBeGreaterThanOrEqual(0);
    expect(dayLater.t).toBeLessThanOrEqual(1);
  });

  it("has no caravans on a route with no length", () => {
    expect(caravanPositions([{ x: 1, y: 1 }], { seed: "s", nowMs: 0 })).toEqual([]);
    expect(caravanPositions(road, { seed: "s", nowMs: 0, count: 0 })).toEqual([]);
  });
});
