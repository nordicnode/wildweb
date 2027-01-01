import { buildBattlePrep, CREATURE_SPECIES } from "@wildweb/shared";
import { describe, expect, it } from "vitest";
import type { Creature, InventoryItem } from "../src/api";
import {
  prepChoiceSummary,
  prepCreatureInput,
  prepDefenders,
  prepLoadoutValid,
  prepOwnedItems,
  prepSquadSelection,
  togglePrepTechnique,
} from "../src/battle-prep";

// Battle prep in the den card (audit #7, ADR-0170): pure helpers.

const NOW = Date.parse("2027-01-01T12:00:00.000Z");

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
    createdAt: "2026-12-01T00:00:00.000Z",
    xp: 0,
    ...over,
  };
}

const INVENTORY: InventoryItem[] = [
  { id: "berry-pouch", name: "Berry Pouch", description: "Heals once.", quantity: 1 },
  { id: "storm-totem", name: "Storm Totem", description: "Storm +15%.", quantity: 0 },
];

describe("battle prep helpers (ADR-0170)", () => {
  it("maps a creature row for the prep model, with availability from KO and posts", () => {
    expect(prepCreatureInput(creature(), NOW)).toMatchObject({
      id: "c1",
      speciesId: "bognewt",
      available: true,
      unavailableReason: null,
    });
    const ko = prepCreatureInput(
      creature({ status: "ko", koUntil: new Date(NOW + 3_600_000).toISOString() }),
      NOW,
    );
    expect(ko).toMatchObject({ available: false, unavailableReason: "ko" });
    const posted = prepCreatureInput(creature({ status: "posted" }), NOW);
    expect(posted).toMatchObject({ available: false, unavailableReason: "posted" });
  });

  it("keeps only owned items", () => {
    expect(prepOwnedItems(INVENTORY)).toEqual([{ itemId: "berry-pouch", quantity: 1 }]);
    expect(prepOwnedItems(null)).toEqual([]);
  });

  it("toggles techniques up to four and rejects a fifth", () => {
    let draft: string[] | null = ["zap"];
    draft = togglePrepTechnique(draft, "zap");
    expect(draft).toEqual([]);
    draft = togglePrepTechnique(draft ?? [], "zap");
    expect(draft).toEqual(["zap"]);
    const full = ["zap", "tackle", "cover", "patch"];
    expect(togglePrepTechnique(full, "mudslap")).toBeNull();
    expect(togglePrepTechnique(full, "zap")).toEqual(["tackle", "cover", "patch"]);
    expect(prepLoadoutValid([])).toBe(false);
    expect(prepLoadoutValid(["zap"])).toBe(true);
    expect(prepLoadoutValid(full)).toBe(true);
    expect(prepLoadoutValid(["zap", "zap"])).toBe(false);
  });

  it("builds defenders from scouted guards", () => {
    expect(prepDefenders([{ speciesId: "glowmoth" }])).toEqual([{ speciesId: "glowmoth" }]);
  });

  it("summarises the choice for a picked creature", () => {
    const plan = buildBattlePrep({
      squad: [{ ...prepCreatureInput(creature({ heldItem: "berry-pouch" }), NOW) }],
      owned: [{ itemId: "berry-pouch", quantity: 1 }],
    });
    const summary = prepChoiceSummary(plan, "c1");
    expect(summary).toContain("L1");
    expect(summary).toContain("Berry Pouch");
    expect(prepChoiceSummary(plan, "missing")).toBeNull();
    const known = [...CREATURE_SPECIES.keys()];
    expect(known.length).toBeGreaterThan(0);
  });

  it("turns the pick into the challenge payload: three at most, first two active", () => {
    expect(prepSquadSelection(["a", "b", "c", "d"])).toEqual({
      creatureIds: ["a", "b", "c"],
      active: ["a", "b"],
    });
    expect(prepSquadSelection(["a", "a"])).toEqual({ creatureIds: ["a"], active: ["a"] });
    expect(prepSquadSelection([])).toEqual({ creatureIds: [], active: [] });
  });
});
