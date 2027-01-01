import { describe, expect, it } from "vitest";
import { runBattleBands } from "../src/sim/battle-bands";
import { type ArchetypeId, simulateEconomy } from "../src/sim/economy";
import { traderGoods } from "../src/trader";
import { requestFor, VILLAGE_REQUEST_CAPS } from "../src/village-requests";
import { TRADE_MARKET } from "../src/world/trade";

// Economy gate for the stack of living-villages slices (ADR-0549/0550,
// ADR-0230/0296 harness): C7 prosperity (no Shells of its own), C8 hub market
// and C9 requests + donations, with the Starwatcher title at 120 Shells.
// Before is main's economy (Trader alone); after is the three slices together.

const ARCHETYPES: readonly ArchetypeId[] = ["casual", "regular", "grinder"];
const SEED = "sim:report:v1";
const STARWATCHER = { id: "title:starwatcher", price: 120, capacity: 1 } as const;
/** Best sell price at the 2.5x market ceiling (fine material base 5 -> floor 6.25). */
const BEST_SELL_PRICE = 6;

const beforeRun = (archetype: ArchetypeId, days: number) =>
  simulateEconomy({
    seed: SEED,
    days,
    archetype,
    market: false,
    overrides: { villageRequestsPerDay: 0, villageDonationsPerDay: 0 },
  });

const afterRun = (archetype: ArchetypeId, days: number) =>
  simulateEconomy({
    seed: SEED,
    days,
    archetype,
    market: true,
    sinkProposals: [STARWATCHER],
  });

describe("C7 + C8 + C9 stack economy gate (ADR-0549/0550)", () => {
  it("is deterministic and carries every slice's Shells ledger", () => {
    for (const archetype of ARCHETYPES) {
      const a = afterRun(archetype, 28);
      const b = afterRun(archetype, 28);
      expect(b.ledger).toEqual(a.ledger);
      expect(a.market.earned, `${archetype} market sell`).toBeGreaterThan(0);
      expect(a.shells.bySource.villageRequest, `${archetype} requests`).toBeGreaterThan(0);
      expect(a.shells.bySource.marketSell).toBe(a.market.earned);
      expect(a.shells.bySource.marketSell + a.shells.bySource.villageRequest).toBeGreaterThan(
        beforeRun(archetype, 28).shells.bySource.marketSell +
          beforeRun(archetype, 28).shells.bySource.villageRequest,
      );
    }
  });

  it("keeps every lifestyle's day-84 hoard at 200 Shells or less with the stack", () => {
    for (const archetype of ARCHETYPES) {
      const long = afterRun(archetype, 84);
      expect(long.shells.end, `${archetype} end@84`).toBeLessThanOrEqual(200);
      for (const day of long.ledger) {
        expect(day.shellsEnd, `${archetype} day ${day.day}`).toBeLessThan(TRADE_MARKET.minBuyPrice);
      }
    }
  });

  it("sells the Starwatcher title once at 120 Shells to the veteran", () => {
    const grinder = afterRun("grinder", 28);
    expect(grinder.trader.purchases["title:starwatcher"]).toBe(1);
    expect(grinder.trader.proposalSpent).toBe(120);
  });

  it("holds every cap: 12 sells a day, a 72 Shells faucet, 5 requests, 50 donated", () => {
    expect(TRADE_MARKET.sellCapPerDay).toBe(12);
    expect(VILLAGE_REQUEST_CAPS.perDay).toBe(5);
    expect(VILLAGE_REQUEST_CAPS.donationShellsPerDay).toBe(50);
    const faucetCap = TRADE_MARKET.sellCapPerDay * BEST_SELL_PRICE;
    expect(faucetCap).toBe(72);
    for (const archetype of ARCHETYPES) {
      const sim = afterRun(archetype, 28);
      for (const day of sim.ledger) {
        expect(
          day.shellsBySource.marketSell,
          `${archetype} faucet day ${day.day}`,
        ).toBeLessThanOrEqual(faucetCap);
      }
      expect(sim.shells.bySource.villageRequest).toBeLessThanOrEqual(
        VILLAGE_REQUEST_CAPS.perDay * 18 * sim.days,
      );
      expect(sim.village.donations).toBeLessThanOrEqual(
        VILLAGE_REQUEST_CAPS.donationShellsPerDay * sim.days,
      );
    }
    const grinder = afterRun("grinder", 28);
    expect(grinder.village.donations).toBe(28 * VILLAGE_REQUEST_CAPS.donationShellsPerDay);
  });

  it("pays every village request below the cheapest Trader good", () => {
    const cheapestGood = Math.min(...traderGoods().map((good) => good.price));
    for (let day = 0; day < 64; day++) {
      const request = requestFor(
        `2027-01-${String((day % 28) + 1).padStart(2, "0")}`,
        `den-${day}`,
        "swamp",
      );
      expect(request.shells).toBeLessThan(cheapestGood);
    }
  });

  it("keeps the attacker 1v1 win rate inside 0.35-0.60", () => {
    const bands = runBattleBands({ seed: SEED, battlesPerTier: 240, pairedBattles: 200 });
    const oneVsOne = bands.tiers[0];
    expect(oneVsOne.rate).toBeGreaterThanOrEqual(0.35);
    expect(oneVsOne.rate).toBeLessThanOrEqual(0.6);
  });
});
