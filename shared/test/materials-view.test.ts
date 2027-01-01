import { describe, expect, it } from "vitest";
import {
  craftTarget,
  FORAGE_HINT,
  FORAGE_LABEL,
  inventoryText,
  lureLine,
  lureOnSite,
  MATERIALS_EMPTY,
  materialsView,
  recipeEffectText,
  recipeNeedsText,
  recipeRows,
} from "../src/materials-view";
import { recipeById, lureTiers } from "../src/recipes";

// Plain-text view models for the materials and crafting panel (ADR-0145, ADR-0146).

function recipes() {
  const lure = recipeById("scent-lure");
  const fixture = recipeById("ward-stone");
  const purifier = recipeById("purifier");
  const incubator = recipeById("warm-nest");
  if (!lure || !fixture || !purifier || !incubator) {
    throw new Error("recipes missing");
  }
  return { lure, fixture, purifier, incubator };
}

describe("materials view helpers", () => {
  it("lists held materials by name and count, and says what to do when empty", () => {
    expect(inventoryText([])).toBeNull();
    expect(inventoryText([{ material: "peat", count: 0 }])).toBeNull();
    expect(
      inventoryText([
        { material: "peat", count: 2 },
        { material: "amber", count: 1 },
      ]),
    ).toBe("Bog Peat ×2 · Amber ×1");
    expect(MATERIALS_EMPTY.length).toBeGreaterThan(10);
  });

  it("describes each recipe's needs and effect in plain words", () => {
    const { lure, fixture, purifier, incubator } = recipes();
    expect(recipeNeedsText(lure)).toBe("Marsh Reed ×2 · Amber ×1");
    expect(recipeEffectText(lure)).toContain("30 minutes");
    expect(recipeEffectText(fixture)).toContain("guard strength");
    expect(recipeEffectText(purifier)).toContain("2 Blight care days");
    expect(recipeEffectText(incubator)).toContain("6 hours");
    expect(lureTiers(lure)).toEqual({ uncommon: 2, rare: 2 });
  });

  it("says what a recipe needs as a target before it can be crafted", () => {
    const { lure, fixture, purifier, incubator } = recipes();
    const bare = { hasSite: false, hasTribe: false, blightedCreature: null, egg: null };
    expect(craftTarget(lure, bare)).toMatchObject({ ok: false });
    expect(craftTarget(lure, bare).hint).toContain("site");
    expect(craftTarget(fixture, bare).hint).toContain("tribe");
    expect(craftTarget(purifier, bare).hint).toContain("Blighted");
    expect(craftTarget(incubator, bare).hint).toContain("egg");

    const ready = {
      hasSite: true,
      hasTribe: true,
      blightedCreature: { id: "c1", name: "Bognewt" },
      egg: { id: "e1", name: "Egg" },
    };
    expect(craftTarget(lure, ready)).toEqual({ ok: true, hint: null, target: "this site" });
    expect(craftTarget(purifier, ready).target).toBe("Bognewt");
    expect(craftTarget(incubator, ready).target).toBe("Egg");
  });

  it("rows show needs, effect, target line and whether the bag covers the inputs", () => {
    const ctx = {
      hasSite: true,
      hasTribe: true,
      blightedCreature: { id: "c1", name: "Bognewt" },
      egg: { id: "e1", name: "Egg" },
    };
    const none = recipeRows([], ctx);
    expect(none.every((row) => !row.canCraft)).toBe(true);
    expect(none.every((row) => row.hint?.startsWith("Short:") === true)).toBe(true);
    expect(none[0]?.targetLine).toMatch(/^Applies to: /);

    const loaded = recipeRows(
      [
        { material: "reed", count: 2 },
        { material: "amber", count: 2 },
        { material: "pearl", count: 1 },
        { material: "crystal", count: 2 },
        { material: "slate", count: 3 },
        { material: "brass", count: 1 },
        { material: "blightshard", count: 1 },
        { material: "vine", count: 1 },
        { material: "wool", count: 2 },
        { material: "silk", count: 1 },
        { material: "coral", count: 1 },
      ],
      ctx,
    );
    expect(loaded.every((row) => row.canCraft)).toBe(true);
    expect(loaded.map((row) => row.action)).toContain("Craft Scent Lure");
  });

  it("shows the lure line only while a lure is still running here", () => {
    const now = Date.UTC(2027, 0, 1, 12);
    const lure = { denKey: "wilds:abc", expiresAt: new Date(now + 12 * 60_000).toISOString() };
    expect(lureLine(lure, now)).toContain("12 more minutes");
    expect(lureLine({ ...lure, expiresAt: new Date(now - 1000).toISOString() }, now)).toBeNull();
    expect(lureLine(null, now)).toBeNull();
    expect(lureOnSite([lure], "wilds:abc")).toEqual(lure);
    expect(lureOnSite([lure], "wilds:other")).toBeNull();
    expect(lureOnSite([lure], null)).toBeNull();
  });

  it("builds the whole panel view with an empty state and the forage control", () => {
    const now = Date.UTC(2027, 0, 1, 12);
    const bare = materialsView({
      inventory: [],
      lures: [],
      denKey: null,
      hasSite: false,
      hasTribe: false,
      blightedCreature: null,
      egg: null,
      nowMs: now,
    });
    expect(bare.inventory).toBe(MATERIALS_EMPTY);
    expect(bare.lure).toBeNull();
    expect(bare.forage).toEqual({ label: FORAGE_LABEL, hint: FORAGE_HINT, enabled: false });
    expect(bare.rows.length).toBe(5);

    const ready = materialsView({
      inventory: [{ material: "peat", count: 2 }],
      lures: [{ denKey: "wilds:abc", expiresAt: new Date(now + 60_000).toISOString() }],
      denKey: "wilds:abc",
      hasSite: true,
      hasTribe: true,
      blightedCreature: null,
      egg: null,
      nowMs: now,
    });
    expect(ready.inventory).toBe("Bog Peat ×2");
    expect(ready.lure).toContain("1 more minute");
    expect(ready.forage.enabled).toBe(true);
  });
});