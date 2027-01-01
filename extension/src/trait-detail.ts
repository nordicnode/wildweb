import { getTrait, isTraitId, TRAIT_SOURCES_TEXT, traitLine } from "@wildweb/shared";

// The trait a creature carries, in plain words (backlog B-20, ADR-0395).
// Pure helpers for the trait detail block on a creature card: its name, what
// kind of trait it is, what it does, and where traits come from. No DOM, no
// styling; the rules and the data live in shared/src/traits.ts.

export interface TraitDetailModel {
  /** The trait id, or null when the creature has none (or an unknown one). */
  traitId: string | null;
  /** The trait's name, or the empty-state title. */
  title: string;
  /** "Named trait" or "Type adept"; empty when the creature has no trait. */
  kind: string;
  /** What the trait does, in one line; the empty state says how to earn one. */
  effect: string;
  /** Where traits come from, in plain words. */
  source: string;
}

export const TRAIT_KIND_TEXT: Readonly<Record<string, string>> = {
  named: "Named trait",
  adept: "Type adept",
};

export const TRAIT_DETAIL_NONE_TITLE = "No trait yet";
export const TRAIT_DETAIL_NONE_EFFECT =
  "No trait yet. Hatch it again, evolve it, or bring its bond to Devoted.";

export function traitDetail(trait: string | null | undefined): TraitDetailModel {
  const def = isTraitId(trait) ? getTrait(trait) : undefined;
  if (!def) {
    return {
      traitId: null,
      title: TRAIT_DETAIL_NONE_TITLE,
      kind: "",
      effect: TRAIT_DETAIL_NONE_EFFECT,
      source: TRAIT_SOURCES_TEXT,
    };
  }
  return {
    traitId: def.id,
    title: def.name,
    kind: TRAIT_KIND_TEXT[def.group] ?? "",
    effect: traitLine(def.id) ?? def.description,
    source: TRAIT_SOURCES_TEXT,
  };
}

/** The rows a trait block shows, top to bottom, as label + plain-words value. */
export function traitDetailRows(trait: string | null | undefined): Array<{
  label: string;
  value: string;
}> {
  const detail = traitDetail(trait);
  return [
    { label: "Trait", value: detail.title },
    ...(detail.kind ? [{ label: "Kind", value: detail.kind }] : []),
    { label: "Effect", value: detail.effect },
    { label: "Where it comes from", value: detail.source },
  ];
}
