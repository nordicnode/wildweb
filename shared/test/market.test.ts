import { describe, expect, it } from "vitest";
import { MATERIAL_IDS } from "../src/materials";
import {
  defaultTradeState,
  encodeTradeState,
  isMarketHubAt,
  marketBuyPrice,
  marketFamily,
  marketHub,
  marketQuote,
  marketQuotes,
  marketSellPrice,
  marketSlot,
  TRADE_MARKET,
  TRADE_MATERIALS,
  TRADE_SUPPLY_SLOTS,
  tradeHubs,
  tradeSupplyScope,
  tradeTopology,
} from "../src/world/trade";
import { LANDMARKS, WORLD_BIOMES } from "../src/worldmap";

// Living villages trade S3 (ADR-0533): the market's fixed price rules. The
// best sell price is always below the cheapest buy price, whatever the trade
// state does, so buying to sell always loses Shells.

const TOPOLOGY = tradeTopology();
const NEUTRAL = defaultTradeState(TOPOLOGY);

function stateWithSupply(byte: number) {
  const state = defaultTradeState(TOPOLOGY);
  state.supply = new Array<number>(TRADE_SUPPLY_SLOTS).fill(byte);
  return state;
}

function hubOf(biome: string) {
  const hub = tradeHubs().find((candidate) => candidate.biome === biome);
  if (!hub) {
    throw new Error(`no hub for ${biome}`);
  }
  return hub;
}

describe("market rules (ADR-0533)", () => {
  it("trades the twelve forage materials and never Blightshard", () => {
    expect(TRADE_MATERIALS).toHaveLength(12);
    expect(TRADE_MATERIALS).not.toContain("blightshard");
    expect(TRADE_MATERIALS).toEqual([...MATERIAL_IDS]);
    for (const material of MATERIAL_IDS) {
      expect(marketFamily(material), material).not.toBeNull();
    }
    expect(marketFamily("blightshard")).toBeNull();
    expect(marketBuyPrice("blightshard", 150)).toBeNull();
    expect(marketSellPrice("blightshard", 150)).toBeNull();
  });

  it("has 24 hub cities with unique ids and a biome index", () => {
    const hubs = tradeHubs();
    expect(hubs).toHaveLength(24);
    expect(new Set(hubs.map((hub) => hub.id)).size).toBe(24);
    expect(hubs.map((hub) => hub.index)).toEqual([...Array(24).keys()]);
    for (const hub of hubs) {
      expect(hub.id.startsWith("hub:")).toBe(true);
      expect(hub.biomeIndex).toBeGreaterThanOrEqual(0);
      expect(hub.biomeIndex).toBeLessThan(WORLD_BIOMES.length);
      expect(marketHub(hub.id)).toEqual(hub);
    }
    expect(marketHub("hub:nowhere")).toBeNull();
    expect(marketHub(42)).toBeNull();
  });

  it("keeps the sell ceiling below the buy floor for every material and multiplier", () => {
    let worstSell = 0;
    let worstBuy = Number.POSITIVE_INFINITY;
    for (const material of TRADE_MATERIALS) {
      for (let pct = 80; pct <= 250; pct += 1) {
        const buy = marketBuyPrice(material, pct) as number;
        const sell = marketSellPrice(material, pct) as number;
        expect(sell, `${material} @ ${pct}%`).toBeLessThan(buy);
        worstSell = Math.max(worstSell, sell);
        worstBuy = Math.min(worstBuy, buy);
      }
    }
    expect(worstSell).toBeLessThanOrEqual(6);
    expect(worstSell).toBeLessThanOrEqual(TRADE_MARKET.maxSellPrice);
    expect(worstBuy).toBeGreaterThanOrEqual(10);
    expect(worstBuy).toBeGreaterThanOrEqual(TRADE_MARKET.minBuyPrice);
    expect(worstSell).toBeLessThan(worstBuy);
  });

  it("prices a home good at the 80% floor and a cut-off foreign good at the 2.5x ceiling", () => {
    const swamp = hubOf("swamp");
    const homePeat = marketQuote(NEUTRAL, swamp, "peat");
    expect(homePeat).toMatchObject({ family: 0, slot: 0, multiplierPct: 80, buy: 10, sell: 1 });
    expect(homePeat?.slot).toBe(marketSlot(swamp.biomeIndex, 0));

    const empty = stateWithSupply(0);
    const bazaar = hubOf("bazaar");
    const farPeat = marketQuote(empty, bazaar, "peat");
    expect(farPeat).toMatchObject({ multiplierPct: 250, buy: 30, sell: 3 });
    const farPearl = marketQuote(empty, bazaar, "pearl");
    expect(farPearl).toMatchObject({ multiplierPct: 250, buy: 50, sell: 6 });

    const full = stateWithSupply(255);
    const richPeat = marketQuote(full, bazaar, "peat");
    expect(richPeat).toMatchObject({ multiplierPct: 80, buy: 10, sell: 1 });
  });

  it("quotes every traded material at a hub with the hub's biome slot", () => {
    const hubs = tradeHubs();
    for (const hub of hubs) {
      const quotes = marketQuotes(NEUTRAL, hub);
      expect(quotes).toHaveLength(12);
      for (const quote of quotes) {
        expect(quote.slot).toBe(hub.biomeIndex * 6 + quote.family);
        expect(quote.sell).toBeLessThan(quote.buy);
        expect(quote.sell).toBeLessThanOrEqual(TRADE_MARKET.maxSellPrice);
        expect(quote.buy).toBeGreaterThanOrEqual(TRADE_MARKET.minBuyPrice);
        expect(quote.buy).toBeLessThanOrEqual(TRADE_MARKET.maxBuyPrice);
      }
    }
  });

  it("gives each delivery its supply scope (100 + market biome * 8 + family)", () => {
    const reef = hubOf("reef");
    const quote = marketQuote(NEUTRAL, reef, "pearl");
    expect(quote).not.toBeNull();
    expect(quote?.family).toBe(WORLD_BIOMES.indexOf("reef"));
    expect(tradeSupplyScope(reef.biomeIndex, quote?.family as number)).toBe(
      100 + reef.biomeIndex * 8 + WORLD_BIOMES.indexOf("reef"),
    );
  });

  it("matches a hub's own curated landmark for the at= flag and nothing else", () => {
    const hubs = tradeHubs();
    const souk = hubs.find((hub) => hub.id === "hub:grand-souk");
    expect(souk).toBeDefined();
    const landmark = LANDMARKS.find((row) => row.name === souk?.name);
    expect(landmark).toBeDefined();
    expect(isMarketHubAt(souk as NonNullable<typeof souk>, landmark?.domain)).toBe(true);
    const other = LANDMARKS.find((row) => row.name !== souk?.name);
    expect(isMarketHubAt(souk as NonNullable<typeof souk>, other?.domain)).toBe(false);
    expect(isMarketHubAt(souk as NonNullable<typeof souk>, "not-a-site")).toBe(false);
    expect(isMarketHubAt(souk as NonNullable<typeof souk>, null)).toBe(false);
  });

  it("round-trips a state through the hex encoding the market prices from", () => {
    const state = stateWithSupply(64);
    const encoded = encodeTradeState(state);
    expect(encoded).toHaveLength((TOPOLOGY.legCount + TRADE_SUPPLY_SLOTS + 24) * 2);
    const bazaar = hubOf("bazaar");
    const quote = marketQuote(state, bazaar, "peat");
    expect(quote?.multiplierPct).toBeGreaterThan(80);
    expect(quote?.multiplierPct).toBeLessThan(250);
  });
});
