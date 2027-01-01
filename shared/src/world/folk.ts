import { MAP_FLAG_CONTESTED, MAP_FLAG_FLIPPED } from "../map-scale";
import type { BiomeId } from "../types";
import { WORLD_BIOMES } from "../worldmap";
import type { PhaseId } from "./clock";
import type { WeatherIcon } from "./weather";

// Folk model (C3, ADR-0523; living-villages lead decision 4). Every settlement
// has a population that is a pure function of public data (ADR-0043: never a
// domain, never a player), split into nine activity pools by the place's role
// mix and the web-day schedule, with the reactions of people.md 2.3. Nothing is
// stored and nobody exists: callers read pools, and the renderer will derive
// individuals from (seed, t) in a later slice. Recomputed on an hour, weather,
// flag or pulse change and every 15 s of `dayT`, never per frame, and it
// allocates nothing.

export const FOLK = {
  /** Decision 4: a chartered settlement is charteredPopulation / rank ^ charteredRankExponent. */
  charteredPopulation: 2_000_000,
  charteredRankExponent: 0.75,
  /** Decision 4: a hamlet or district is densPopulation * dens ^ densExponent. */
  densPopulation: 120,
  densExponent: 0.9,
  /** Both scale by (bustleFloor + region bustle), 0.5 to 1.5. */
  bustleFloor: 0.5,
  /** A festival lifts the awake share by 15%, capped at 1. */
  festivalAwake: 1.15,
  /** flee(I) = clamp((I - fleeStart) / fleeSpan, 0, fleeCap): at Blight 7 one in ten stays. */
  fleeStart: 2,
  fleeSpan: 5,
  fleeCap: 0.9,
  /** Dusk with bustle at or above this holds a night market (people.md 2.2). */
  nightMarketBustle: 0.75,
  nightMarket: 1.5,
  festivalSquare: 4,
  festivalMarket: 2,
  contestedGate: 3,
  contestedSquare: 0.5,
  contestedHome: 1.2,
  flippedSquare: 1.5,
  rainOutdoor: 0.55,
  rainShore: 0.2,
  stormOutdoor: 0.25,
  snowOutdoor: 0.5,
  goldRainMarket: 1.6,
  goldRainSquare: 1.3,
  /** Aurora or glowfall at night: this share of the home pool looks up on the square. */
  gazeHome: 0.05,
  /** At or above this Blight the fields are empty. */
  blightFieldCut: 4,
  /** Festival pilgrim stream (people.md 2.3): this share of a neighbour's road pool walks here. */
  pilgrimShare: 0.02,
  /** Snow slows walkers (the renderer's business, pinned here so both sides agree). */
  snowWalkerSpeed: 0.8,
} as const;

export const FOLK_ROLES = [
  "farm",
  "trade",
  "guard",
  "lore",
  "fish",
  "craft",
  "tend",
  "young",
] as const;
export type FolkRole = (typeof FOLK_ROLES)[number];

/** The nine activity places, in the pool layout every reader indexes by. */
export const FOLK_ACTIVITIES = [
  "home",
  "field",
  "market",
  "gate",
  "shore",
  "workshop",
  "square",
  "road",
  "lore",
] as const;
export type FolkActivity = (typeof FOLK_ACTIVITIES)[number];

export const FOLK_POOL_SIZE = FOLK_ACTIVITIES.length;

const ACTIVITY_INDEX = Object.fromEntries(
  FOLK_ACTIVITIES.map((activity, index) => [activity, index]),
) as Readonly<Record<FolkActivity, number>>;

export function folkActivityIndex(activity: FolkActivity): number {
  return ACTIVITY_INDEX[activity];
}

const HOME = ACTIVITY_INDEX.home;
const FIELD = ACTIVITY_INDEX.field;
const MARKET = ACTIVITY_INDEX.market;
const GATE = ACTIVITY_INDEX.gate;
const SHORE = ACTIVITY_INDEX.shore;
const SQUARE = ACTIVITY_INDEX.square;

/** 1 where the activity happens outdoors: field, market, gate, shore, square, road. */
const OUTDOOR = new Uint8Array(FOLK_POOL_SIZE);
for (const activity of ["field", "market", "gate", "shore", "square", "road"] as const) {
  OUTDOOR[ACTIVITY_INDEX[activity]] = 1;
}

