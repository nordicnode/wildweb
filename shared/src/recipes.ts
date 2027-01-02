import recipesJson from "../../data/recipes.json";
import { DEN_UPGRADE_MAX_STRENGTH, type DenUpgradeLevel, denUpgradeAt } from "./den";
import { RARITY_TIERS, type RarityTier } from "./encounter";
import { isKnownMaterialId } from "./materials";

// Crafting recipes (ADR-0146). Recipes are data: inputs are material ids from
// data/materials.json, and each recipe has exactly one effect of its kind. The
// Worker validates every request against this table and Postgres consumes the
// inputs and applies the effect under the profile row lock.

export type RecipeKind = "lure" | "fixture" | "purifier" | "incubator";

export const RECIPE_KINDS: readonly RecipeKind[] = ["lure", "fixture", "purifier", "incubator"];

export interface RecipeInput {
  material: string;
  count: number;
}

export interface LureEffect {
  minutes: number;
  /** Rarity-band weight multipliers at the lured site (`SpawnModifiers.tiers`). */
  tiers: Partial<Record<RarityTier, number>>;
}

export interface FixtureEffect {
  /** Den upgrade level (ADR-0577): 1 Ward Stone, 2 Reinforced, 3 Grand. */
  level: DenUpgradeLevel;
  /** Extra guard strength while the fixture stands. */
  strength: number;
  /** How long the strength takes to fade to nothing. */
  hours: number;
}

export interface PurifierEffect {
  /** Blight care days taken off one Blighted creature. */
  careDays: number;
}

export interface IncubatorEffect {
  /** Hours taken off one egg's hatch time. */
  hours: number;
}

export type RecipeEffect = LureEffect | FixtureEffect | PurifierEffect | IncubatorEffect;

interface RecipeBase {
  id: string;
  name: string;
  description: string;
  inputs: readonly RecipeInput[];
}

/** A recipe narrows its effect by kind: `kind: "lure"` always carries a `LureEffect`. */
export type RecipeDefinition =
  | (RecipeBase & { kind: "lure"; effect: LureEffect })
  | (RecipeBase & { kind: "fixture"; effect: FixtureEffect })
  | (RecipeBase & { kind: "purifier"; effect: PurifierEffect })
  | (RecipeBase & { kind: "incubator"; effect: IncubatorEffect });

