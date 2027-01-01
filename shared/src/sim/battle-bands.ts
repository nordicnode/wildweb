import { denChallengeLevel } from "../battle/v2/den";
import { type BattleInputV2, type CombatantV2, simulateBattleV2 } from "../battle/v2/engine";
import type { BattleFieldV2 } from "../battle/v2/field";
import { defaultLoadout } from "../battle/v2/loadout";
import { effectiveOrders, maxOrderSlots } from "../battle/v2/orders";
import { QUIRKS, TRAITS } from "../battle/v2/passives";
import { BATTLE_CONTENT_VERSION } from "../battle/v2/techniques";
import { computeStats } from "../creature-stats";
import { BASE_TYPES } from "../creature-types";
import { createRng, type Rng } from "../rng";
import { speciesBaseStats7 } from "../species-stats";
import type { TypeId } from "../type-chart";
import type { BiomeId } from "../types";

// Seeded battle band simulator (ADR-0230). The deep balance harness is
// `shared/test/battle-v2-balance.test.ts` (1,000 battles a tier); this module
// is the quick, reusable band check the economy report runs, and it also
// measures the two economy-driven advantages the new systems introduce:
// home advantage (tribe control, ADR-0160) and paid training (Trader tonics
// and held items, ADR-0151).

export const OLD_ACCOUNT_MS = 90 * 24 * 60 * 60 * 1000;
const NEW_ACCOUNT_MS = 2 * 24 * 60 * 60 * 1000;

const SPECIES: readonly string[] = [...BASE_TYPES.keys()].sort();
const BIOMES: readonly BiomeId[] = ["swamp", "bazaar", "caverns", "reef", "jungle", "highlands"];
const WEATHERS = [
  "clear",
  "drizzle",
  "thunderhead",
  "swelter",
  "snow",
  "gale",
  "haze",
  "shimmer",
] as const;
const TEMPERAMENTS = [
  "steady",
  "fierce",
  "reckless",
  "cunning",
  "curious",
  "stalwart",
  "bold",
  "serene",
  "patient",
  "restless",
  "nimble",
  "hardy",
  "tireless",
] as const;
const LEVELS = [10, 20, 30, 40, 50] as const;

const STAT_KEYS = ["vigor", "stamina", "bite", "guard", "spark", "ward", "wits"] as const;
type StatKey = (typeof STAT_KEYS)[number];

export interface BattleBandOptions {
  seed?: string;
  /** Battles per den tier (1v1, 2v2, 3v3). Default 240. */
  battlesPerTier?: number;
  /** Paired battles for the home-advantage and paid-training checks. Default 200. */
  pairedBattles?: number;
}

export interface RateRow {
  id: string;
  battles: number;
  wins: number;
  rate: number;
}

export interface BattleBandResult {
  tiers: RateRow[];
  species: RateRow[];
  types: RateRow[];
  newcomerRate: number;
  home: { battles: number; awayRate: number; homeRate: number; delta: number };
  paid: { battles: number; baseRate: number; paidRate: number; delta: number };
  depth: DepthResult;
}

export interface DepthDelta {
  battles: number;
  baseRate: number;
  boostedRate: number;
  delta: number;
}

/** Paired battles for the trait, quirk and bond checks. Default 200. */
export interface DepthResult {
  /** Same side, but holding a trait and quirks: does the holder gain an edge? */
  trait: DepthDelta;
  /** Same creature with bond 0 and bond 100 (order slots only, no stat bonus). */
  bond: DepthDelta;
  /** Same creature with 20 training points in one stat and nothing else bought. */
  tonic: DepthDelta;
}

interface Built {
  combatant: CombatantV2;
  speciesId: string;
  types: TypeId[];
}

interface BuildOptions {
  accountAgeMs: number;
  /** Held item id for every creature on this side. */
  item?: string;
  /** Training points in one stat (the Trader tonic sink). */
  tp?: { stat: StatKey; points: number };
  /** Give every creature on this side a drawn trait and quirk (data/traits.json). */
  traits?: boolean;
  /** Bond value on every creature; it only unlocks extra saved order slots. */
  bond?: number;
}

