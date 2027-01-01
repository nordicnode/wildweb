import { describe, expect, it } from "vitest";
import { MAP_FLAG_CONTESTED, MAP_FLAG_FLIPPED } from "../src/map-scale";
import type { BiomeId } from "../src/types";
import type { PhaseId } from "../src/world/clock";
import type { FolkInput } from "../src/world/folk";
import {
  AWAKE_SHARE,
  awakeShare,
  bestSiteRank,
  blightFlee,
  bustleFactor,
  FOLK,
  FOLK_ACTIVITIES,
  FOLK_MIX,
  FOLK_POOL_SIZE,
  FOLK_ROLES,
  FOLK_SCHEDULE,
  folkActivityIndex,
  folkBase,
  folkModifiers,
  folkPools,
  folkPopulation,
  folkResidents,
  folkShares,
  folkTick,
} from "../src/world/folk";
import type { WeatherIcon } from "../src/world/weather";
import { WORLD_BIOMES } from "../src/worldmap";

const PHASES: readonly PhaseId[] = ["dawn", "day", "dusk", "night"];
const PHASE_DAYT: Readonly<Record<PhaseId, number>> = {
  dawn: 1 / 12,
  day: 1 / 3,
  dusk: 7 / 12,
  night: 5 / 6,
};
const WEATHERS: readonly WeatherIcon[] = [
  "clear",
  "mist",
  "haze",
  "still",
  "wind",
  "rain",
  "downpour",
  "storm",
  "canopy-storm",
  "riptide",
  "snow",
  "gold-rain",
  "aurora",
  "glowfall",
  "wave",
  "bloom",
  "echo",
];

function input(overrides: Partial<FolkInput> = {}): FolkInput {
  return {
    site: { kind: "dens", dens: 40 },
    biome: "bazaar",
    regionBustle: 0.5,
    blight: 0,
    flags: 0,
    festival: false,
    weather: "clear",
    phase: "day",
    dayT: PHASE_DAYT.day,
    ...overrides,
  };
}

function at(phase: PhaseId, overrides: Partial<FolkInput> = {}): FolkInput {
  return input({ phase, dayT: PHASE_DAYT[phase], ...overrides });
}

function poolsFor(value: FolkInput): {
  total: number;
  counts: Float32Array;
  share: (activity: string) => number;
} {
  const counts = new Float32Array(FOLK_POOL_SIZE);
  const total = folkPools(value, counts);
  return {
    total,
    counts,
    share: (activity) =>
      (counts[folkActivityIndex(activity as (typeof FOLK_ACTIVITIES)[number])] ?? 0) / (total || 1),
  };
}

