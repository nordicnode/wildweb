import { describe, expect, it } from "vitest";
import {
  canPlaceDenUpgrade,
  DEN_UPGRADE_MAX_STRENGTH,
  DEN_UPGRADES,
  denTierAt,
  denUpgradeAt,
  fixtureStrengthAt,
} from "../src/den";
import { DEN_YIELD } from "../src/materials";
import { recipeById, recipesOfKind } from "../src/recipes";
import { simulateEconomy } from "../src/sim/economy";

// Den upgrades (ADR-0577, task #13): crafted fixture levels raise guard
// strength and, through the existing strength tier, daily yield. One fixture
// per den and a hard strength cap keep weekly biome control bounded.

const HOUR = 3_600_000;

describe("den upgrade levels", () => {
  it("has three capped levels matching the fixture recipes", () => {
    expect(DEN_UPGRADES.map((u) => [u.level, u.strength])).toEqual([
      [1, 4],
      [2, 7],
      [3, 10],
    ]);
    expect(DEN_UPGRADE_MAX_STRENGTH).toBe(10);
    const fixtures = recipesOfKind("fixture");
    expect(fixtures.map((r) => r.id)).toEqual(["ward-stone", "reinforced-ward", "grand-ward"]);
    for (const recipe of fixtures) {
      if (recipe.kind !== "fixture") throw new Error("fixture kind");
      expect(recipe.effect.strength).toBe(denUpgradeAt(recipe.effect.level)?.strength);
      expect(recipe.effect.hours).toBe(72);
    }
    expect(recipeById("grand-ward")?.inputs.length).toBeGreaterThan(
      recipeById("ward-stone")?.inputs.length ?? 0,
    );
  });

  it("fades over 72 hours and never counts above the cap", () => {
    expect(fixtureStrengthAt(3, 0, 0)).toBe(10);
    expect(fixtureStrengthAt(3, 0, 36 * HOUR)).toBeCloseTo(5);
    expect(fixtureStrengthAt(3, 0, 72 * HOUR)).toBe(0);
    expect(fixtureStrengthAt(99, 0, 0)).toBe(10);
    expect(fixtureStrengthAt(0, 0, 0)).toBe(0);
  });

  it("allows upgrade or same-level refresh, never a downgrade while standing", () => {
    const standing = { level: 2, expiresAt: 72 * HOUR };
    expect(canPlaceDenUpgrade(standing, 1, HOUR)).toBe(false);
    expect(canPlaceDenUpgrade(standing, 2, HOUR)).toBe(true);
    expect(canPlaceDenUpgrade(standing, 3, HOUR)).toBe(true);
    expect(canPlaceDenUpgrade(standing, 1, 72 * HOUR)).toBe(true);
    expect(canPlaceDenUpgrade(null, 1, 0)).toBe(true);
  });

  it("raises yield through the capped strength tier", () => {
    // One fresh guard (5) alone is tier 1; a Grand Ward takes the den to
    // tier 3, and no fixture can push yield past the tier-3 cap.
    expect(DEN_YIELD[denTierAt(5)]).toEqual({ shells: 2, material: 1 });
    expect(DEN_YIELD[denTierAt(5 + fixtureStrengthAt(3, 0, 0))]).toEqual({
      shells: 5,
      material: 2,
    });
    expect(denTierAt(5 + fixtureStrengthAt(99, 0, 0))).toBe(3);
  });

  it("seeded sim: max upgrades stay inside the yield cap and cost materials", () => {
    const base = simulateEconomy({ seed: "sim:den-upgrades", days: 28, archetype: "regular" });
    const upgraded = simulateEconomy({
      seed: "sim:den-upgrades",
      days: 28,
      archetype: "regular",
      overrides: { denUpgradeLevel: 3 },
    });
    expect(upgraded.denUpgrades.level).toBe(3);
    expect(upgraded.denUpgrades.crafted).toBeGreaterThan(0);
    expect(upgraded.denUpgrades.materialsSpent).toBeGreaterThan(0);
    expect(upgraded.denYield.shells).toBeGreaterThanOrEqual(base.denYield.shells);
    for (const day of upgraded.ledger) {
      expect(day.denYieldShells).toBeLessThanOrEqual(2 * DEN_YIELD[3].shells);
      expect(day.denYieldMaterial).toBeLessThanOrEqual(2 * DEN_YIELD[3].material);
    }
    // Deterministic for the seed.
    expect(
      simulateEconomy({
        seed: "sim:den-upgrades",
        days: 28,
        archetype: "regular",
        overrides: { denUpgradeLevel: 3 },
      }).denYield,
    ).toEqual(upgraded.denYield);
  });
});
