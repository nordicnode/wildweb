import { describe, expect, it } from "vitest";
import {
  BLIGHT,
  BLIGHT_CELL_COUNT,
  BLIGHT_SURGE,
  type BlightGrid,
  blightBounds,
  blightCellCodes,
  blightCells,
  blightCoverage,
  blightedCount,
  blightHash,
  blightSurgeAt,
  cellBiome,
  cellDistanceSq,
  cellOfPoint,
  decodeBlightGrid,
  denBlightCell,
  denKeyPosition,
  emptyBlightGrid,
  encodeBlightGrid,
  heartCount,
  heartMaxHp,
  initialBlight,
  isDenBlighted,
  LANDMARKS,
  parsePulse,
  placeHearts,
  rollCatch,
  rollWorldSpawn,
  stepBlight,
  WORLD_BIOMES,
  type WorldPulse,
} from "../src";

// A deterministic stream of fake pulse seeds (the real ones come from Postgres).
function seedAt(i: number): string {
  let h = (Math.imul(i + 1, 0x9e3779b1) ^ 0x5bd1e995) >>> 0;
  let out = "";
  for (let k = 0; k < 4; k++) {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    out += h.toString(16).padStart(8, "0");
  }
  return out;
}

function pulseWith(grid: BlightGrid | null, hour = 499_200): WorldPulse {
  const seed = seedAt(hour);
  const pulse: WorldPulse = {
    hour,
    seed,
    state: {
      v: 1,
      weather: { block: Math.floor(hour / 3), seed, prev: seed },
      day: { index: Math.floor(hour / 24), seed },
      activity: { attempts: 0, catches: 0 },
    },
  };
  if (grid) {
    pulse.state.blight = {
      grid: encodeBlightGrid(grid),
      cells: blightedCount(grid),
      week: Math.floor(hour / 168),
      hearts: [],
    };
  }
  return pulse;
}

describe("blight land mask", () => {
  it("covers the 64 x 40 fog grid with one biome per land cell", () => {
    const cells = blightCells();
    expect(BLIGHT_CELL_COUNT).toBe(64 * 40);
    expect(cells.land.length).toBeGreaterThan(500);
    const codes = blightCellCodes();
    expect(codes).toHaveLength(BLIGHT_CELL_COUNT);
    expect(codes).toMatch(/^[.0-5]+$/);
    // Every biome has land.
    for (let b = 0; b < WORLD_BIOMES.length; b++) {
      expect(codes.includes(String(b))).toBe(true);
    }
  });

  it("puts every landmark den on a land cell of its own biome", () => {
    for (const landmark of LANDMARKS) {
      const cell = denBlightCell(landmark.domain);
      expect(cell).not.toBeNull();
      expect(cellBiome(cell as number)).toBe(landmark.biome);
    }
  });

  it("puts wild dens on land cells of the biome in their key", () => {
    for (const biome of WORLD_BIOMES) {
      for (let i = 0; i < 20; i++) {
        const key = `wilds:${biome}:${i.toString(16).padStart(64, "a")}`;
        const point = denKeyPosition(key);
        const cell = denBlightCell(key);
        expect(cell).toBe(cellOfPoint(point?.x ?? -1, point?.y ?? -1));
        expect(cellBiome(cell as number)).toBe(biome);
      }
    }
    expect(denBlightCell("not a key")).toBeNull();
    expect(cellOfPoint(-1, 3)).toBeNull();
    expect(cellBiome(0)).toBeNull();
  });
});

describe("blight grid encoding", () => {
  it("round-trips through the land-packed bitset and stays small", () => {
    const grid = emptyBlightGrid();
    for (const [i, cell] of blightCells().land.entries()) {
      if (i % 3 === 0) grid[cell] = 1;
    }
    const text = encodeBlightGrid(grid);
    // One bit per land cell: 784 cells = 98 bytes = 132 base64 characters.
    expect(text.length).toBe(Math.ceil(Math.ceil(blightCells().land.length / 8) / 3) * 4);
    expect(text.length).toBeLessThanOrEqual(140);
    expect(decodeBlightGrid(text)).toEqual(grid);
  });

  it("rejects malformed bitsets", () => {
    expect(decodeBlightGrid("AAAA")).toBeNull();
    expect(decodeBlightGrid("not base64!")).toBeNull();
    expect(decodeBlightGrid(42)).toBeNull();
    expect(decodeBlightGrid("A".repeat(2000))).toBeNull();
  });
});

