import { denChallengeLevel } from "../battle/v2/den";
import { type BattleInputV2, type CombatantV2, simulateBattleV2 } from "../battle/v2/engine";
import type { BattleFieldV2 } from "../battle/v2/field";
import { defaultLoadout } from "../battle/v2/loadout";
import { effectiveOrders, maxOrderSlots } from "../battle/v2/orders";
import { TRAITS } from "../battle/v2/passives";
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
//
// The drift check (ADR-0405, B-22) reruns the same tier tournament with a
// random named trait on every creature and with every creature bonded
// (bond 100, one more order slot) and reports how far each band moved.

export const OLD_ACCOUNT_MS = 90 * 24 * 60 * 60 * 1000;
const NEW_ACCOUNT_MS = 2 * 24 * 60 * 60 * 1000;

const SPECIES: readonly string[] = [...BASE_TYPES.keys()].sort();
const NAMED_TRAITS: readonly string[] = TRAITS.filter((t) => t.group === "named")
  .map((t) => t.id)
  .sort();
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

export interface DriftRow {
  id: string;
  baseRate: number;
  rate: number;
  delta: number;
  battles: number;
}

/** How far the bands moved when every creature brings a system the baseline lacks. */
export interface BandDrift {
  /** Battles (same seeds in both runs) whose winner changed. */
  flips: number;
  tiers: DriftRow[];
  /** Worst absolute tier attacker-rate move, percentage points. */
  maxTierDeltaPp: number;
  worstTier: string;
  /** Worst absolute species win-rate move among species with enough battles. */
  maxSpeciesDeltaPp: number;
  worstSpecies: string;
  /** Worst absolute type win-rate move among types with enough battles. */
  maxTypeDeltaPp: number;
  worstType: string;
}

export interface BattleBandResult {
  tiers: RateRow[];
  species: RateRow[];
  types: RateRow[];
  newcomerRate: number;
  home: { battles: number; awayRate: number; homeRate: number; delta: number };
  paid: { battles: number; baseRate: number; paidRate: number; delta: number };
  /** Band drift with a random named trait on every creature. */
  traitDrift: BandDrift;
  /** Band drift with every creature at bond 100 (the extra order slot). */
  bondDrift: BandDrift;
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
  /** Bond (0-100); 60+ unlocks the extra order slot. */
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
    out.push({
      combatant: {
        id: `${side}${n}`,
        speciesId,
        types,
        level,
        stats,
        techniques: loadout,
        orders,
        ...(options.item ? { item: options.item } : {}),
        ...(options.bond !== undefined ? { bond: options.bond } : {}),
      },
      speciesId,
      types,
    });
  }
  return out;
}

