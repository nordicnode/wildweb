import { describe, expect, it } from "vitest";
import { ITEMS } from "../src/battle/v2/passives";
import { DOMAIN_BIOMES } from "../src/domains";
import {
  cleanTrainerName,
  eventCosmeticGoods,
  isBazaarLandmark,
  isTradeRequestId,
  TRADER,
  TRADER_ITEM_PRICES,
  TRADER_TITLES,
  traderGood,
  traderGoods,
  traderPrice,
} from "../src/trader";

describe("Trader catalogue (ADR-0151)", () => {
  it("prices every one of the 31 held items and sells the services and titles once each", () => {
    const goods = traderGoods();
    const itemGoods = goods.filter((good) => good.kind === "item");
    expect(itemGoods).toHaveLength(ITEMS.length);
    expect(itemGoods.map((good) => good.itemId)).toEqual(ITEMS.map((item) => item.id));
    for (const item of ITEMS) {
      expect(TRADER_ITEM_PRICES[item.id], item.id).toBeGreaterThan(0);
      expect(traderGood(`item:${item.id}`)?.price).toBe(TRADER_ITEM_PRICES[item.id]);
    }
    expect(goods.filter((good) => good.kind === "tonic")).toHaveLength(1);
    expect(goods.filter((good) => good.kind === "warmth")).toHaveLength(1);
    expect(goods.filter((good) => good.kind === "rename")).toHaveLength(1);
    expect(goods.filter((good) => good.kind === "title")).toHaveLength(TRADER_TITLES.length);
    const skus = goods.map((good) => good.sku);
    expect(new Set(skus).size).toBe(skus.length);
    expect(traderGood("item:not-real")).toBeUndefined();
    expect(traderGood("title:bazaar-patron")).toMatchObject({
      kind: "title",
      title: "bazaar-patron",
      price: 90,
    });
  });

  it("takes 10% off at a Bazaar landmark, rounded down, and nothing elsewhere", () => {
    expect(traderPrice({ price: 40 }, false)).toBe(40);
    expect(traderPrice({ price: 40 }, true)).toBe(36);
    expect(traderPrice({ price: 30 }, true)).toBe(27);
    expect(traderPrice({ price: 15 }, true)).toBe(13);
    expect(traderPrice({ price: 1 }, true)).toBe(0);
    expect(TRADER.bazaarDiscountBp).toBe(1000);
  });

  it("recognises only curated Bazaar domains as landmarks", () => {
    const bazaar = Object.entries(DOMAIN_BIOMES).find(([, biome]) => biome === "bazaar");
    const caverns = Object.entries(DOMAIN_BIOMES).find(([, biome]) => biome === "caverns");
    expect(bazaar).toBeDefined();
    expect(caverns).toBeDefined();
    expect(isBazaarLandmark(bazaar?.[0])).toBe(true);
    expect(isBazaarLandmark(caverns?.[0])).toBe(false);
    expect(isBazaarLandmark("not-a-listed-domain.example")).toBe(false);
    expect(isBazaarLandmark("")).toBe(false);
    expect(isBazaarLandmark("a".repeat(300))).toBe(false);
    expect(isBazaarLandmark(null)).toBe(false);
    expect(isBazaarLandmark(42)).toBe(false);
  });

  it("cleans trainer names: trims, collapses spaces and refuses empty, long or unsafe names", () => {
    expect(cleanTrainerName("  Ada   Lovelace ")).toBe("Ada Lovelace");
    expect(cleanTrainerName("Bo")).toBe("Bo");
    expect(cleanTrainerName("x".repeat(20))).toBe("x".repeat(20));
    for (const bad of [
      "",
      "   ",
      "x".repeat(21),
      "<script>",
      "back\\slash",
      "nul\u0000name",
      42,
      null,
    ]) {
      expect(cleanTrainerName(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("accepts UUID request ids and refuses short or unsafe ones", () => {
    expect(isTradeRequestId("9b2f0c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f")).toBe(true);
    expect(isTradeRequestId("request_1234")).toBe(true);
    for (const bad of ["short", "", "has space 123", "a".repeat(65), "slash/12345", 42, null]) {
      expect(isTradeRequestId(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("Trader event cosmetics (ADR-0191)", () => {
  it("sells one cosmetic good per package, priced in its material or in Shells", () => {
    const cosmetics = eventCosmeticGoods();
    expect(cosmetics.map((good) => good.sku)).toEqual([
      "cosmetic:starwatcher",
      "cosmetic:lantern-bearer",
      "cosmetic:eclipse-watcher",
      "cosmetic:aurora-chaser",
      "cosmetic:sunward",
      "cosmetic:equinox-balance",
    ]);
    expect(traderGood("cosmetic:starwatcher")).toMatchObject({
      kind: "cosmetic",
      group: "trainer",
      price: 0,
      title: "starwatcher",
      material: { id: "starshard", quantity: 3 },
    });
    expect(traderGood("cosmetic:lantern-bearer")).toMatchObject({
      kind: "cosmetic",
      price: 120,
      title: "lantern-bearer",
    });
    expect(traderGood("cosmetic:lantern-bearer")?.material).toBeUndefined();
    expect(traderGoods().filter((good) => good.kind === "cosmetic")).toHaveLength(cosmetics.length);
    // The Bazaar discount never touches a material price.
    expect(traderPrice(traderGood("cosmetic:starwatcher") as never, true)).toBe(0);
  });
});