describe("blight simulation", () => {
  it("hashes deterministically into 32 bits", () => {
    for (let i = 0; i < 100; i++) {
      const h = blightHash(i * 7919, i, i % 8);
      expect(h).toBe(blightHash(i * 7919, i, i % 8));
      expect(Number.isInteger(h) && h >= 0 && h < 2 ** 32).toBe(true);
    }
    expect(blightHash(1, 2, 3)).not.toBe(blightHash(1, 2, 4));
  });

  it("seeds an initial grid of clusters at the initial coverage", () => {
    const bounds = blightBounds();
    for (let i = 0; i < 5; i++) {
      const grid = initialBlight(seedAt(i));
      expect(blightedCount(grid)).toBe(bounds.initial);
      for (let cell = 0; cell < BLIGHT_CELL_COUNT; cell++) {
        if (grid[cell]) expect(cellBiome(cell)).not.toBeNull();
      }
    }
  });

  it("is deterministic: the same inputs give the same grid; another seed differs", () => {
    let a: BlightGrid | null = null;
    let b: BlightGrid | null = null;
    for (let h = 0; h < 48; h++) {
      const input = {
        seedHex: seedAt(h),
        hour: h,
        cleansed: [],
        heartCells: [],
        brokenHeartCells: [],
      };
      a = stepBlight({ ...input, prev: a });
      b = stepBlight({ ...input, prev: b });
    }
    expect(a).toEqual(b);
    const other = stepBlight({
      prev: a,
      seedHex: seedAt(999),
      hour: 48,
      cleansed: [],
      heartCells: [],
      brokenHeartCells: [],
    });
    const same = stepBlight({
      prev: a,
      seedHex: seedAt(48),
      hour: 48,
      cleansed: [],
      heartCells: [],
      brokenHeartCells: [],
    });
    expect(encodeBlightGrid(other)).not.toBe(encodeBlightGrid(same));
  });

  it("stays between 3% and 25% of land cells over 10,000 simulated hours, with players and hearts", () => {
    const bounds = blightBounds();
    const land = blightCells().land;
    let grid: BlightGrid | null = null;
    let hearts: number[] = [];
    let broken: number[] = [];
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    let moved = 0;
    let prevText = "";
    for (let h = 0; h < 10_000; h++) {
      // Some hours players clear many cells (a cleanse storm), most hours a few.
      const cleansed: number[] = [];
      if (grid) {
        const storm = h % 97 < 10;
        for (const cell of land) {
          if (grid[cell] && blightHash(h, cell, 99) % 100 < (storm ? 60 : 3)) cleansed.push(cell);
        }
      }
      grid = stepBlight({
        prev: grid,
        seedHex: seedAt(h),
        hour: h,
        cleansed,
        heartCells: hearts,
        brokenHeartCells: broken,
      });
      broken = [];
      if (h % 168 === 0) {
        hearts = placeHearts(grid, seedAt(h));
        expect(hearts.length).toBeGreaterThanOrEqual(1);
        expect(hearts.length).toBeLessThanOrEqual(3);
      } else if (hearts.length > 0 && h % 168 === 100) {
        broken = [hearts.shift() as number];
      }
      for (const heart of hearts) {
        expect(grid[heart]).toBe(1);
      }
      const count = blightedCount(grid);
      min = Math.min(min, count);
      max = Math.max(max, count);
      const text = encodeBlightGrid(grid);
      if (text !== prevText) moved++;
      prevText = text;
    }
    expect(min).toBeGreaterThanOrEqual(bounds.min);
    expect(max).toBeLessThanOrEqual(bounds.max);
    expect(bounds.min).toBe(Math.ceil(land.length * 0.03));
    expect(bounds.max).toBe(Math.floor(land.length * 0.25));
    // It never sits still.
    expect(moved).toBeGreaterThan(9_000);
  });

  it("drifts towards the middle of the band on its own", () => {
    let grid: BlightGrid | null = null;
    let sum = 0;
    for (let h = 0; h < 3_000; h++) {
      grid = stepBlight({
        prev: grid,
        seedHex: seedAt(h + 50_000),
        hour: h,
        cleansed: [],
        heartCells: [],
        brokenHeartCells: [],
      });
      if (h >= 1_000) sum += blightCoverage(grid);
    }
    const mean = sum / 2_000;
    expect(mean).toBeGreaterThan(0.06);
    expect(mean).toBeLessThan(0.22);
  });

  it("clears cleansed cells and a broken heart's radius, and pins live hearts", () => {
    const start = initialBlight(seedAt(1));
    const blighted = blightCells().land.filter((c) => start[c]);
    const heart = blighted[0] as number;
    const target = blighted.find((c) => cellDistanceSq(c, heart) > 50) as number;
    const next = stepBlight({
      prev: start,
      seedHex: seedAt(2),
      hour: 1,
      cleansed: [target, heart],
      heartCells: [heart],
      brokenHeartCells: [],
    });
    expect(next[target]).toBe(0);
    expect(next[heart]).toBe(1);

    const after = stepBlight({
      prev: next,
      seedHex: seedAt(3),
      hour: 2,
      cleansed: [],
      heartCells: [],
      brokenHeartCells: [heart],
    });
    for (const cell of blightCells().land) {
      if (cellDistanceSq(cell, heart) <= BLIGHT.heartClearRadius ** 2) {
        expect(after[cell]).toBe(0);
      }
    }
  });

  it("boosts spread during the weekly surge window and stays quiet outside it", () => {
    const quiet = blightSurgeAt(BLIGHT_SURGE.startHour - 1);
    expect(quiet).toEqual({
      active: false,
      weekHour: BLIGHT_SURGE.startHour - 1,
      hoursUntil: 1,
      hoursLeft: 0,
      spreadPct: 100,
    });
    const active = blightSurgeAt(BLIGHT_SURGE.startHour);
    expect(active.active).toBe(true);
    expect(active.spreadPct).toBe(BLIGHT_SURGE.spreadPct);
    expect(active.hoursLeft).toBe(BLIGHT_SURGE.hours);
    expect(blightSurgeAt(BLIGHT_SURGE.startHour + BLIGHT_SURGE.hours).active).toBe(false);
    // Wraps: the same hour of the next week and a negative hour read the same.
    expect(blightSurgeAt(BLIGHT_SURGE.startHour + 168)).toEqual(active);
    expect(blightSurgeAt(BLIGHT_SURGE.startHour - 168)).toEqual(active);

    // The surge spreads more: same grid and seed, only the hour's surge differs.
    const start = initialBlight(seedAt(11));
    const surgeAt = (hour: number) =>
      blightedCount(
        stepBlight({
          prev: start,
          seedHex: seedAt(12),
          hour,
          cleansed: [],
          heartCells: [],
          brokenHeartCells: [],
        }),
      );
    let surgeTotal = 0;
    let quietTotal = 0;
    for (let i = 0; i < 12; i++) {
      surgeTotal += surgeAt(BLIGHT_SURGE.startHour + i);
      quietTotal += surgeAt(BLIGHT_SURGE.startHour - 24 + i);
    }
    expect(surgeTotal).toBeGreaterThan(quietTotal);
  });

  it("places 1-3 hearts on Blighted cells, spaced apart", () => {
    const counts = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const grid = initialBlight(seedAt(i));
      const hearts = placeHearts(grid, seedAt(i + 1000));
      counts.add(heartCount(seedAt(i + 1000)));
      expect(hearts.length).toBeGreaterThanOrEqual(1);
      expect(hearts.length).toBeLessThanOrEqual(heartCount(seedAt(i + 1000)));
      for (const h of hearts) expect(grid[h]).toBe(1);
      for (const a of hearts) {
        for (const b of hearts) {
          if (a !== b) expect(cellDistanceSq(a, b)).toBeGreaterThanOrEqual(BLIGHT.heartSpacingSq);
        }
      }
    }
    expect(counts.size).toBe(3);
  });

  it("scales heart HP with active players inside its floor and ceiling", () => {
    expect(heartMaxHp(0)).toBe(BLIGHT.heartMinHp);
    expect(heartMaxHp(100)).toBe(2_000);
    expect(heartMaxHp(1_000_000)).toBe(BLIGHT.heartMaxHp);
  });
});

