import { materialName } from "./materials";
import { missingInputs, RECIPES, type RecipeDefinition } from "./recipes";

// Plain-text view models for the materials and crafting UI (ADR-0145, ADR-0146).
// Pure functions only: the panel Hark builds reads these for its labels, hints
// and disabled states, so the wording stays tested here instead of in markup.

export interface HeldMaterial {
  material: string;
  count: number;
}

export function materialLabel(id: string): string {
  return materialName(id);
}

/** "Bog Peat ×2 · Amber ×1", or null when nothing is held yet. */
export function inventoryText(inventory: readonly HeldMaterial[]): string | null {
  const parts = inventory
    .filter((entry) => entry.count > 0)
    .map((entry) => `${materialLabel(entry.material)} ×${entry.count}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export const MATERIALS_EMPTY =
  "Nothing gathered yet. Forage a site you are on to gather your first material.";

export const FORAGE_LABEL = "Forage here";

export const FORAGE_HINT = "Free: one material per site a day, up to 20 a day.";

export const CRAFT_LABEL = "Craft";

/** "Marsh Reed ×2 · Amber ×1". */
export function recipeNeedsText(recipe: RecipeDefinition): string {
  return recipe.inputs
    .map((input) => `${materialLabel(input.material)} ×${input.count}`)
    .join(" · ");
}

/** One plain line for what the recipe does. */
export function recipeEffectText(recipe: RecipeDefinition): string {
  switch (recipe.kind) {
    case "lure":
      return `Draws rarer creatures to this site for ${recipe.effect.minutes} minutes.`;
    case "fixture":
      return `Adds ${recipe.effect.strength} guard strength to your tribe's den here for up to ${recipe.effect.hours} hours. It fades and is lost if the den changes hands.`;
    case "purifier":
      return `Takes ${recipe.effect.careDays} Blight care days off one Blighted creature.`;
    case "incubator":
      return `Hatches one egg ${recipe.effect.hours} hours sooner.`;
  }
}

export interface CraftContext {
  /** A site is open whose den key the panel knows (the current tab). */
  hasSite: boolean;
  /** The player has picked a tribe. */
  hasTribe: boolean;
  /** First Blighted creature that still needs care, if any. */
  blightedCreature: { id: string; name: string } | null;
  /** First unhatched egg, if any. */
  egg: { id: string; name: string } | null;
}

export interface CraftTarget {
  ok: boolean;
  /** Why the recipe cannot be used right now (plain words), or null. */
  hint: string | null;
  /** What it will act on, e.g. "this site" or "Bognewt". */
  target: string | null;
}

/** The target a recipe needs right now, or the line saying what to find first. */
export function craftTarget(recipe: RecipeDefinition, ctx: CraftContext): CraftTarget {
  switch (recipe.kind) {
    case "lure":
      return ctx.hasSite
        ? { ok: true, hint: null, target: "this site" }
        : { ok: false, hint: "Go to a site to place a lure.", target: null };
    case "fixture":
      if (!ctx.hasTribe) {
        return { ok: false, hint: "Pick a tribe first.", target: null };
      }
      return ctx.hasSite
        ? { ok: true, hint: null, target: "this station's den" }
        : { ok: false, hint: "Go to a den your tribe holds to set a fixture.", target: null };
    case "purifier":
      return ctx.blightedCreature
        ? { ok: true, hint: null, target: ctx.blightedCreature.name }
        : { ok: false, hint: "Needs a Blighted creature.", target: null };
    case "incubator":
      return ctx.egg
        ? { ok: true, hint: null, target: ctx.egg.name }
        : { ok: false, hint: "Needs an egg waiting to hatch.", target: null };
  }
}

export interface RecipeRow {
  id: string;
  name: string;
  needs: string;
  effect: string;
  target: string | null;
  /** What it applies to in words ("Applies to: this site"), or null. */
  targetLine: string | null;
  hint: string | null;
  canCraft: boolean;
  action: string;
}

/** Every recipe as a row: what it needs, what it does, and whether it can be made now. */
export function recipeRows(inventory: readonly HeldMaterial[], ctx: CraftContext): RecipeRow[] {
  const held = new Map(inventory.map((entry) => [entry.material, entry.count] as const));
  return RECIPES.map((recipe) => {
    const target = craftTarget(recipe, ctx);
    const missing = missingInputs(recipe, held);
    const shortText =
      missing.length > 0
        ? `Short: ${missing.map((m) => `${materialLabel(m.material)} ×${m.count}`).join(", ")}`
        : null;
    return {
      id: recipe.id,
      name: recipe.name,
      needs: recipeNeedsText(recipe),
      effect: recipeEffectText(recipe),
      target: target.target,
      targetLine: target.target ? `Applies to: ${target.target}` : null,
      hint: target.hint ?? shortText,
      canCraft: target.ok && missing.length === 0,
      action: `Craft ${recipe.name}`,
    };
  });
}

export interface LureView {
  denKey: string;
  expiresAt: string;
}

/** "A lure draws rarer creatures here for 12 more minutes.", or null when none runs here. */
export function lureLine(lure: LureView | null, nowMs: number): string | null {
  if (!lure) {
    return null;
  }
  const left = Date.parse(lure.expiresAt) - nowMs;
  if (!Number.isFinite(left) || left <= 0) {
    return null;
  }
  const minutes = Math.max(1, Math.ceil(left / 60_000));
  return `A lure draws rarer creatures here for ${minutes} more minute${minutes === 1 ? "" : "s"}.`;
}

/** The lure running on one site right now, if any. */
export function lureOnSite<T extends LureView>(lures: readonly T[], denKey: string | null): T | null {
  if (!denKey) {
    return null;
  }
  return lures.find((lure) => lure.denKey === denKey) ?? null;
}

export interface MaterialsView {
  title: string;
  inventory: string;
  lure: string | null;
  forage: { label: string; hint: string; enabled: boolean };
  rows: readonly RecipeRow[];
}

/** One object the panel can render: every string the player reads. */
export function materialsView(input: {
  inventory: readonly HeldMaterial[];
  lures: readonly (LureView & { biome?: string })[];
  denKey: string | null;
  hasSite: boolean;
  hasTribe: boolean;
  blightedCreature: { id: string; name: string } | null;
  egg: { id: string; name: string } | null;
  nowMs: number;
}): MaterialsView {
  const inventory = inventoryText(input.inventory);
  const lure = lureLine(lureOnSite(input.lures, input.denKey), input.nowMs);
  return {
    title: "Materials",
    inventory: inventory ?? MATERIALS_EMPTY,
    lure,
    forage: { label: FORAGE_LABEL, hint: FORAGE_HINT, enabled: input.hasSite },
    rows: recipeRows(input.inventory, {
      hasSite: input.hasSite,
      hasTribe: input.hasTribe,
      blightedCreature: input.blightedCreature,
      egg: input.egg,
    }),
  };
}
