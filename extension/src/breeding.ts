import { type CreatureStatus, koStateAt } from "@wildweb/shared";
import type { BreedResult } from "./api";

// Breeding pick and text for the side panel (ADR-0103). Pure and DOM-free so
// the picking rules and result copy are unit-tested.

/** Two parents make an egg. */
export const BREED_PICK_SIZE = 2;

/** Toggles a creature in the breeding pick, never past two parents. */
export function toggleBreedPick(selected: readonly string[], id: string): string[] {
  if (selected.includes(id)) {
    return selected.filter((x) => x !== id);
  }
  return selected.length >= BREED_PICK_SIZE ? [...selected] : [...selected, id];
}

/** A creature can breed unless it is knocked out; posted guards may breed (ADR-0103). */
export function canBreedCreature(
  creature: { status: CreatureStatus; koUntil: string | null },
  now: number,
): boolean {
  return koStateAt(creature.status, creature.koUntil, now).status !== "ko";
}

export function breedReady(selected: readonly string[]): boolean {
  return selected.length === BREED_PICK_SIZE;
}

/** "Pick two healthy creatures to breed." or "Breeding A × B". */
export function breedPickText(names: readonly string[]): string {
  if (names.length === 0) {
    return "Pick two healthy creatures to breed.";
  }
  if (names.length === 1) {
    return `Pick one more parent (${names[0]})`;
  }
  return `Breeding ${names[0]} × ${names[1]}`;
}

/** Notice after a breed: "Egg laid. Hatches in 24 h." */
export function breedNotice(result: Pick<BreedResult, "replayed">): string {
  return result.replayed ? "Egg already laid. Hatches in 24 h." : "Egg laid. Hatches in 24 h.";
}
