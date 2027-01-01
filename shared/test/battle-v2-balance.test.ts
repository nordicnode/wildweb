import { describe, expect, it } from "vitest";
import {
  BASE_TYPES,
  BATTLE_CONTENT_VERSION,
  type BattleFieldV2,
  type BattleInputV2,
  type BiomeId,
  type CombatantV2,
  computeStats,
  createRng,
  defaultLoadout,
  denChallengeLevel,
  effectiveOrders,
  KO_RECOVERY_MS,
  maxOrderSlots,
  simulateBattleV2,
  speciesBaseStats7,
  type TypeId,
} from "../src/index";

// Balance harness (ADR-0118, design 10.1 / 11.1 / 11.2). Seeded tournaments
// fight real v2 doubles battles with real species, stats, loadouts and orders:
//   - den tier N fields N creatures a side (tier 1 = 1v1, tier 2 = 2v2,
//     tier 3 = 3v3 with a reserve), matching the 1-3 guard cap;
//   - attacker win rate should sit near 45% per tier (defenders hold ties);
//   - no species or type should dominate: win rate stays inside a band;
//   - den challenge soft sync (25 + level/2) applies to both sides;
//   - newcomers (account under 7 days) fight at least at effective level 35.
// KO recovery stays 8 h: the newcomer KO softening was not adopted.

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
const OLD_ACCOUNT_MS = 90 * 24 * 60 * 60 * 1000;
const NEW_ACCOUNT_MS = 2 * 24 * 60 * 60 * 1000;

/** Tunable bands (conservative v0.1 values, justified in ADR-0118). */
const BALANCE_BANDS = {
  attackerWinRate: { min: 0.4, max: 0.52 },
  newcomerAttackerWinRate: { min: 0.38, max: 0.62 },
  speciesWinRate: { min: 0.25, max: 0.66, minAppearances: 150 },
  typeWinRate: { min: 0.42, max: 0.6, minAppearances: 600 },
  battlesPerTier: 1000,
} as const;

function seededGenes(rng: ReturnType<typeof createRng>) {
  return {
    vigor: rng.nextInt(4, 13),
    stamina: rng.nextInt(4, 13),
    bite: rng.nextInt(4, 13),
    guard: rng.nextInt(4, 13),
    spark: rng.nextInt(4, 13),
    ward: rng.nextInt(4, 13),
    wits: rng.nextInt(4, 13),
  };
}

function combatantFor(
  rng: ReturnType<typeof createRng>,
  side: "a" | "d",
  index: number,
  accountAgeMs: number,
): { combatant: CombatantV2; speciesId: string; types: TypeId[] } {
  const speciesId = SPECIES[rng.nextInt(0, SPECIES.length)] as string;
  const types = [...(BASE_TYPES.get(speciesId) ?? (["mire"] as const))] as TypeId[];
  const genes = seededGenes(rng);
  const temperament = TEMPERAMENTS[rng.nextInt(0, TEMPERAMENTS.length)] as string;
  const realLevel = [10, 20, 30, 40, 50][rng.nextInt(0, 5)] as number;
  const level = denChallengeLevel(realLevel, accountAgeMs);
  const stats = computeStats({
    speciesId,
    genes,
    temperament,
    tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
    level,
    size: 2,
  });
  if (!stats || !speciesBaseStats7(speciesId)) {
    throw new Error(`balance: unknown species ${speciesId}`);
  }
  const loadout = defaultLoadout(speciesId, undefined, realLevel);
  const orders = effectiveOrders(undefined, loadout, {
    maxRules: maxOrderSlots({ level: realLevel, bond: 0 }),
  });
  return {
    combatant: {
      id: `${side}${index}`,
      speciesId,
      types,
      level,
      stats,
      techniques: loadout,
      orders,
    },
    speciesId,
    types,
  };
}

interface TournamentResult {
  battles: number;
  attackerWins: number;
  species: Map<string, { wins: number; battles: number }>;
  types: Map<TypeId, { wins: number; battles: number }>;
  attackerLevels: number[];
  defenderLevels: number[];
}