function buildSide(rng: Rng, side: "a" | "d", size: number, options: BuildOptions): Built[] {
  const out: Built[] = [];
  for (let n = 0; n < size; n++) {
    const speciesId = SPECIES[rng.nextInt(0, SPECIES.length)] as string;
    const types = [...(BASE_TYPES.get(speciesId) ?? (["mire"] as const))] as TypeId[];
    const genes = {
      vigor: rng.nextInt(4, 13),
      stamina: rng.nextInt(4, 13),
      bite: rng.nextInt(4, 13),
      guard: rng.nextInt(4, 13),
      spark: rng.nextInt(4, 13),
      ward: rng.nextInt(4, 13),
      wits: rng.nextInt(4, 13),
    };
    const temperament = TEMPERAMENTS[rng.nextInt(0, TEMPERAMENTS.length)] as string;
    const realLevel = LEVELS[rng.nextInt(0, LEVELS.length)] as number;
    const tp = { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 };
    if (options.tp) {
      tp[options.tp.stat] = Math.min(40, options.tp.points);
    }
    const level = denChallengeLevel(realLevel, options.accountAgeMs);
    const stats = computeStats({ speciesId, genes, temperament, tp, level, size: 2 });
    if (!stats || !speciesBaseStats7(speciesId)) {
      throw new Error(`sim/battle-bands: unknown species ${speciesId}`);
    }
    const loadout = defaultLoadout(speciesId);
    const bond = options.bond ?? 0;
    const orders = effectiveOrders(undefined, loadout, {
      maxRules: maxOrderSlots({ level: realLevel, bond }),
    });
    const trait = options.traits
      ? (TRAITS[rng.nextInt(0, TRAITS.length)] as { id: string }).id
      : undefined;
    const quirk = options.traits
      ? (QUIRKS[rng.nextInt(0, QUIRKS.length)] as { id: string }).id
      : undefined;
    out.push({
      combatant: {
        id: `${side}${n}`,
        speciesId,
        types,
        level,
        stats,
        techniques: loadout,
        orders,
        ...(trait ? { trait } : {}),
        ...(quirk ? { quirk } : {}),
        ...(bond > 0 ? { bond } : {}),
        ...(options.item ? { item: options.item } : {}),
      },
      speciesId,
      types,
    });
  }
  return out;
}

function fight(
  seed: string,
  terrain: { biome: BiomeId; weather: string },
  attackers: Built[],
  defenders: Built[],
  home: boolean,
): "attacker" | "defender" {
  const size = attackers.length;
  const field: BattleFieldV2 = {
    biome: terrain.biome,
    weather: terrain.weather,
    phase: "day",
    homeground: terrain.biome,
  };
  const active = Math.min(2, size);
  const input: BattleInputV2 = {
    version: 2,
    dataVersion: BATTLE_CONTENT_VERSION,
    mode: "den",
    seed,
    field,
    sides: [
      {
        creatures: attackers.map((x) => x.combatant),
        active: attackers.slice(0, active).map((x) => x.combatant.id),
        ...(size > active ? { reserve: attackers.slice(active).map((x) => x.combatant.id) } : {}),
        defending: false,
      },
      {
        creatures: defenders.map((x) => x.combatant),
        active: defenders.slice(0, active).map((x) => x.combatant.id),
        ...(size > active ? { reserve: defenders.slice(active).map((x) => x.combatant.id) } : {}),
        defending: true,
        ...(home ? { home: true } : {}),
      },
    ],
  };
  return simulateBattleV2(input).winner === "attacker" ? "attacker" : "defender";
}

function addRate(map: Map<string, { battles: number; wins: number }>, key: string, won: boolean) {
  const row = map.get(key) ?? { battles: 0, wins: 0 };
  row.battles += 1;
  if (won) row.wins += 1;
  map.set(key, row);
}

function rows(map: Map<string, { battles: number; wins: number }>, minBattles: number): RateRow[] {
  return [...map.entries()]
    .filter(([, v]) => v.battles >= minBattles)
    .map(([id, v]) => ({ id, battles: v.battles, wins: v.wins, rate: v.wins / v.battles }))
    .sort((a, b) => b.rate - a.rate);
}