function fail(message: string): never {
  throw new Error(`data/recipes.json: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function intIn(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

const ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function parseEffect(kind: RecipeKind, raw: unknown, id: string): RecipeEffect {
  if (!isRecord(raw)) {
    fail(`${id}.effect must be an object`);
  }
  switch (kind) {
    case "lure": {
      const minutes = intIn(raw.minutes, 1, 240);
      if (minutes === null) {
        fail(`${id}.effect.minutes must be an integer 1..240`);
      }
      if (!isRecord(raw.tiers)) {
        fail(`${id}.effect.tiers must be an object`);
      }
      const tiers: Partial<Record<RarityTier, number>> = {};
      for (const [tier, weight] of Object.entries(raw.tiers)) {
        if (!RARITY_TIERS.includes(tier as RarityTier)) {
          fail(`${id}.effect.tiers.${tier} is not a rarity tier`);
        }
        const value = weight;
        if (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 5) {
          fail(`${id}.effect.tiers.${tier} must be a multiplier 1..5`);
        }
        tiers[tier as RarityTier] = value;
      }
      if (Object.keys(tiers).length === 0) {
        fail(`${id}.effect.tiers must boost at least one band`);
      }
      return { minutes, tiers };
    }
    case "fixture": {
      const level = intIn(raw.level, 1, 3);
      const strength = intIn(raw.strength, 1, DEN_UPGRADE_MAX_STRENGTH);
      const hours = intIn(raw.hours, 1, 168);
      if (level === null || strength === null || hours === null) {
        fail(`${id}.effect needs level 1..3, strength 1..10 and hours 1..168`);
      }
      if (denUpgradeAt(level)?.strength !== strength) {
        fail(`${id}.effect strength must match its den upgrade level`);
      }
      return { level: level as DenUpgradeLevel, strength, hours };
    }
    case "purifier": {
      const careDays = intIn(raw.careDays, 1, 7);
      if (careDays === null) {
        fail(`${id}.effect.careDays must be an integer 1..7`);
      }
      return { careDays };
    }
    case "incubator": {
      const hours = intIn(raw.hours, 1, 24);
      if (hours === null) {
        fail(`${id}.effect.hours must be an integer 1..24`);
      }
      return { hours };
    }
  }
}

/** Validates raw recipes JSON (data/recipes.json shape). */
export function parseRecipes(raw: unknown): readonly RecipeDefinition[] {
  if (!isRecord(raw)) {
    fail("root must be an object");
  }
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
    fail("version must be a positive integer");
  }
  if (!Array.isArray(raw.recipes)) {
    fail("recipes must be an array");
  }
  const seen = new Set<string>();
  const recipes: RecipeDefinition[] = [];
  for (const [index, entry] of raw.recipes.entries()) {
    if (!isRecord(entry)) {
      fail(`recipes[${index}] must be an object`);
    }
    const { id, kind, name, description } = entry;
    if (typeof id !== "string" || !ID_RE.test(id)) {
      fail(`recipes[${index}].id must be a kebab-case id`);
    }
    if (seen.has(id)) {
      fail(`duplicate recipe id ${id}`);
    }
    if (typeof kind !== "string" || !RECIPE_KINDS.includes(kind as RecipeKind)) {
      fail(`${id}.kind must be one of ${RECIPE_KINDS.join(", ")}`);
    }
    if (typeof name !== "string" || name.trim().length === 0) {
      fail(`${id}.name must be a non-empty string`);
    }
    if (typeof description !== "string" || description.trim().length === 0) {
      fail(`${id}.description must be a non-empty string`);
    }
    if (!Array.isArray(entry.inputs) || entry.inputs.length === 0 || entry.inputs.length > 4) {
      fail(`${id}.inputs must hold 1 to 4 materials`);
    }
    const inputs: RecipeInput[] = [];
    const used = new Set<string>();
    for (const [i, input] of entry.inputs.entries()) {
      if (!isRecord(input)) {
        fail(`${id}.inputs[${i}] must be an object`);
      }
      if (!isKnownMaterialId(input.material)) {
        fail(`${id}.inputs[${i}].material is not a known material`);
      }
      const count = intIn(input.count, 1, 99);
      if (count === null) {
        fail(`${id}.inputs[${i}].count must be an integer 1..99`);
      }
      if (used.has(input.material)) {
        fail(`${id} lists ${input.material} twice`);
      }
      used.add(input.material);
      inputs.push({ material: input.material, count });
    }
    const effect = parseEffect(kind as RecipeKind, entry.effect, id);
    seen.add(id);
    recipes.push({
      id,
      kind: kind as RecipeKind,
      name,
      description,
      inputs,
      effect,
    } as RecipeDefinition);
  }
  return recipes;
}

export const RECIPES: readonly RecipeDefinition[] = parseRecipes(recipesJson);

const RECIPE_BY_ID: ReadonlyMap<string, RecipeDefinition> = new Map(
  RECIPES.map((recipe) => [recipe.id, recipe] as const),
);

export function recipeById(id: string): RecipeDefinition | undefined {
  return RECIPE_BY_ID.get(id);
}

export function isRecipeId(value: unknown): value is string {
  return typeof value === "string" && RECIPE_BY_ID.has(value);
}

export function recipesOfKind(kind: RecipeKind): readonly RecipeDefinition[] {
  return RECIPES.filter((recipe) => recipe.kind === kind);
}

/** What the player is still short of for a recipe (empty when they can craft it). */
export function missingInputs(
  recipe: RecipeDefinition,
  held: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
): RecipeInput[] {
  const countOf = (material: string): number =>
    held instanceof Map
      ? (held.get(material) ?? 0)
      : Object.hasOwn(held, material)
        ? ((held as Record<string, number>)[material] ?? 0)
        : 0;
  return recipe.inputs
    .filter((input) => countOf(input.material) < input.count)
    .map((input) => ({ material: input.material, count: input.count - countOf(input.material) }));
}

export function canCraft(
  recipe: RecipeDefinition,
  held: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
): boolean {
  return missingInputs(recipe, held).length === 0;
}

/** Rarity-band multipliers a lure recipe applies at its site. */
export function lureTiers(recipe: RecipeDefinition): Partial<Record<RarityTier, number>> {
  return recipe.kind === "lure" ? (recipe.effect as LureEffect).tiers : {};
}

/** Longest a site lure can last (bounds the stored effect, ADR-0146). */
export const LURE_MAX_MINUTES = 240;

/** Most input materials a recipe may ask for. */
export const RECIPE_MAX_INPUTS = 4;