function runTournament(options: {
  tier: number;
  battles: number;
  attackerAccountAgeMs: number;
  defenderAccountAgeMs?: number;
  seedPrefix: string;
}): TournamentResult {
  const result: TournamentResult = {
    battles: 0,
    attackerWins: 0,
    species: new Map(),
    types: new Map(),
    attackerLevels: [],
    defenderLevels: [],
  };
  const size = options.tier;
  for (let i = 0; i < options.battles; i++) {
    const rng = createRng(`balance:${options.seedPrefix}:${options.tier}:${i}`);
    const attackers: ReturnType<typeof combatantFor>[] = [];
    const defenders: ReturnType<typeof combatantFor>[] = [];
    for (let n = 0; n < size; n++) {
      attackers.push(combatantFor(rng, "a", n, options.attackerAccountAgeMs));
      defenders.push(combatantFor(rng, "d", n, options.defenderAccountAgeMs ?? OLD_ACCOUNT_MS));
    }
    const biome = BIOMES[rng.nextInt(0, BIOMES.length)] as BiomeId;
    const weather = WEATHERS[rng.nextInt(0, WEATHERS.length)] as string;
    const field: BattleFieldV2 = { biome, weather, phase: "day", homeground: biome };
    const activeA = attackers.slice(0, Math.min(2, size)).map((x) => x.combatant.id);
    const activeD = defenders.slice(0, Math.min(2, size)).map((x) => x.combatant.id);
    const reserveA = attackers.slice(2).map((x) => x.combatant.id);
    const reserveD = defenders.slice(2).map((x) => x.combatant.id);
    const input: BattleInputV2 = {
      version: 2,
      dataVersion: BATTLE_CONTENT_VERSION,
      mode: "den",
      seed: `balance:${options.seedPrefix}:${options.tier}:${i}`,
      field,
      sides: [
        {
          creatures: attackers.map((x) => x.combatant),
          active: activeA,
          ...(reserveA.length > 0 ? { reserve: reserveA } : {}),
          defending: false,
        },
        {
          creatures: defenders.map((x) => x.combatant),
          active: activeD,
          ...(reserveD.length > 0 ? { reserve: reserveD } : {}),
          defending: true,
        },
      ],
    };
    const battle = simulateBattleV2(input);
    result.battles += 1;
    result.attackerLevels.push(...attackers.map((x) => x.combatant.level));
    result.defenderLevels.push(...defenders.map((x) => x.combatant.level));
    const attackerWon = battle.winner === "attacker";
    if (attackerWon) {
      result.attackerWins += 1;
    }
    for (const side of [attackers, defenders] as const) {
      const won = (side === attackers) === attackerWon;
      for (const entry of side) {
        const s = result.species.get(entry.speciesId) ?? { wins: 0, battles: 0 };
        s.battles += 1;
        if (won) s.wins += 1;
        result.species.set(entry.speciesId, s);
        for (const type of entry.types) {
          const t = result.types.get(type) ?? { wins: 0, battles: 0 };
          t.battles += 1;
          if (won) t.wins += 1;
          result.types.set(type, t);
        }
      }
    }
  }
  return result;
}