describe("blight in the pulse and spawns", () => {
  it("parses the pulse's blight member and drops a malformed one", () => {
    const grid = initialBlight(seedAt(7));
    const pulse = pulseWith(grid);
    const withHearts = {
      ...pulse,
      state: {
        ...pulse.state,
        blight: { ...pulse.state.blight, hearts: [{ id: 3, cell: 100, hp: 50, maxHp: 300 }] },
      },
    };
    expect(parsePulse(JSON.parse(JSON.stringify(withHearts)))?.state.blight?.hearts).toEqual([
      { id: 3, cell: 100, hp: 50, maxHp: 300 },
    ]);
    const bad = { ...pulse, state: { ...pulse.state, blight: { grid: "x", cells: 1 } } };
    const parsed = parsePulse(bad);
    expect(parsed).not.toBeNull();
    expect(parsed?.state.blight).toBeUndefined();
    // Pulses from before 0011 still parse.
    expect(parsePulse(pulseWith(null))?.state.blight).toBeUndefined();
  });

  it("keeps the pulse's blight payload under 400 bytes of JSON", () => {
    const grid = emptyBlightGrid();
    for (const cell of blightCells().land) grid[cell] = 1;
    const pulse = pulseWith(grid);
    if (pulse.state.blight) {
      pulse.state.blight.hearts = [1, 2, 3].map((id) => ({
        id: 100_000 + id,
        cell: 2000 + id,
        hp: 19_999,
        maxHp: 20_000,
      }));
    }
    expect(JSON.stringify(pulse.state.blight).length).toBeLessThan(400);
  });

  it("marks spawns on Blighted dens as the Blighted variant without changing the creature", () => {
    const key = "github.com";
    const cell = denBlightCell(key) as number;
    const clean = emptyBlightGrid();
    const dirty = emptyBlightGrid();
    dirty[cell] = 1;
    let checked = 0;
    for (let hour = 499_200; hour < 499_400 && checked < 5; hour++) {
      const plain = rollWorldSpawn({
        playerId: "p1",
        denKey: key,
        biome: "caverns",
        pulse: pulseWith(clean, hour),
      });
      const blighted = rollWorldSpawn({
        playerId: "p1",
        denKey: key,
        biome: "caverns",
        pulse: pulseWith(dirty, hour),
      });
      if (!plain) {
        expect(blighted).toBeNull();
        continue;
      }
      checked++;
      expect(plain.blighted).toBeUndefined();
      // Same creature, now showing the Blighted variant (ADR-0039).
      expect(blighted).toEqual({
        ...plain,
        blighted: true,
        genome: { ...plain.genome, variants: [...(plain.genome.variants ?? []), "blighted"] },
      });
      expect(isDenBlighted(pulseWith(dirty, hour), key)).toBe(true);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("lowers catch odds for Blighted spawns", () => {
    let normal = 0;
    let blighted = 0;
    for (let i = 0; i < 4_000; i++) {
      const seed = `catch:test:${i}`;
      if (rollCatch(seed, "common")) normal++;
      if (rollCatch(seed, "common", BLIGHT.catchChanceFactor)) blighted++;
      // Never easier.
      if (rollCatch(seed, "common", BLIGHT.catchChanceFactor))
        expect(rollCatch(seed, "common")).toBe(true);
    }
    expect(blighted).toBeLessThan(normal);
    expect(blighted / normal).toBeGreaterThan(0.7);
    expect(blighted / normal).toBeLessThan(0.9);
  });
});