type Mix = Readonly<Record<FolkRole, number>>;
type Shares = Readonly<Record<FolkActivity, number>>;

/** Role mix per biome (people.md 2.2). Each row sums to 1. */
export const FOLK_MIX: Readonly<Record<BiomeId, Mix>> = {
  swamp: {
    farm: 0.22,
    trade: 0.1,
    guard: 0.08,
    lore: 0.06,
    fish: 0.18,
    craft: 0.1,
    tend: 0.14,
    young: 0.12,
  },
  bazaar: {
    farm: 0.1,
    trade: 0.3,
    guard: 0.08,
    lore: 0.04,
    fish: 0.04,
    craft: 0.18,
    tend: 0.06,
    young: 0.2,
  },
  caverns: {
    farm: 0.08,
    trade: 0.12,
    guard: 0.1,
    lore: 0.2,
    fish: 0.04,
    craft: 0.26,
    tend: 0.06,
    young: 0.14,
  },
  reef: {
    farm: 0.1,
    trade: 0.15,
    guard: 0.08,
    lore: 0.06,
    fish: 0.28,
    craft: 0.1,
    tend: 0.08,
    young: 0.15,
  },
  jungle: {
    farm: 0.25,
    trade: 0.1,
    guard: 0.08,
    lore: 0.05,
    fish: 0.12,
    craft: 0.1,
    tend: 0.16,
    young: 0.14,
  },
  highlands: {
    farm: 0.2,
    trade: 0.08,
    guard: 0.1,
    lore: 0.22,
    fish: 0.04,
    craft: 0.12,
    tend: 0.16,
    young: 0.08,
  },
};

function shares(partial: Partial<Record<FolkActivity, number>>): Shares {
  const out: Record<FolkActivity, number> = {
    home: 0,
    field: 0,
    market: 0,
    gate: 0,
    shore: 0,
    workshop: 0,
    square: 0,
    road: 0,
    lore: 0,
  };
  for (const activity of FOLK_ACTIVITIES) {
    out[activity] = partial[activity] ?? 0;
  }
  return out;
}

export interface FolkSchedule {
  readonly dawn: Shares;
  readonly day: Shares;
  readonly dusk: Shares;
  readonly night: Shares;
}

/**
 * The web-day schedule per role (people.md 2.2): four keyframes at the phase
 * midpoints of the 6-h web day, each summing to 1, blended with `dayT`.
 */
