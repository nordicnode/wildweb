import { describe, expect, it } from "vitest";
import { ITEMS, type PassiveEffect } from "../src/battle/v2/passives";
import { DOMAIN_BIOMES } from "../src/domains";
import {
  cleanTrainerName,
  eventCosmeticGoods,
  isBazaarLandmark,
  isTradeRequestId,
  TRADER,
  TRADER_ITEM_PRICES,
  TRADER_TITLES,
  TRADER_UNSOLD_ITEM_IDS,
  traderGood,
  traderGoods,
  traderPrice,
} from "../src/trader";
import { EVENT_PACKAGES } from "../src/world/packages";

/**
 * Effect kinds a held item can actually deliver today: each one is consumed
 * by the battle engine (`shared/src/battle/v2/engine.ts`), not merely parsed
 * in `passives.ts`. `progression` is deliberately absent (#161, ADR-0703):
 * XP/TP/bond/evolution descriptors parse, but no award path reads the held
 * item, so an item carrying one must stay in `TRADER_UNSOLD_ITEM_IDS` until
 * that wiring lands and this set gains the kind in the same change.
 */
const WIRED_EFFECT_KINDS: ReadonlySet<PassiveEffect["kind"]> = new Set([
  "berry-pouch",
  "cleanse-first-negative",
  "damage-taken",
  "heal-from-damage",
  "max-stamina",
  "reflect-first-stage-drop",
  "start-stages",
  "stat-mod",
  "survive-ko",
  "type-boost",
  "weather-turns",
]);

describe("Trader catalogue (ADR-0151)", () => {
  it("prices every one of the 31 held items and sells the services and titles once each", () => {
    const goods = traderGoods();
    const itemGoods = goods.filter((good) => good.kind === "item");
    const sellable = ITEMS.filter((item) => !TRADER_UNSOLD_ITEM_IDS.includes(item.id));
    expect(itemGoods).toHaveLength(sellable.length);
    expect(itemGoods.map((good) => good.itemId)).toEqual(sellable.map((item) => item.id));
    for (const item of ITEMS) {
      expect(TRADER_ITEM_PRICES[item.id], item.id).toBeGreaterThan(0);
      if (TRADER_UNSOLD_ITEM_IDS.includes(item.id)) {
        expect(traderGood(`item:${item.id}`), item.id).toBeUndefined();
      } else {
        expect(traderGood(`item:${item.id}`)?.price).toBe(TRADER_ITEM_PRICES[item.id]);
      }
    }
    expect(goods.filter((good) => good.kind === "tonic")).toHaveLength(1);
    expect(goods.filter((good) => good.kind === "warmth")).toHaveLength(1);
    expect(goods.filter((good) => good.kind === "rename")).toHaveLength(1);
    expect(goods.filter((good) => good.kind === "title")).toHaveLength(
      TRADER_TITLES.length + eventCosmeticGoods().length,
    );
    const skus = goods.map((good) => good.sku);
    expect(new Set(skus).size).toBe(skus.length);
    expect(traderGood("item:not-real")).toBeUndefined();
    expect(traderGood("title:bazaar-patron")).toMatchObject({
      kind: "title",
      title: "bazaar-patron",
      price: 90,
    });
  });

  it("does not sell items whose effect is not wired yet, and shows no dev notes (#243, #161)", () => {
    expect([...TRADER_UNSOLD_ITEM_IDS].sort()).toEqual([
      "bond-ribbon",
      "lucky-clover",
      "stillstone",
      "training-weights",
    ]);
    const goods = traderGoods();
    for (const id of TRADER_UNSOLD_ITEM_IDS) {
      expect(
        goods.some((good) => good.sku === `item:${id}`),
        id,
      ).toBe(false);
      expect(traderGood(`item:${id}`), id).toBeUndefined();
    }
    // No player-facing description carries a dev note, sold or not.
    for (const item of ITEMS) {
      expect(item.description, item.id).not.toMatch(/wired|later task|B6|progression effect/i);
    }
    for (const good of goods) {
      expect(good.description, good.sku).not.toMatch(/wired|later task|B6/i);
    }
  });

  it("sells no item with an unwired effect kind (#161, ADR-0703)", () => {
    // Training Weights is the trap this pins: its Wits -10% stat-mod is
    // wired, but the headline TP x2 is a progression descriptor nothing
    // reads, so the whole item stays unsold at its recorded 120 Shells.
    expect(WIRED_EFFECT_KINDS.has("progression")).toBe(false);
    const sellableIds = new Set(
      traderGoods()
        .filter((good) => good.kind === "item")
        .map((good) => good.itemId),
    );
    for (const item of ITEMS) {
      if (!sellableIds.has(item.id)) {
        continue;
      }
      for (const effect of item.effects) {
        expect(
          WIRED_EFFECT_KINDS.has(effect.kind),
          `${item.id}: ${effect.kind} is not wired, so it must not be sellable`,
        ).toBe(true);
      }
    }
  });

  it("sells every event cosmetic as a Shells title in the trainer group (ADR-0541)", () => {
    const eventGoods = eventCosmeticGoods();
    const cosmetics = EVENT_PACKAGES.flatMap((pkg) => (pkg.cosmetic ? [pkg.cosmetic] : []));
    expect(eventGoods).toHaveLength(cosmetics.length);
    for (const cosmetic of cosmetics) {
      const good = traderGood(`title:${cosmetic.id}`);
      expect(good, cosmetic.id).toMatchObject({
        sku: `title:${cosmetic.id}`,
        kind: "title",
        group: "trainer",
        name: cosmetic.name,
        description: cosmetic.description,
        price: cosmetic.cost.shells,
        title: cosmetic.id,
      });
      expect(good?.price, cosmetic.id).toBeGreaterThan(0);
    }
    expect(traderGood("title:starwatcher")).toMatchObject({
      kind: "title",
      title: "starwatcher",
      price: 240,
    });
    expect(traderGood("title:lantern-bearer")?.price).toBe(120);
    expect(traderGood("title:eclipse-watcher")?.price).toBe(200);
    expect(traderGood("title:aurora-chaser")?.price).toBe(150);
    expect(traderGood("title:sunward")?.price).toBe(90);
    expect(traderGood("title:equinox-balance")?.price).toBe(90);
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
