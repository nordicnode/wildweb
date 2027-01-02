import { describe, expect, it } from "vitest";
import { ENERGY } from "../src/constants";
import { CREATURE_STATS } from "../src/creature-stats";
import { BLIGHT_SHARDS, DEN_YIELD, FORAGE, MATERIAL_IDS } from "../src/materials";
import { SEASON_RULES } from "../src/seasons";
import {
  SHELL_SOURCES,
  SIM_ARCHETYPES,
  type SimArchetype,
  simulateEconomy,
} from "../src/sim/economy";
import { TRADER, traderGoods } from "../src/trader";
import * as villageRequests from "../src/village-requests";
import { worldBossRewards } from "../src/world-boss";

// Seeded economy bands (ADR-0230). The simulator drives the real constants;
// these tests fail when a new source outruns every sink, when a sink price
// leaves reach, or when the rate limits (energy, TP, den yield, forage) slip.

const DAYS = 28;
const SEED = "sim:test:v1";

function run(archetype: "casual" | "regular" | "grinder", overrides?: Partial<SimArchetype>) {
  const extra = overrides ? { overrides } : {};
  return simulateEconomy({ seed: SEED, days: DAYS, archetype, ...extra });
}

describe("economy simulator (ADR-0230)", () => {
  it("is deterministic for a seed and varies across seeds", () => {
    const a = simulateEconomy({ seed: "sim:det", days: 14, archetype: "regular" });
    const b = simulateEconomy({ seed: "sim:det", days: 14, archetype: "regular" });
    expect(b).toEqual(a);
    const c = simulateEconomy({ seed: "sim:other", days: 14, archetype: "regular" });
    expect(c.shells.earned).not.toBe(a.shells.earned);
    // Same seed, different archetype: the grinder does more, never less income.
    const grinder = simulateEconomy({ seed: "sim:det", days: 14, archetype: "grinder" });
    expect(grinder.shells.earned).toBeGreaterThan(a.shells.earned);
  });

  it("keeps energy the rate limit: spent never exceeds what the tank refilled", () => {
    for (const archetype of ["casual", "regular", "grinder"] as const) {
      const sim = run(archetype);
      expect(sim.energy.spent, `${archetype} spent`).toBeLessThanOrEqual(sim.energy.available);
      expect(sim.energy.usedPct, `${archetype} used`).toBeGreaterThan(0.3);
      expect(sim.energy.usedPct, `${archetype} used`).toBeLessThanOrEqual(1);
      // One day cannot buy more than the 12 cap plus the 72 a day regen refills.
      const perDay = ENERGY.cap + (24 * 60) / (ENERGY.regenMs / 60_000);
      expect(sim.energy.perActiveDay, `${archetype} energy/day`).toBeLessThanOrEqual(
        perDay + 0.001,
      );
      expect(sim.energy.perActiveDay, `${archetype} energy/day`).toBeGreaterThan(5);
    }
  });

  it("poses no runaway Shells source: income per active day sits in its band", () => {
    // Bands include the weekly world-boss chest (ADR-0704: at most
    // 90 Shells a week at T3, ~13 a day for the grinder; the grinder cap
    // rose by that bounded weekly amount, 220 -> 233).
    const bands: Record<"casual" | "regular" | "grinder", [number, number]> = {
      casual: [15, 80],
      regular: [40, 150],
      grinder: [70, 233],
    };
    for (const archetype of ["casual", "regular", "grinder"] as const) {
      const sim = run(archetype);
      const [min, max] = bands[archetype];
      expect(sim.shells.earnedPerActiveDay, `${archetype} earned/day`).toBeGreaterThanOrEqual(min);
      expect(sim.shells.earnedPerActiveDay, `${archetype} earned/day`).toBeLessThanOrEqual(max);
      // A single spike day (streak + three weeklies + clan goal + dens + five
      // village requests) stays bounded.
      expect(sim.shells.maxDayEarned, `${archetype} max day`).toBeLessThanOrEqual(650);
      // The ledger adds up and only uses known sources.
      const sum = SHELL_SOURCES.reduce((total, key) => total + sim.shells.bySource[key], 0);
      expect(sum).toBe(sim.shells.earned);
      // Den yield is a slice of income, not the whole economy.
      expect(
        sim.shells.bySource.denYield / sim.shells.earned,
        `${archetype} den yield share`,
      ).toBeLessThanOrEqual(0.25);
    }
  });

  it("reaches every sink: a new player can buy early and the catalogue is worth a month", () => {
    const goods = traderGoods();
    for (const good of goods) {
      expect(good.price, good.sku).toBeGreaterThan(0);
      expect(good.price, good.sku).toBeLessThanOrEqual(TRADER.maxPrice);
    }
    const regular = run("regular");
    const casual = run("casual");
    const oneOff = goods
      .filter((g) => g.kind === "item" || g.kind === "title" || g.kind === "rename")
      .reduce((sum, g) => sum + g.price, 0);
    const cheapest = Math.min(...goods.map((g) => g.price));
    // Something affordable inside a day or two of play.
    expect(cheapest).toBeLessThanOrEqual(2 * casual.shells.earnedPerActiveDay);
    // The one-off shelf is between two weeks and three months of a regular player's income.
    expect(oneOff).toBeGreaterThanOrEqual(14 * regular.shells.earnedPerActiveDay);
    expect(oneOff).toBeLessThanOrEqual(90 * regular.shells.earnedPerActiveDay);
    // A buyer spends a real share of what they earn and does not sit on a fortune.
    expect(regular.shells.spent).toBeGreaterThan(0.5 * regular.shells.earned);
    expect(regular.shells.end).toBeLessThanOrEqual(30 * regular.shells.earnedPerActiveDay);
    // A grinder exhausts the one-off shelf inside one season (28 days).
    const grinder = run("grinder");
    expect(grinder.sinkSaturationDay).not.toBeNull();
    expect(grinder.sinkSaturationDay as number).toBeLessThanOrEqual(DAYS);
    // ...and the hoard after that is still bounded: the Trader is the only sink.
    const season = simulateEconomy({ seed: SEED, days: 84, archetype: "grinder" });
    expect(season.shells.end).toBeLessThanOrEqual(80 * season.shells.earnedPerActiveDay);
  });

  it("keeps village request income below the cap and donations at 50 a day", () => {
    const { VILLAGE_REQUEST_CAPS } = villageRequests;
    for (const archetype of ["casual", "regular", "grinder"] as const) {
      const sim = run(archetype);
      for (const day of sim.ledger) {
        expect(
          day.shellsBySource.villageRequest,
          `${archetype} day ${day.day}`,
        ).toBeLessThanOrEqual(VILLAGE_REQUEST_CAPS.perDay * 18);
      }
      // At most 60 net Shells a day at five claims after material cost is the
      // design target; the simulator never reaches it after the 2-material
      // delivery sink (2 materials are 6-10 Shells of Trader value).
      expect(sim.village.requestShells / Math.max(1, sim.activeDays)).toBeLessThanOrEqual(75);
      expect(sim.village.donations).toBeLessThanOrEqual(
        VILLAGE_REQUEST_CAPS.donationShellsPerDay * sim.days,
      );
      expect(sim.village.materialSpent).toBeLessThanOrEqual(sim.materials.gained);
    }
  });

  it("supplies training points from play, not only from fights", () => {
    const natural = run("regular", { buys: false });
    expect(natural.tp.fromBattles).toBeGreaterThan(0);
    expect(natural.tp.fromLevelUps).toBeGreaterThan(natural.tp.fromBattles);
    expect(natural.tp.fromQuests).toBeGreaterThan(0);
    expect(natural.tp.earned).toBeGreaterThanOrEqual(30);
    expect(natural.tp.earned).toBeLessThanOrEqual(CREATURE_STATS.tpTotal);
    expect(natural.tp.filledOnDay).toBeNull();
    // With Trader tonics the cap arrives inside two weeks, never above it.
    const buyer = run("regular");
    expect(buyer.tp.filledOnDay).not.toBeNull();
    expect(buyer.tp.filledOnDay as number).toBeLessThanOrEqual(14);
    expect(buyer.tp.fromTonics).toBeGreaterThan(0);
    const applied =
      buyer.tp.fromBattles + buyer.tp.fromLevelUps + buyer.tp.fromQuests + buyer.tp.fromTonics;
    expect(applied).toBeLessThanOrEqual(CREATURE_STATS.tpTotal);
    expect(applied + buyer.tp.wastedAtCap).toBeGreaterThanOrEqual(CREATURE_STATS.tpTotal);
  });

  it("caps den yield per den and per day at the top tier", () => {
    for (const archetype of ["casual", "regular", "grinder"] as const) {
      const sim = run(archetype);
      const dens = SIM_ARCHETYPES[archetype].dens;
      for (const day of sim.ledger) {
        expect(day.denTiers.length, `${archetype} day ${day.day} dens`).toBeLessThanOrEqual(dens);
        expect(day.denYieldShells).toBeLessThanOrEqual(dens * DEN_YIELD[3].shells);
        expect(day.denYieldMaterial).toBeLessThanOrEqual(dens * DEN_YIELD[3].material);
      }
      expect(sim.denYield.shells).toBeLessThanOrEqual(dens * DEN_YIELD[3].shells * DAYS);
      expect(sim.denYield.material).toBeLessThanOrEqual(dens * DEN_YIELD[3].material * DAYS);
    }
    // Guarding pays best when the guards are kept fresh: tiers track upkeep.
    expect(run("grinder").denYield.averageTier).toBeGreaterThan(2);
    expect(run("casual").denYield.averageTier).toBeLessThanOrEqual(1);
  });

  it("bounds the materials supply by the forage cap and den yield", () => {
    const forageCap = FORAGE.dailyCap;
    for (const archetype of ["casual", "regular", "grinder"] as const) {
      const sim = run(archetype);
      const dens = SIM_ARCHETYPES[archetype].dens;
      const perDayCap = forageCap * FORAGE.yieldPerForage + dens * DEN_YIELD[3].material;
      for (const day of sim.ledger) {
        expect(day.materialsGained, `${archetype} day ${day.day}`).toBeLessThanOrEqual(perDayCap);
      }
      expect(sim.materials.gained).toBeLessThanOrEqual(perDayCap * DAYS);
      expect(sim.materials.perActiveDay).toBeLessThanOrEqual(perDayCap);
      for (const id of Object.keys(sim.materials.byMaterial)) {
        expect(MATERIAL_IDS as readonly string[]).toContain(id);
      }
    }
  });

  it("caps season Renown per day and lifts it no further for an underdog", () => {
    for (const archetype of ["casual", "regular", "grinder"] as const) {
      const sim = run(archetype);
      for (const day of sim.ledger) {
        expect(day.renownGained, `${archetype} day ${day.day}`).toBeLessThanOrEqual(
          SEASON_RULES.dailyCap,
        );
      }
      const sum = sim.ledger.reduce((total, day) => total + day.renownGained, 0);
      expect(sum).toBe(sim.renown.total);
      expect(sim.renown.perActiveDay, `${archetype} renown/day`).toBeGreaterThan(5);
      expect(sim.renown.maxDay).toBeLessThanOrEqual(SEASON_RULES.dailyCap);
    }
    // A regular player does enough in a day to sit at the cap often.
    expect(run("regular").renown.cappedDays).toBeGreaterThanOrEqual(10);
    // The underdog x1.25 multiplier (ADR-0161) cannot raise the cap.
    const plain = simulateEconomy({ seed: SEED, days: 7, archetype: "regular" });
    const boosted = simulateEconomy({
      seed: SEED,
      days: 7,
      archetype: "regular",
      renownMultiplierBp: 12_500,
    });
    for (const day of boosted.ledger) {
      expect(day.renownGained).toBeLessThanOrEqual(SEASON_RULES.dailyCap);
    }
    expect(boosted.renown.total).toBeGreaterThanOrEqual(plain.renown.total);
  });

  it("keeps Blightshard stock bounded with the weekly hunt (ADR-0704)", () => {
    // Sources: 1 per cleanse + the weekly boss chest at the archetype tier
    // (casual T1, regular T2, grinder T3). Only sink: the purifier, 1 shard
    // a craft, at the archetype craft rate. Median across seeds, 28 days.
    const stocks: number[] = [];
    for (let i = 0; i < 9; i++) {
      const sim = simulateEconomy({ seed: `sim:shards:${i}`, days: DAYS, archetype: "grinder" });
      stocks.push(sim.blightshards.end);
      expect(sim.blightshards.bySource.worldBoss).toBe(4 * worldBossRewards(3).blightshards);
      expect(sim.blightshards.bySource.cleanse).toBe(
        sim.ledger.reduce((n, d) => n + d.actions.cleanse, 0) * BLIGHT_SHARDS.perCleanse,
      );
      expect(sim.blightshards.end).toBe(sim.blightshards.gained - sim.blightshards.spent);
      expect(sim.shells.bySource.worldBoss).toBe(4 * worldBossRewards(3).shells);
    }
    stocks.sort((a, b) => a - b);
    const median = stocks[Math.floor(stocks.length / 2)] as number;
    expect(median).toBeLessThan(150);
    // The old chest alone paid 480 shards in 28 days; the new one pays 80.
    expect(4 * worldBossRewards(3).blightshards).toBe(80);
  });
});