export const FOLK_SCHEDULE: Readonly<Record<FolkRole, FolkSchedule>> = {
  farm: {
    dawn: shares({ field: 0.35, road: 0.3, home: 0.3, square: 0.05 }),
    day: shares({ field: 0.7, road: 0.1, home: 0.1, square: 0.1 }),
    dusk: shares({ field: 0.2, road: 0.4, home: 0.2, square: 0.2 }),
    night: shares({ road: 0.02, home: 0.98 }),
  },
  trade: {
    dawn: shares({ home: 0.4, market: 0.25, road: 0.25, square: 0.1 }),
    day: shares({ home: 0.1, market: 0.65, workshop: 0.05, square: 0.1, road: 0.1 }),
    dusk: shares({ home: 0.2, market: 0.45, road: 0.15, square: 0.2 }),
    night: shares({ home: 0.92, market: 0.03, road: 0.05 }),
  },
  guard: {
    dawn: shares({ home: 0.35, gate: 0.55, square: 0.05, road: 0.05 }),
    day: shares({ home: 0.2, gate: 0.65, square: 0.1, road: 0.05 }),
    dusk: shares({ home: 0.25, gate: 0.65, square: 0.05, road: 0.05 }),
    night: shares({ home: 0.3, gate: 0.6, square: 0.05, road: 0.05 }),
  },
  lore: {
    dawn: shares({ home: 0.4, lore: 0.45, square: 0.05, road: 0.1 }),
    day: shares({ home: 0.1, lore: 0.75, square: 0.05, road: 0.1 }),
    dusk: shares({ home: 0.3, lore: 0.45, square: 0.1, road: 0.15 }),
    night: shares({ home: 0.9, lore: 0.07, road: 0.03 }),
  },
  fish: {
    dawn: shares({ home: 0.25, shore: 0.55, market: 0.1, road: 0.1 }),
    day: shares({ home: 0.05, shore: 0.78, market: 0.1, road: 0.07 }),
    dusk: shares({ home: 0.2, shore: 0.5, market: 0.15, square: 0.1, road: 0.05 }),
    night: shares({ home: 0.95, shore: 0.02, road: 0.03 }),
  },
  craft: {
    dawn: shares({ home: 0.35, workshop: 0.5, market: 0.05, road: 0.1 }),
    day: shares({ home: 0.05, workshop: 0.8, market: 0.08, road: 0.07 }),
    dusk: shares({ home: 0.25, workshop: 0.55, market: 0.1, square: 0.05, road: 0.05 }),
    night: shares({ home: 0.95, workshop: 0.03, road: 0.02 }),
  },
  tend: {
    dawn: shares({ home: 0.25, field: 0.6, square: 0.05, road: 0.1 }),
    day: shares({ home: 0.05, field: 0.8, market: 0.08, road: 0.07 }),
    dusk: shares({ home: 0.2, field: 0.4, market: 0.1, square: 0.1, road: 0.2 }),
    night: shares({ home: 0.96, road: 0.04 }),
  },
  young: {
    dawn: shares({ home: 0.55, square: 0.2, market: 0.05, road: 0.2 }),
    day: shares({ home: 0.3, field: 0.05, market: 0.15, square: 0.35, road: 0.15 }),
    dusk: shares({ home: 0.35, market: 0.15, square: 0.3, road: 0.2 }),
    night: shares({ home: 0.98, square: 0.02 }),
  },
};

/** Phase keyframe order and their midpoints in `dayT` (dawn 0-1 h, day 1-3, dusk 3-4, night 4-6). */
const KEY_PHASES: readonly PhaseId[] = ["dawn", "day", "dusk", "night"];
const KEY_POS = new Float64Array([1 / 12, 1 / 3, 7 / 12, 5 / 6]);

/**
 * The role mix folded into the schedule for each biome (4 keyframes x 9
 * shares). Blending two of these rows is the whole of `folkShares`, which is
 * what keeps 2,560 cells inside the 0.2 ms aggregate budget.
 */
const MIXED: Readonly<Record<BiomeId, Float64Array>> = Object.fromEntries(
  WORLD_BIOMES.map((biome) => {
    const flat = new Float64Array(KEY_PHASES.length * FOLK_POOL_SIZE);
    for (const role of FOLK_ROLES) {
      const weight = FOLK_MIX[biome][role];
      const schedule = FOLK_SCHEDULE[role];
      KEY_PHASES.forEach((phase, frame) => {
        for (const activity of FOLK_ACTIVITIES) {
          const index = frame * FOLK_POOL_SIZE + ACTIVITY_INDEX[activity];
          flat[index] = (flat[index] ?? 0) + weight * schedule[phase][activity];
        }
      });
    }
    return [biome, flat];
  }),
) as Record<BiomeId, Float64Array>;

/** Awake share of the day (villages.md 5): the clock factor on the headcount. */
export const AWAKE_SHARE: Readonly<Record<PhaseId, number>> = {
  dawn: 0.8,
  day: 1,
  dusk: 0.8,
  night: 0.55,
};

/**
 * Where a settlement's people come from. A chartered site is counted by its
 * public rank (a capital passes the best rank of its sites, see
 * `bestSiteRank`); a hamlet or a district by the dens held in its cell.
 */
export type FolkSite =
  | { readonly kind: "chartered"; readonly rank: number }
  | { readonly kind: "dens"; readonly dens: number };