describe("folk population (decision 4)", () => {
  it("counts a chartered settlement by its public rank and a hamlet by its dens", () => {
    expect(folkBase({ kind: "chartered", rank: 1 })).toBe(2_000_000);
    expect(folkBase({ kind: "chartered", rank: 10 })).toBeCloseTo(355_656, 0);
    expect(folkBase({ kind: "chartered", rank: 100 })).toBeCloseTo(63_245.55, 1);
    expect(folkBase({ kind: "chartered", rank: 1_000 })).toBeCloseTo(11_247, 0);
    expect(folkBase({ kind: "chartered", rank: 10_000 })).toBeCloseTo(2_000, 0);
    expect(folkBase({ kind: "chartered", rank: 0 })).toBe(2_000_000);

    expect(folkBase({ kind: "dens", dens: 13 })).toBeCloseTo(1_207.06, 1);
    expect(folkBase({ kind: "dens", dens: 400 })).toBeCloseTo(26_365.45, 0);
    expect(folkBase({ kind: "dens", dens: 3_000 })).toBeCloseTo(161_655.46, 0);
    expect(folkBase({ kind: "dens", dens: 0 })).toBe(0);
    expect(folkBase({ kind: "dens", dens: -5 })).toBe(0);
  });

  it("keeps people.md's landmark band: the top handful of sites read 400k-600k", () => {
    expect(folkBase({ kind: "chartered", rank: 5 })).toBeGreaterThan(400_000);
    expect(folkBase({ kind: "chartered", rank: 5 })).toBeLessThan(600_000);
    expect(folkBase({ kind: "chartered", rank: 8 })).toBeGreaterThan(400_000);
    expect(folkBase({ kind: "chartered", rank: 8 })).toBeLessThan(600_000);
    expect(folkBase({ kind: "chartered", rank: 4 })).toBeGreaterThan(600_000);
  });

  it("a capital uses the best rank among its sites", () => {
    expect(bestSiteRank([1_200, 8, 400])).toBe(8);
    expect(bestSiteRank([200])).toBe(200);
    expect(bestSiteRank([])).toBe(Number.POSITIVE_INFINITY);
    expect(folkBase({ kind: "chartered", rank: bestSiteRank([1_200, 8, 400]) })).toBeGreaterThan(
      folkBase({ kind: "chartered", rank: 1_200 }),
    );
  });

  it("scales by the region's bustle and the hour's awake share", () => {
    expect(bustleFactor(0)).toBe(0.5);
    expect(bustleFactor(0.5)).toBe(1);
    expect(bustleFactor(1)).toBe(1.5);
    expect(bustleFactor(2)).toBe(1.5);
    expect(bustleFactor(-1)).toBe(0.5);

    expect(AWAKE_SHARE).toEqual({ dawn: 0.8, day: 1, dusk: 0.8, night: 0.55 });
    expect(awakeShare("day", false)).toBe(1);
    expect(awakeShare("dawn", false)).toBe(0.8);
    expect(awakeShare("night", false)).toBe(0.55);
    expect(awakeShare("night", true)).toBeCloseTo(0.6325, 6);
    expect(awakeShare("day", true)).toBe(1);

    const quiet = folkResidents(input({ regionBustle: 0.2 }));
    const busy = folkResidents(input({ regionBustle: 0.9 }));
    expect(busy / quiet).toBeCloseTo(bustleFactor(0.9) / bustleFactor(0.2), 6);
    expect(folkPopulation(at("night")) / folkPopulation(at("day"))).toBeCloseTo(0.55, 6);
  });
});

describe("Blight flee", () => {
  it("is monotonic and leaves one in ten at Blight 7", () => {
    const values = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(blightFlee);
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i] as number).toBeGreaterThanOrEqual(values[i - 1] as number);
    }
    expect(blightFlee(0)).toBe(0);
    expect(blightFlee(2)).toBe(0);
    expect(blightFlee(3)).toBeCloseTo(0.2, 6);
    expect(blightFlee(7)).toBe(0.9);
    expect(blightFlee(8)).toBe(0.9);

    const safe = input({ blight: 2 });
    const blighted = input({ blight: 7 });
    expect(folkPopulation(blighted)).toBeCloseTo(0.1 * folkPopulation(safe), 4);
  });
});

