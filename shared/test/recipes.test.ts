import { describe, expect, it } from "vitest";
import rawRecipes from "../../data/recipes.json";
import {
  canCraft,
  isRecipeId,
  type LureEffect,
  lureTiers,
  missingInputs,
  parseRecipes,
  RECIPES,
  recipeById,
  recipesOfKind,
  rollWorldSpawn,
  type WorldPulse,
  weatherBlock,
  worldHour,
} from "../src/index";

// Crafting recipes (ADR-0146): data shape, input checks and the lure effect.

describe("recipes data", () => {
  it("has a recipe of every kind and unique kebab-case ids", () => {
    const kinds = new Set(RECIPES.map((recipe) => recipe.kind));
    expect([...kinds].sort()).toEqual(["fixture", "incubator", "lure", "purifier"]);
    expect(new Set(RECIPES.map((r) => r.id)).size).toBe(RECIPES.length);
    for (const recipe of RECIPES) {
      expect(recipe.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(recipe.name.length).toBeGreaterThan(0);
      expect(recipe.description.length).toBeGreaterThan(0);
      expect(recipe.inputs.length).toBeGreaterThan(0);
      expect(recipe.inputs.length).toBeLessThanOrEqual(4);
    }
    expect(recipesOfKind("lure").length).toBeGreaterThanOrEqual(1);
  });

  it("looks recipes up by id and rejects unknown ones", () => {
    expect(recipeById("ward-stone")?.kind).toBe("fixture");
    expect(recipeById("nope")).toBeUndefined();
    expect(isRecipeId("purifier")).toBe(true);
    expect(isRecipeId("Purifier")).toBe(false);
    expect(isRecipeId(7)).toBe(false);
  });

  it("gives each kind its own effect shape", () => {
    for (const lure of recipesOfKind("lure")) {
      const effect = lure.effect as LureEffect;
      expect(effect.minutes).toBe(30);
      expect(Object.keys(effect.tiers).length).toBeGreaterThan(0);
      expect(effect.tiers.common ?? 1).toBe(1);
    }
    const fixture = recipeById("ward-stone");
    expect(fixture?.effect).toEqual({ level: 1, strength: 4, hours: 72 });
    expect(recipeById("purifier")?.effect).toEqual({ careDays: 2 });
    expect(recipeById("warm-nest")?.effect).toEqual({ hours: 6 });
  });

  it("uses Blightshards only in the purifier, and forage materials elsewhere", () => {
    const shardRecipes = RECIPES.filter((recipe) =>
      recipe.inputs.some((input) => input.material === "blightshard"),
    );
    expect(shardRecipes.map((recipe) => recipe.id)).toEqual(["purifier"]);
  });

  it("rejects a malformed recipes file", () => {
    expect(parseRecipes(rawRecipes)).toHaveLength(RECIPES.length);
    expect(() => parseRecipes({ version: 1, recipes: [{ id: "x" }] })).toThrow();
    expect(() =>
      parseRecipes({
        version: 1,
        recipes: [
          {
            id: "bad-input",
            kind: "lure",
            name: "Bad",
            description: "Bad",
            inputs: [{ material: "unobtainium", count: 1 }],
            effect: { minutes: 30, tiers: { rare: 2 } },
          },
        ],
      }),
    ).toThrow(/known material/);
    expect(() =>
      parseRecipes({
        version: 1,
        recipes: [
          {
            id: "bad-tier",
            kind: "lure",
            name: "Bad",
            description: "Bad",
            inputs: [{ material: "peat", count: 1 }],
            effect: { minutes: 30, tiers: { mythic: 2 } },
          },
        ],
      }),
    ).toThrow(/rarity tier/);
    expect(() =>
      parseRecipes({
        version: 1,
        recipes: [
          {
            id: "dup",
            kind: "incubator",
            name: "Dup",
            description: "Dup",
            inputs: [
              { material: "wool", count: 1 },
              { material: "wool", count: 2 },
            ],
            effect: { hours: 6 },
          },
        ],
      }),
    ).toThrow(/twice/);
    expect(() =>
      parseRecipes({
        version: 1,
        recipes: [
          {
            id: "too-long",
            kind: "fixture",
            name: "Long",
            description: "Long",
            inputs: [{ material: "slate", count: 1 }],
            effect: { strength: 4, hours: 999 },
          },
        ],
      }),
    ).toThrow(/hours/);
  });
});

describe("crafting checks", () => {
  const lure = recipeById("scent-lure");
  const fixture = recipeById("ward-stone");

  it("tells what is missing from a balance", () => {
    if (!lure) throw new Error("scent-lure missing");
    expect(canCraft(lure, {})).toBe(false);
    expect(missingInputs(lure, {})).toEqual(lure.inputs);
    expect(canCraft(lure, { reed: 2, amber: 1 })).toBe(true);
    expect(missingInputs(lure, { reed: 1, amber: 1 })).toEqual([{ material: "reed", count: 1 }]);
    const held = new Map([
      ["reed", 5],
      ["amber", 1],
    ]);
    expect(canCraft(lure, held)).toBe(true);
  });

  it("reads lure multipliers and gives other kinds none", () => {
    if (!lure || !fixture) throw new Error("recipes missing");
    expect(lureTiers(lure)).toEqual({ uncommon: 2, rare: 2 });
    expect(lureTiers(fixture)).toEqual({});
  });
});

describe("a lure changes the site's spawns (ADR-0146)", () => {
  const HOUR = worldHour(Date.UTC(2027, 0, 1, 12, 30));

  function pulse(hour: number): WorldPulse {
    const seed = "0123456789abcdef0123456789abcdef";
    return {
      hour,
      seed,
      state: {
        v: 1,
        weather: { block: weatherBlock(hour), seed, prev: seed },
        day: { index: Math.floor(hour / 24), seed },
        activity: { attempts: 0, catches: 0 },
      },
    };
  }

  it("keeps the same roll seed but tilts rarer bands up", () => {
    const tiers = { uncommon: 2, rare: 2 } as const;
    let luredSpawns = 0;
    let plainSpawns = 0;
    let luredRare = 0;
    let plainRare = 0;
    const hour = pulse(HOUR);
    for (let i = 0; i < 400; i++) {
      const input = {
        playerId: `player-${i}`,
        denKey: "wilds:0123456789abcdef",
        biome: "highlands" as const,
        pulse: hour,
      };
      const plain = rollWorldSpawn(input);
      const lured = rollWorldSpawn({ ...input, lure: tiers });
      if (plain) {
        plainSpawns += 1;
        if (plain.rarity !== "common") plainRare += 1;
      }
      if (lured) {
        luredSpawns += 1;
        if (lured.rarity !== "common") luredRare += 1;
      }
      // The lure changes the band weights only: the same roll either spawns or not.
      expect(lured !== null, `spawn ${i}`).toBe(plain !== null);
      if (plain && lured) {
        expect(lured.slot).toBe(plain.slot);
      }
    }
    expect(plainSpawns).toBeGreaterThan(80);
    expect(luredSpawns).toBe(plainSpawns);
    expect(luredRare / luredSpawns).toBeGreaterThan(plainRare / plainSpawns);
  });
});