export interface FolkInput {
  readonly site: FolkSite;
  readonly biome: BiomeId;
  /** GET /world bustle byte for the region, 0-1. */
  readonly regionBustle: number;
  /** Pulse Blight grid at the cell, 0-7. */
  readonly blight: number;
  /** MAP_FLAG_CONTESTED | MAP_FLAG_FLIPPED. */
  readonly flags: number;
  /** Bustle festival flag, an active festival event, or the site of the day. */
  readonly festival: boolean;
  readonly weather: WeatherIcon;
  readonly phase: PhaseId;
  /** 0-1 through the 6-h web day. */
  readonly dayT: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * A capital's rank: the best (smallest) rank among its sites, per decision 4.
 * No sites at all leaves the settlement with no folk.
 */
export function bestSiteRank(ranks: readonly number[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const rank of ranks) {
    if (rank >= 1 && rank < best) {
      best = rank;
    }
  }
  return best;
}

/** Decision 4 base population, before bustle and the clock. */
export function folkBase(site: FolkSite): number {
  if (site.kind === "chartered") {
    return FOLK.charteredPopulation / Math.max(1, site.rank) ** FOLK.charteredRankExponent;
  }
  const dens = Math.max(0, site.dens);
  return dens > 0 ? FOLK.densPopulation * dens ** FOLK.densExponent : 0;
}

/** 0.5 at a quiet hour to 1.5 at full bustle. */
export function bustleFactor(regionBustle: number): number {
  return FOLK.bustleFloor + clamp(regionBustle, 0, 1);
}

/** The hour's awake share: day 1, dawn and dusk 0.8, night 0.55; a festival lifts it 15%. */
export function awakeShare(phase: PhaseId, festival: boolean): number {
  return Math.min(1, AWAKE_SHARE[phase] * (festival ? FOLK.festivalAwake : 1));
}

/** The share of a settlement that leaves when the Blight reaches it: 0 below 2, 0.9 at 7. */
export function blightFlee(blight: number): number {
  return clamp((blight - FOLK.fleeStart) / FOLK.fleeSpan, 0, FOLK.fleeCap);
}

/** Who lives here: decision 4 base, region bustle, less those who fled the Blight. */
export function folkResidents(input: FolkInput): number {
  return folkBase(input.site) * bustleFactor(input.regionBustle) * (1 - blightFlee(input.blight));
}

/** Who is up and about this hour: the residents scaled by the hour's awake share. */
export function folkPopulation(input: FolkInput): number {
  return folkResidents(input) * awakeShare(input.phase, input.festival);
}

/** The blend in play: from keyframe, to keyframe, weight (a typed array, so no double is boxed). */
const BLEND = new Float64Array(3);

function keyframeAt(dayT: number): void {
  const t = dayT - Math.floor(dayT);
  let next = 0;
  while (next < KEY_POS.length && t >= (KEY_POS[next] as number)) {
    next += 1;
  }
  if (next === 0 || next === KEY_POS.length) {
    // Across midnight: from night (5/6) into dawn (1/12 of the next day).
    const night = KEY_POS[3] as number;
    const dawn = KEY_POS[0] as number;
    BLEND[0] = 3;
    BLEND[1] = 0;
    BLEND[2] =
      next === 0 ? (t - (night - 1)) / (dawn - (night - 1)) : (t - night) / (dawn + 1 - night);
  } else {
    BLEND[0] = next - 1;
    BLEND[1] = next;
    BLEND[2] =
      (t - (KEY_POS[next - 1] as number)) /
      ((KEY_POS[next] as number) - (KEY_POS[next - 1] as number));
  }
}

/**
 * The settlement's role mix blended with the schedule at `dayT`: nine shares
 * summing to 1, before any reaction modifier. Fills `out[0..8]`.
 */
export function folkShares(biome: BiomeId, dayT: number, out: Float64Array | Float32Array): void {
  keyframeAt(dayT);
  const mixed = MIXED[biome];
  const from = (BLEND[0] ?? 0) * FOLK_POOL_SIZE;
  const to = (BLEND[1] ?? 0) * FOLK_POOL_SIZE;
  const weight = BLEND[2] ?? 0;
  let total = 0;
  for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
    const start = mixed[from + a] ?? 0;
    const value = start + ((mixed[to + a] as number) - start) * weight;
    out[a] = value;
    total += value;
  }
  if (total > 0 && total !== 1) {
    for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
      out[a] = (out[a] as number) / total;
    }
  }
}

function scaleOutdoor(out: Float64Array | Float32Array, factor: number): void {
  for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
    if (OUTDOOR[a] === 1) {
      out[a] = (out[a] as number) * factor;
    }
  }
}

