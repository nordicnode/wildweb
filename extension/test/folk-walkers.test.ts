import { denCellAt, hashSeedString, MAP_CELL_TILES, WORLD_SEED } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import { buildFeatures } from "../src/hub/atlas/features";
import {
  allocateActivities,
  allocateWalkers,
  evalSettlement,
  evalThrong,
  FOLK_CAP,
  FolkClock,
  folkCapsForLod,
  REGION_CAP,
  settlementSeed,
  THRONG_DENSITY,
  THRONG_MAX,
  throngTiles,
  visibleWalkers,
  WALKER_SPEED,
  WALKER_STRIDE,
  type WalkerAlloc,
  type WalkerDemand,
} from "../src/hub/atlas/folk/agents";
import {
  FolkGovernor,
  GOV_DOWN_HOLD_MS,
  GOV_LADDER,
  GOV_SLOW_MS,
  GOV_UP_HOLD_MS,
  tierForDevice,
} from "../src/hub/atlas/folk/governor";
import { allocateRegion, regionRequest } from "../src/hub/atlas/folk/region";
import {
  buildWalkGraph,
  emptyWalkGraph,
  LAIR_DOOR,
  MAX_ROUTE_POINTS,
  MAX_ROUTES,
  ROUTE_ACTIVITIES,
  type VillageWalkLayout,
  type WalkGraph,
  type WalkLair,
} from "../src/hub/atlas/folk/walkgraph";
import { hamletLairs, LAIR_FOOT } from "../src/hub/atlas/places";
import { sample } from "../src/hub/atlas/terrain";

const features = buildFeatures();
const WORLD_SEED_INT = hashSeedString(WORLD_SEED);

/** A cell with the most hamlet lairs inside it, found the same way every run. */
function settlementCell(): { cell: number; lairs: WalkLair[] } {
  let best: { cell: number; lairs: WalkLair[] } = { cell: 0, lairs: [] };
  for (const p of features.places) {
    const cell = denCellAt(p.x, p.y);
    const col = cell % Math.ceil(256 / MAP_CELL_TILES);
    const row = Math.floor(cell / Math.ceil(256 / MAP_CELL_TILES));
    const x0 = col * MAP_CELL_TILES;
    const y0 = row * MAP_CELL_TILES;
    const lairs = hamletLairs(p, features)
      .filter((h) => h.x >= x0 && h.x < x0 + 4 && h.y >= y0 && h.y < y0 + 4)
      .map((h) => ({ x: h.x, y: h.y, tier: h.tier }));
    if (lairs.length > best.lairs.length) best = { cell, lairs };
  }
  return best;
}

const settlement = settlementCell();
const graph = buildWalkGraph(features, settlement.cell, []);

function inLairBody(lairs: readonly WalkLair[], x: number, y: number): boolean {
  for (const l of lairs) {
    const f = LAIR_FOOT[l.tier];
    if (Math.abs(x - l.x) < f.hw && y > l.y - f.up && y < l.y) return true;
  }
  return false;
}

function routeCounts(perActivity: number): Int32Array {
  const out = new Int32Array(ROUTE_ACTIVITIES);
  out.fill(perActivity);
  return out;
}