describe("roles and schedules", () => {
  it("pins the role mix per biome and the schedule keyframes to sum to 1", () => {
    for (const biome of WORLD_BIOMES) {
      const sum = FOLK_ROLES.reduce((total, role) => total + FOLK_MIX[biome][role], 0);
      expect(sum).toBeCloseTo(1, 9);
    }
    for (const role of FOLK_ROLES) {
      for (const phase of PHASES) {
        const row = FOLK_SCHEDULE[role][phase];
        const sum = FOLK_ACTIVITIES.reduce((total, activity) => total + row[activity], 0);
        expect(sum).toBeCloseTo(1, 9);
        for (const activity of FOLK_ACTIVITIES) {
          expect(row[activity]).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it("keeps the farm indoors at night and the guard on the gate", () => {
    expect(FOLK_SCHEDULE.farm.night.home).toBeGreaterThanOrEqual(0.9);
    expect(FOLK_SCHEDULE.guard.night.gate).toBeGreaterThanOrEqual(0.6);
    expect(FOLK_SCHEDULE.farm.day.field).toBeGreaterThan(FOLK_SCHEDULE.farm.night.field);
    expect(FOLK_SCHEDULE.trade.day.market).toBeGreaterThan(FOLK_SCHEDULE.trade.night.market);

    const night = poolsFor(at("night", { site: { kind: "dens", dens: 30 }, biome: "swamp" }));
    expect(night.share("home")).toBeGreaterThan(0.9);
    const day = poolsFor(at("day", { site: { kind: "dens", dens: 30 }, biome: "swamp" }));
    expect(day.share("field")).toBeGreaterThan(night.share("field"));
  });

  it("blends two keyframes across the web day and wraps at midnight", () => {
    const shares = new Float64Array(FOLK_POOL_SIZE);
    const sum = (): number => Array.from(shares).reduce((a, b) => a + b, 0);
    for (let i = 0; i < 48; i += 1) {
      folkShares("highlands", i / 48, shares);
      expect(sum()).toBeCloseTo(1, 9);
      expect(shares[folkActivityIndex("lore")]).toBeGreaterThan(0.01);
    }
    // dusk at 7/12 is the keyframe itself, dawn at 1/12 too
    folkShares("bazaar", 7 / 12, shares);
    expect(shares[folkActivityIndex("market")]).toBeCloseTo(0.195, 3);
    // one thousandth of a day either side of midnight agree
    const before = new Float64Array(FOLK_POOL_SIZE);
    const after = new Float64Array(FOLK_POOL_SIZE);
    folkShares("swamp", 0.999, before);
    folkShares("swamp", 0.001, after);
    for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
      expect(before[a] as number).toBeCloseTo(after[a] as number, 2);
    }
    // dayT outside 0..1 wraps to the same shares
    const wrapped = new Float64Array(FOLK_POOL_SIZE);
    folkShares("swamp", 0.25, shares);
    folkShares("swamp", 1.25, wrapped);
    for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
      expect(wrapped[a] as number).toBeCloseTo(shares[a] as number, 12);
    }
  });
});

describe("activity pools", () => {
  it("sums to the population for every combination of inputs", () => {
    const counts = new Float32Array(FOLK_POOL_SIZE);
    for (const biome of WORLD_BIOMES) {
      for (const phase of PHASES) {
        for (const weather of WEATHERS) {
          for (const flags of [
            0,
            MAP_FLAG_CONTESTED,
            MAP_FLAG_FLIPPED,
            MAP_FLAG_CONTESTED | MAP_FLAG_FLIPPED,
          ]) {
            for (const blight of [0, 4, 7]) {
              const value = input({
                biome,
                phase,
                weather,
                flags,
                blight,
                festival: blight === 7,
                dayT: 0.4,
              });
              const population = folkPools(value, counts);
              let total = 0;
              for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
                expect(counts[a] as number).toBeGreaterThanOrEqual(0);
                total += counts[a] as number;
              }
              expect(Math.abs(total - population)).toBeLessThanOrEqual(1);
              expect(population).toBeCloseTo(folkPopulation(value), 9);
            }
          }
        }
      }
    }
  });

  it("gives the same answer twice and matches the pinned vectors", () => {
    const swamp = at("day", {
      site: { kind: "chartered", rank: 100 },
      biome: "swamp",
    });
    const first = poolsFor(swamp);
    const second = poolsFor(swamp);
    expect(first.total).toBeCloseTo(63_245.55, 1);
    const pinned: Record<string, number> = {
      home: 7020.256,
      field: 17202.791,
      market: 7602.116,
      gate: 3288.769,
      shore: 8879.676,
      workshop: 5375.872,
      square: 5375.872,
      road: 5654.152,
      lore: 2846.05,
    };
    for (const activity of FOLK_ACTIVITIES) {
      expect(first.counts[folkActivityIndex(activity)]).toBeCloseTo(pinned[activity] as number, 2);
      expect(second.counts[folkActivityIndex(activity)]).toBe(
        first.counts[folkActivityIndex(activity)],
      );
    }

    const bazaar = at("night", {
      site: { kind: "dens", dens: 400 },
      biome: "bazaar",
      regionBustle: 0.8,
      weather: "haze",
    });
    const night = poolsFor(bazaar);
    expect(night.total).toBeCloseTo(18_851.3, 1);
    const nightPinned: Record<string, number> = {
      home: 16902.074,
      field: 0,
      market: 169.662,
      gate: 904.862,
      shore: 15.081,
      workshop: 101.797,
      square: 150.81,
      road: 554.228,
      lore: 52.784,
    };
    for (const activity of FOLK_ACTIVITIES) {
      expect(night.counts[folkActivityIndex(activity)]).toBeCloseTo(
        nightPinned[activity] as number,
        2,
      );
    }
  });

  it("is empty when nobody lives there", () => {
    const counts = new Float32Array(FOLK_POOL_SIZE);
    const empty = input({ site: { kind: "dens", dens: 0 } });
    expect(folkPools(empty, counts)).toBe(0);
    expect(Array.from(counts).every((value) => value === 0)).toBe(true);
  });
});

describe("reactions", () => {
  it("a festival puts at least three times as many people on the square", () => {
    const plain = poolsFor(at("day", { biome: "highlands" }));
    const festival = poolsFor(at("day", { biome: "highlands", festival: true }));
    expect(festival.share("square") / plain.share("square")).toBeGreaterThanOrEqual(3);
    expect(festival.share("market") / plain.share("market")).toBeGreaterThan(1.5);

    const modifiers = new Float64Array(FOLK_POOL_SIZE);
    folkModifiers(at("day", { festival: true }), modifiers);
    expect(modifiers[folkActivityIndex("square")]).toBe(FOLK.festivalSquare);
    expect(modifiers[folkActivityIndex("market")]).toBe(FOLK.festivalMarket);
  });

  it("a contested den puts at least 2.5 times as many guards on the gate and shuts doors", () => {
    const plain = poolsFor(at("day"));
    const contested = poolsFor(at("day", { flags: MAP_FLAG_CONTESTED }));
    expect(contested.share("gate") / plain.share("gate")).toBeGreaterThanOrEqual(2.5);
    expect(contested.share("square") / plain.share("square")).toBeLessThan(1);
    expect(contested.share("home") / plain.share("home")).toBeGreaterThan(1);

    const modifiers = new Float64Array(FOLK_POOL_SIZE);
    folkModifiers(at("day", { flags: MAP_FLAG_CONTESTED }), modifiers);
    expect(modifiers[folkActivityIndex("gate")]).toBe(3);
    expect(modifiers[folkActivityIndex("square")]).toBe(0.5);
    expect(modifiers[folkActivityIndex("home")]).toBe(1.2);
  });

  it("a flipped den draws onlookers to the square", () => {
    const plain = poolsFor(at("day"));
    const flipped = poolsFor(at("day", { flags: MAP_FLAG_FLIPPED }));
    expect(flipped.share("square") / plain.share("square")).toBeGreaterThan(1.3);
  });

  it("storms, rain and snow keep people indoors", () => {
    const outdoor = ["field", "market", "gate", "shore", "square", "road"] as const;
    const clear = poolsFor(at("day", { biome: "jungle" }));
    const storm = poolsFor(at("day", { biome: "jungle", weather: "storm" }));
    const rain = poolsFor(at("day", { biome: "jungle", weather: "rain" }));
    const snow = poolsFor(at("day", { biome: "highlands", weather: "snow" }));
    const clearHighlands = poolsFor(at("day", { biome: "highlands" }));
    for (const activity of outdoor) {
      expect(storm.share(activity)).toBeLessThan(clear.share(activity));
      expect(rain.share(activity)).toBeLessThan(clear.share(activity));
      expect(snow.share(activity)).toBeLessThan(clearHighlands.share(activity));
    }
    expect(storm.share("home")).toBeGreaterThan(clear.share("home"));
    expect(FOLK.snowWalkerSpeed).toBe(0.8);
  });

  it("gold rain fills the market and the square", () => {
    const plain = poolsFor(at("day", { biome: "bazaar" }));
    const gold = poolsFor(at("day", { biome: "bazaar", weather: "gold-rain" }));
    expect(gold.share("market") / plain.share("market")).toBeGreaterThan(1.3);
    expect(gold.share("square") / plain.share("square")).toBeGreaterThan(1.05);
  });

  it("an aurora at night moves one in twenty of the home pool out to look up", () => {
    const dark = poolsFor(at("night", { biome: "highlands", weather: "clear" }));
    const aurora = poolsFor(at("night", { biome: "highlands", weather: "aurora" }));
    expect(aurora.counts[folkActivityIndex("home")]).toBeLessThan(
      dark.counts[folkActivityIndex("home")] as number,
    );
    expect(aurora.share("square")).toBeGreaterThan(dark.share("square"));
    const moved =
      (dark.counts[folkActivityIndex("home")] as number) -
      (aurora.counts[folkActivityIndex("home")] as number);
    expect(moved).toBeCloseTo(0.05 * (dark.counts[folkActivityIndex("home")] as number), 2);

    const dayAurora = poolsFor(at("day", { biome: "highlands", weather: "aurora" }));
    const dayClear = poolsFor(at("day", { biome: "highlands", weather: "clear" }));
    expect(dayAurora.counts[folkActivityIndex("home")]).toBe(
      dayClear.counts[folkActivityIndex("home")],
    );
  });

  it("opens a night market at dusk when the region is busy", () => {
    const busy = poolsFor(at("dusk", { biome: "bazaar", regionBustle: 0.9 }));
    const quiet = poolsFor(at("dusk", { biome: "bazaar", regionBustle: 0.5 }));
    expect(busy.share("market") / quiet.share("market")).toBeGreaterThan(1.3);
    const midnight = poolsFor(at("night", { biome: "bazaar", regionBustle: 0.9 }));
    const quietNight = poolsFor(at("night", { biome: "bazaar", regionBustle: 0.5 }));
    expect(midnight.share("market")).toBeCloseTo(quietNight.share("market"), 6);
  });

  it("empties the fields at Blight 4 and above", () => {
    const healthy = poolsFor(at("day", { biome: "jungle", blight: 3 }));
    const blighted = poolsFor(at("day", { biome: "jungle", blight: 4 }));
    expect(healthy.share("field")).toBeGreaterThan(0.1);
    expect(blighted.counts[folkActivityIndex("field")]).toBe(0);
  });
});

describe("budget", () => {
  function cells(count: number): FolkInput[] {
    const list: FolkInput[] = [];
    for (let i = 0; i < count; i += 1) {
      list.push(
        input({
          site: { kind: "dens", dens: 1 + (i % 300) },
          biome: WORLD_BIOMES[i % WORLD_BIOMES.length] as BiomeId,
          regionBustle: (i % 100) / 100,
          blight: i % 8,
          flags: i % 4,
          festival: i % 17 === 0,
          weather: WEATHERS[i % WEATHERS.length] as WeatherIcon,
          phase: PHASES[i % PHASES.length] as PhaseId,
          dayT: (i % 100) / 100,
        }),
      );
    }
    return list;
  }

  it("recomputes all 2,560 cells in a millisecond", () => {
    const list = cells(2_560);
    const out = new Float32Array(2_560 * FOLK_POOL_SIZE);
    folkTick(list, out);
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 60; run += 1) {
      const started = performance.now();
      folkTick(list, out);
      best = Math.min(best, performance.now() - started);
    }
    expect(best).toBeLessThanOrEqual(1);
    expect(out[0]).toBeGreaterThan(0);

    const single = new Float32Array(FOLK_POOL_SIZE);
    folkPools(list[0] as FolkInput, single);
    for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
      expect(out[a]).toBe(single[a]);
    }
  });

  it("does not accumulate memory per tick", () => {
    const list = cells(256);
    const out = new Float32Array(256 * FOLK_POOL_SIZE);
    folkTick(list, out);
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 2_000; i += 1) {
      folkTick(list, out);
    }
    const after = process.memoryUsage().heapUsed;
    // A tick that allocated an object per cell would move the heap by 24 bytes
    // or more a cell. A plain node run of this loop shows no growth at all
    // (the compiled module measured -2.4 bytes a call); the few bytes a call
    // left here belong to vitest's own module wrapper, so 16 bytes a cell is
    // the cap for 512,000 cells.
    expect(after - before).toBeLessThan(2_000 * 256 * 16);
  });
});

describe("privacy (ADR-0043)", () => {
  it("takes only public inputs: no domain, url, host or site key anywhere", () => {
    const keys = Object.keys(input()).sort();
    expect(keys).toEqual([
      "biome",
      "blight",
      "dayT",
      "festival",
      "flags",
      "phase",
      "regionBustle",
      "site",
      "weather",
    ]);
    for (const key of keys) {
      expect(key.toLowerCase()).not.toMatch(/domain|url|host|key|player|account/);
    }
    expect(Object.keys(input().site as object).sort()).toEqual(["dens", "kind"]);
    expect(
      Object.keys(input({ site: { kind: "chartered", rank: 5 } }).site as object).sort(),
    ).toEqual(["kind", "rank"]);
  });
});