/** Gives each built creature a seeded random named trait, leaving the build untouched. */
function traitSide(seed: string, side: "a" | "d", built: Built[]): Built[] {
  return built.map((member, i) => {
    const rng = createRng(`${seed}:trait:${side}:${i}`);
    const trait = NAMED_TRAITS[rng.nextInt(0, NAMED_TRAITS.length)] as string;
    return { ...member, combatant: { ...member.combatant, trait } };
  });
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

interface Tournament {
  tiers: RateRow[];
  species: RateRow[];
  types: RateRow[];
  /** Attacker won, in battle order. */
  winners: boolean[];
}

/** One seeded 1v1 / 2v2 / 3v3 tournament over the same battle seeds. */
function runTiers(
  seedPrefix: string,
  battlesPerTier: number,
  options: { traits?: boolean; bond?: number } = {},
): Tournament {
  const tiers: RateRow[] = [];
  const species = new Map<string, { battles: number; wins: number }>();
  const types = new Map<string, { battles: number; wins: number }>();
  const winners: boolean[] = [];
  const build: BuildOptions = {
    accountAgeMs: OLD_ACCOUNT_MS,
    ...(options.bond !== undefined ? { bond: options.bond } : {}),
  };

  for (const tier of [1, 2, 3]) {
    let attackerWins = 0;
    for (let i = 0; i < battlesPerTier; i++) {
      const seed = `${seedPrefix}:tier:${tier}:${i}`;
      const rng = createRng(seed);
      const builtAttackers = buildSide(rng, "a", tier, build);
      const builtDefenders = buildSide(rng, "d", tier, build);
      const attackers = options.traits ? traitSide(seed, "a", builtAttackers) : builtAttackers;
      const defenders = options.traits ? traitSide(seed, "d", builtDefenders) : builtDefenders;
      const biome = BIOMES[rng.nextInt(0, BIOMES.length)] as BiomeId;
      const weather = WEATHERS[rng.nextInt(0, WEATHERS.length)] as string;
      const winner = fight(seed, { biome, weather }, attackers, defenders, false);
      const attackerWon = winner === "attacker";
      winners.push(attackerWon);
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

  return { tiers, species: rows(species, 60), types: rows(types, 200), winners };
}

function compareRates(base: RateRow[], next: RateRow[]): DriftRow[] {
  const byId = new Map(next.map((row) => [row.id, row]));
  const out: DriftRow[] = [];
  for (const row of base) {
    const other = byId.get(row.id);
    if (!other) continue;
    out.push({
      id: row.id,
      baseRate: row.rate,
      rate: other.rate,
      delta: other.rate - row.rate,
      battles: row.battles,
    });
  }
  return out;
}

function worstMove(rowsIn: DriftRow[]): { pp: number; id: string } {
  let pp = 0;
  let id = "none";
  for (const row of rowsIn) {
    const moved = Math.abs(row.delta) * 100;
    if (moved >= pp) {
      pp = moved;
      id = row.id;
    }
  }
  return { pp, id };
}

/** How far each band moved when every creature brings a system the baseline lacks. */
function bandDrift(base: Tournament, next: Tournament): BandDrift {
  const tiers = compareRates(base.tiers, next.tiers);
  const species = compareRates(base.species, next.species);
  const types = compareRates(base.types, next.types);
  const tierWorst = worstMove(tiers);
  const speciesWorst = worstMove(species);
  const typeWorst = worstMove(types);
  let flips = 0;
  for (let i = 0; i < base.winners.length; i++) {
    if (base.winners[i] !== next.winners[i]) flips += 1;
  }
  return {
    flips,
    tiers,
    maxTierDeltaPp: tierWorst.pp,
    worstTier: tierWorst.id,
    maxSpeciesDeltaPp: speciesWorst.pp,
    worstSpecies: speciesWorst.id,
    maxTypeDeltaPp: typeWorst.pp,
    worstType: typeWorst.id,
  };
}

/** Runs the seeded band tournament. Same seed + options, same numbers. */
export function runBattleBands(options: BattleBandOptions = {}): BattleBandResult {
  const seedPrefix = options.seed ?? "sim:bands:v1";
  const battlesPerTier = options.battlesPerTier ?? 240;
  const pairedBattles = options.pairedBattles ?? 200;
  const build = { accountAgeMs: OLD_ACCOUNT_MS };

  const base = runTiers(seedPrefix, battlesPerTier);
  const { tiers, species, types } = base;
  const traitDrift = bandDrift(base, runTiers(seedPrefix, battlesPerTier, { traits: true }));
  const bondDrift = bandDrift(base, runTiers(seedPrefix, battlesPerTier, { bond: 100 }));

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

  return {
    tiers,
    species,
    types,
    newcomerRate: newcomerWins / battlesPerTier,
    home: { battles: pairedBattles, awayRate, homeRate, delta: homeRate - awayRate },
    paid: {
      battles: pairedBattles,
      baseRate: baseWins / pairedBattles,
      paidRate: paidWins / pairedBattles,
      delta: paidWins / pairedBattles - baseWins / pairedBattles,
    },
    traitDrift,
    bondDrift,
  };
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
  /** Band drift allowed when every creature carries a trait or a full bond (ADR-0405). */
  drift: {
    /** Largest allowed tier attacker-rate move, percentage points. */
    tierPp: number;
    /** Largest allowed species or type win-rate move, percentage points (row sampling noise). */
    rowPp: number;
  };
}

/** Bands the tests enforce; ADR-0230 records the measured values behind them. */
export const BATTLE_BAND_LIMITS: BattleBandBands = {
  attackerRate: { min: 0.35, max: 0.6 },
  speciesRate: { min: 0.25, max: 0.72, minAppearances: 60 },
  typeRate: { min: 0.4, max: 0.62, minAppearances: 200 },
  newcomerRate: { min: 0.35, max: 0.68 },
  homeDelta: { min: -0.12, max: 0.02 },
  paidDelta: { min: -0.02, max: 0.2 },
  drift: { tierPp: 5, rowPp: 10 },
};
