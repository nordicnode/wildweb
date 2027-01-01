// The plain text a creature's trait shows on a card (ADR-0290): pure helpers,
// no DOM and no styling. The rules behind them live in shared/src/traits.ts.
import { TRAIT_SOURCES_TEXT, traitLine } from "@wildweb/shared";

/** One line for a card: "Warden — When defending a den: …", or the empty state. */
export function traitCardLine(trait: string | null | undefined): string {
  return (
    traitLine(trait) ?? "No trait yet. Hatch it again, evolve it, or bring its bond to Devoted."
  );
}

/** Whether the creature already has a trait (so the card can show the badge). */
export function hasTrait(creature: { trait?: string | null }): boolean {
  return typeof creature.trait === "string" && creature.trait.length > 0;
}

/** The plain-words acquisition rules for the how-to line. */
export function traitHowTo(): string {
  return TRAIT_SOURCES_TEXT;
}
