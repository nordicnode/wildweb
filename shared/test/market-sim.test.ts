import { describe, expect, it } from "vitest";
import { simulateEconomy } from "../src/sim/economy";
import { compareMarketLedger } from "../src/sim/sinks";
import { TRADE_MARKET } from "../src/world/trade";

// Economy gate (ADR-0535, ADR-0230/0296 harness): the hub market before and
// after. With the market every lifestyle's day-84 hoard closes and the hoard
// never rises faster than the Trader alone.

const ARCHETYPES = ["casual", "regular", "grinder"] as const;
const SEED = "sim:market:v1";

describe("hub market economy gate (ADR-0535)", () => {
  const rows = compareMarketLedger({ seed: SEED });

  it("is deterministic and runs both variants for every lifestyle", () => {
    expect(compareMarketLedger({ seed: SEED })).toEqual(rows);
    expect(rows).toHaveLength(ARCHETYPES.length * 2);
    for (const archetype of ARCHETYPES) {
      const none = rows.find((r) => r.archetype === archetype && r.variant === "none");
      const market = rows.find((r) => r.archetype === archetype && r.variant === "market");
      expect(none, archetype).toBeDefined();
      expect(market, archetype).toBeDefined();
      expect(market?.shellsSpent).toBeGreaterThan(0);
      expect(market?.marketSpent, archetype).toBeGreaterThan(0);
      expect(market?.marketBought, archetype).toBeGreaterThan(0);
    }
  });

  it("closes every lifestyle's day-84 hoard to 200 Shells or less", () => {
    for (const archetype of ARCHETYPES) {
      const market = rows.find((r) => r.archetype === archetype && r.variant === "market");
      expect(market?.shellsEnd84 as number, `${archetype} end@84`).toBeLessThanOrEqual(200);
    }
  });

  it("never lets a lifestyle's Shells rise faster than the Trader alone", () => {
    for (const archetype of ARCHETYPES) {
      const none = rows.find((r) => r.archetype === archetype && r.variant === "none");
      const market = rows.find((r) => r.archetype === archetype && r.variant === "market");
      expect(market?.shellsEnd28 as number, `${archetype} end@28`).toBeLessThan(
        none?.shellsEnd28 as number,
      );
      expect(market?.shellsEnd84 as number, `${archetype} end@84`).toBeLessThan(
        none?.shellsEnd84 as number,
      );
    }
  });

  it("keeps the market player's daily hoard below the cheapest buy price", () => {
    for (const archetype of ARCHETYPES) {
      const sim = simulateEconomy({ seed: SEED, days: 28, archetype, market: true });
      for (const day of sim.ledger) {
        expect(day.shellsEnd, `${archetype} day ${day.day}`).toBeLessThan(TRADE_MARKET.minBuyPrice);
      }
      expect(sim.market.sold, `${archetype} sold`).toBeLessThanOrEqual(
        TRADE_MARKET.sellCapPerDay * 28,
      );
      expect(sim.market.earned).toBeLessThanOrEqual(sim.shells.earned);
      expect(sim.shells.bySource.marketSell).toBe(sim.market.earned);
    }
  });

  it("leaves a run without the market untouched by the market model", () => {
    const sim = simulateEconomy({ seed: SEED, days: 28, archetype: "regular" });
    expect(sim.market).toEqual({ bought: 0, sold: 0, spent: 0, earned: 0 });
    expect(sim.shells.bySource.marketSell).toBe(0);
  });
});
