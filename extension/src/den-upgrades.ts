import { canCraft, materialName, missingInputs, recipesOfKind } from "@wildweb/shared";

// Den upgrade rows for the Here tab (ADR-0577): the three crafted ward
// levels, what each costs, and whether the bag can pay. Pure and DOM-free.

export interface DenUpgradeRow {
  recipeId: string;
  level: number;
  name: string;
  strength: number;
  costText: string;
  /** Plain-words line for what is still missing, or null when affordable. */
  missingText: string | null;
  canCraft: boolean;
}

export function denUpgradeRows(
  materials: Readonly<Record<string, number>> | null | undefined,
): DenUpgradeRow[] {
  const held = materials ?? {};
  return recipesOfKind("fixture")
    .filter((recipe) => recipe.kind === "fixture")
    .sort((a, b) =>
      a.kind === "fixture" && b.kind === "fixture" ? a.effect.level - b.effect.level : 0,
    )
    .map((recipe) => {
      if (recipe.kind !== "fixture") {
        throw new Error("fixture recipe expected");
      }
      const missing = missingInputs(recipe, held);
      return {
        recipeId: recipe.id,
        level: recipe.effect.level,
        name: recipe.name,
        strength: recipe.effect.strength,
        costText: recipe.inputs
          .map((input) => `${input.count} ${materialName(input.material)}`)
          .join(", "),
        missingText:
          missing.length === 0
            ? null
            : `Needs ${missing
                .map((input) => `${input.count} more ${materialName(input.material)}`)
                .join(", ")}`,
        canCraft: canCraft(recipe, held),
      };
    });
}