/** Runs the seeded band tournament. Same seed + options, same numbers. */
export function runBattleBands(options: BattleBandOptions = {}): BattleBandResult {
  const seedPrefix = options.seed ?? "sim:bands:v1";
  const battlesPerTier = options.battlesPerTier ?? 240;
  const pairedBattles = options.pairedBattles ?? 200;
  const tiers: RateRow[] = [];
  const species = new Map<string, { battles: number; wins: number }>();
  const types = new Map<string, { battles: number; wins: number }>();
  const build = { accountAgeMs: OLD_ACCOUNT_MS };

  for (const tier of [1, 2, 3]) {
    let attackerWins = 0;
    for (let i = 0; i < battlesPerTier; i++) {
      const rng = createRng(`${seedPrefix}:tier:${tier}:${i}`);
      const attackers = buildSide(rng, "a", tier, build);
      const defenders = buildSide(rng, "d", tier, build);
      const biome = BIOMES[rng.nextInt(0, BIOMES.length)] as BiomeId;
      const weather = WEATHERS[rng.nextInt(0, WEATHERS.length)] as string;
      const winner = fight(
        `${seedPrefix}:tier:${tier}:${i}`,
        { biome, weather },
        attackers,
        defenders,
        false,
      );
      const attackerWon = winner === "attacker";
      if (attackerWon) {
        attackerWins += 1;
      }
      for (const group of [attackers, defenders] as const) {
        const won = (group === attackers) === attackerWon;
        for (const member of group) {
          addRate(species, member.speciesId, won);
          for (const type of member.types) {
            addRate(types, type, won);
          }
        }
      }
    }
    tiers.push({
      id: `${tier}v${tier}`,
      battles: battlesPerTier,
      wins: attackerWins,
      rate: attackerWins / battlesPerTier,
    });
  }

  // Newcomer floor: an account under 7 days fights at effective level 35+.
  let newcomerWins = 0;
  for (let i = 0; i < battlesPerTier; i++) {
    const rng = createRng(`${seedPrefix}:newcomer:${i}`);
    const attackers = buildSide(rng, "a", 3, { accountAgeMs: NEW_ACCOUNT_MS });
    const defenders = buildSide(rng, "d", 3, build);
    const biome = BIOMES[rng.nextInt(0, BIOMES.length)] as BiomeId;
    const weather = WEATHERS[rng.nextInt(0, WEATHERS.length)] as string;
    const winner = fight(
      `${seedPrefix}:newcomer:${i}`,
      { biome, weather },
      attackers,
      defenders,
      false,
    );
    if (winner === "attacker") {
      newcomerWins += 1;
    }
  }

  // Home advantage (tribe control, ADR-0160): paired battles, same seeds.
  let awayWins = 0;
  let homeWins = 0;
  for (let i = 0; i < pairedBattles; i++) {
    const rng = createRng(`${seedPrefix}:home:${i}`);
    const attackers = buildSide(rng, "a", 2, build);
    const defenders = buildSide(rng, "d", 2, build);
    const biome = BIOMES[rng.nextInt(0, BIOMES.length)] as BiomeId;
    const weather = WEATHERS[rng.nextInt(0, WEATHERS.length)] as string;
    const away = fight(`${seedPrefix}:home:${i}`, { biome, weather }, attackers, defenders, false);
    const home = fight(`${seedPrefix}:home:${i}`, { biome, weather }, attackers, defenders, true);
    if (away === "attacker") awayWins += 1;
    if (home === "attacker") homeWins += 1;
  }
  const awayRate = awayWins / pairedBattles;
  const homeRate = homeWins / pairedBattles;

  // Paid training (Trader tonics + a bought totem): a fully trained attacker.
  let baseWins = 0;
  let paidWins = 0;
  for (let i = 0; i < pairedBattles; i++) {
    const rng = createRng(`${seedPrefix}:paid:${i}`);
    const baseAttackers = buildSide(rng, "a", 2, build);
    const defenders = buildSide(rng, "d", 2, build);
    const paidAttackers = buildSide(rng, "a", 2, {
      ...build,
      item: "crystal-totem",
      tp: { stat: "bite", points: 20 },
    });
    const biome = BIOMES[rng.nextInt(0, BIOMES.length)] as BiomeId;
    const weather = WEATHERS[rng.nextInt(0, WEATHERS.length)] as string;
    const base = fight(
      `${seedPrefix}:paid:${i}`,
      { biome, weather },
      baseAttackers,
      defenders,
      false,
    );
    const paid = fight(
      `${seedPrefix}:paid:${i}`,
      { biome, weather },
      paidAttackers,
      defenders,
      false,
    );
    if (base === "attacker") baseWins += 1;
    if (paid === "attacker") paidWins += 1;
  }

  const depth = runDepthChecks(seedPrefix, pairedBattles, build);

  return {
    tiers,
    species: rows(species, 60),
    types: rows(types, 200),
    newcomerRate: newcomerWins / battlesPerTier,
    home: { battles: pairedBattles, awayRate, homeRate, delta: homeRate - awayRate },
    paid: {
      battles: pairedBattles,
      baseRate: baseWins / pairedBattles,
      paidRate: paidWins / pairedBattles,
      delta: paidWins / pairedBattles - baseWins / pairedBattles,
    },
    depth,
  };
}