describe("walk graph (C6)", () => {
  it("finds a settlement with routes and respects the route caps", () => {
    expect(graph.routes).toBeGreaterThan(0);
    expect(graph.routes).toBeLessThanOrEqual(MAX_ROUTES);
    expect(graph.walkableTiles).toBeGreaterThan(0);
    let sum = 0;
    for (let a = 0; a < ROUTE_ACTIVITIES; a++) {
      const start = graph.actStart[a]!;
      const count = graph.actCount[a]!;
      for (let r = start; r < start + count; r++) {
        expect(graph.routeLen[r]!).toBeGreaterThanOrEqual(2);
        expect(graph.routeLen[r]!).toBeLessThanOrEqual(MAX_ROUTE_POINTS);
      }
      sum += count;
    }
    expect(sum).toBe(graph.routes);
  });

  it("same features, cell and dens give the same graph (same seed = same placement)", () => {
    const again = buildWalkGraph(features, settlement.cell, []);
    expect(again.routes).toBe(graph.routes);
    expect(again.walkableTiles).toBe(graph.walkableTiles);
    expect(Array.from(again.points)).toEqual(Array.from(graph.points));
    expect(Array.from(again.cum)).toEqual(Array.from(graph.cum));
    expect(Array.from(again.routeStart)).toEqual(Array.from(graph.routeStart));
  });

  it("an empty cell has no routes and no walkable ground", () => {
    const empty = emptyWalkGraph(42);
    expect(empty.routes).toBe(0);
    expect(empty.walkableTiles).toBe(0);
  });

  it("every sampled walker point over 10k (slot, t) is on dry ground, never in a lair body", () => {
    expect(graph.routes).toBeGreaterThan(0);
    let seed = 0x1234567;
    const next = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const counts = routeCounts(4);
    const buf = new Float32Array(ROUTE_ACTIVITIES * 4 * WALKER_STRIDE);
    const seedInt = settlementSeed(WORLD_SEED_INT, settlement.cell);
    let checked = 0;
    for (let i = 0; i < 10000; i++) {
      const activity = Math.floor(next() * ROUTE_ACTIVITIES);
      const slot = Math.floor(next() * 4);
      const t = next() * 4000;
      // Only points inside the walk window count (fades sit at the door).
      evalSettlement(graph, seedInt, counts, t, buf);
      const o = (activity * 4 + slot) * WALKER_STRIDE;
      const alpha = buf[o + 2]!;
      if (alpha <= 0) continue;
      const x = buf[o]! / 40;
      const y = buf[o + 1]! / 40;
      expect(sample(x, y, 1).land, `water at ${x},${y}`).toBe(true);
      expect(inLairBody(settlement.lairs, x, y), `lair at ${x},${y}`).toBe(false);
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("continuity: a walker never jumps more than speed*dt + 1 px between frames", () => {
    const seedInt = settlementSeed(WORLD_SEED_INT, settlement.cell);
    const counts = new Int32Array(ROUTE_ACTIVITIES);
    counts[0] = 1;
    counts[1] = 1;
    counts[2] = 1;
    const buf = new Float32Array(3 * WALKER_STRIDE);
    const dt = 0.1;
    const maxStep = ((WALKER_SPEED.min + WALKER_SPEED.span) * 40 + 4) * dt + 1;
    evalSettlement(graph, seedInt, counts, 0, buf);
    snapshot(buf, 3);
    let checked = 0;
    for (let step = 1; step < 600; step++) {
      const t = step * dt;
      evalSettlement(graph, seedInt, counts, t, buf);
      for (let k = 0; k < 3; k++) {
        const o = k * WALKER_STRIDE;
        if (buf[o + 2]! < 1) continue;
        const dx = buf[o]! - prevX[k]!;
        const dy = buf[o + 1]! - prevY[k]!;
        expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(maxStep);
        checked++;
      }
      snapshot(buf, 3);
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("raising a slot count adds exactly one slot and moves none", () => {
    const seedInt = settlementSeed(WORLD_SEED_INT, settlement.cell);
    const small = new Int32Array(ROUTE_ACTIVITIES);
    small[1] = 10;
    const big = new Int32Array(ROUTE_ACTIVITIES);
    big[1] = 11;
    const a = new Float32Array(11 * WALKER_STRIDE);
    const b = new Float32Array(11 * WALKER_STRIDE);
    for (const t of [0, 123.4, 987.6]) {
      evalSettlement(graph, seedInt, small, t, a);
      evalSettlement(graph, seedInt, big, t, b);
      for (let i = 0; i < 10 * WALKER_STRIDE; i++) expect(b[i]).toBe(a[i]);
      expect(Array.from(a.slice(10 * WALKER_STRIDE))).toEqual(new Array(WALKER_STRIDE).fill(0));
    }
  });

  it("evaluating 1,500 walkers takes at most 0.3 ms median", () => {
    const seedInt = settlementSeed(WORLD_SEED_INT, settlement.cell);
    const counts = new Int32Array(ROUTE_ACTIVITIES);
    let left = 1500;
    for (let a = 0; a < ROUTE_ACTIVITIES; a++) {
      const n = a === ROUTE_ACTIVITIES - 1 ? left : Math.min(left, 167);
      counts[a] = n;
      left -= n;
    }
    const buf = new Float32Array(1500 * WALKER_STRIDE);
    for (let i = 0; i < 5; i++) evalSettlement(graph, seedInt, counts, 900 + i, buf);
    const times: number[] = [];
    for (let i = 0; i < 31; i++) {
      const t0 = performance.now();
      evalSettlement(graph, seedInt, counts, 1000 + i * 0.083, buf);
      times.push(performance.now() - t0);
    }
    times.sort((x, y) => x - y);
    expect(times[15]!).toBeLessThanOrEqual(0.3);
  });

  it("the worker builds a 400-den city fixture in at most 5 ms (warm)", () => {
    const cell = settlement.cell;
    const col = cell % Math.ceil(256 / MAP_CELL_TILES);
    const row = Math.floor(cell / Math.ceil(256 / MAP_CELL_TILES));
    const x0 = col * MAP_CELL_TILES;
    const y0 = row * MAP_CELL_TILES;
    const dens: WalkLair[] = [];
    for (let k = 0; k < 2000 && dens.length < 400; k++) {
      const x = x0 + ((k * 37 + 11) % 40) / 10;
      const y = y0 + ((k * 53 + 7) % 40) / 10;
      if (!sample(x, y, 1).land) continue;
      dens.push({ x, y, tier: (k % 3) as 0 | 1 | 2 });
    }
    expect(dens.length).toBe(400);
    buildWalkGraph(features, cell, dens);
    buildWalkGraph(features, cell, dens);
    const times: number[] = [];
    for (let i = 0; i < 9; i++) {
      const t0 = performance.now();
      buildWalkGraph(features, cell, dens);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[4]!).toBeLessThanOrEqual(5);
  });
});

const prevX: number[] = [0, 0, 0];
const prevY: number[] = [0, 0, 0];
function snapshot(buf: Float32Array, n: number): void {
  for (let k = 0; k < n; k++) {
    prevX[k] = buf[k * WALKER_STRIDE]!;
    prevY[k] = buf[k * WALKER_STRIDE + 1]!;
  }
}

describe("stateless placement", () => {
  it("same seed and t give the same placement, a different seed or t moves them", () => {
    const seed = settlementSeed(WORLD_SEED_INT, settlement.cell);
    const counts = routeCounts(3);
    const a = new Float32Array(ROUTE_ACTIVITIES * 3 * WALKER_STRIDE);
    const b = new Float32Array(ROUTE_ACTIVITIES * 3 * WALKER_STRIDE);
    const c = new Float32Array(ROUTE_ACTIVITIES * 3 * WALKER_STRIDE);
    evalSettlement(graph, seed, counts, 1234.5, a);
    evalSettlement(graph, seed, counts, 1234.5, b);
    expect(Array.from(b)).toEqual(Array.from(a));
    evalSettlement(graph, seed ^ 0x55, counts, 1234.5, c);
    expect(Array.from(c)).not.toEqual(Array.from(a));
    evalSettlement(graph, seed, counts, 1234.5 + 50, c);
    expect(Array.from(c)).not.toEqual(Array.from(a));
  });

  it("throng slots are stable for the same seed", () => {
    const seed = settlementSeed(WORLD_SEED_INT, settlement.cell);
    const a = new Float32Array(WALKER_STRIDE);
    const b = new Float32Array(WALKER_STRIDE);
    evalThrong(graph, seed, 0, a, 0);
    evalThrong(graph, seed, 0, b, 0);
    expect(Array.from(b)).toEqual(Array.from(a));
  });
});

describe("caps and allocator", () => {
  it("visible walkers follow min(3 * walkable tiles, sqrt(outdoors))", () => {
    expect(visibleWalkers(10, 120)).toBe(11);
    expect(visibleWalkers(80, 120)).toBe(11);
    expect(visibleWalkers(50, 100_000)).toBe(150);
    expect(visibleWalkers(200, 100_000)).toBe(316);
    expect(visibleWalkers(0, 100)).toBe(0);
    expect(visibleWalkers(10, 0)).toBe(0);
  });

  it("throng tiles appear only above 40 outdoors per tile", () => {
    expect(throngTiles(THRONG_DENSITY, 1)).toBe(0);
    expect(throngTiles(121, 3)).toBeGreaterThan(0);
    expect(throngTiles(10_000_000, 1)).toBe(THRONG_MAX);
  });

  it("the tier caps match the brief (1500 + 300, 500 + 120) and are never exceeded", () => {
    expect(FOLK_CAP.high).toEqual({ walkers: 1500, throngs: 300 });
    expect(FOLK_CAP.low).toEqual({ walkers: 500, throngs: 120 });
    const demands: WalkerDemand[] = [];
    for (let i = 0; i < 40; i++)
      demands.push({ walkableTiles: 300, outdoors: 200_000, weight: 1 + (i % 5) * 0.2 });
    for (const tier of ["high", "low"] as const) {
      const out: WalkerAlloc[] = new Array(demands.length);
      const total = allocateWalkers(demands, FOLK_CAP[tier].walkers, FOLK_CAP[tier].throngs, out);
      let sum = 0;
      let throngs = 0;
      for (let i = 0; i < demands.length; i++) {
        sum += out[i]!.walkers;
        throngs += out[i]!.throngs;
        expect(out[i]!.walkers).toBeLessThanOrEqual(visibleWalkers(300, 200_000));
        expect(out[i]!.throngs).toBeLessThanOrEqual(throngTiles(200_000, 300));
      }
      expect(sum).toBe(total);
      expect(sum).toBeLessThanOrEqual(FOLK_CAP[tier].walkers);
      expect(throngs).toBeLessThanOrEqual(FOLK_CAP[tier].throngs);
    }
  });

  it("allocating under the budget keeps every settlement's honest count", () => {
    const demands: WalkerDemand[] = [
      { walkableTiles: 80, outdoors: 120, weight: 1 },
      { walkableTiles: 50, outdoors: 12_000, weight: 1.2 },
    ];
    const out: WalkerAlloc[] = new Array(2);
    const total = allocateWalkers(demands, 1500, 300, out);
    expect(total).toBe(visibleWalkers(80, 120) + visibleWalkers(50, 12_000));
    expect(out[0]!.walkers).toBe(11);
    expect(out[1]!.walkers).toBe(110);
  });

  it("a zero budget sheds every walker and throng", () => {
    const demands: WalkerDemand[] = [{ walkableTiles: 200, outdoors: 100_000, weight: 1 }];
    const out: WalkerAlloc[] = new Array(1);
    const total = allocateWalkers(demands, 0, 0, out);
    expect(total).toBe(0);
    expect(out[0]).toEqual({ walkers: 0, throngs: 0 });
  });

  it("allocating activities splits the walker count across the pools exactly", () => {
    const seed = settlementSeed(WORLD_SEED_INT, settlement.cell);
    const pools = new Float32Array([10, 30, 20, 5, 15, 8, 25, 12, 4]);
    const out = new Int32Array(ROUTE_ACTIVITIES);
    const granted = allocateActivities(pools, 300, out);
    let sum = 0;
    for (let a = 0; a < ROUTE_ACTIVITIES; a++) sum += out[a]!;
    expect(granted).toBe(300);
    expect(sum).toBe(300);
    expect(out[1]!).toBeGreaterThan(out[0]!);
    expect(out[0]!).toBeLessThan(seed + 1);
  });

  it("Region never exceeds 400 particles", () => {
    expect(REGION_CAP).toBe(400);
    const demands = [];
    for (let i = 0; i < 30; i++)
      demands.push({
        home: 200_000,
        population: 1_000_000,
        bustle: 1,
        lit: 1,
        caravans: 4,
      });
    const out = new Array(demands.length);
    const total = allocateRegion(demands, REGION_CAP, null, out);
    expect(total).toBeLessThanOrEqual(REGION_CAP);
    let sum = 0;
    for (const a of out) sum += a.smoke + a.lights + a.haze + a.caravans;
    expect(sum).toBe(total);
    // A single small hamlet asks for a handful, nothing dramatic.
    const small = regionRequest({ home: 120, population: 300, bustle: 0.5, lit: 0, caravans: 0 });
    expect(small.smoke).toBeLessThanOrEqual(4);
    expect(small.lights).toBe(0);
    expect(small.haze).toBe(1);
  });
});

describe("frame-budget governor", () => {
  const frame = 1000 / 12;

  it("steps down the ladder under fake slow frames, 3 s per step, never below 0", () => {
    expect(GOV_LADDER.high).toEqual([1500, 800, 300, 0]);
    const gov = new FolkGovernor("high");
    expect(gov.walkers).toBe(1500);
    expect(gov.throngs).toBe(300);
    const budgets: number[] = [];
    const slow = GOV_SLOW_MS + 18;
    let now = 0;
    for (let i = 0; i < 240; i++, now += frame) budgets.push(gov.observe(slow, now));
    // After 3 s the first step is done; by 9 s it is at 0 and stays there.
    const at3 = budgets.findIndex((b) => b < 1500);
    expect(at3).toBeGreaterThan(0);
    expect(now).toBeGreaterThan(GOV_DOWN_HOLD_MS * 3);
    expect(budgets[budgets.length - 1]).toBe(0);
    expect(Math.min(...budgets)).toBe(0);
    expect(gov.throngs).toBe(0);
    // Slow frames cannot go below zero.
    for (let i = 0; i < 60; i++, now += frame) gov.observe(slow, now);
    expect(gov.walkers).toBe(0);
    expect(gov.level).toBe(3);
  });

  it("steps back up one level after 30 s of headroom, and not sooner", () => {
    const gov = new FolkGovernor("high");
    let now = 0;
    const slow = 45;
    for (let i = 0; i < 420 && gov.walkers > 0; i++, now += frame) gov.observe(slow, now);
    expect(gov.walkers).toBe(0);
    now += frame;
    const fast = 6;
    for (let i = 0; i < 200; i++, now += frame) gov.observe(fast, now); // ~16.6 s < 30 s
    expect(gov.walkers).toBe(0);
    for (let i = 0; i < 400; i++, now += frame) gov.observe(fast, now);
    expect(gov.walkers).toBe(300);
    expect(gov.throngs).toBe(60);
    for (let i = 0; i < 400; i++, now += frame) gov.observe(fast, now);
    expect(gov.walkers).toBe(800);
  });

  it("stays at full budget when frames are fast or a slow spike is shorter than 3 s", () => {
    const gov = new FolkGovernor("high");
    let now = 0;
    for (let i = 0; i < 120; i++, now += frame) gov.observe(8, now);
    expect(gov.walkers).toBe(1500);
    for (let i = 0; i < 20; i++, now += frame) gov.observe(40, now); // 1.6 s of slow
    for (let i = 0; i < 120; i++, now += frame) gov.observe(8, now);
    expect(gov.walkers).toBe(1500);
  });

  it("the low tier starts at 500 walkers and 120 throngs, with its own ladder", () => {
    expect(GOV_LADDER.low).toEqual([500, 300, 150, 0]);
    const gov = new FolkGovernor("low");
    expect(gov.walkers).toBe(500);
    expect(gov.throngs).toBe(120);
    expect(tierForDevice("ANGLE (NVIDIA GeForce GTX 1660)", 8)).toBe("high");
    expect(tierForDevice("Google SwiftShader", 16)).toBe("low");
    expect(tierForDevice("llvmpipe (LLVM 17.0)", 16)).toBe("low");
    expect(tierForDevice("ANGLE (NVIDIA GeForce GTX 1660)", 4)).toBe("low");
  });

  it("is deterministic: the same frame sequence gives the same budgets", () => {
    const run = (): number[] => {
      const gov = new FolkGovernor("high");
      const out: number[] = [];
      let now = 0;
      for (let i = 0; i < 300; i++, now += frame) out.push(gov.observe(i % 50 < 25 ? 35 : 7, now));
      return out;
    };
    expect(run()).toEqual(run());
  });

  it("pins to the full tier for a playtest measurement", () => {
    const gov = new FolkGovernor("high");
    let now = 0;
    for (let i = 0; i < 200; i++, now += frame) gov.observe(40, now);
    expect(gov.walkers).toBeLessThan(1500);
    gov.pinToMax();
    expect(gov.walkers).toBe(1500);
  });
});

describe("caps at each zoom level and reduced motion (C6 acceptance)", () => {
  it("World draws no folk, Region at most 400, Close at most 1500 + 300 (500 + 120 low)", () => {
    expect(folkCapsForLod(0, "high")).toEqual({ walkers: 0, throngs: 0, region: 0 });
    expect(folkCapsForLod(1, "high")).toEqual({ walkers: 0, throngs: 0, region: 400 });
    expect(folkCapsForLod(2, "high")).toEqual({ walkers: 1500, throngs: 300, region: 0 });
    expect(folkCapsForLod(2, "low")).toEqual({ walkers: 500, throngs: 120, region: 0 });
    expect(folkCapsForLod(1, "low").region).toBeLessThanOrEqual(400);
    // Allocating a crowd far past every budget still fits each level's caps.
    const demands: WalkerDemand[] = [];
    for (let i = 0; i < 40; i++) demands.push({ walkableTiles: 300, outdoors: 200_000, weight: 1 });
    for (const tier of ["high", "low"] as const) {
      const caps = folkCapsForLod(2, tier);
      const out: WalkerAlloc[] = new Array(demands.length);
      allocateWalkers(demands, caps.walkers, caps.throngs, out);
      expect(out.reduce((a, b) => a + b.walkers, 0)).toBeLessThanOrEqual(caps.walkers);
      expect(out.reduce((a, b) => a + b.throngs, 0)).toBeLessThanOrEqual(caps.throngs);
    }
  });

  it("reduced motion freezes folk: the clock holds its first second", () => {
    const frozen = new FolkClock(true);
    expect(frozen.frozen).toBe(true);
    const t0 = frozen.now(1234.5);
    for (const t of [1235, 2000, 99999]) expect(frozen.now(t)).toBe(t0);
    // Frozen time means frozen placement, however often the map re-renders.
    const seed = settlementSeed(WORLD_SEED_INT, settlement.cell);
    const counts = routeCounts(3);
    const a = new Float32Array(ROUTE_ACTIVITIES * 3 * WALKER_STRIDE);
    const b = new Float32Array(ROUTE_ACTIVITIES * 3 * WALKER_STRIDE);
    evalSettlement(graph, seed, counts, frozen.now(5000), a);
    evalSettlement(graph, seed, counts, frozen.now(9000), b);
    expect(Array.from(b)).toEqual(Array.from(a));
    const live = new FolkClock(false);
    expect(live.frozen).toBe(false);
    expect(live.now(10)).toBe(10);
    expect(live.now(11)).toBe(11);
  });

  it("routes are computed over a village layout when one is supplied (C5 seam)", () => {
    // A villageSpec-shaped layout: lots whose fronts sit on clear dry ground
    // near the settlement, and a main street through them.
    const cx = settlement.lairs.reduce((a, l) => a + l.x, 0) / settlement.lairs.length;
    const cy = settlement.lairs.reduce((a, l) => a + l.y, 0) / settlement.lairs.length;
    const lots: { x: number; y: number; w: number; h: number }[] = [];
    for (let dy = -3; dy <= 3 && lots.length < 8; dy += 0.5)
      for (let dx = -3; dx <= 3 && lots.length < 8; dx += 0.5) {
        const x = cx + dx;
        const y = cy + dy;
        if (!sample(x, y + 0.5, 1).land || inLairBody(settlement.lairs, x, y + 0.5)) continue;
        if (lots.some((l) => Math.hypot(l.x - x, l.y - y) < 0.9)) continue;
        lots.push({ x: x - 0.25, y: y - 0.5, w: 0.5, h: 1 });
      }
    expect(lots.length).toBeGreaterThanOrEqual(4);
    const layout: VillageWalkLayout = {
      originX: 0,
      originY: 0,
      tile: 1,
      roads: [{ pts: lots.map((l) => [l.x + l.w / 2, l.y + l.h] as [number, number]) }],
      lots,
    };
    const withLayout = buildWalkGraph(features, settlement.cell, [], { layout });
    expect(withLayout.routes).toBeGreaterThan(0);
    // At least one route starts at a lot front (the layout door), in art px.
    const doors = lots.map((l) => [(l.x + l.w / 2) * 40, (l.y + l.h) * 40] as const);
    let startsAtDoor = false;
    for (let r = 0; r < withLayout.routes; r++) {
      const o = withLayout.routeStart[r]! * 2;
      if (
        doors.some(
          ([dx, dy]) =>
            Math.hypot(withLayout.points[o]! - dx, withLayout.points[o + 1]! - dy) < 0.01,
        )
      )
        startsAtDoor = true;
    }
    expect(startsAtDoor).toBe(true);
    // Same layout, same routes (same seed = same placement).
    const again = buildWalkGraph(features, settlement.cell, [], { layout });
    expect(Array.from(again.points)).toEqual(Array.from(withLayout.points));
  });
});
