import {
  defaultLoadout,
  effectiveLoadout,
  getTechnique,
  isTechniqueId,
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

/** The effective loadout of a creature, falling back to the species default. */
export function creatureLoadout(creature: Pick<Creature, "speciesId" | "loadout">): string[] {
  if (Array.isArray(creature.loadout) && creature.loadout.length > 0) {
    return effectiveLoadout(creature.loadout, creature.speciesId);
  }
  return defaultLoadout(creature.speciesId);
}

/** Catalogue lines for the editor's expandable list: "Sludge Spit (sludge-spit) · Mire special · 6 STA". */
export function techniqueCatalogueLines(): string[] {
  return TECHNIQUES.map(
    (tech) => `${tech.name} (${tech.id}) · ${tech.type} ${tech.class} · ${tech.stamina} STA`,
  );
}