/**
 * Paired checks for the depth inputs a real creature has (backlog B-22): a
 * drawn trait and quirk, a trained bond stage and a single Trader tonic. Both
 * halves of each pair fight on the same seeds with the same opponent, so the
 * delta is the input's own edge and nothing else.
 */
function runDepthChecks(
  seedPrefix: string,
  pairedBattles: number,
  build: { accountAgeMs: number },
): DepthResult {
  const checks: { key: "trait" | "bond" | "tonic"; boost: BuildOptions }[] = [
    { key: "trait", boost: { ...build, traits: true } },
    { key: "bond", boost: { ...build, bond: 100 } },
    { key: "tonic", boost: { ...build, tp: { stat: "vigor", points: 20 } } },
  ];
  const out: DepthResult = {
    trait: { battles: pairedBattles, baseRate: 0, boostedRate: 0, delta: 0 },
    bond: { battles: pairedBattles, baseRate: 0, boostedRate: 0, delta: 0 },
    tonic: { battles: pairedBattles, baseRate: 0, boostedRate: 0, delta: 0 },
  };
  for (const check of checks) {
    let baseWins = 0;
    let boostedWins = 0;
    for (let i = 0; i < pairedBattles; i++) {
      const rng = createRng(`${seedPrefix}:depth:${check.key}:${i}`);
      const plain = buildSide(rng, "a", 2, build);
      const boosted = buildSide(rng, "a", 2, check.boost);
      const defenders = buildSide(rng, "d", 2, build);
      const biome = BIOMES[rng.nextInt(0, BIOMES.length)] as BiomeId;
      const weather = WEATHERS[rng.nextInt(0, WEATHERS.length)] as string;
      const terrain = { biome, weather };
      const seed = `${seedPrefix}:depth:${check.key}:${i}`;
      if (fight(seed, terrain, plain, defenders, false) === "attacker") baseWins += 1;
      if (fight(seed, terrain, boosted, defenders, false) === "attacker") boostedWins += 1;
    }
    const baseRate = baseWins / pairedBattles;
    const boostedRate = boostedWins / pairedBattles;
    out[check.key] = {
      battles: pairedBattles,
      baseRate,
      boostedRate,
      delta: boostedRate - baseRate,
    };
  }
  return out;
}

export interface BattleBandBands {
  /** Attacker win rate per den tier. */
  attackerRate: { min: number; max: number };
  /** Species win rate band (when it appears enough times). */
  speciesRate: { min: number; max: number; minAppearances: number };
  /** Type win rate band (when it appears enough times). */
  typeRate: { min: number; max: number; minAppearances: number };
  /** Newcomer (effective level 35+) attacker win rate. */
  newcomerRate: { min: number; max: number };
  /** Attacker win rate change when the defender has home advantage (it should fall a little). */
  homeDelta: { min: number; max: number };
  /** Attacker win rate change from bought training (tonic TP + a totem). */
  paidDelta: { min: number; max: number };
  /** Win-rate change for a side holding a drawn trait and quirk (ADR-0405). */
  traitDelta: { min: number; max: number };
  /** Win-rate change from a fully trained bond stage (ADR-0405). */
  bondDelta: { min: number; max: number };
  /** Win-rate change from one Trader tonic's training points, no item (ADR-0405). */
  tonicDelta: { min: number; max: number };
}

/** Bands the tests enforce; ADR-0230 and ADR-0405 record the measured values behind them. */
export const BATTLE_BAND_LIMITS: BattleBandBands = {
  attackerRate: { min: 0.35, max: 0.6 },
  speciesRate: { min: 0.25, max: 0.72, minAppearances: 60 },
  typeRate: { min: 0.4, max: 0.62, minAppearances: 200 },
  newcomerRate: { min: 0.35, max: 0.68 },
  homeDelta: { min: -0.12, max: 0.02 },
  paidDelta: { min: -0.02, max: 0.2 },
  traitDelta: { min: -0.2, max: 0.2 },
  bondDelta: { min: -0.1, max: 0.1 },
  tonicDelta: { min: -0.2, max: 0.2 },
};
