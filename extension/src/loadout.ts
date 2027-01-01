import {
  getItem,
  getTechnique,
  ITEMS,
  isItemId,
  isTechniqueId,
  levelForXp,
  loadoutFor,
  scrollsToLearn,
  speciesTypes,
  TECHNIQUES,
} from "@wildweb/shared";
import type { Creature } from "./api";

// Loadout editor helpers (ADR-0113): plain-text technique loadouts. Pure, so
// they are unit-tested without a DOM.

export type LoadoutTextParse = { ok: true; loadout: string[] } | { ok: false; error: string };

function resolveTechnique(token: string): string | null {
  const lower = token.trim().toLowerCase();
  if (lower.length === 0) {
    return null;
  }
  if (isTechniqueId(lower)) {
    return lower;
  }
  const spaced = lower.replaceAll("-", " ");
  const match = TECHNIQUES.find(
    (tech) => tech.name.toLowerCase() === lower || tech.name.toLowerCase() === spaced,
  );
  return match ? match.id : null;
}

/**
 * Parses the text editor's value: technique ids or names separated by commas
 * or newlines (whitespace-separated ids work too). Returns 1-4 different ids.
 */
export function parseLoadoutText(text: string): LoadoutTextParse {
  const segments = text
    .split(/[,\n]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const tokens: string[] = [];
  for (const segment of segments) {
    const resolved = resolveTechnique(segment);
    if (resolved !== null) {
      tokens.push(resolved);
      continue;
    }
    const words = segment.split(/\s+/).filter((word) => word.length > 0);
    if (words.length > 1 && words.every((word) => resolveTechnique(word) !== null)) {
      for (const word of words) {
        tokens.push(resolveTechnique(word) as string);
      }
      continue;
    }
    return { ok: false, error: `Unknown technique: ${segment}.` };
  }
  if (tokens.length < 1) {
    return { ok: false, error: "Type 1 to 4 technique ids or names, separated by commas." };
  }
  if (tokens.length > 4) {
    return { ok: false, error: "A loadout holds at most 4 techniques." };
  }
  if (new Set(tokens).size !== tokens.length) {
    return { ok: false, error: "Each technique can only be equipped once." };
  }
  return { ok: true, loadout: tokens };
}

/** Names of the equipped techniques for the card line ("Sludge Spit, Mudslap"). */
export function formatLoadoutText(ids: readonly string[]): string {
  return ids.map((id) => getTechnique(id)?.name ?? id).join(", ");
}

/** Ids joined for the text input ("sludge-spit, mudslap"). */
export function formatLoadoutInput(ids: readonly string[]): string {
  return ids.join(", ");
}

/** Technique names for a known list, or "None yet" when empty. */
export function knownTechniqueNames(known: readonly string[] | undefined): string {
  const names: string[] = [];
  for (const id of known ?? []) {
    const tech = getTechnique(id);
    if (tech && !names.includes(tech.name)) {
      names.push(tech.name);
    }
  }
  return names.length > 0 ? names.join(", ") : "None yet";
}

/** Owned scrolls that can teach this creature a technique it does not know yet. */
export function teachableScrolls(
  creature: Pick<Creature, "speciesId" | "known">,
  scrollsOwned: readonly unknown[],
): Array<{ id: string; technique: string; name: string }> {
  return scrollsToLearn(speciesTypes(creature.speciesId), creature.known ?? [], scrollsOwned);
}

/** The playing loadout of a creature: its known-only saved ids, else its own default. */
export function creatureLoadout(
  creature: Pick<Creature, "speciesId" | "loadout" | "xp" | "known" | "genome" | "taught">,
): string[] {
  return loadoutFor(
    {
      speciesId: creature.speciesId,
      level: levelForXp(creature.xp ?? 0),
      genome: creature.genome ?? null,
      taught: creature.taught ?? [],
    },
    creature.loadout ?? null,
  );
}

/** Catalogue lines for the editor's expandable list: "Sludge Spit (sludge-spit) · Mire special · 6 STA". */
export function techniqueCatalogueLines(): string[] {
  return TECHNIQUES.map(
    (tech) => `${tech.name} (${tech.id}) · ${tech.type} ${tech.class} · ${tech.stamina} STA`,
  );
}

// Held item picker helpers (ADR-0116): one item id or name, or blank/None.
export type ItemTextParse = { ok: true; item: string | null } | { ok: false; error: string };

function resolveItem(token: string): string | null {
  const lower = token.trim().toLowerCase();
  if (lower.length === 0) {
    return null;
  }
  if (isItemId(lower)) {
    return lower;
  }
  const spaced = lower.replaceAll("-", " ");
  const match = ITEMS.find(
    (item) => item.name.toLowerCase() === lower || item.name.toLowerCase() === spaced,
  );
  return match ? match.id : null;
}

/** Parses the item editor: an item id or name; blank or "None" clears the slot. */
export function parseItemText(text: string): ItemTextParse {
  const trimmed = text.trim();
  if (trimmed.length === 0 || /^(none|no item|null)$/i.test(trimmed)) {
    return { ok: true, item: null };
  }
  const resolved = resolveItem(trimmed);
  if (resolved === null) {
    return { ok: false, error: `Unknown item: ${trimmed}.` };
  }
  return { ok: true, item: resolved };
}

/** Display name of a held item for the card line ("Storm Totem" or "None"). */
export function formatItemText(item: string | null | undefined): string {
  if (!item) {
    return "None";
  }
  return getItem(item)?.name ?? item;
}

/** Id for the text input ("" when no item is held). */
export function formatItemInput(item: string | null | undefined): string {
  return item ?? "";
}

/** The held item id on a creature, or null when none (or an older server). */
export function creatureItem(creature: Pick<Creature, "heldItem">): string | null {
  return typeof creature.heldItem === "string" && creature.heldItem.length > 0
    ? creature.heldItem
    : null;
}

/** Catalogue lines for the item picker: "Storm Totem (storm-totem) · ...". */
export function itemCatalogueLines(): string[] {
  return ITEMS.map((item) => `${item.name} (${item.id}) · ${item.description}`);
}
