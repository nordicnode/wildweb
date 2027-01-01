import { describe, expect, it, vi } from "vitest";
import { createApiClient, type TradeResult, type TraderResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import {
  canAfford,
  titleLabel,
  tradeNotice,
  traderIntro,
  traderMaterialsLine,
  traderPriceText,
  traderPurseLine,
  traderSections,
  traderShortLine,
  traderVisibleRows,
} from "../src/trader";
import { jsonResponse } from "./fakes";

// The Trader card helpers and API calls (audit #1, ADR-0151).

const TRADER: TraderResponse = {
  shells: 60,
  atBazaar: false,
  discountBp: 0,
  tonicTp: 4,
  warmthHours: 6,
  renameMaxLength: 20,
  goods: [
    {
      sku: "item:berry-pouch",
      kind: "item",
      group: "items",
      name: "Berry Pouch",
      description: "At below half HP, heals 25% of max HP once per battle.",
      price: 30,
      basePrice: 30,
      itemId: "berry-pouch",
    },
    {
      sku: "tonic",
      kind: "tonic",
      group: "training",
      name: "Training Tonic",
      description: "+4 training points for one creature.",
      price: 40,
      basePrice: 40,
    },
    {
      sku: "warmth",
      kind: "warmth",
      group: "training",
      name: "Incubator Warmth",
      description: "6 hours off one egg's hatch time.",
      price: 30,
      basePrice: 30,
    },
    {
      sku: "rename",
      kind: "rename",
      group: "trainer",
      name: "Trainer Rename",
      description: "Pick a new trainer name.",
      price: 20,
      basePrice: 20,
    },
    {
      sku: "title:bazaar-patron",
      kind: "title",
      group: "trainer",
      name: "Bazaar Patron title",
      description: "A title shown after your trainer name.",
      price: 90,
      basePrice: 90,
      title: "bazaar-patron",
    },
  ],
};

describe("Trader card helpers (ADR-0151)", () => {
  it("splits the goods into their three sections in catalogue order", () => {
    const sections = traderSections(TRADER);
    expect(sections.map((section) => section.label)).toEqual([
      "Held items",
      "Training and eggs",
      "Trainer and titles",
    ]);
    expect(sections[0]?.rows.map((row) => row.sku)).toEqual(["item:berry-pouch"]);
    expect(sections[1]?.rows.map((row) => row.sku)).toEqual(["tonic", "warmth"]);
    expect(sections[2]?.rows.map((row) => row.sku)).toEqual(["rename", "title:bazaar-patron"]);
  });

  it("shows normal and Bazaar prices in plain words", () => {
    expect(traderPriceText({ price: 40, basePrice: 40 }, false)).toBe("40 Shells");
    expect(traderPriceText({ price: 36, basePrice: 40 }, true)).toBe(
      "36 Shells (Bazaar deal, 40 normally)",
    );
    // No discount: a plain price even at a Bazaar.
    expect(traderPriceText({ price: 40, basePrice: 40 }, true)).toBe("40 Shells");
  });

  it("tells the player what they have and what to do with none", () => {
    expect(traderPurseLine(0)).toBe(
      "No Shells yet. Earn Shells by completing quests, claiming clan goals or holding dens.",
    );
    expect(traderPurseLine(1)).toBe("You have 1 Shell.");
    expect(traderPurseLine(120)).toBe("You have 120 Shells.");
    expect(traderIntro({ atBazaar: true, discountBp: 1000 })).toBe(
      "The Trader has a stall at this Bazaar landmark: 10% off everything today.",
    );
    expect(traderIntro({ atBazaar: false, discountBp: 0 })).toMatch(/^The Trader takes Shells/);
    expect(canAfford(60, 40)).toBe(true);
    expect(canAfford(30, 40)).toBe(false);
  });

  it("writes plain feedback for every purchase kind and a replay", () => {
    const base: TradeResult = {
      outcome: "purchased",
      sku: "item:berry-pouch",
      kind: "item",
      name: "Berry Pouch",
      price: 30,
      shells: 30,
    };
    expect(tradeNotice(base, { name: "Berry Pouch" })).toBe(
      "Bought Berry Pouch for 30 Shells. Equip it on a creature's card.",
    );
    expect(tradeNotice({ ...base, kind: "tonic", price: 40 }, { name: "Training Tonic" })).toBe(
      "Bought Training Tonic for 40 Shells. Training points added.",
    );
    expect(
      tradeNotice({ ...base, kind: "warmth", price: 30 }, { name: "Incubator Warmth" }, 6),
    ).toBe("Bought Incubator Warmth for 30 Shells. That egg will hatch 6 hours sooner.");
    expect(
      tradeNotice(
        { ...base, kind: "rename", price: 20, displayName: "Ada Lovelace" },
        { name: "Trainer Rename" },
      ),
    ).toBe("Bought Trainer Rename for 20 Shells. You are now Ada Lovelace.");
    expect(
      tradeNotice(
        { ...base, kind: "title", price: 90, title: "bazaar-patron" },
        { name: "Bazaar Patron title" },
      ),
    ).toBe("Bought Bazaar Patron title for 90 Shells. Your new title shows beside your name.");
    expect(tradeNotice({ ...base, outcome: "replayed" }, { name: "Berry Pouch" })).toBe(
      "You already bought Berry Pouch. Nothing was charged twice.",
    );
    expect(titleLabel("bazaar-patron")).toBe("Bazaar Patron");
    expect(titleLabel("shell-collector")).toBe("Shell Collector");
    expect(titleLabel(null)).toBeNull();
  });

  it("words how many more Shells a short player needs", () => {
    expect(traderShortLine(60, 72)).toBe("You need 12 more Shells.");
    expect(traderShortLine(71, 72)).toBe("You need 1 more Shell.");
    expect(traderShortLine(72, 72)).toBeNull();
    expect(traderShortLine(90, 72)).toBeNull();
  });

  it("shows the first few rows per group until expanded", () => {
    const rows = [1, 2, 3, 4, 5, 6];
    expect(traderVisibleRows(rows, false)).toEqual([1, 2, 3, 4]);
    expect(traderVisibleRows(rows, true)).toEqual(rows);
    expect(traderVisibleRows([1, 2], false)).toEqual([1, 2]);
  });

  it("prices an event cosmetic in its material and names the materials held (ADR-0191)", () => {
    const good = {
      sku: "cosmetic:starwatcher",
      kind: "cosmetic" as const,
      group: "trainer" as const,
      name: "Starwatcher title",
      description: "A title for those who gathered fallen stars.",
      price: 0,
      basePrice: 0,
      material: { id: "starshard", name: "Starshard", quantity: 3 },
      title: "starwatcher",
    };
    expect(traderPriceText(good, false)).toBe("3 Starshards");
    expect(traderPriceText(good, true)).toBe("3 Starshards");
    expect(traderPriceText({ price: 40, basePrice: 40 }, false)).toBe("40 Shells");
    expect(
      traderMaterialsLine({ goods: [good], materials: [{ materialId: "starshard", quantity: 2 }] }),
    ).toBe("Event materials: 2 Starshards.");
    expect(
      traderMaterialsLine({ goods: [good], materials: [{ materialId: "starshard", quantity: 1 }] }),
    ).toBe("Event materials: 1 Starshard.");
    expect(traderMaterialsLine({ goods: [good], materials: [] })).toBeNull();
  });

  it("writes plain feedback for an event cosmetic bought with its material", () => {
    const bought: TradeResult = {
      outcome: "purchased",
      sku: "cosmetic:starwatcher",
      kind: "cosmetic",
      name: "Starwatcher title",
      price: 0,
      shells: 0,
      title: "starwatcher",
      material: { id: "starshard", quantity: 3, balance: 0 },
    };
    expect(tradeNotice(bought, { name: "Starwatcher title" })).toBe(
      "Bought Starwatcher title with 3 of its event material. Your new title shows beside your name.",
    );
  });

  it("calls GET /trader and POST /trade through the API client", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ...TRADER, goods: [] }));
    const auth = {
      ensureAccessToken: vi.fn(async () => "access-1"),
      refresh: vi.fn(async () => null),
    } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
    const client = createApiClient({
      apiUrl: "https://api.wildweb.example/",
      auth,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await client.getTrader("amazon.com");
    let [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/trader?at=amazon.com");
    await client.getTrader(null);
    [url] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/trader");
    await client.trade({ sku: "tonic", requestId: "req-12345678", creatureId: "c1" });
    const [tradeUrl, init] = fetchMock.mock.calls[2] as unknown as [string, RequestInit];
    expect(tradeUrl).toBe("https://api.wildweb.example/trade");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      sku: "tonic",
      requestId: "req-12345678",
      creatureId: "c1",
    });
  });
});
