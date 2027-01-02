import { xpForLevel } from "@wildweb/shared";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Creature, createApiClient, type MeResponse } from "../src/api";
import type { AuthManager } from "../src/auth";
import { friendlyError } from "../src/error-copy";
import {
  creatureOrderSlots,
  creatureOrders,
  formatOrdersInput,
  formatOrdersText,
  matchingOrderPreset,
  orderPresets,
  ordersCatalogueLines,
  parseOrdersText,
  presetOrdersForCreature,
  suggestedOrdersForCreature,
} from "../src/orders";
import { jsonResponse } from "./fakes";

function creature(over: Partial<Creature> = {}): Creature {
  return {
    id: "c1",
    ownerId: "u1",
    speciesId: "bognewt",
    stats: { vigor: 5, bite: 5, guard: 5, wits: 5 },
    care: 0,
    careDay: null,
    status: "home",
    koUntil: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    genes: "8888888",
    temperament: "steady",
    xp: xpForLevel(10),
    tp: { vigor: 0, stamina: 0, bite: 0, guard: 0, spark: 0, ward: 0, wits: 0 },
    tpUnspent: 0,
    loadout: ["patch", "cover", "tackle", "zap"],
    // Taught by scrolls so the fixture knows them (loadouts are known-only, ADR-0195).
    taught: ["patch", "cover", "tackle", "zap"],
    ...over,
  };
}

describe("plain-text orders editor helpers (ADR-0117)", () => {
  it("parses orders JSON and reports friendly errors", () => {
    const text = formatOrdersInput({
      rules: [
        { if: [{ "self.hp.below": 25 }], do: "withdraw" },
        { do: "tackle", target: "foe.lowestHp" },
      ],
    });
    expect(parseOrdersText(text, 3)).toEqual({
      ok: true,
      orders: {
        rules: [
          { if: [{ "self.hp.below": 25 }], do: "withdraw" },
          { do: "tackle", target: "foe.lowestHp" },
        ],
      },
    });
    expect(parseOrdersText("", 3)).toEqual({
      ok: false,
      error: "Type the battle orders, or pick a preset.",
    });
    expect(parseOrdersText("{nope", 3)).toEqual({
      ok: false,
      error: "The battle orders couldn't be read. Check the brackets and commas.",
    });
    expect(parseOrdersText('{"rules":[{"do":"nope"}]}', 3)).toEqual({
      ok: false,
      error: "Rule 1: unknown action nope.",
    });
    expect(
      parseOrdersText('{"rules":[{"do":"tackle"},{"do":"tackle"},{"do":"tackle"}]}', 2),
    ).toEqual({
      ok: false,
      error: "Orders can hold at most 2 rules.",
    });
    expect(parseOrdersText('{"rules":[]}', 2)).toEqual({
      ok: true,
      orders: { rules: [] },
    });
  });

  it("formats the card line and computes rule slots from level", () => {
    expect(formatOrdersText({ rules: [] })).toBe("automatic");
    expect(formatOrdersText({ rules: [{ do: "brace" }] })).toBe("1 rule");
    expect(formatOrdersText({ rules: [{ do: "brace" }, { do: "tackle" }] })).toBe("2 rules");
    expect(creatureOrderSlots(creature({ xp: xpForLevel(1) }))).toBe(2);
    expect(creatureOrderSlots(creature({ xp: xpForLevel(10) }))).toBe(3);
    expect(creatureOrderSlots(creature({ xp: xpForLevel(20) }))).toBe(4);
    expect(creatureOrderSlots(creature({ xp: xpForLevel(30) }))).toBe(5);
    expect(creatureOrderSlots({})).toBe(2);
    // Devoted (bond 60) earns the extra rule the catalogue promises (ADR-0175).
    expect(creatureOrderSlots(creature({ xp: xpForLevel(10), bond: 59 }))).toBe(3);
    expect(creatureOrderSlots(creature({ xp: xpForLevel(10), bond: 60 }))).toBe(4);
  });

  it("resolves presets and suggestions from the creature's loadout", () => {
    const c = creature();
    const guardian = presetOrdersForCreature(c, "guardian");
    expect(guardian).toEqual({
      rules: [
        { if: [{ "partner.hp.below": 50 }], do: "patch", target: "partner" },
        { if: [{ "self.status.noPositive": true }], do: "cover", target: "self" },
      ],
    });
    expect(suggestedOrdersForCreature(c)).toEqual(guardian);
    expect(presetOrdersForCreature(c, "brawler").rules[0]?.do).toBe("tackle");
    expect(presetOrdersForCreature(c, "cautious").overexert).toBe("never");
    expect(presetOrdersForCreature(c, "missing")).toEqual({ rules: [] });

    const brawler = creature({ loadout: ["zap", "tackle"] });
    expect(suggestedOrdersForCreature(brawler).rules[1]?.do).toBe("tackle");
    expect(orderPresets().map((p) => p.name)).toEqual([
      "Brawler",
      "Guardian",
      "Trickster",
      "Cautious",
    ]);
  });

  it("uses saved orders, falls back to suggestions and lists the catalogue", () => {
    const saved = { rules: [{ do: "brace" as const }] };
    expect(creatureOrders(creature({ orders: saved }))).toEqual(saved);
    expect(creatureOrders(creature({ orders: { rules: [] } }))).toEqual(
      suggestedOrdersForCreature(creature()),
    );
    expect(creatureOrders(creature())).toEqual(suggestedOrdersForCreature(creature()));
    // O7 presets-first: the detail can name the preset the creature already
    // fights by, and say "custom" (null) when its rules match no preset.
    const brawlerOrders = presetOrdersForCreature(creature(), "brawler");
    expect(matchingOrderPreset(creature({ orders: brawlerOrders }))).toBe("brawler");
    expect(matchingOrderPreset(creature({ orders: saved }))).toBeNull();
    const lines = ordersCatalogueLines();
    expect(lines).toHaveLength(24 + 6 + 1);
    expect(lines[0]).toMatch(/^self\.hp\.below \(25\/50\/75\)/);
    expect(lines.some((line) => line.startsWith("target foe.lowestHp"))).toBe(true);
    expect(lines[lines.length - 1]).toBe("special actions: rest, withdraw");
  });
});

describe("orders API call and error copy", () => {
  it("posts creatureId and orders to /creatures/orders", async () => {
    const orders = { rules: [{ do: "brace" }] };
    const fetchMock = vi.fn(async () => jsonResponse({ creature: { id: "c1", orders } }));
    const auth = {
      ensureAccessToken: vi.fn(async () => "access-1"),
      refresh: vi.fn(async () => null),
    } as unknown as Pick<AuthManager, "ensureAccessToken" | "refresh">;
    const client = createApiClient({
      apiUrl: "https://api.wildweb.example/",
      auth,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.setOrders("c1", orders)).resolves.toEqual({
      creature: { id: "c1", orders },
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wildweb.example/creatures/orders");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer access-1");
    expect(JSON.parse(String(init.body))).toEqual({ creatureId: "c1", orders });
  });

  it("has friendly copy for invalid_orders and tolerates older /me payloads", () => {
    const copy = friendlyError(new ApiError(400, "invalid_orders", "bad orders"));
    expect(copy.text).toBe(
      "Check the orders: use valid conditions, targets and rules for this creature.",
    );
    const me: MeResponse = { userId: "u", profile: null, creatures: [] };
    expect(me.creatures).toEqual([]);
  });
});
