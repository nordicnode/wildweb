import { speciesName } from "@wildweb/shared";
import type { Egg } from "./api";

// Egg view model for the side panel (ADR-0102). Pure and DOM-free so the
// hatching decisions (what text to show, when a Hatch button appears) are
// unit-tested.

/** Ms until the egg can hatch; 0 when it is ready (or its time is unreadable). */
export function eggRemainingMs(egg: Pick<Egg, "hatchAt">, now: number): number {
  const at = Date.parse(egg.hatchAt);
  if (!Number.isFinite(at)) {
    return 0;
  }
  return Math.max(0, at - now);
}

export function canHatchEgg(egg: Pick<Egg, "hatchAt">, now: number): boolean {
  return eggRemainingMs(egg, now) === 0;
}

/** "Hatches in 5 h", "Hatches in 40 min" or "Ready to hatch". */
export function eggHatchText(egg: Pick<Egg, "hatchAt">, now: number): string {
  const remaining = eggRemainingMs(egg, now);
  if (remaining <= 0) {
    return "Ready to hatch";
  }
  if (remaining >= 3_600_000) {
    return `Hatches in ${Math.ceil(remaining / 3_600_000)} h`;
  }
  return `Hatches in ${Math.max(1, Math.ceil(remaining / 60_000))} min`;
}

/** "Bognewt egg · Hatches in 5 h" (a bred egg says so). */
export function eggLine(egg: Pick<Egg, "speciesId" | "hatchAt" | "bred">, now: number): string {
  const species = speciesName(egg.speciesId);
  const what = egg.bred ? `Bred ${species} egg` : `${species} egg`;
  return `${what} · ${eggHatchText(egg, now)}`;
}

export interface EggRow {
  id: string;
  text: string;
  canHatch: boolean;
}

export function eggRows(eggs: readonly Egg[], now: number): EggRow[] {
  return eggs.map((egg) => ({
    id: egg.id,
    text: eggLine(egg, now),
    canHatch: canHatchEgg(egg, now),
  }));
}