describe("balance harness (ADR-0118)", () => {
  it("keeps attacker win rate near 45% per den tier and no species/type dominates", () => {
    const totals = new Map<number, TournamentResult>();
    const all: TournamentResult = {
      battles: 0,
      attackerWins: 0,
      species: new Map(),
      types: new Map(),
      attackerLevels: [],
      defenderLevels: [],
    };
    for (const tier of [1, 2, 3]) {
      const result = runTournament({
        tier,
        battles: BALANCE_BANDS.battlesPerTier,
        attackerAccountAgeMs: OLD_ACCOUNT_MS,
        seedPrefix: "launch",
      });
      totals.set(tier, result);
      all.battles += result.battles;
      all.attackerWins += result.attackerWins;
      for (const [key, value] of result.species) {
        const target = all.species.get(key) ?? { wins: 0, battles: 0 };
        target.wins += value.wins;
        target.battles += value.battles;
        all.species.set(key, target);
      }
      for (const [key, value] of result.types) {
        const target = all.types.get(key) ?? { wins: 0, battles: 0 };
        target.wins += value.wins;
        target.battles += value.battles;
        all.types.set(key, target);
      }
    }
    const summary = {
      tiers: Object.fromEntries(
        [...totals.entries()].map(([tier, r]) => [
          tier,
          { battles: r.battles, rate: r.attackerWins / r.battles },
        ]),
      ),
      species: [...all.species.entries()]
        .filter(([, v]) => v.battles >= BALANCE_BANDS.speciesWinRate.minAppearances)
        .map(([k, v]) => [k, Number((v.wins / v.battles).toFixed(3)), v.battles] as const)
        .sort((a, b) => (b[1] as number) - (a[1] as number)),
      types: [...all.types.entries()]
        .filter(([, v]) => v.battles >= BALANCE_BANDS.typeWinRate.minAppearances)
        .map(([k, v]) => [k, Number((v.wins / v.battles).toFixed(3)), v.battles] as const)
        .sort((a, b) => (b[1] as number) - (a[1] as number)),
    };
    console.log(JSON.stringify(summary));
    for (const tier of [1, 2, 3]) {
      const r = totals.get(tier) as TournamentResult;
      const rate = r.attackerWins / r.battles;
      expect(rate, `tier ${tier} attacker win rate`).toBeGreaterThanOrEqual(
        BALANCE_BANDS.attackerWinRate.min,
      );
      expect(rate, `tier ${tier} attacker win rate`).toBeLessThanOrEqual(
        BALANCE_BANDS.attackerWinRate.max,
      );
    }
    for (const [species, v] of all.species) {
      if (v.battles < BALANCE_BANDS.speciesWinRate.minAppearances) continue;
      const rate = v.wins / v.battles;
      expect(rate, `species ${species} win rate`).toBeGreaterThanOrEqual(
        BALANCE_BANDS.speciesWinRate.min,
      );
      expect(rate, `species ${species} win rate`).toBeLessThanOrEqual(
        BALANCE_BANDS.speciesWinRate.max,
      );
    }
    for (const [type, v] of all.types) {
      if (v.battles < BALANCE_BANDS.typeWinRate.minAppearances) continue;
      const rate = v.wins / v.battles;
      expect(rate, `type ${type} win rate`).toBeGreaterThanOrEqual(BALANCE_BANDS.typeWinRate.min);
      expect(rate, `type ${type} win rate`).toBeLessThanOrEqual(BALANCE_BANDS.typeWinRate.max);
    }
  });

  it("uses soft-synced levels and gives newcomers the level 35 floor", () => {
    const old = runTournament({
      tier: 3,
      battles: 200,
      attackerAccountAgeMs: OLD_ACCOUNT_MS,
      seedPrefix: "fairness",
    });
    const newcomer = runTournament({
      tier: 3,
      battles: 200,
      attackerAccountAgeMs: NEW_ACCOUNT_MS,
      seedPrefix: "fairness",
    });
    // Real levels in the tournament are 10/20/30/40/50: soft sync gives
    // 30/35/40/45/50 on old accounts, and the newcomer floor lifts L10 to 35.
    expect(Math.min(...old.attackerLevels)).toBe(30);
    expect(Math.min(...old.defenderLevels)).toBe(30);
    expect(Math.min(...newcomer.attackerLevels)).toBe(35);
    expect(Math.min(...newcomer.defenderLevels)).toBe(30);
    expect(Math.max(...old.attackerLevels)).toBe(50);
    expect(denChallengeLevel(10, OLD_ACCOUNT_MS)).toBe(30);
    expect(denChallengeLevel(10, NEW_ACCOUNT_MS)).toBe(35);
    expect(denChallengeLevel(50, NEW_ACCOUNT_MS)).toBe(50);
    // The newcomer KO softening was not adopted: KO recovery stays 8 h.
    expect(KO_RECOVERY_MS).toBe(8 * 60 * 60 * 1000);
    const oldRate = old.attackerWins / old.battles;
    const newRate = newcomer.attackerWins / newcomer.battles;
    expect(oldRate).toBeGreaterThanOrEqual(BALANCE_BANDS.newcomerAttackerWinRate.min);
    expect(oldRate).toBeLessThanOrEqual(BALANCE_BANDS.newcomerAttackerWinRate.max);
    expect(newRate).toBeGreaterThanOrEqual(BALANCE_BANDS.newcomerAttackerWinRate.min);
    expect(newRate).toBeLessThanOrEqual(BALANCE_BANDS.newcomerAttackerWinRate.max);
  });
});