/**
 * The reaction multipliers M[a] of people.md 2.3, one per activity: weather,
 * festival, night market, contested and flipped flags, and the Blight fields.
 * They multiply, so the order of the rules below does not matter.
 */
export function folkModifiers(input: FolkInput, out: Float64Array | Float32Array): void {
  for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
    out[a] = 1;
  }
  const weather = input.weather;
  if (weather === "rain" || weather === "downpour") {
    scaleOutdoor(out, FOLK.rainOutdoor);
    out[SHORE] = (out[SHORE] as number) * FOLK.rainShore;
  } else if (weather === "storm" || weather === "canopy-storm" || weather === "riptide") {
    scaleOutdoor(out, FOLK.stormOutdoor);
  } else if (weather === "snow") {
    scaleOutdoor(out, FOLK.snowOutdoor);
  } else if (weather === "gold-rain") {
    out[MARKET] = (out[MARKET] as number) * FOLK.goldRainMarket;
    out[SQUARE] = (out[SQUARE] as number) * FOLK.goldRainSquare;
  }
  if (input.festival) {
    out[SQUARE] = (out[SQUARE] as number) * FOLK.festivalSquare;
    out[MARKET] = (out[MARKET] as number) * FOLK.festivalMarket;
  }
  if (input.phase === "dusk" && input.regionBustle >= FOLK.nightMarketBustle) {
    out[MARKET] = (out[MARKET] as number) * FOLK.nightMarket;
  }
  if ((input.flags & MAP_FLAG_CONTESTED) !== 0) {
    out[GATE] = (out[GATE] as number) * FOLK.contestedGate;
    out[SQUARE] = (out[SQUARE] as number) * FOLK.contestedSquare;
    out[HOME] = (out[HOME] as number) * FOLK.contestedHome;
  }
  if ((input.flags & MAP_FLAG_FLIPPED) !== 0) {
    out[SQUARE] = (out[SQUARE] as number) * FOLK.flippedSquare;
  }
  if (input.blight >= FOLK.blightFieldCut) {
    out[FIELD] = 0;
  }
}

const SHARE_SCRATCH = new Float64Array(FOLK_POOL_SIZE);
const MOD_SCRATCH = new Float64Array(FOLK_POOL_SIZE);

function poolsAt(input: FolkInput, out: Float32Array, offset: number): number {
  const population = folkPopulation(input);
  folkShares(input.biome, input.dayT, SHARE_SCRATCH);
  folkModifiers(input, MOD_SCRATCH);
  let total = 0;
  for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
    const weighted = (SHARE_SCRATCH[a] as number) * (MOD_SCRATCH[a] as number);
    SHARE_SCRATCH[a] = weighted;
    total += weighted;
  }
  const scale = total > 0 ? population / total : 0;
  for (let a = 0; a < FOLK_POOL_SIZE; a += 1) {
    out[offset + a] = (SHARE_SCRATCH[a] as number) * scale;
  }
  if (
    input.phase === "night" &&
    (input.weather === "aurora" || input.weather === "glowfall") &&
    population > 0
  ) {
    const gaze = (out[offset + HOME] as number) * FOLK.gazeHome;
    out[offset + HOME] = (out[offset + HOME] as number) - gaze;
    out[offset + SQUARE] = (out[offset + SQUARE] as number) + gaze;
  }
  return population;
}

/**
 * The nine activity counts `N[a]` for one settlement, written into `out[0..8]`,
 * and the population they sum to (`folkPopulation(input)`, within float32
 * rounding). Allocates nothing.
 */
export function folkPools(input: FolkInput, out: Float32Array): number {
  return poolsAt(input, out, 0);
}

/**
 * Recompute `count` settlements into a caller-owned buffer (`FOLK_POOL_SIZE`
 * floats per cell). Allocates nothing, so the 2,560-cell world can share one
 * 92 KB Float32Array across ticks.
 */
export function folkTick(
  inputs: readonly FolkInput[],
  out: Float32Array,
  count = inputs.length,
): number {
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    const input = inputs[i];
    if (input === undefined) {
      break;
    }
    total += poolsAt(input, out, i * FOLK_POOL_SIZE);
  }
  return total;
}
