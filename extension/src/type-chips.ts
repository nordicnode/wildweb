import {
  type AnyTypeId,
  baseTypes,
  type CreatureSpeciesId,
  genomeTypes,
  isCreatureGenome,
  isFounderSpecies,
  SPECIES,
  typeDisplay,
} from "@wildweb/shared";
import { pixelArt, TYPE_ART } from "./art";

// Type chips (ADR-0035): a small coloured pill per creature type with its
// 16 px icon and name, shown on the creature card and in the dex.

export type TypeChipView = {
  id: AnyTypeId;
  name: string;
  /** Chip background, the type's colour from data/types.json. */
  colour: string;
  /** Dark or light text, whichever reads better on `colour`. */
  textColour: string;
  icon: string;
};

const DARK_TEXT = "#1a1626";
const LIGHT_TEXT = "#ffffff";

/** WCAG relative luminance of a #rrggbb colour. */
export function relativeLuminance(hex: string): number {
  const channel = (offset: number) => {
    const c = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Picks the text colour with the higher contrast against the chip background. */
export function chipTextColour(background: string): string {
  const bg = relativeLuminance(background);
  return contrast(bg, relativeLuminance(DARK_TEXT)) >= contrast(bg, relativeLuminance(LIGHT_TEXT))
    ? DARK_TEXT
    : LIGHT_TEXT;
}

export function typeChipViews(types: readonly AnyTypeId[]): TypeChipView[] {
  return types.map((id) => {
    const display = typeDisplay(id);
    return {
      id,
      name: display.name,
      colour: display.colour,
      textColour: chipTextColour(display.colour),
      icon: TYPE_ART[id],
    };
  });
}

/** A founder's own types; any other base species its base's types (ADR-0038); unknown ids none. */
export function speciesTypeChips(speciesId: CreatureSpeciesId): TypeChipView[] {
  if (isFounderSpecies(speciesId)) {
    return typeChipViews(SPECIES[speciesId].types);
  }
  return typeChipViews(baseTypes(speciesId) ?? []);
}

/** A generated creature shows its body base's types; a founder its species' types. */
export function creatureTypeChips(creature: {
  speciesId: CreatureSpeciesId;
  genome?: unknown;
}): TypeChipView[] {
  if (
    creature.genome !== undefined &&
    creature.genome !== null &&
    isCreatureGenome(creature.genome)
  ) {
    const types = genomeTypes(creature.genome);
    if (types) {
      return typeChipViews(types);
    }
  }
  return speciesTypeChips(creature.speciesId);
}

/** Builds the chip row. The container carries an accessible label like "Type: Gilt / Gale". */
export function renderTypeChips(views: readonly TypeChipView[]): HTMLElement {
  const row = document.createElement("span");
  row.className = "type-chips";
  row.dataset.types = views.map((v) => v.id).join(" ");
  row.setAttribute("aria-label", `Type: ${views.map((v) => v.name).join(" / ")}`);
  row.setAttribute("role", "group");
  for (const view of views) {
    const chip = document.createElement("span");
    chip.className = "type-chip";
    chip.dataset.type = view.id;
    chip.style.backgroundColor = view.colour;
    chip.style.color = view.textColour;
    const label = document.createElement("span");
    label.textContent = view.name;
    chip.append(pixelArt(view.icon, "type"), label);
    row.append(chip);
  }
  return row;
}
