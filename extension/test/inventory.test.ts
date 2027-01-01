import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient, type InventoryResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import { friendlyError } from "../src/error-copy";
import { inventorySummary, ownedItemLines } from "../src/inventory";
import { jsonResponse } from "./fakes";

// Item ownership in the extension (audit #1, ADR-0150).

const OWNED: InventoryResponse["items"] = [
  {
    id: "berry-pouch",
    name: "Berry Pouch",
    description: "At below half HP, heals 25% of max HP once per battle.",
    quantity: 1,
  },
  {
    id: "storm-totem",
    name: "Storm Totem",
    description: "Storm techniques deal 15% more damage.",
    quantity: 2,
  },
];

describe("owned item helpers (ADR-0150)", () => {
  it("lists only the owned items as picker lines", () => {
    expect(ownedItemLines(OWNED)).toEqual([
      "Berry Pouch (berry-pouch) · At below half HP, heals 25% of max HP once per battle.",
      "Storm Totem (storm-totem) · Storm techniques deal 15% more damage.",
    ]);
  });

  it("summarises the inventory and says what to do when it is empty", () => {
    expect(inventorySummary(OWNED)).toBe("You own: Berry Pouch, Storm Totem ×2");
    expect(inventorySummary([])).toBe(
      "You don't own any items yet. Earn Shells from quests and buy one at the Trader.",
    );
  });

  it("fetches the inventory from GET /inventory", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ items: OWNED, starterItemId: "berry-pouch" }),
    );
    const auth = {
      ensureAccessToken: vi.fn(async () => "access-1"),
      refresh: vi.fn(async () => null),
    } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
    const client = createApiClient({
      apiUrl: "https://api.wildweb.example/",
      auth,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const inventory = await client.getInventory();
    expect(inventory.starterItemId).toBe("berry-pouch");
    expect(inventory.items).toEqual(OWNED);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/inventory");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
  });

  it("has friendly plain-word copy for item_not_owned", () => {
    const copy = friendlyError(new ApiError(409, "item_not_owned", "You don't own that item yet."));
    expect(copy.text).toBe(
      "You don't own that item yet. Earn Shells from quests and buy it at the Trader.",
    );
  });
});
